# Twister Studio RAM assets

Run `make` here to regenerate both `payloads.js` and `payloads.json`.
In the Windows checkout the bundled TriX Make can be invoked directly
with `../../../../nokia/TriX/tools/arm/make.exe`. The Makefile selects
the bundled ARM frontend on Windows when available. To choose another
toolchain, pass `TOOLCHAIN=arm-none-eabi-`.

## Assembly images

The top-level `assembly` object contains UPP 1120 big-endian ARMv4T
images. Each leaf holds base64 `data`, byte `length`, `sha256`,
`loadAddress` and symbol-relative byte `offsets`. The assembler and
linker resolve literals and branches before packaging. The browser
loads the generated script before trix.js. Node uses the matching JSON.

* `mmio_reader`, `cbus_read` and `cbus_unlock` include their scratch slots.
* `cp_ident` contains the exception test, ID reads and 16 presence variants.
* `trace_entry` accepts flags and a register frame. `trace_marker` contains
  the full 192-instruction calibration sequence.
* `ram_probes` and `branch_probes` contain complete snippets including
  terminal loops. Each probe must be position-independent within its slice.
* `trace_slot` and `trace_pair` provide NOP controls for logged instructions.
  The measured run replaces only the selected halfword(s) and R7 input.
* `dma_delay_probe` is packaged for offline use. It has no new UI action.

Add new top-level .s files to build_assembly in build.py. The build rejects
unregistered sources. Keep the trace_entry frame layout in sync with the
on-device batch consumer in timer_trace/timer_trace.c.

## Timer profiles

The local ASIC2 timer implementation and legacy ASIC11/TIKU versions
are based on TriX. The profiles are under `payloads`.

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

The build combines the two compiled objects with `ld -r` into
`build/<profile>/timer_trace.rel.o`. This ELF32 ARM object retains symbols
and relocation records. It has no assigned load address. The Timer Trace
view exports it with **Save relocatable ELF**.

The optional fixed-address BIN export uses a final link of that same object.
This link includes zero-initialized
storage in the binary, and patches `CONTROL_MEMORY_BASE` and `HW_DEVICE_TYPE`.
It rejects unresolved symbols and an entry point outside the image.
Intermediate ELF, map, object, and patched BIN files go into `build/`.
`make clean` removes only those intermediates.

Generated `payloads.js` and `payloads.json` contain identical payloads:
base64 image data, byte count, SHA-256, endianness, hardware type, RAM/load/
control addresses, entry point (Thumb bit included), and configuration symbols.
The HTML loads the JavaScript directly, including from `file://`; JSON is
provided for other consumers. The manifest also includes the relocatable
object with its own length and SHA-256. Rebuild both bundles after changing
the C or assembly sources.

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
