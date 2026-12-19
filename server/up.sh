#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ -z "${UFS_DEVICE:-}" ]; then
    set -- $(lsusb -d 0888:5508 | awk '{sub(/:$/, "", $4); print "/dev/bus/usb/" $2 "/" $4}')
    if [ "$#" -ne 1 ]; then
        echo "Expected one UFS2. Set UFS_DEVICE=/dev/bus/usb/BBB/DDD explicitly." >&2
        exit 1
    fi
    UFS_DEVICE="$1"
fi
test -c "$UFS_DEVICE" || { echo "Missing USB device $UFS_DEVICE" >&2; exit 1; }
export UFS_DEVICE
export USB_GID="$(stat -c %g "$UFS_DEVICE")"
export RUN_UID="$(id -u)" RUN_GID="$(id -g)"
exec docker compose up --build -d
