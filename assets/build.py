"""Build relocatable Thumb objects and fixed-address images for the browser."""
import argparse
import base64
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROFILES = (
    ("asic2-be", "big", 2, 0x00000000),
    ("asic11-be", "big", 11, 0x00000000),
    ("tiku-le", "little", 7, 0x0A000000),
)


def build_assembly(run):
    """Link the UPP 1120 helpers and extract independent, unpadded RAM images."""
    out = ROOT / "build" / "assembly"
    out.mkdir(parents=True, exist_ok=True)
    assets = {}
    assembled = set()

    def image(data, address, **offsets):
        if not data or any(not 0 <= off < len(data) for off in offsets.values()):
            raise ValueError(f"Invalid RAM image or patch offsets: {offsets}")
        return dict(loadAddress=address, length=len(data), offsets=offsets,
                    sha256=hashlib.sha256(data).hexdigest(),
                    data=base64.b64encode(data).decode("ascii"))

    def assemble(name, address, *args):
        assembled.add(name)
        stem = name + ("_pair" if args and args[-1] == "pair=1" else "")
        obj, elf, binary = (out / (stem + ext) for ext in (".o", ".elf", ".bin"))
        run("as", "-mcpu=arm7tdmi", "-EB", *args, "-o", obj, name + ".s")
        run("ld", "-EB", "-Ttext", hex(address), "-e", hex(address), "-o", elf, obj)
        run("objcopy", "-O", "binary", "-j", ".text", elf, binary)
        symbols = {}
        for line in run("nm", "--defined-only", elf).splitlines():
            fields = line.split()
            if len(fields) == 3 and fields[1].lower() == "t":
                symbols[fields[2]] = int(fields[0], 16) - address
            elif len(fields) == 3 and fields[1].lower() == "a" and fields[2] == "stack_bytes":
                symbols[fields[2]] = int(fields[0], 16)
        return binary.read_bytes(), symbols

    for name, address, fields in (
        ("cbus_unlock", 0x30000, ("source", "result", "uploader", "rom_return")),
        ("cbus_read", 0x30000, ("arguments",)),
        ("thumb_execute", 0x30000, ("inputs", "outputs", "completed")),
        ("mmio_reader", 0x30000, ("source", "destination", "end")),
        ("dma_delay_probe", 0x30000, ("params", "fiq_handler")),
        ("trace_entry", 0x3200, ("flags", "registers")),
        ("trace_marker", 0x3400, ("hold",)),
    ):
        data, sym = assemble(name, address)
        assets[name] = image(data[:sym["image_end"]], address, **{k: sym[k] for k in fields})

        if name == "thumb_execute":
            if sym["snippet"] != sym["image_end"]:
                raise ValueError("Thumb snippet must follow the wrapper")
            assets[name]["stackBytes"] = sym["stack_bytes"]
            assets[name]["stackProbe"] = image(data[sym["snippet"]:sym["probe_end"]], address + sym["snippet"])

    for pair in (0, 1):
        data, sym = assemble("trace_slot", 0x3400, "--defsym", f"pair={pair}")
        if sym["hold"] - sym["slot"] != 2 * (pair + 1):
            raise ValueError("Invalid trace opcode slot")
        assets["trace_pair" if pair else "trace_slot"] = image(
            data[:sym["image_end"]], 0x3400, slot=sym["slot"], hold=sym["hold"], input_r7=sym["input_r7"])

    for name in ("ram_probes", "branch_probes"):
        data, sym = assemble(name, 0x3400)
        probes = {}
        for label, start in sorted(sym.items(), key=lambda item: item[1]):
            if label.startswith("probe_"):
                key = label[6:]
                fields = {"branch": sym["branch_" + key] - start} if name == "branch_probes" else {}
                probes[key.replace("_", " ")] = image(data[start:sym["end_" + key]], 0x3400, **fields)
        assets[name] = probes

    data, sym = assemble("cp_ident", 0x30000)
    variants = {}
    for key in ["self_test", "main_id", "cache_type", *(f"presence_{n}" for n in range(16))]:
        code = bytearray(data[:sym["image_end"]])
        if key != "self_test":
            pos = sym[key]
            code[sym["probe"]:sym["probe"] + 8] = data[pos:pos + 8]
        variants[key] = image(code, 0x30000, result=sym["result"])
    assets["cp_ident"] = variants
    missing = {src.stem for src in ROOT.glob("*.s")} - assembled
    if missing:
        raise ValueError(f"Unregistered assembly sources: {sorted(missing)}")
    return assets


