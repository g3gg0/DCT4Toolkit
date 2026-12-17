"use strict";
const fmt = (n, width = 8) => n.toString(16).toUpperCase().padStart(width, "0");
function parseFIAHeader(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 9) throw Error("FIA header too short");
  const type = view.getUint8(0),
    end = 5 + view.getUint32(1),
    count = view.getUint32(5);
  if (![0xa0, 0xa1].includes(type) || end < 9 || end > buffer.byteLength)
    throw Error("Invalid FIA header");
  const sections = new Map();
  let p = 9;
  for (let i = 0; i < count; i++) {
    if (p + 2 > end) throw Error("Missing section");
    const id = view.getUint8(p++),
      size = view.getUint8(p++);
    if (p + size > end) throw Error("Section " + fmt(id, 2) + " truncated");
    if (!sections.has(id)) sections.set(id, new Uint8Array(buffer, p, size));
    p += size;
  }
  if (p !== end) throw Error("Section count does not match header length");
  const ids = sections.get(0xd4) ?? [];
  if (ids.length % 2) throw Error("Incomplete ASIC ID");
  const asics = [];
  for (let i = 0; i < ids.length; i += 2) asics.push(ids[i] * 256 + ids[i + 1]);
  function asciiZ(id) {
    const bytes = sections.get(id);
    if (!bytes) return "";
    const zero = bytes.indexOf(0);
    return String.fromCharCode(...(zero < 0 ? bytes : bytes.subarray(0, zero)));
  }
  const platform = asciiZ(0xc2);
  const algorithm = asciiZ(0xc3);
  const description = type === 0xa0 ? platform : algorithm;
  return { type, end, description, platform, algorithm, sections, asics };
}

function parseFIA(name, buffer) {
  const header = parseFIAHeader(buffer);
  const { type, end, description } = header;
  if (end === buffer.byteLength) throw Error("Missing FIA payload");
  const view = new DataView(buffer);
  const body = new Uint8Array(buffer, end),
    flash = new Set();
  if (type === 0xa1 && !description.includes(" BT ")) {
    for (let i = 0x44; i + 4 < Math.min(0x400, body.length); i += 16) {
      const id = view.getUint32(end + i);
      if (id === 0x11111111) break;
      if (id !== 0 && id !== 0xffffffff) flash.add(id);
    }
  }
  return { name, ...header, body, flash };
}

