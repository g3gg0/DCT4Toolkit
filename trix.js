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
      const id = view.getUint32(end + i, true); // TFIA::CheckFlashID on x86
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
  get simulatedShell() {
    return this.confirmed[1]?.kind === "shell" ? this.third : null;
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
    return (
      this.stage === 1 &&
      f.type === 0xa1 &&
      this.config.chips.some((c) => f.flash.has(c.id))
    );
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
