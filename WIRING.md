# Wiring: 18 FSR pads + sEMG on one ESP32-WROOM-32E

This build uses one ESP32, two **CD74HC4067** 16:1 analog multiplexers, 18 FSR
pads arranged as two 3×3 grids, and one sEMG channel. The firmware streams
152-byte **V6** frames at 100 Hz over USB serial (921600 baud).

```
                 ┌──────────────── ESP32-WROOM-32E ────────────────┐
  Left 3x3 grid  │                                                 │
  L1..L9 ────────┤ C0..C8   Left mux  SIG ─────────────── GPIO 34 │ ADC1_CH6
                 │          S0..S3 ──┬────────────────── GPIO 19  │
  Right 3x3 grid │ C0..C8   Right mux SIG ────────────── GPIO 35  │ ADC1_CH7
  R1..R9 ────────┤          S0..S3 ──┘                  GPIO 18  │
                 │                                     GPIO 21  │
                 │                                     GPIO 22  │
  sEMG output ───┤ GPIO 32 (ADC1_CH4)                             │
                 └─────────────────────────────────────────────────┘
```

The muxes are **not** daisy-chained. They are addressed in parallel: both see
the same four select bits, and the firmware reads both SIG outputs for each
select code. That gives 18 pads using 4 select pins + 2 ADC pins; the sEMG uses
one more ADC pin.

## Pin map

| Signal | ESP32 pin | Direction | Notes |
|---|---|---|---|
| Mux S0 (both muxes) | GPIO 19 | Output | Shared select bit 0 |
| Mux S1 (both muxes) | GPIO 18 | Output | Shared select bit 1 |
| Mux S2 (both muxes) | GPIO 21 | Output | Shared select bit 2 |
| Mux S3 (both muxes) | GPIO 22 | Output | Shared select bit 3 |
| Left mux SIG | GPIO 34 | Analog in | ADC1_CH6, input-only pin |
| Right mux SIG | GPIO 35 | Analog in | ADC1_CH7, input-only pin |
| sEMG output | GPIO 32 | Analog in | ADC1_CH4 |
| Left mux VCC | 3V3 | Power | 0.1 µF to GND close to the mux |
| Right mux VCC | 3V3 | Power | 0.1 µF to GND close to the mux |
| Both mux GND | GND | Power | Common ground with the ESP32 |
| Both mux EN | GND | — | Active-low enable; tie low permanently |

All three ADC inputs are ADC1. ADC2 is not used, so the firmware keeps working
if Wi-Fi is ever enabled. None of the select pins are ESP32 boot-strapping pins
(GPIO 0/2/5/12/15), which avoids boot-mode surprises.

## Mux channel assignment

Both muxes use inputs `C0..C8`; `C9..C15` are unused.

| Mux input | Left grid (frame index) | Right grid (frame index) |
|---|---|---|
| C0 | L1 (0) | R1 (9) |
| C1 | L2 (1) | R2 (10) |
| C2 | L3 (2) | R3 (11) |
| C3 | L4 (3) | R4 (12) |
| C4 | L5 (4) | R5 (13) |
| C5 | L6 (5) | R6 (14) |
| C6 | L7 (6) | R7 (15) |
| C7 | L8 (7) | R8 (16) |
| C8 | L9 (8) | R9 (17) |
| — | sEMG (18) | — |

The grid is **row-major, row 1 nearest the body**:

```
      left                       right
  L7   L8   L9               R7   R8   R9      ← far row (row 3)
  L4   L5   L6               R4   R5   R6      ← middle row
  L1   L2   L3               R1   R2   R3      ← near-body row (row 1)
```

If a pad lights the wrong tile, swap its wire between the FSR and the mux input
(or change the `SENSORS_PER_MUX` loop mapping in `src/main.cpp`). Do not reorder
the frame indices in the frontend alone: pad index and mux channel must match.

## FSR divider

Each FSR is a voltage divider. One leg goes to 3.3 V; the other leg goes to the
mux input and through a 10 kΩ resistor to GND.

```
 3V3 ──── FSR ────┬──── Cx (mux input)
                  │
                 10 kΩ
                  │
                 GND
```

- No force: FSR resistance is very high → mux input ≈ 0 V (ADC ≈ 0).
- More force: FSR resistance falls → mux input rises toward 3.3 V.
- With a 10 kΩ pulldown and an FSR around 1 kΩ at firm press, the node is about
  3.0 V, so a normal press uses most of the 0–3.3 V range.
