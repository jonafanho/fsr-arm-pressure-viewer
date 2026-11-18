# FSR Dual-Side Armrest Acquisition and Pressure Map

Single **ESP32-WROOM-32E** acquisition front end: live display of **18 FSR pads** (left L1–L9 and right R1–R9, each a 3×3 grid) plus **one sEMG channel** (channel 19), per-session recording, and ZIP download. The 18 FSR pads reach ADC1 through two **CD74HC4067** 16:1 analog multiplexers. The firmware streams **V6** frames of 152 bytes at 100 Hz.

- `frontend/`: local acquisition program for the hardware, Python plus plain HTML/CSS/JavaScript.
- `WIRING.md`: full wiring guide, pin table, and troubleshooting checklist for 18 FSR pads + sEMG.
- `demo/`: standalone legacy 8-sensor interactive demo (kept as-is; not yet updated to the 18-pad layout).

This shared copy contains no experiment records, local virtual environments, or real device identifiers. The online demo never connects to anyone's USB board.

## Links

- Online simulated demo: https://fsr-arm-pressure-huiling.huilingpan.chatgpt.site
- GitHub source: https://github.com/HuilingP/fsr-arm-pressure-viewer

## Hardware and wiring

One ESP32 is enough for the whole system:

| Signal | ESP32 pin | Notes |
|---|---|---|
| Mux S0–S3 | GPIO 19 / 18 / 21 / 22 | Shared by the left and right mux |
| Left mux SIG | GPIO 34 | ADC1_CH6, L1–L9 |
| Right mux SIG | GPIO 35 | ADC1_CH7, R1–R9 |
| sEMG output | GPIO 32 | ADC1_CH4 |
| Both mux EN | GND | Active-low enable; tie low permanently |
| Both mux VCC | 3V3 | Add 0.1 µF to GND at each supply pin |

Each FSR is a voltage divider: one leg to 3.3 V, the other leg to the mux input and through a 10 kΩ resistor to GND. Put the mux between the divider node and the ADC, never in the FSR's 3.3 V excitation path. The mux inputs `C0..C8` map to L1–L9 and R1–R9; `C9..C15` are unused. The grid is row-major with row 1 nearest the body.

**Read [`WIRING.md`](WIRING.md) before wiring.** It contains the divider diagram, mux channel table, a single-mux alternative, a power-up checklist, and fault finding. Never exceed 3.3 V on a mux input or ADC pin. The ESP32, both muxes, every divider, and the sEMG sensor must share one ground.

The firmware lives in `src/main.cpp` and is built with PlatformIO:

```sh
pio run
pio run -t upload
```

## Local setup

Requires **Python 3.10+** and `pyserial>=3.5,<4`. No Conda and no front-end build step.

### macOS

Double-click `frontend/start.command`, or run this from the downloaded project directory:

```sh
chmod +x frontend/start.command
./frontend/start.command
```

The first run creates a project-local environment, installs the dependency, and opens `http://127.0.0.1:5182/`.

### Windows

Install Python 3.10+, double-click `frontend/start.bat`, or run in PowerShell:

```powershell
cd frontend
py -3 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe launch.py
```

### Linux / manual start

```sh
cd frontend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py --no-auto-connect
```

Open `http://127.0.0.1:5182/` in a browser. Keep the launcher running; press `Ctrl-C` after stopping a recording.

## Connecting the board

In the **Connection, readings and waveform** tab, select the board's serial port and connect. There is only one board; there is no A/B pair anymore. Use USB serial: the checked-in firmware never starts Wi-Fi, and the Wi-Fi/TCP option is only for older firmware builds. Flash the **V6 firmware** in `src/main.cpp` first. Legacy V3/V4/V5 frames are still parsed (V3/V4 sample frames carry only 16 FSR slots; V5 carries events), but the UI shows a "legacy firmware" notice and only the first 16 channels of the 18-pad grid have data.

With no board attached, choose **Demo Mode (simulated data)** on the same page to try the heat map, waveform, and recording flow.

## Recording and downloads

Live preview starts as soon as the board connects. Click **Start Recording**, then **Stop Recording**, then **Download this recording (ZIP)**. Each recording is one session; a reconnect starts a new segment. Raw files stay under `frontend/data/`.

`samples.csv` holds the samples and timestamps. `raw_fsr0_adc..raw_fsr18_adc` are the raw ADC values for L1–L9, R1–R9, and sEMG in that order; `F0_V..F18_V` are the corresponding voltages. `stream.bin` stores the raw transport bytes, and the JSON/JSONL files store device information and processing state. Firmware that does not emit the event stream may leave `imu_events.csv` with only a header.

## Reading the display

Colour encodes voltage, and both grids share one fixed scale. Lower the colour limit to see small changes; actual values are kept when the colour saturates. Colours are cleared when the board disconnects or data goes stale. sEMG is not part of the 18-pad pressure heat map; it appears in the metric card and the separate waveform.

Voltage is not calibrated to force (N) or pressure (kPa). Each FSR has one reading; the map does not infer distribution inside a pad or between pads. Velocity and other kinematic values are estimates; all channels come from one board, but the sensors are not individually synchronised or calibrated.

## No live data / "device timed out"

The browser fetches live rows from the local service about every 100 ms. If the service receives no valid frame for 5 seconds, it stops the reader and reports a timeout, and the page clears the live colours.

Use the serial probe to see what is actually arriving on the port:

```sh
cd frontend
python tools/serial_probe.py COM6
```

Replace `COM6` with your port (`/dev/cu.usbserial-*` on macOS). The probe prints the byte count, the first bytes in text and hex, the number of valid V6 frames, and the last FSR values. If you suspect an old 115200-baud firmware, add `--baud 115200`. Interpret it like this:

- **0 bytes**: wrong COM port, the board is not powered, or the firmware is not running.
- **Bytes but no valid frame**: the baud rate is wrong, or the board is running a different firmware/protocol. The first bytes are usually the `FSR18 V6 100Hz ready` banner.
- **Valid frames**: the board is streaming; the problem is in the browser/service layer.

Also check:

1. Flash the checked-in `src/main.cpp` with `pio run -t upload` and confirm the banner `FSR18 V6 100Hz ready` after reset.
2. Use the ESP32's USB port, not a second/dev-board or Bluetooth port. On Windows, check Device Manager for the CH340/CP210x port number.
3. Do not open the same COM port in Arduino IDE's Serial Monitor while the Python service is connected; only one process can own a COM port.
4. Close stale browser tabs and restart the Python service after pulling code changes. The traceback `ConnectionAbortedError: [WinError 10053]` means the browser closed a status request before the response finished; it is a symptom of the page timing out, not a serial failure.
5. Stop the Python service before running the probe: Windows allows only one process to own a COM port.

If your hardware is actually a master ESP32 plus two ESP32-C3 boards (8 local pads + 5 + 5 pads over UART/SPI), this checkout's two-mux `src/main.cpp` does not match it. The earlier master/two-C3 experiment is not part of this checkout; restore it from your stash (or ask for it) before flashing that setup.

## Checks

```sh
cd frontend
.venv/bin/python -m unittest discover -s tests -v
node --test tests/test_app.cjs tests/test_pressure_map.cjs tests/test_analysis.cjs
```

Node.js is only needed for the page-logic tests; normal use does not require it.

## Provenance

The local acquisition program started from the supplied `frontend_esp32_super_mini_duo` front-end package. It adds the armrest pressure map, connection recovery, and recording downloads, and has been converted to a single-board 18-FSR + sEMG architecture. The original protocol parsing and motion processing are retained.
