# Timer trace payload package

The C sources and headers are copied from this project's historical TriX
`projects/timer_trace` and `projects/shared` directories. They remain unchanged.
No LCD implementation is needed: the timer payload only includes its header.

Build from this directory with GNU Make, Python 3, and an ARM GCC/binutils
toolchain:

```
make TOOLCHAIN=arm-none-eabi-
```

Alternatively, run `python build.py --toolchain arm-none-eabi-`. An empty
toolchain prefix uses `gcc`, `ld`, `nm`, and `objcopy` from PATH, as in the
bundled legacy TriX ARM toolchain. The build was verified with that GCC 3.2.2
toolchain. Other compiler versions may require adjustments to the historical
inline assembly. A native desktop compiler cannot build these sources.
On modern Windows the bundled Cygwin Make/compiler driver can fail with a
`vfork` error. With the bundled ARM tools on PATH, use
`python build.py --toolchain= --legacy-cc1` to call the original compiler
frontend and assembler as separate processes. This option is specific to the
bundled GCC 3.2.2, not modern GCC.

The build compiles, links at a fixed RAM address, includes zero-initialized
storage in the binary, and patches `CONTROL_MEMORY_BASE` and `HW_DEVICE_TYPE`.
It rejects unresolved symbols and an entry point outside the image.
Intermediate ELF, map, object, and patched BIN files go into `build/`.
`make clean` removes only those intermediates.

Generated `payloads.js` and `payloads.json` contain identical payloads:
base64 image data, byte count, SHA-256, endianness, hardware type, RAM/load/
control addresses, entry point (Thumb bit included), and configuration symbols.
The HTML loads the JavaScript directly, including from `file://`; JSON is
provided for other consumers. Rebuild both after changing the C sources.

Profiles reproduce TriX's ASIC2/ASIC11 big-endian RAM layout and TIKU
little-endian layout. They are build profiles, not confirmation that a
particular phone or firmware is compatible. Do not relocate the BIN without
relinking it. Device identification and a confirmed RAM-capable shell are
required before a hardware download or function call.

The historical code installs interrupt vectors, changes clocks, and uses
fixed scratch RAM through offset `0x4B6F4`, in addition to the control area,
code, and stacks. It is not a passive read-only diagnostic. Building or
saving the payload does not execute it. This package alone does not add a
hardware execution transport.
