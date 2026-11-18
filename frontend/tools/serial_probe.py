"""Read the ESP32 serial port and report whether valid V6 frames arrive.

Usage:
    python tools/serial_probe.py COM6
    python tools/serial_probe.py /dev/cu.usbserial-0001 --seconds 5
    python tools/serial_probe.py --list

Stop the local acquisition server first: only one process can open a COM port.
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(FRONTEND))
sys.path.insert(0, str(FRONTEND / ".deps"))

from protocol import Parser  # noqa: E402


def printable(data: bytes) -> str:
    return "".join(chr(value) if 32 <= value < 127 else "." for value in data)


def main() -> int:
    parser = argparse.ArgumentParser(description="Probe an ESP32 FSR serial port")
    parser.add_argument("port", nargs="?", help="COM6, /dev/cu.usbserial-*, etc.")
    parser.add_argument("--baud", type=int, default=921600, help="default: 921600")
    parser.add_argument("--seconds", type=float, default=3.0, help="read duration (default: 3)")
    parser.add_argument("--list", action="store_true", help="list serial ports and exit")
    args = parser.parse_args()

    try:
        import serial
        from serial.tools import list_ports
    except ImportError:
        print("pyserial is not installed. Run: python -m pip install -r requirements.txt")
        return 1

    if args.list:
        ports = list(list_ports.comports())
        if not ports:
            print("No serial ports found.")
        for item in ports:
            print(f"{item.device:24} {item.description}  [{item.hwid}]")
        return 0
    if not args.port:
        parser.error("give a port name, or use --list")

    try:
        connection = serial.Serial(args.port, args.baud, timeout=0.2)
    except Exception as error:
        print(f"Cannot open {args.port}: {error}")
        print("Close the Python server or Arduino Serial Monitor if either owns the port.")
        return 1

    parser_state = Parser()
    total = 0
    first = b""
    rows = []
    deadline = time.monotonic() + max(0.5, args.seconds)
    print(f"Reading {args.port} at {args.baud} baud for {args.seconds:g} s ...")
    try:
        while time.monotonic() < deadline:
            chunk = connection.read(4096)
            if not chunk:
                continue
            total += len(chunk)
            if len(first) < 80:
                first += chunk[:80 - len(first)]
            rows.extend(parser_state.push(chunk))
    except KeyboardInterrupt:
        print("\nInterrupted.")
    finally:
        connection.close()

    print(f"\nBytes received      : {total}")
    print(f"First bytes (text)  : {printable(first)}")
    print(f"First bytes (hex)   : {first.hex(' ')}")
    print(f"Valid sample frames : {sum(row.get('kind') == 'sample' for row in rows)}")
    print(f"Valid event frames  : {sum(row.get('kind') == 'event' for row in rows)}")
    print(f"Rejected candidates : {parser_state.rejected} "
          f"(protocol: {parser_state.protocol_rejected})")

    samples = [row for row in rows if row.get("kind") == "sample"]
    if samples:
        latest = samples[-1]
        print(f"Protocol version    : {latest['protocol_version']}")
        values = latest["fsr_raw"]
        labels = [f"L{index + 1}" for index in range(9)]
        labels += [f"R{index + 1}" for index in range(9)]
        labels.append("sEMG")
        print("\nLatest raw ADC values:")
        for label, value in zip(labels, values):
            print(f"  {label:5} {value}")
        print("\nThe board is streaming valid frames.")
        return 0

    print("\nNo valid V6 frame was decoded.")
    if total == 0:
        print("No bytes at all. Check the COM port, board power, and that the firmware is running.")
        return 3
    print("Bytes arrived but did not form a frame. Usual causes:")
    print("  - firmware not flashed, or old/other firmware (the banner should say FSR18 V6)")
    print("  - wrong baud rate (this build uses 921600)")
    print("  - the selected port belongs to another board or adapter")
    print("  - the ESP32 is held in reset or stuck in the bootloader")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
