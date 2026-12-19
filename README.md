# Twister Studio

## Local WebUSB

Open [Twister Studio on GitHub Pages](https://g3gg0.github.io/DCT4Toolkit/)
in Edge or Chrome to connect to a UFS2 attached to your computer.

Open [index.html](index.html) directly from a checkout in Edge or Chrome.
Use **Connect** for the local UFS2. The browser reads the bundled scripts
and [assets](assets/README.md) from disk. No installation or server is required.

## Shared phone

The container starts Node.js and serves the phone-only UI at both
`/` and `/index.html`. Use **Take over** to control the server's UFS2.
Both modes use the same Twister protocol, FIA catalogs, Loader, assembly
assets and phone panels. Run one server process per device.

## Run the published image

[GitHub Actions](https://github.com/g3gg0/DCT4Toolkit/actions/workflows/container.yml)
builds and tests Linux AMD64 and ARM64 on each push to `master`. Both
architectures share `ghcr.io/g3gg0/dct4toolkit:latest`. For reproducible
deployments, use `sha-<full commit SHA>` in place of `latest`.

On Linux, use `lsusb -d 0888:5508` to find the bus and device numbers.
Replace the example USB path with your device. If the package is private,
sign in to GHCR first with an account that can read the package.

```sh
docker pull ghcr.io/g3gg0/dct4toolkit:latest
UFS_DEVICE=/dev/bus/usb/001/004
docker run -d --name DCT4Toolkit --restart unless-stopped --init \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --device "$UFS_DEVICE:$UFS_DEVICE:rw" --env UFS_DEVICE="$UFS_DEVICE" \
  --group-add "$(stat -c %g "$UFS_DEVICE")" \
  -p 127.0.0.1:8080:8080 ghcr.io/g3gg0/dct4toolkit:latest
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). The server has no
login. Restrict network access to people who may operate the handset.

## Build locally with Compose

Use Docker Engine with Compose v2 and `lsusb` (usbutils). Run from
the repository root as a regular user with Docker access. Plug in one UFS2.

```sh
lsusb -d 0888:5508
sh server/up.sh
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Node.js is included in
the image. There are no accounts or passwords. The server issues a random
HttpOnly browser session cookie on the first visit and reuses it on reload.
**Anyone who can reach the server can take a free turn and operate the phone.**
Keep access within a trusted network.

For direct HTTP on an isolated lab LAN, bind the host's LAN address, for
example `BIND_ADDRESS=192.168.1.50 sh server/up.sh`. Other browsers then
open `http://192.168.1.50:8080`. HTTP exposes the session cookie on the wire.

For encrypted connections, use an SSH tunnel or an HTTPS reverse proxy.
Keep the published HTTP port on loopback in that setup. Set the external origin including scheme and any non-default port,
without a trailing slash. For example, with Caddy running on the host:

```sh
PUBLIC_ORIGIN=https://phone.example.org sh server/up.sh
```

```caddyfile
phone.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Forward cookies, the Origin header and WebSocket upgrades for
`/phone`. Configure a dedicated origin at the site root. Keep the same
PUBLIC_ORIGIN on subsequent starts. The `PORT` environment variable sets
the host port. Use `docker compose` with the same device variables as the
helper, or find the container with `docker ps` and use `docker logs` and
`docker stop` with its name.

## USB access

The UFS2 handshake needs FTDI vendor transfers and bulk status bytes.
Pass through the single USB device node. A serial tty alone does not provide
that interface. No privileged container or whole USB bus mount is needed.

* With several boxes, select one explicitly, e.g.
  `UFS_DEVICE=/dev/bus/usb/001/004 sh server/up.sh`. Bus and device numbers
  come from `lsusb`. Run the helper again after unplugging and reconnecting.
* The helper uses your UID/GID and adds the device node's group to the
  container. Check that the group has read/write access. A possible host
  udev rule for a local group named `plugdev` is
  `SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="0888", ATTR{idProduct}=="5508", GROUP="plugdev", MODE="0660"`.
* Close any local WebUSB or serial session for this box. Check `lsusb -t`
  for a bound interface if claiming fails. The container leaves kernel
  driver binding to the host. A VM needs USB passthrough to its Linux kernel.

## Using the shared phone

Click **Take over** for up to five minutes. Other tabs see the owner, countdown,
connection count and busy state. Results, trace events and errors go only
to the requesting connection. Use **Release** to finish early.

Control also ends after 30 seconds without a click in the controlling tab.
Timer Trace jobs, including calibration and profiling, pause that idle timer.
When a trace ends, the owner has another 30 seconds, subject to the original
five-minute limit. The Session panel shows the idle countdown. Typing alone,
background polling and clicks in other tabs do not reset it.

Reloading or disconnecting keeps both deadlines. When the same browser
returns, it recovers the loader state and the remaining time. If several tabs
share a cookie, a single tab controls the phone. When that tab disconnects,
another tab of the same session can resume once any pending job finishes.
Long operations receive a cancellation request on disconnect. The server
keeps reservations in memory, so a service restart clears them.

Choose **Initialize + load shell**, or **Read UPP ID** followed by manual A0
and A1 selections. Only compatible files from the server catalog are offered.
The current owner can use the live memory, CBUS/UEM, coprocessor and Timer Trace
panels. The remote version omits box controls, raw USB, file upload of FIA
images and external agent requests.

The server checks a monotonic deadline for every command. During handover it
stops streaming, requests cancellation, waits for pending device operations
and closes USB. The next user starts with a new initialization. A handover
does not erase phone memory or undo changes to the handset.

## Execute Thumb assembly

Open **DCT4 Shell → Execute**. Load `u_shell_v5.fia` on UPP 1120 to run code.
The editor also works offline. Click an instruction or move the caret with the
arrow keys to see its operand form and description. When the snippet assembles,
the help box shows the RAM address and encoded bytes for that line. The byte
count includes the automatic return. Editing never sends code to the phone.

**Payload** shows the big-endian bytes starting at the snippet address
(0x00030084) and highlights the current line. **Include wrapper and R0–R7**
shows the whole RAM upload starting at 0x00030000, including the initial
register values. Both addresses come from the linked wrapper.

The wrapper saves nine words and reserves four bytes for alignment, so the
entry SP is the shell's SP minus 0x28. **Measure SP** runs a separate
two-instruction snippet in the same wrapper. It copies SP into R0 and returns
without running the editor contents or replacing the displayed register
results. The measurement belongs to the current shell session.

**Quick guide** explains ARMada notation, flags, labels, data and the return
convention. **Reference** searches Thumb forms and directives by mnemonic,
syntax or description. Both are available below the editor in local and server mode.

Enter the initial R0–R7 values in hex. The example uses an `@loop` label,
decimal immediates and a PC-relative load from an aligned `DD` word.
With zeroed inputs it returns `0x00000030` in R0.

The browser assembles up to 1024 bytes with [ARMada](armada/armada.js) for
big-endian ARM7TDMI Thumb. In ARMada, bare numbers are hexadecimal and
`#3` denotes decimal 3. Execute appends `BX LR`. Include your own `BX LR`
before inline data so execution returns before reaching it. Leave SP balanced
and preserve the return address if your snippet uses `BL`. Code runs on the phone with the shell's
privileges. A snippet that fails to return may require reinitializing the phone.

## Development

From the repository root with Node.js 22+ and the generated web assets present:

```sh
npm ci --prefix server
npm test --prefix server
node server/server.cjs
```

Tests use the shared USB fixture and an injected clock. The production server
opens real USB only when the owner starts initialization.
