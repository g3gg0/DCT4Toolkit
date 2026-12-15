"use strict";

// Local WebUSB test device. Loader payloads are never executed.
class EmulatedTwister {
  constructor() {
    this.emulated = true;
    this.productName = "Twister · ASIC 2 (Emulation)";
    this.serialNumber = "SIM-1120";
    this.opened = false;
    this.latency = 16;
    this.configuration = {
      interfaces: [
        {
          interfaceNumber: 0,
          claimed: false,
          alternate: {
            endpoints: ["in", "out"].map((direction, i) => ({
              direction,
              endpointNumber: i + 1,
              type: "bulk",
              packetSize: 64,
            })),
          },
        },
      ],
    };
    this.ftdi = new Uint8Array(128);
    this.ftdi.set([0, 0, 0x88, 0x08, 0x08, 0x55]);
    new DataView(this.ftdi.buffer).setUint16(126, checksum(this.ftdi), true);
    const decode = (value) =>
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    this.flash = decode(stockImages["V2.6"].flash);
    this.eeprom = decode(stockImages["V2.6"].ee);
    this.eeprom.set([0x04, 0x60], 2);
    for (let i = 0; i < 64; i++) {
      this.flash[0x17c0 + i] = i;
      this.eeprom[0x1c0 + i] = 128 + i;
    }
    this.queue = [];
    this.resetPhone();
  }
  resetPhone() {
    this.stage = 0;
    this.levels = [];
    this.payloads = [];
  }
  open() {
    this.opened = true;
  }
  close() {
    this.opened = false;
    this.releaseInterface();
  }
  claimInterface() {
    this.configuration.interfaces[0].claimed = true;
  }
  releaseInterface() {
    this.configuration.interfaces[0].claimed = false;
    this.queue = [];
  }
  clearHalt() {}
  packet(bytes) {
    return { status: "ok", data: new DataView(Uint8Array.from(bytes).buffer) };
  }
  controlTransferIn({ request, index }) {
    if (request === 5) return this.packet([0x61, 0x60]);
    if (request === 10) return this.packet([this.latency]);
    if (request === 0x90)
      return this.packet(this.ftdi.slice(index * 2, index * 2 + 2));
    throw Error("Emulation · unknown FTDI query");
  }
  controlTransferOut({ request, value }) {
    if (request === 9) this.latency = value;
    if (request === 0) this.queue = [];
    return { status: "ok" };
  }
  transferIn() {
    if (!this.queue.length) throw Error("Emulation · missing response");
    return this.packet([0x61, 0x60, ...this.queue.splice(0, 62)]);
  }
  async transferOut(endpoint, data) {
    if (!this.opened || endpoint !== 2 || this.queue.length)
      throw Error("Emulation · invalid USB state");
    this.queue = this.reply(data);
    // Let progress and cancellation reach the UI during long simulated reads.
    if (data[0] === 0x44 && data[2] === 0) await pause(5);
    return { status: "ok", bytesWritten: data.length };
  }
  reply(data) {
    const checked = (bytes) => [
      ...bytes,
      -bytes.reduce((a, b) => a + b, 0) & 255,
    ];
    const word = (offset) => checked(this.eeprom.slice(offset, offset + 2));
    const ascii = (text) => Array.from(text, (c) => c.charCodeAt(0));
    switch (data[0]) {
      case 0x3f:
        this.resetPhone();
        return [0x62, 0xcf];
      case 0x56:
        return ascii("UFxBoot V2.2 (c) SarasSoft 2003.");
      case 0x41:
        return ascii("UFS_USB V2.6 (c) SarasSoft 2005.");
      case 0x53:
        return [0xcc, 0x2e, 0xc8];
      case 0x54:
        return word(2);
      case 0x55:
        return word(0x110 + 2 * (data[1] & 31));
      case 0x4c:
      case 0x78:
        return [0x3e];
      case 0x31:
        return [0x72, 7, 0x3e];
      case 0x42:
        return [];
      case 0x58:
        return [0x5a];
      case 0x32:
      case 0x67:
        return [0x72];
      case 0x39:
        return [
          0x3e,
          ...this.flash.slice(0x1780, 0x1800),
          ...this.eeprom.slice(448),
          0x3e,
        ];
      case 0x44: {
        const start = data[1] * 256 + data[2],
          length = data[3] * 256 + data[4];
        const crc = flashCRC(this.flash.slice(start, start + length));
        return checked([
          crc >>> 24,
          (crc >>> 16) & 255,
          (crc >>> 8) & 255,
          crc & 255,
        ]);
      }
      case 0x62:
        this.resetPhone();
        return [0x92, 0x11, 0x20, 0x72];
      case 0x74:
        return this.acceptLoader(data);
      case 0x77: {
        const count = data[4] * 256 + data[5];
        if (!count) return [this.levels.shift() ?? 0x40, 0x72];
        const payload = this.payloads.shift();
        if (payload?.length !== count)
          throw Error("Emulation · unexpected loader response length");
        return [...payload, 0, 0x72];
      }
      default:
        throw Error("Emulation · unknown command " + fmt(data[0], 2));
    }
  }
  canSimulateShell(session, file) {
    return (
      this.opened &&
      this.stage === 1 &&
      session?.io.d === this &&
      session.stage === 1 &&
      !session.pendingFile &&
      file?.kind === "shell" &&
      file.type === 0xa1 &&
      file.asics.includes(session.asic)
    );
  }
  simulateShell(session, file) {
    if (!this.canSimulateShell(session, file))
      throw Error("Emulation · invalid shell selection");
    this.stage = 2;
    session.confirmed.push(file);
  }
  acceptLoader(data) {
    if (this.stage >= 2 || data.length !== 5 + data[3] * 256 + data[4])
      throw Error("Emulation · invalid loader stage or length");
    if (this.stage === 0) {
      const config = [
        0x9f,
        3,
        1,
        0,
        0xd1,
        0x22,
        1,
        0,
        0,
        0,
        2,
        0,
        4,
        0,
        ...Array(16).fill(0),
      ];
      config.push(~config.slice(1).reduce((a, b) => a + b, 0) & 255);
      this.levels = [0, 64, 0, 64];
      this.payloads = [[0], [1], [2], config.slice(0, 3), config.slice(3)];
    } else {
      this.levels = [0, 64];
      this.payloads = [[3]];
    }
    this.stage++;
    return [0, 0x72];
  }
}