- Do **not** exceed 3.3 V on any mux input or ADC pin. The mux is powered from
  3.3 V, so a higher input would forward-bias its protection structures.

Put the mux **between the divider node and the ADC**, not between 3.3 V and the
divider. The ADC is high impedance, so the mux on-resistance (roughly 100–200 Ω)
drops almost no voltage. Putting the mux in the FSR's excitation path would make
the reading depend on mux resistance and FSR force.

If you use a different pulldown value, keep the frame in volts; the frontend
does not assume a particular resistor.

## Optional hardening

- **Unused mux inputs (C9..C15):** tie each to GND through 10 kΩ, or leave them
  unconnected. The firmware never selects them, but tied inputs avoid floating
  nodes near the ADC.
- **Decoupling:** 0.1 µF from each mux VCC pin to GND, close to the package.
  Optionally 10–100 nF from each SIG line to GND near the ESP32 to reduce noise.
  The firmware waits 150 µs after every channel change, so a small capacitor is
  harmless.
- **Common ground:** the ESP32, both muxes, the FSR dividers and the sEMG
  sensor must share one ground. Do not power the FSR rail from a separate
  supply unless its ground is connected and its output stays within 0–3.3 V.
- **3.3 V current:** all 18 dividers together draw at most about 6 mA at full
  press. The board's 3.3 V regulator can supply this.

## Alternative: one mux only

If you would rather use one CD74HC4067, use `C0..C15` for 16 pads and two
dedicated ADC1 pins for the remaining two pads, plus the sEMG pin:

- S0..S3 → GPIO 19/18/21/22
- Mux SIG → GPIO 34
- Pad 17 → GPIO 33, pad 18 → GPIO 36 (or 39), sEMG → GPIO 32
- EN → GND, VCC → 3V3

This needs a different firmware scan loop (the checked-in `src/main.cpp` is the
two-mux build) and seven GPIO instead of six. The two-mux build is preferred
because each grid has its own mux, the wiring is symmetric, and 14 mux channels
remain free for future pads.

## Build and flash

```sh
pio run                 # compile
pio run -t upload       # flash the ESP32
pio device monitor -b 921600
```

Expected banner after reset:

```
FSR18 V6 100Hz ready
```

Streaming binary frames will follow. The monitor will look like garbage because
the firmware writes packed binary, not text. Use the Python frontend to read it.

## Bring-up checklist

1. Power off. Check 3V3 and GND continuity at both muxes and at every divider.
2. Power on with no pad pressed. In the frontend, all 18 tiles should read close
   to 0 V (a few tens of mV of noise is normal).
3. Press one pad at a time. Only its tile should rise. If two tiles rise
   together, the select lines or the mux input wiring are crossed.
4. Check left/right isolation: pressing the left grid must not change the right
   grid. If it does, the two SIG lines are shorted or swapped.
5. Check the sEMG trace on the Pressure Distribution page. If it is pinned at 0
   or 3.3 V, check the sensor's output range and its ground.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| All 18 tiles stay at 0 V | Mux EN not tied to GND; mux VCC missing; no common ground |
| All tiles read the same value | SIG lines shorted together; select lines not driven |
| Channels shifted by one | S0..S3 wired out of order |
| Left and right swapped | Swap GPIO 34 and 35, or swap the SIG wires |
| One pad always high | FSR leg shorted to 3.3 V; wrong divider node |
| Reading noisy | Long unshielded SIG wires; add 10–100 nF at the ADC pin; keep the FSR rail decoupled |
| Frontend reports “no serial bytes” | Wrong COM port, board not powered, or firmware not running. Run `python frontend/tools/serial_probe.py COM6` |
| Frontend received bytes but no valid frame | Wrong baud rate, or the board is running a slave/legacy/other firmware. The V6 build prints `FSR18 V6 100Hz ready` at 921600 baud |
| Frontend warns “Legacy firmware” | Flash the V6 firmware in `src/main.cpp`; V3 frames carry only 16 slots |
| 100 Hz rate drops | `analogRead` is slower on your Arduino-ESP32 core; lower `OVERSAMPLE` in `src/main.cpp` or raise `MUX_SETTLE_US` only if needed |

## What the calibration does not do

The firmware reports raw 12-bit ADC counts. The frontend converts them to volts
with `ADC / 4095 × 3.3 V`. Neither end converts volts to force (N) or pressure
(kPa): that needs a per-pad calibration against known loads.
