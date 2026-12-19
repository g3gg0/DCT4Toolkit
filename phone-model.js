"use strict";
const phoneModel = (() => {
  const fmt = (n, width = 8) => n.toString(16).toUpperCase().padStart(width, "0");
  const assetBundle = typeof module === "undefined" ? tracePayloads : require("./assets/payloads.json");
  const assembly = assetBundle.assembly;

  // Each caller owns its patch data. Never modify a shared manifest image.
  function asmImage(asset) {
    const bytes = Uint8Array.from(atob(asset.data), c => c.charCodeAt(0));
    if (!bytes.length || bytes.length !== asset.length) throw Error("Invalid assembly asset length");
    return bytes;
  }

  // The Execute preview and the USB write must use the same big-endian RAM image.
  function thumbImage(code, registers)
  {
    if (!(code instanceof Uint8Array) || code.length < 2 || code.length > 1024 || code.length % 2)
      throw Error("Expected 2–1024 bytes of Thumb machine code");
    const word = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
    if (!Array.isArray(registers) || registers.length !== 8 || !registers.every(word))
      throw Error("Expected eight unsigned 32-bit register values");

    const asset = assembly.thumb_execute;
    const { offsets } = asset;
    const image = new Uint8Array(asset.length + code.length);
    image.set(asmImage(asset));
    image.set(code, asset.length);
    const input = new DataView(image.buffer);
    registers.forEach((value, i) => input.setUint32(offsets.inputs + 4 * i, value));
    return image;
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function validateTraceStart(start, repeats) {
    if (!Number.isInteger(start) || start < 0 || start > 0xfffffffe || (start & 1) ||
        !Number.isInteger(repeats) || repeats < 1 || repeats > 100)
      throw Error("Use an even Thumb start address and 1–100 repeats.");
    for (const [lo,hi] of [[0,0x1000],[0x2000,0x202c],[0x3000,0x3100],
      [0x3800,0x3a9c],[0x4000,0x5000],[0x4b5a0,0x4b6f4]])
      if (start >= lo && start < hi) throw Error("Start address overlaps trace RAM or stacks.");
  }

  class PhoneModel {
    static ramProbes() {
      return Object.entries(assembly.ram_probes).map(([name, asset]) => {
        const code = new DataView(asmImage(asset).buffer);
        // The final Thumb self-loop is part of the image, not the tested opcode.
        return [name, ...Array.from({length:code.byteLength/2-1}, (_,i)=>code.getUint16(i*2))];
      });
    }
    static probeForHex(hex) {
      for (const [name,...ops] of this.ramProbes()) {
        const instruction = name==="BX PC" ? ops.slice(0,1) :
          name==="PUSH" || name==="POP" ? ops.slice(1) : ops;
        if (instruction.map(x=>x.toString(16).padStart(4,"0")).join(" ")===hex.toLowerCase())
          return name;
      }
      return null;
    }
    static get ramBranchProbes() {
      return this.branchImages().map(({op})=>op);
    }
    static branchImages() {
      return Object.values(assembly.branch_probes).map(asset => {
        const code = asmImage(asset);
        return {code, op:new DataView(code.buffer).getUint16(asset.offsets.branch), asset};
      });
    }
    static guidedProbe = Object.freeze({start:0x3500,end:0x3600,markerBase:0xa5c10000});
  }
  return { fmt, assetBundle, assembly, asmImage, thumbImage, pause, validateTraceStart, PhoneModel };
})();
if (typeof module !== "undefined") module.exports = phoneModel;