function parseConfig(bytes) {
  const count = bytes[2];
  if (!bytes[0] || bytes[0] === 255 || bytes.length !== 20 + 11 * count)
    throw Error("Invalid flash configuration");
  if ((bytes.slice(1).reduce((a, b) => a + b, 0) & 255) !== 255)
    throw Error("UFSERR_BADCS");
  const v = new DataView(Uint8Array.from(bytes).buffer);
  const chips = Array.from({ length: count }, (_, i) => {
    const p = 3 + i * 11;
    return {
      address: bytes[p],
      id: v.getUint32(p + 1),
      rev: bytes[p + 7],
      sector: v.getUint16(p + 9),
    };
  });
  return { cfg: bytes[1], chips, ext: bytes.slice(3 + 11 * count, -1) };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class Loader {
  constructor(io, report) {
    this.io = io;
    this.report = report;
    this.bus = 255;
    this.confirmed = [];
    this.pendingFile = null;
    this.awaitingReply = false;
    this.speeds = [
      [0x50, 0x10],
      [0x50, 2],
      [0x18, 2],
    ];
  }
  get stage() {
    return this.confirmed.length;
  }
  get second() {
    return this.confirmed[0]?.name;
  }
  get third() {
    return this.confirmed[1]?.name;
  }
  get liveShell() {
    const file = this.confirmed[1];
    return file?.kind === "shell" && file.body ? file.name : null;
  }
  stageLabel(index) {
    const file = this.confirmed[index];
    if (file) return file.name;
    if (this.pendingFile && index === this.stage) {
      return (
        this.pendingFile.name +
        (this.awaitingReply ? " · reply pending" : " · transferring")
      );
    }
    return "A" + index + " pending";
  }
  async setFlashMode() {
    const { control, exchange, purge } = this.io;
    await control(0);
    await purge();
    await control(1, 257);
    await purge();
    await control(2, 0x1311);
    if ((await exchange([0x78], 1))[0] !== 0x3e)
      throw Error("Could not exit phone mode");
    await pause(100);
    await exchange([0x42, 0], 0);
    await pause(50);
    // 42 00 sets UBRRL=0 with U2X enabled. At 16 MHz this is 2 MBaud.
    // FT232BM encodes divisor 1.5 as 1, matching TriX FT_SetDivisor(1).
    await control(3, 1);
    this.report("Flash-UART · 2 MBaud · FTDI 0001");
    await control(2, 0x1311, 0, 0x200);
    await purge();
    for (const cmd of [0x32, 0x67]) {
      const [reply] = await exchange([cmd], 1);
      this.report("Flash mode " + fmt(cmd, 2) + " → " + fmt(reply, 2));
      if (reply !== 0x72)
        throw Error("Flash mode · unexpected response " + fmt(reply, 2));
    }
    await pause(100);
  }
  async packet(data, n) {
    const reply = await this.io.exchange(data, n + 2);
    if (reply.length !== n + 2 || reply[n + 1] !== 0x72)
      throw Error("UFSERR_BADACK · " + fmt(data[0], 2));
    this.bus = reply[n];
    return reply.slice(0, n);
  }
  receive(n) {
    if (!Number.isInteger(n) || n < 0 || n > 65535)
      throw Error("Invalid receive length");
    // After transfer, the bus already uses the next speed during the handshake.
    const speed = this.speeds[this.stage + Number(this.awaitingReply)];
    return this.packet(
      [0x77, this.bus & 32 ? 255 : 0, speed[0], 0, n >> 8, n & 255],
      n,
    );
  }
  async wait(high) {
    const deadline = performance.now() + 3000;
    do {
      await this.receive(0);
      if (Boolean(this.bus & 64) === high) return;
      await pause(50);
    } while (performance.now() < deadline);
    throw Error(
      "TX waiting for " + Number(high) + " · Bus " + fmt(this.bus, 2),
    );
  }
  async boot() {
    await this.setFlashMode();
    await this.wait(true);
    this.report("Bus " + fmt(this.bus, 2) + " · PB4 High vor Boot");
    const failures = new Map();
    for (let i = 0; i < 10; i++) {
      const r = await this.io.exchange([0x62, this.speeds[0][0], 2, 0x93], 4);
      const raw = r.map((b) => fmt(b, 2)).join(" ");
      if (r.length !== 4 || r[3] !== 0x72)
        throw Error("Boot · invalid box acknowledgment · " + raw);
      if (r[0] === 0x92) {
        this.asic = r[1] * 256 + r[2];
        return this.asic;
      }
      // UFS_USB V2.6 offsets 0422/046C; V2.5 offsets 0466/04B0.
      // 02/03 can also be sampled data. Never interpret the next bytes as an ID.
      const reason =
        r[0] === 2
          ? "02 · PB4 low not detected after 93 (timeout)"
          : r[0] === 3
            ? "03 · PB4 high not detected after clock sequence (timeout)"
            : "Boot identifier " + fmt(r[0], 2) + " instead of 92";
      failures.set(reason, (failures.get(reason) || 0) + 1);
      this.report("Boot " + (i + 1) + "/10 · " + raw + " · " + reason);
      if (i < 9) await pause(100);
    }
    const summary = Array.from(
      failures,
      ([reason, n]) => n + "× " + reason,
    ).join(" / ");
    throw Error(
      "No ASIC ID · " + summary + ". Check phone power and cable connection.",
    );
  }
  matches(f) {
    if (
      !f ||
      !f.body ||
      this.pendingFile ||
      this.asic == null ||
      !f.asics.includes(this.asic)
    )
      return false;
    if (this.stage === 0) return f.type === 0xa0;
    return this.stage === 1 && this.supportsA1(f);
  }
  matchingFlashChip(file) {
    const chips = this.config?.chips ?? [];
    return chips.find(({ id }) => file.flash.has(id)) ?? chips.find(({ id }) => {
      // Preserve the legacy x86 TFIA::CheckFlashID comparison.
      const swapped = ((id >>> 24) | ((id >>> 8) & 0xff00) |
        ((id & 0xff00) << 8) | ((id & 255) << 24)) >>> 0;
      return file.flash.has(swapped);
    });
  }
  supportsA1(file) {
    return file?.type === 0xa1 && file.asics.includes(this.asic) &&
      (file.kind === "shell" ? file.ids?.includes(fmt(this.asic, 4))
        : !!this.matchingFlashChip(file));
  }
  async readShell(address, length, halfwords = false) {
    if (!this.liveShell) throw Error("Live shell required");
    if (
      !Number.isInteger(address) || address < 0 ||
      !Number.isInteger(length) || length < 1 || length > 4096 ||
      address + length > 0x100000000
    )
      throw Error("Invalid read range (1–4096 bytes)");
    if (halfwords && (address % 2 || length % 2))
      throw Error("Register reads require an even address and length");
    if (halfwords && length >= 32 && this.asic === 0x1120 &&
        this.liveShell === "u_shell_v5.fia")
      return this.#readShellHalfwordBlock(address, length);
    const result = new Uint8Array(length);
    const step = halfwords ? 2 : length;
    for (let offset = 0; offset < length; offset += step) {
      const start = address + offset;
      const args = [];
      if (!halfwords) args.push(length >> 8, length & 255);
      const reply = await this.#shellRequest(halfwords ? 0x37 : 0x30, start, args, step + 2);
      const bytes = reply.slice(0, step);
      const sum = bytes.reduce((total, byte) => total + byte, 0) & 65535;
      if (sum !== (reply[step] << 8 | reply[step + 1]))
        throw Error("Shell read checksum mismatch at 0x" + fmt(start));
      result.set(bytes, offset);
    }
    return result;
  }
  async #readShellHalfwordBlock(address, length) {
    const codeAddress = 0x30000, bufferAddress = 0x30100;
    // ARM7TDMI big-endian Thumb code assembled from assets/mmio_reader.s.
    const image = Uint8Array.of(
      0x48, 0x04, 0x49, 0x05, 0x4a, 0x05, 0x88, 0x03, 0x80, 0x0b,
      0x30, 0x02, 0x31, 0x02, 0x42, 0x90, 0xd1, 0xf9, 0x47, 0x70,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    );
    const view = new DataView(image.buffer);
    view.setUint32(20, address);
    view.setUint32(24, bufferAddress);
    view.setUint32(28, address + length);
    const savedCode = await this.readShell(codeAddress, image.length);
    const savedBuffer = await this.readShell(bufferAddress, length);
    const write = async (start, bytes) => {
      for (let offset = 0; offset < bytes.length; offset += 256) {
        const chunk = bytes.subarray(offset, offset + 256);
        const [ack] = await this.#shellRequest(0x32, start + offset,
          [chunk.length >> 8, chunk.length & 255, ...chunk], 1);
        if (ack !== 0x55) throw Error("Scratch RAM write rejected at 0x" + fmt(start + offset));
      }
    };
    const verify = async (start, bytes) => {
      const actual = await this.readShell(start, bytes.length);
      if (!actual.every((byte, i) => byte === bytes[i]))
        throw Error("Scratch RAM verification failed at 0x" + fmt(start));
    };
    try {
      await write(codeAddress, image);
      await verify(codeAddress, image);
      const [ack] = await this.#shellRequest(0x31, codeAddress | 1, [], 1);
      if (ack !== 0x55) throw Error("Register reader did not return successfully");
      const result = await this.readShell(bufferAddress, length);
      await write(codeAddress, savedCode);
      await write(bufferAddress, savedBuffer);
      await verify(codeAddress, savedCode);
      await verify(bufferAddress, savedBuffer);
      return result;
    } catch (error) {
      throw Error("Register block read failed; scratch RAM may not be restored. " +
        "Restart the phone. " + error.message, { cause: error });
    }
  }
  async #shellRequest(op, address, args, replyLength) {
    const params = [address >>> 24, (address >>> 16) & 255,
      (address >>> 8) & 255, address & 255, ...args];
    const check = ~params.reduce((sum, byte) => sum + byte, 0) & 255;
    const cmd = [op, ...params, check];
    await this.wait(true);
    await this.packet([0x74, this.speeds[2][1], 0, cmd.length >> 8, cmd.length & 255, ...cmd], 0);
    await this.wait(false);
    await this.receive(1);
    await this.wait(true);
    return this.receive(replyLength);
  }
  async calibrateTimer(entry, image, report, { runs = 0, onSample = () => {} } = {}) {
    if (!Number.isInteger(runs) || runs < 0 || runs > 500)
      throw Error("Expected 0 to 500 jitter runs");
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia" ||
        !image.length || image.length > 4096 || !(entry & 1) ||
        entry < 0x4001 || entry - 1 >= 0x4000 + image.length)
      throw Error("Timer calibration requires the ASIC 2 BE profile on UPP 1120");
    const control = 0x2000, loadAddress = 0x4000;
    const write = async (address, bytes) => {
      const [ack] = await this.#shellRequest(0x32, address, [bytes.length >> 8, bytes.length & 255, ...bytes], 1);
      if (ack !== 0x55) throw Error("Timer RAM write rejected at 0x" + fmt(address));
    };
    const execute = async (command) => {
      const config = new Uint8Array(20);
      new DataView(config.buffer).setUint32(0, command);
      await write(control, config);
      const [ack] = await this.#shellRequest(0x31, entry, [], 1);
      if (ack !== 0x55) throw Error("Timer payload did not return successfully");
      const data = await this.readShell(control, config.length);
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      return Array.from({ length: 5 }, (_, i) => view.getUint32(i * 4));
    };
    report("Checking Timer Trace RAM ranges");
    for (const [address, length] of [[0x20, 28], [0x7e0, 32], [0xfe0, 32], [control, 20],
      [loadAddress, image.length], [0x4b5a0, 0x158]])
      await this.readShell(address, length);
    report("Uploading and verifying Timer Trace RAM image");
    for (let i = 0; i < image.length; i += 256)
      await write(loadAddress + i, image.subarray(i, i + 256));
    const uploaded = await this.readShell(loadAddress, image.length);
    if (uploaded.length !== image.length || !uploaded.every((byte, i) => byte === image[i]))
      throw Error("Timer Trace RAM readback did not match the image");
    report("Installing Timer Trace interrupt handler");
    const [init, ok] = await execute(1);
    if (init !== 1 || ok !== 1)
      throw Error("Timer Trace initialization did not set its success flag");
    report("Measuring timer reference on the phone");
    let reference;
    for (let i = 0; i <= runs; i++) {
      const [command, count, phase, timer, delta] = await execute(2);
      if (command !== 2 || !count || !delta)
        throw Error("Timer Trace did not produce a calibration sample at run " + i);
      const sample = { count, phase, timer, delta };
      if (!i) reference = sample;
      if (onSample(sample, i) === false) break;
    }
    return reference;
  }
  async load(f, onProgress = () => {}) {
    if (!this.matches(f))
      throw Error("Loader does not match the current stage or hardware");
    this.pendingFile = f;
    try {
      onProgress();
      const second = this.stage === 0,
        n = f.body.length,
        size = n + (second ? 5 : 2);
      if (!n || size > 65535)
        throw Error("FIA payload exceeds protocol limits");
      const header = [
        0x74,
        this.speeds[this.stage][1],
        0,
        size >> 8,
        size & 255,
      ];
      if (second) header.push(255, 255, 255);
      else await this.wait(true);
      const frame = new Uint8Array(5 + size);
      frame.set([...header, n >> 8, n & 255]);
      frame.set(f.body, header.length + 2);
      await this.packet(frame, 0);
      this.awaitingReply = true;
      onProgress();
      for (const level of second ? [false, true, false] : [false]) {
        await this.wait(level);
        const [b] = await this.receive(1);
        this.report("Loader response " + fmt(b, 2));
      }
      await this.wait(true);
      if (second) {
        const head = await this.receive(3);
        if (!head[0] || head[0] === 255)
          throw Error("Invalid configuration prefix");
        this.config = parseConfig([
          ...head,
          ...(await this.receive(11 * head[2] + 17)),
        ]);
        this.report(
          "Flash configuration " +
            fmt(this.config.cfg, 2) +
            " · " +
            this.config.chips.length +
            " Chips",
        );
        for (const c of this.config.chips)
          this.report(
            "CS " +
              fmt(c.address, 2) +
              " · ID " +
              fmt(c.id) +
              " · Rev " +
              fmt(c.rev, 2) +
              " · Sektor " +
              fmt(c.sector, 4),
          );
      }
      this.confirmed.push(f);
    } finally {
      this.pendingFile = null;
      this.awaitingReply = false;
    }
  }
}

// k_lcd_irq_count.c: init_databuffer(), already_buffered(), save_regs()
function parseTrace(buffer) {
  const view = new DataView(buffer),
    stride = 82 * 4;
  if (buffer.byteLength < 12) throw Error("Missing snapshot header");
  const little = view.getUint32(0, true) === 0x0badc0de;
  const word = (p) => view.getUint32(p, little);
  if (word(0) !== 0x0badc0de)
    throw Error("Expected a buffer starting at 0x4C000 with magic 0BADC0DE");
  const end = word(8) - 0x4c000;
  if (end < 12 || end > buffer.byteLength || (end - 12) % stride)
    throw Error("Invalid end pointer or record length");
  const rows = [];
  for (let p = 12; p < end; p += stride) {
    if (word(p + 324) !== 0x55aa55aa)
      throw Error("Missing end marker at +" + fmt(p + 324));
    rows.push(Array.from({ length: 81 }, (_, i) => word(p + i * 4)));
  }
  return { little, delay: word(4), rows };
}
if (typeof module !== "undefined")
  module.exports = { parseFIA, parseConfig, parseTrace, Loader };
