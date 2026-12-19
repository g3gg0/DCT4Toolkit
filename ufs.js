"use strict";
const hex = (data) =>
  Array.from(data, (x) => x.toString(16).padStart(2, "0"))
    .join(" ")
    .toUpperCase();
const filter = { vendorId: 0x0888, productId: 0x5508 };
function selectKnown(devices, preferred) {
  const found = devices.filter(
    (d) => d.vendorId === filter.vendorId && d.productId === filter.productId,
  );
  if (!preferred) return;
  const matches = found.filter(
    (d) => (d.serialNumber || "") === preferred.serial,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
function checksum(bytes) {
  let sum = 0xaaaa;
  for (let i = 0; i < 126; i += 2) {
    sum ^= bytes[i] + 256 * bytes[i + 1];
    sum = ((sum << 1) | (sum >>> 15)) & 65535;
  }
  return sum;
}
function flashCRC(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc >>> 0;
}
const crcZero = flashCRC(new Uint8Array(4));
const crcBasis = [];
for (let bit = 0; bit < 32; bit++) {
  const bytes = new Uint8Array(4);
  bytes[bit >>> 3] = 1 << (bit & 7);
  let value = (flashCRC(bytes) ^ crcZero) >>> 0,
    mask = (1 << bit) >>> 0;
  for (let pivot = 31; pivot >= 0; pivot--) {
    if (!((value >>> pivot) & 1)) continue;
    if (!crcBasis[pivot]) {
      crcBasis[pivot] = { value, mask };
      break;
    }
    value = (value ^ crcBasis[pivot].value) >>> 0;
    mask = (mask ^ crcBasis[pivot].mask) >>> 0;
  }
}
function flashBytesFromCRC(crc) {
  // Invert the affine CRC mapping for exactly four input bytes over GF(2).
  let value = (crc ^ crcZero) >>> 0,
    mask = 0;
  for (let pivot = 31; pivot >= 0; pivot--) {
    if (!((value >>> pivot) & 1)) continue;
    value = (value ^ crcBasis[pivot].value) >>> 0;
    mask = (mask ^ crcBasis[pivot].mask) >>> 0;
  }
  return Uint8Array.of(
    mask & 255,
    (mask >>> 8) & 255,
    (mask >>> 16) & 255,
    mask >>> 24,
  );
}
function validateFlashRange(start, length) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(length) ||
    start < 0 ||
    length < 4 ||
    start % 4 ||
    length % 4 ||
    start + length > 0x2000
  )
    throw Error(
      "Flash start and length must be multiples of 4 within 0x0000–0x1FFF",
    );
}
class Twister {
  constructor(d, report, update) {
    this.d = d;
    this.report = report;
    this.update = update;
    this.pending = [];
    this.rx = this.tx = 0;
    this.control = this.control.bind(this);
    this.exchange = this.exchange.bind(this);
    this.purge = this.purge.bind(this);
  }
  async open() {
    const d = this.d;
    if (!d.opened) await d.open();
    if (!d.configuration)
      await d.selectConfiguration(d.configurations[0].configurationValue);
    const iface = d.configuration.interfaces.find((i) =>
      ["in", "out"].every((dir, k) =>
        i.alternate.endpoints.some(
          (e) =>
            e.direction === dir &&
            e.type === "bulk" &&
            e.endpointNumber === k + 1 &&
            e.packetSize === 64,
        ),
      ),
    );
    if (!iface) throw Error("Bulk endpoints 81/02 are missing");
    if (!iface.claimed) await d.claimInterface(iface.interfaceNumber);
    this.number = iface.interfaceNumber;
    this.report("Interface " + this.number + " · IN 81 / OUT 02 · 64 B", "USB");
  }
  async transfer(label, promise) {
    let timer;
    try {
      const result = await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.stale = true;
            this.interrupted = true;
            reject(new DOMException("Timeout", "TimeoutError"));
          }, 3500);
        }),
      ]);
      if (result.status !== "ok") {
        this.stale = true;
        throw Error(result.status);
      }
      return result;
    } catch (e) {
      if (e.name === "TimeoutError")
        throw new DOMException(label + " · " + e.message, "TimeoutError");
      throw Error(label + " · " + e.message);
    } finally {
      clearTimeout(timer);
    }
  }
  async recover() {
    if (!this.stale) return;
    // Reclaim only to cancel a transfer that has not settled.
    if (this.interrupted) {
      await this.d.releaseInterface(this.number);
      await this.open();
      for (const [dir, ep] of [
        ["in", 1],
        ["out", 2],
      ])
        await this.d.clearHalt(dir, ep);
      this.interrupted = false;
    }
    await this.purge();
    this.stale = false;
  }
  async control(request, value = 0, length = 0, index = 0) {
    const setup = {
      requestType: "vendor",
      recipient: "device",
      request,
      value,
      index,
    };
    const result = await this.transfer(
      "Control " + request + " / " + value,
      length
        ? this.d.controlTransferIn(setup, length)
        : this.d.controlTransferOut(setup),
    );
    if (length) {
      if (result.data.byteLength !== length)
        throw Error("Control " + request + " response too short");
      return result.data;
    }
  }
  async exchange(data, count) {
    if (this.stale || this.pending.length)
      throw Error("USB data out of sync · reinitialize");
    const label =
      hex(data.slice(0, 20)) +
      (data.length > 20 ? " … " + data.length + " B" : "");
    this.report(label, "TX");
    const out = await this.transfer(
      "TX " + label,
      this.d.transferOut(2, Uint8Array.from(data)),
    );
    this.tx += out.bytesWritten;
    if (out.bytesWritten !== data.length)
      throw Error("Incomplete TX: " + label);
    let status = "";
    const deadline = performance.now() + 3000;
    while (this.pending.length < count) {
      if (performance.now() > deadline) {
        this.stale = true;
        throw new DOMException("No payload after " + label, "TimeoutError");
      }
      const { data: packet } = await this.transfer(
        "RX after " + label,
        this.d.transferIn(1, 64),
      );
      if (packet.byteLength < 2) throw Error("Missing FTDI status");
      status = hex([packet.getUint8(0), packet.getUint8(1)]);
      this.rx += packet.byteLength - 2;
      for (let i = 2; i < packet.byteLength; i++)
        this.pending.push(packet.getUint8(i));
    }
    if (this.pending.length !== count) {
      this.stale = true;
      const raw =
        hex(this.pending.slice(0, 64)) + (this.pending.length > 64 ? " …" : "");
      this.report(raw + " · FTDI " + status, "RX");
      throw Error(
        label +
        " · " +
        this.pending.length +
        " instead of " +
        count +
        " response bytes · RX " +
        raw +
        " · FTDI " +
        status,
      );
    }
    const result = this.pending.splice(0, count);
    if (count) this.report(hex(result), "RX");
    return result;
  }
  async purge() {
    await this.control(0, 1);
    await this.control(0, 2);
    this.pending.length = 0;
  }
  async status() {
    const s = await this.control(5, 0, 2);
    const latency = (await this.control(10, 0, 1)).getUint8(0);
    const modem = hex([s.getUint8(0), s.getUint8(1)]);
    this.update({ modem, latency: latency + " ms" });
    return { modem, latency };
  }
  async readEEPROM() {
    const bytes = new Uint8Array(128);
    for (let i = 0; i < 64; i++)
      bytes.set(
        new Uint8Array((await this.control(0x90, 0, 2, i)).buffer),
        2 * i,
      );
    const actual = bytes[126] + 256 * bytes[127],
      expected = checksum(bytes);
    return { bytes, actual, expected };
  }
  async flashCRC(start, length) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(length) ||
      start < 0 ||
      length < 1 ||
      start + length > 0x2000
    )
      throw Error(
        "Flash range must be within 0x0000–0x1FFF; length must be nonzero",
      );
    const bytes = await this.exchange(
      [0x44, start >>> 8, start & 255, length >>> 8, length & 255],
      5,
    );
    if (bytes.length !== 5 || (bytes.reduce((a, b) => a + b, 0) & 255) !== 0)
      throw Error("Flash CRC · invalid checksum (" + hex(bytes) + ")");
    return (
      (bytes[0] * 0x1000000 +
        bytes[1] * 0x10000 +
        bytes[2] * 256 +
        bytes[3]) >>>
      0
    );
  }
  async readFlash(start, length, { signal, onProgress = () => { } } = {}) {
    validateFlashRange(start, length);
    const bytes = new Uint8Array(length);
    onProgress(0, length);
    for (let offset = 0; offset < length; offset += 4) {
      signal?.throwIfAborted();
      bytes.set(
        flashBytesFromCRC(await this.flashCRC(start + offset, 4)),
        offset,
      );
      onProgress(offset + 4, length);
    }
    signal?.throwIfAborted();
    const actual = await this.flashCRC(start, length),
      expected = flashCRC(bytes);
    if (actual !== expected)
      throw Error(
        "Flash CRC · full CRC check failed: " +
        hexCRC(actual) +
        " instead of " +
        hexCRC(expected),
      );
    signal?.throwIfAborted();
    return { bytes, crc: actual };
  }
  async expect(command, expected, label) {
    const reply = await this.exchange(command, expected.length);
    if (hex(reply) !== hex(expected))
      throw Error(label + " · " + hex(reply) + " instead of " + hex(expected));
  }
  async word(command, label) {
    const bytes = await this.exchange(command, 3);
    if (bytes.length !== 3 || ((bytes[0] + bytes[1] + bytes[2]) & 255) !== 0)
      throw Error(label + " · invalid checksum (" + hex(bytes) + ")");
    return bytes[0] * 256 + bytes[1];
  }
  async readWindow39() {
    // UART initialization leaves the application in phone mode.
    await this.expect([0x78], [0x3e], "Exit phone mode");
    const frame = await this.exchange([0x39], 194);
    if (frame[0] !== 0x3e || frame[193] !== 0x3e)
      throw Error("0x39 · invalid framing bytes");
    await this.expect([0x32], [0x72], "Restore phone mode");
    return Uint8Array.from(frame.slice(1, -1));
  }
  async identify() {
    await this.recover();
    await this.status();
    for (const args of [
      [0],
      [4, 8],
      [2, 0x1311],
      [3, 0x4138],
      [1, 256],
      [1, 512],
      [1, 514],
      [1, 512],
      [1, 514],
      [1, 257],
    ])
      await this.control(...args);
    await this.purge();
    const id = hex(await this.exchange([63], 2));
    this.update({ id });
    if (id !== "62 CF") throw Error("Unexpected boot response " + id);
    const extension = await this.word([0x55, 0x1c], "Serial number extension");
    const base = await this.word([0x54], "Serial number");
    this.update({
      sn: 65000 * extension + base,
      snBase: base,
      snExtension: extension,
    });
    let firmware;
    for (const [cmd, key] of [
      [86, "bootver"],
      [65, "firmware"],
    ]) {
      const bytes = await this.exchange([cmd], 32);
      const version = String.fromCharCode(...bytes);
      if (!/^[ -~]{32}$/.test(version))
        throw Error("Invalid version response " + hex([cmd]));
      this.update({ [key]: version });
      this.report(version, "BOX");
      if (key === "bootver" && version !== "UFxBoot V2.2 (c) SarasSoft 2003.")
        throw Error("Unknown bootloader · further commands stopped");
      if (key === "firmware") firmware = version;
    }
    const features = await this.word([0x55, 0x1d], "Features");
    const section = await this.word([0x55, 0x1f], "Section 1F");
    const [lock, low, high] = await this.exchange([0x53], 3);
    const format = (value) =>
      "0x" + value.toString(16).toUpperCase().padStart(4, "0");
    this.update({
      features: format(features),
      section1f: format(section),
      lock: hex([lock]),
      fuses: hex([low, high]),
      wordcheck: "4 / 4 valid",
    });
    this.report(
      "Features " +
      format(features) +
      " · 1F " +
      format(section) +
      " · Lock / Low / High " +
      hex([lock, low, high]),
      "BOX",
    );
    return firmware;
  }
  async init() {
    const firmware = await this.identify();
    const mid =
      firmware === "UFS_USB V2.6 (c) SarasSoft 2005."
        ? 0x07
        : firmware === "UFS_USB V2.5 (c) SarasSoft 2003."
          ? 0x3f
          : null;
    if (mid === null) throw Error("Unknown firmware · mode switch skipped");
    const payload = [29, 29, 31, 2, 13];
    const cs = -payload.reduce((a, b) => a + b, 0) & 255;
    if ((await this.exchange([76, ...payload, cs], 1))[0] !== 62)
      throw Error("UFSERR_UFSAUTH1");
    await this.expect([49, 127, 120], [0x72, mid, 0x3e], "Handshake");
    this.report("Handshake confirmed", "BOX");
    await this.exchange([66, 16], 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await this.control(3, 26);
    await this.expect([0x58], [0x5a], "Application startup");
    this.update({ uart: "5A" });
    await this.expect([0x32], [0x72], "Phone mode");
    this.update({ phoneAck: "72" });
    await this.control(1, 256);
    await this.control(9, 5);
    const { latency } = await this.status();
    if (latency !== 5) throw Error("Unexpected latency");
    this.report(
      "UART 115200 · application 5A · phone mode 72 · cable not verified",
      "BOX",
    );
  }
}
function hexCRC(crc) {
  return crc.toString(16).toUpperCase().padStart(8, "0");
}
if (typeof module !== "undefined")
  module.exports = {
    Twister, filter,
    checksum,
    selectKnown,
    flashCRC,
    flashBytesFromCRC,
  };