// Isolated demo data for the menu. No transport or ARM execution.
class ShellDemo {
  constructor(owner) {
    this.owner = owner;
    this.ram = Uint8Array.from({ length: 65536 }, (_, i) => i & 255);
    this.flash = Uint8Array.from(
      { length: 65536 },
      (_, i) => (i * 13 + 7) & 255,
    );
    this.address = 0;
    this.length = 64;
    this.registers = { cbusc: 0x1120, dspmif: 2, ctsi: 0x400, crypto: 0 };
  }
  number(label, initial, max) {
    const value = window.prompt(label, String(initial));
    if (value === null) return null;
    if (!/^(0x[0-9a-f]+|[0-9]+)$/i.test(value.trim()) || Number(value) > max)
      throw Error("Value outside the range 0–" + max);
    return Number(value);
  }
  command(key) {
    const start = this.address;
    const data = this.ram.subarray(start, start + this.length);
    const registers = Object.entries(this.registers);
    const display = ([name, value]) =>
      name.toUpperCase() + "   0x" + fmt(value);
    const width = { byte: 1, half: 2, word: 4 }[key];
    if (width) {
      if (start + width > this.ram.length)
        throw Error("Value extends past the end of demo RAM");
      const value = this.number(
        "Demo-RAM · " + width + " B · Big Endian",
        0,
        256 ** width - 1,
      );
      if (value === null) return "Canceled";
      for (let i = 0; i < width; i++)
        this.ram[start + i] = value >>> ((width - 1 - i) * 8);
      return (
        "Demo-RAM · " +
        fmt(start) +
        "   " +
        hex(this.ram.slice(start, start + width))
      );
    }
    if (Object.hasOwn(this.registers, key))
      return display([key, this.registers[key]]);
    switch (key) {
      case "address": {
        const addr = this.number(
          "Demo RAM · address (decimal or 0x…)",
          "0x" + fmt(start),
          this.ram.length - 1,
        );
        if (addr === null) return "Canceled";
        this.address = addr;
        return "Address 0x" + fmt(addr);
      }
      case "length": {
        const count = this.number(
          "Read length in bytes",
          this.length,
          this.ram.length,
        );
        if (count === null) return "Canceled";
        if (!count) throw Error("At least 1 byte required");
        this.length = count;
        return count + " Bytes";
      }
      case "read":
      case "live": {
        const lines = ["Demo-RAM · " + data.length + " B"];
        for (let i = 0; i < data.length; i += 16)
          lines.push(fmt(start + i) + "   " + hex(data.subarray(i, i + 16)));
        return lines.join("\n");
      }
      case "areas":
        return "Demo-RAM   00000000–0000FFFF · 64 KiB";
      case "crypt":
        return "Demo flash · no Flashcrypt initialization";
      case "memory":
      case "raw":
      case "plain": {
        const bytes = key === "memory" ? data : this.flash;
        const name = "emulation-asic2-" + key + ".bin";
        download(name, bytes);
        return (
          name +
          " · " +
          bytes.length +
          " B" +
          (key === "memory" ? "" : " · unencrypted test data")
        );
      }
      case "msid":
        return "Synthetic device ID · SIM-1120";
      case "init":
        return "Simulated phone ready · UPP 1120";
      case "scan":
        return registers.map(([name]) => name.toUpperCase()).join(" · ");
      case "all":
        return registers.map(display).join("\n");
      case "original":
        return "Demo · use Read UPP ID and A0 to switch to the standard loader";
      case "run":
        return "Demo · function call without ARM execution";
      case "special":
        return "Demo · no special function available";
      default:
        throw Error("Unknown demo command");
    }
  }
}
