/*
 * ESP32-WROOM-32E / NodeMCU-32 V1.3 (30-pin)
 * Eighteen FSR pads (two 3x3 grids) + one sEMG channel -> V6 152-byte frames.
 *
 * Wiring
 * ------
 * Two CD74HC4067 16:1 analog multiplexers share the four select lines. Each
 * mux has its own SIG output, so no analog "daisy chain" is needed: the pair
 * is addressed in parallel and both outputs are read for every select code.
 *
 *   MUX S0  GPIO 19        MUX S1  GPIO 18
 *   MUX S2  GPIO 21        MUX S3  GPIO 22
 *   Left  mux SIG -> GPIO 34 (ADC1_CH6)   C0..C8 = L1..L9
 *   Right mux SIG -> GPIO 35 (ADC1_CH7)   C0..C8 = R1..R9
 *   Both mux EN (active low) -> GND, VCC -> 3.3 V, GND -> GND
 *   sEMG output -> GPIO 32 (ADC1_CH4)
 *
 * Every FSR is a divider: one leg to 3.3 V, the other leg to the mux input
 * and through 10 kOhm to GND. Use the mux between the divider node and the
 * ADC so the mux on-resistance drops almost no voltage (the ADC is high
 * impedance). Unused mux inputs C9..C15 can be tied to GND through 10 kOhm.
 *
 * All three ADC inputs are ADC1, which keeps working if Wi-Fi is ever enabled.
 * GPIO 32/34/35 are free of the ESP32 boot-strapping pins (GPIO 0/2/5/12/15).
 * The sEMG output must stay within 0..3.3 V.
 *
 * Grid order (row-major, row 1 is nearest the body):
 *   Left grid : L1 L2 L3 / L4 L5 L6 / L7 L8 L9   -> frame fsr[0..8]
 *   Right grid: R1 R2 R3 / R4 R5 R6 / R7 R8 R9   -> frame fsr[9..17]
 *   sEMG                                          -> frame fsr[18]
 *
 * The board streams over USB serial at 921600 baud, matching
 * frontend/core.py. The radio is never started; the browser UI is the display.
 */
#include <Arduino.h>

static const uint8_t SENSORS_PER_MUX = 9;   // 3x3 grid on each mux
static const uint8_t FSR_PAD_COUNT = 18;    // two grids
static const uint8_t FSR_COUNT = 19;        // 18 pads + sEMG
static const uint8_t FSR_SLOTS = 20;        // one reserved slot for future use

static const uint8_t MUX_S0 = 19;
static const uint8_t MUX_S1 = 18;
static const uint8_t MUX_S2 = 21;
static const uint8_t MUX_S3 = 22;
static const uint8_t MUX_LEFT_SIG = 34;     // ADC1_CH6, input only
static const uint8_t MUX_RIGHT_SIG = 35;    // ADC1_CH7, input only
static const uint8_t SEMG_PIN = 32;         // ADC1_CH4

static const uint8_t OVERSAMPLE = 2;
static const uint16_t MUX_SETTLE_US = 150;  // let the mux output settle
static const uint32_t SAMPLE_PERIOD_US = 10000;  // 100 Hz
static const uint32_t SERIAL_BAUD = 921600;

#pragma pack(push, 1)
struct V6Frame {
  uint8_t magic[2];       // A5 5A
  uint8_t version;        // 6
  uint8_t flags;          // bit 0x04 = FSR-only frame; 0x09 = IMU unavailable
  uint16_t payload_length;// 142 (frame size - 10)
  uint32_t sample_id;
  uint32_t raw_time_us;
  uint32_t reset_count;
  float accel[3];
  float gyro[3];
  float mag[3];
  float linear[3];
  float quaternion[4];
  float heading_accuracy;
  uint8_t statuses[5];
  uint8_t fresh_mask;
  uint16_t ages_ms[5];
  uint8_t sequences[5];
  uint8_t diagnostic_code;
  uint16_t fsr[FSR_SLOTS]; // 0..8 L1..L9, 9..17 R1..R9, 18 sEMG, 19 reserved
  uint32_t crc32;          // CRC32/IEEE over bytes 2..147
};
#pragma pack(pop)

