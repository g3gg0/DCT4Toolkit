"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { Twister, filter } = require("../ufs.js");
const { Loader, parseFIA } = require("../trix.js");
const profile = require("../assets/payloads.json").payloads["asic2-be"];

// Both catalog generators emit a single const binding with a JSON value.
function catalog(name) {
  const script = fs.readFileSync(path.join(__dirname, "..", name), "utf8");
  return JSON.parse(script.slice(script.indexOf("=") + 1).trim().replace(/;$/, ""));
}
function fia(name, data) {
  return parseFIA(name, Uint8Array.from(Buffer.from(data, "base64")).buffer);
}
const files = [
  ...Object.entries(catalog("catalog.js")).map(([name,data]) => fia(name,data)),
  ...catalog("shell_inventory.js").map(({name,data,ids}) => ({
    ...fia(name,data), kind: "shell", ids,
  })),
];

async function openUSB() {
  const { getDeviceList, WebUSBDevice } = require("usb");
  const matches = getDeviceList().filter(d => {
    const { idVendor, idProduct } = d.deviceDescriptor;
    const node = "/dev/bus/usb/" + [d.busNumber,d.deviceAddress].map(n=>String(n).padStart(3,"0")).join("/");
    return idVendor === filter.vendorId && idProduct === filter.productId &&
      (!process.env.UFS_DEVICE || node === process.env.UFS_DEVICE);
  });
  if (matches.length !== 1) throw Error("Expected one UFS2. Check USB mapping and permissions.");
  const raw = matches[0];
  raw.timeout = 3000;
  // Do not unbind a serial driver in the container. Host must reserve this device.
  return WebUSBDevice.createInstance(raw, false);
}

const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
class Phone {
  constructor(open = openUSB) {
    this.open = open;
    this.loader = null;
  }
  async close() {
    this.loader = null;
    const d = this.device;
    this.device = null;
    if (d?.opened) await d.close();
  }
  state() {
    const l = this.loader;
    if (!l) return null;
    return {
      asic:l.asic, stage:l.stage, second:l.second, third:l.third, liveShell:l.liveShell,
      chips:l.config?.chips ?? [],
      choices:files.filter(f=>l.matches(f)).map(f=>({
        name:f.name, shell:f.kind==="shell", description:f.description,
      })),
    };
  }
  async boot(stopped) {
    await this.close();
    if (stopped()) throw Error("Initialization stopped");
    this.device = await this.open();
    const io = new Twister(this.device, ()=>{}, ()=>{});
    await io.open();
    // Bound libusb bulk transfers as well as control transfers before Twister's deadline.
    for (const iface of this.device.device?.interfaces ?? [])
      for (const ep of iface.endpoints) ep.timeout = 3000;
    if (stopped()) throw Error("Initialization stopped");
    await io.init();
    if (stopped()) throw Error("Initialization stopped");
    const l = new Loader(io, ()=>{});
    await l.boot();
    this.loader = l;
    return this.state();
  }

  // This is the entire remote hardware API. No method lookup from client strings,
  // raw USB transfers, arbitrary loader bodies or client-supplied payload images.
  async execute(action, args, {stopped, emit}) {
    const l = this.loader;
    if (action === "boot") return this.boot(stopped);
    if (!l) throw Error("Read UPP ID first");
    if (action === "load") {
      const file = files.find(f=>f.name===args.name && l.matches(f));
      if (!file) throw Error("No matching loader for this stage");
      await l.load(file);
      return this.state();
    }
    if (!l.liveShell) throw Error("Start a shell loader first");
    const sample = (...values) => {
      if (!stopped()) emit("sample", values);
      return !stopped();
    };
    const progress = message => emit("progress", [message]);
    switch (action) {
      case "executeThumb":
        if (!Array.isArray(args.code) || !args.code.every(byte => uint(byte) && byte <= 255))
          throw Error("Invalid Thumb machine code");
        return l.executeThumb(Uint8Array.from(args.code),args.registers,stopped);
      case "memory":
        return Array.from(await l.readShell(args.address,args.length,args.halfwords === true));
      case "uem":
        return l.unlockCbusFromFlash();
      case "cbus":
        return l.readCbus(args.device,args.register,args.count,{initializeClock:args.initializeClock === true,adcChannel:args.adcChannel ?? null});
      case "identifyCP":
        return l.identifyCoprocessor(sample);
      case "scanCP":
        return l.scanCoprocessors(sample);
      case "calibrate":
        return l.calibrateTimer(profile.entryPoint,Buffer.from(profile.data,"base64"),progress,
          {profile,runs:args.runs,onSample:sample});
      case "marker":
        if (!uint(args.runs) || args.runs < 1 || args.runs > 500) throw Error("Invalid marker count");
        return l.markerTest(profile,args.runs,sample);
      case "trace":
        return l.traceFrom(profile,args.start,args.runs,{
          stopped,onSample:sample,onAttempt:f=>emit("attempt",[f]),
        });
      case "branches":
        return l.profileRamBranches(profile,stopped,sample,args.only ?? null);
      case "instructions":
        return l.profileInstructions(profile,stopped,sample,args.only ?? null);
      case "opcode":
        if (typeof args.hex !== "string") throw Error("Expected a logged opcode");
        return l.profileLoggedOpcode(profile,args.hex,stopped,sample,new Set(args.completed ?? []));
      case "profile": {
        const {pc,r,successor} = args;
        if (!uint(pc) || !Array.isArray(r) || r.length!==17 || !r.every(uint))
          throw Error("Expected a register frame");
        return l.profileTracePC(profile,{pc,r,successor},{
          stopped, progress, sample, completed:new Set(args.completed ?? []),
        });
      }
      default: throw Error("Unknown phone action");
    }
  }
}
module.exports = {Phone};