def build(prefix, legacy_cc1=False):
    bundled = ROOT.parents[3] / "nokia/TriX/tools/arm"
    if legacy_cc1 and not prefix and (bundled / "cc1.exe").is_file():
        prefix = str(bundled) + "/"

    def run(tool, *args):
        executable = shutil.which(prefix + tool)
        if not executable:
            raise RuntimeError(f"Missing tool: {prefix + tool}. Set TOOLCHAIN to a compiler prefix or path.")
        return subprocess.check_output(
            [executable, *map(str, args)], cwd=ROOT, text=True
        )

    outputs = {}
    for name, endian, device_type, ram in PROFILES:
        target = ROOT / "build" / name
        target.mkdir(parents=True, exist_ok=True)
        objects = []
        trace = "timer_trace" if device_type == 2 else "legacy_trace"
        for source in (f"timer_trace/{trace}.c", "shared/base/base.c"):
            obj = target / (Path(source).stem + ".o")
            assembly = obj.with_suffix(".s")
            compiler_args = ("-lang-c", "-quiet") if legacy_cc1 else ("-S",)
            run("cc1" if legacy_cc1 else "gcc", *compiler_args,
                *(["-ffunction-sections"] if device_type == 2 and source.endswith("base.c") else []),
                "-mcpu=arm7tdmi", "-mthumb", "-Os", "-fno-common",
                "-ffreestanding", "-fno-builtin", "-fno-pic", "-fno-unwind-tables",
                f"-m{endian}-endian", "-Ishared/include", source, "-o", assembly)
            run("as", "-mcpu=arm7tdmi", "-mthumb",
                "-EB" if endian == "big" else "-EL", "-o", obj, assembly)
            objects.append(obj)
        endian_flag = "-EB" if endian == "big" else "-EL"
        relocatable = target / "timer_trace.rel.o"
        run("ld", "-r", endian_flag, "-o", relocatable, *objects)
        if run("nm", "-u", relocatable).strip():
            raise RuntimeError(f"{name}: unresolved symbols in relocatable object")
        object_data = relocatable.read_bytes()

        address = ram + 0x4000
        elf = target / "timer_trace.elf"
        binary = target / "timer_trace.bin"
        run("ld", endian_flag, *(["--gc-sections"] if device_type == 2 else []),
            "--defsym", f"LOAD_ADDRESS={address}", "-T", "timer_trace/link.ld",
            "-Map", target / "timer_trace.map", "-o", elf, relocatable)
        if run("nm", "-u", elf).strip():
            raise RuntimeError(f"{name}: unresolved symbols")
        symbols = {}
        for line in run("nm", "--defined-only", elf).splitlines():
            fields = line.split()
            if len(fields) == 3:
                symbols[fields[2]] = int(fields[0], 16)
        run("objcopy", "-O", "binary", elf, binary)
        data = bytearray(binary.read_bytes())
        if not data or len(data) > 0x30000:
            raise RuntimeError(f"{name}: payload exceeds code region or is empty")
        patches = {"CONTROL_MEMORY_BASE": ram + 0x2000, "HW_DEVICE_TYPE": device_type}
        for symbol, value in patches.items():
            offset = symbols[symbol] - address
            if offset < 0 or offset + 4 > len(data):
                raise RuntimeError(f"{name}: {symbol} outside image")
            data[offset:offset + 4] = value.to_bytes(4, endian)
        entry = symbols["main"] | 1
        if not address <= (entry & ~1) < address + len(data):
            raise RuntimeError(f"{name}: invalid entry point")
        binary.write_bytes(data)
        outputs[name] = {
            "architecture": "arm7tdmi-thumb",
            "endianness": endian,
            "hardwareType": device_type,
            "ramBase": ram,
            "loadAddress": address,
            "entryPoint": entry,
            "controlAddress": ram + 0x2000,
            "length": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "symbols": {key: symbols[key] for key in ("main", "romcall_addr", "romcall_r0", "romcall_r5", *patches)},
            "data": base64.b64encode(data).decode("ascii"),
            "relocatable": {
                "format": "ELF32 ET_REL",
                "length": len(object_data),
                "sha256": hashlib.sha256(object_data).hexdigest(),
                "data": base64.b64encode(object_data).decode("ascii"),
            },
        }
        print(f"{name}: {len(data)} bytes at 0x{address:08X}, entry 0x{entry:08X}")
    bundle = {"formatVersion": 1, "payloads": outputs, "assembly": build_assembly(run)}
    encoded = json.dumps(bundle, indent=2) + "\n"
    (ROOT / "payloads.json").write_text(encoded, encoding="ascii")
    (ROOT / "payloads.js").write_text(
        "// Generated by assets/build.py. Do not edit.\n"
        "const tracePayloads = " + encoded.rstrip() + ";\n", encoding="ascii"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--toolchain", default="arm-none-eabi-")
    parser.add_argument("--legacy-cc1", action="store_true",
                        help="Use bundled GCC 3.2.2 cc1 directly to avoid Cygwin fork failures")
    parser.add_argument("--clean", action="store_true")
    args = parser.parse_args()
    if args.clean:
        directory = ROOT / "build"
        if directory.exists():
            shutil.rmtree(directory)
    else:
        build(args.toolchain, args.legacy_cc1)


if __name__ == "__main__":
    main()