static_assert(sizeof(V6Frame) == 152, "V6 frame must be exactly 152 bytes");

// Standard CRC-32/ISO-HDLC, identical to Python's zlib.crc32.
static uint32_t crc32_ieee(const uint8_t *data, size_t length) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < length; ++i) {
    crc ^= data[i];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      const uint32_t mask = 0u - (crc & 1u);
      crc = (crc >> 1) ^ (0xEDB88320u & mask);
    }
  }
  return ~crc;
}

static uint16_t readAveraged(uint8_t pin) {
  uint32_t sum = 0;
  for (uint8_t i = 0; i < OVERSAMPLE; ++i) {
    sum += analogRead(pin);
  }
  return static_cast<uint16_t>(sum / OVERSAMPLE);
}

// Both muxes see the same four select bits, so one call addresses L and R.
static void selectMuxChannel(uint8_t channel) {
  digitalWrite(MUX_S0, (channel >> 0) & 1);
  digitalWrite(MUX_S1, (channel >> 1) & 1);
  digitalWrite(MUX_S2, (channel >> 2) & 1);
  digitalWrite(MUX_S3, (channel >> 3) & 1);
}

static void configureAdcPin(uint8_t pin) {
  pinMode(pin, INPUT);
  analogSetPinAttenuation(pin, ADC_11db);
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(50);

  pinMode(MUX_S0, OUTPUT);
  pinMode(MUX_S1, OUTPUT);
  pinMode(MUX_S2, OUTPUT);
  pinMode(MUX_S3, OUTPUT);
  selectMuxChannel(0);

  analogReadResolution(12);
  configureAdcPin(MUX_LEFT_SIG);
  configureAdcPin(MUX_RIGHT_SIG);
  configureAdcPin(SEMG_PIN);

  Serial.println(F("FSR18 V6 100Hz ready"));
}

void loop() {
  static uint32_t next_us = micros();
  static uint32_t sample_id = 0;

  const uint32_t now = micros();
  if (static_cast<int32_t>(now - next_us) < 0) {
    delayMicroseconds(200);
    return;
  }

  next_us += SAMPLE_PERIOD_US;
  if (static_cast<int32_t>(now - next_us) > 50000) {
    next_us = now + SAMPLE_PERIOD_US;  // recover after a long stall
  }

  V6Frame frame = {};
  frame.magic[0] = 0xA5;
  frame.magic[1] = 0x5A;
  frame.version = 6;
  // Bit 0x04 tells the service this frame carries no IMU. When the BNO080 is
  // fitted, clear 0x04 and the 0x09 "IMU invalid" bits so the device page
  // reveals the calibration/attitude/kinematic panels. A future sEMG stream
  // should use a new frame version rather than overloading these bits.
  frame.flags = 0x0D;  // FSR-only (0x04) + IMU invalid (0x09)
  frame.payload_length = 142;
  frame.sample_id = sample_id++;
  frame.raw_time_us = micros();
  frame.reset_count = 1;
  frame.fresh_mask = 0;
  for (uint8_t i = 0; i < 5; ++i) {
    frame.statuses[i] = 0;
    frame.ages_ms[i] = 0xFFFF;
    frame.sequences[i] = 0;
  }
  frame.diagnostic_code = 0;

  // One pass over the shared select lines reads a left and a right pad.
  for (uint8_t channel = 0; channel < SENSORS_PER_MUX; ++channel) {
    selectMuxChannel(channel);
    delayMicroseconds(MUX_SETTLE_US);
    frame.fsr[channel] = readAveraged(MUX_LEFT_SIG);
    frame.fsr[SENSORS_PER_MUX + channel] = readAveraged(MUX_RIGHT_SIG);
  }
  frame.fsr[FSR_PAD_COUNT] = readAveraged(SEMG_PIN);

  for (uint8_t i = FSR_COUNT; i < FSR_SLOTS; ++i) {
    frame.fsr[i] = 0;
  }

  frame.crc32 = crc32_ieee(
      reinterpret_cast<const uint8_t *>(&frame) + 2,
      sizeof(V6Frame) - 6);  // bytes 2..147 inclusive

  Serial.write(reinterpret_cast<const uint8_t *>(&frame), sizeof(V6Frame));
}
