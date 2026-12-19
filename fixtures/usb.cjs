const assert = require("node:assert/strict");
const {checksum} = require("../ufs.js");

function fixture() {
  const data = (bytes) => ({
    status: "ok",
    data: new DataView(Uint8Array.from(bytes).buffer),
  });
  const eeprom = new Uint8Array(128);
  eeprom.set([0, 0, 136, 8, 8, 85]);
  new DataView(eeprom.buffer).setUint16(126, checksum(eeprom), true);
  const responses = {
    63: [98, 207],
    85: [0, 0, 0],
    84: [99, 135, 22],
    83: [204, 46, 200],
    86: Buffer.from("UFxBoot V2.2 (c) SarasSoft 2003."),
    65: Buffer.from("UFS_USB V2.6 (c) SarasSoft 2005."),
    76: [62],
    49: [114, 7, 62],
    88: [90],
    50: [114],
    120: [62],
    103: [114],
    119: [64, 114],
    98: [146, 0, 17, 114],
  };
  const iface = {
    interfaceNumber: 0,
    alternate: {
      endpoints: ["in", "out"].map((direction, i) => ({
        direction,
        endpointNumber: i + 1,
        type: "bulk",
        packetSize: 64,
      })),
    },
  };
  const device = {
    vendorId: 0x888,
    productId: 0x5508,
    configuration: { interfaces: [iface] },
    responses,
    closes: 0,
    frames: [],
    open() {
      this.opened = true;
    },
    close() {
      this.opened = false;
      this.closes++;
      iface.claimed = false;
    },
    claimInterface() {
      iface.claimed = true;
    },
    releaseInterface() {
      iface.claimed = false;
    },
    clearHalt() {},
    controlTransferIn(s) {
      if (s.request === 144)
        return data(eeprom.slice(s.index * 2, s.index * 2 + 2));
      return data(s.request === 5 ? [97, 96] : [5]);
    },
    controlTransferOut(s) {
      assert.ok([0, 1, 2, 3, 4, 9].includes(s.request));
      return { status: "ok" };
    },
    transferOut(ep, bytes) {
      this.frame = Array.from(bytes);
      this.frames.push(this.frame);
      this.last = bytes[0];
      return { status: "ok", bytesWritten: bytes.length };
    },
    transferIn() {
      const response = responses[this.last];
      return data([
        1,
        96,
        ...(typeof response === "function" ? response(this.frame) : response),
      ]);
    },
  };
  return device;
}

function phoneFixture() {
  const box = fixture();
  const levels = [64, 0,64,0,64, 64,0,64, 64,0,64];
  const cfg = [1,3,1,1,0,0xec,0x22,0xf0,0,0,0,0,0x10,0,...Array(16).fill(0)];
  cfg.push(~cfg.slice(1).reduce((a,b)=>a+b,0)&255);
  const replies = [[0],[255],[0],cfg.slice(0,3),cfg.slice(3),[0],[0],[1,2,3,4,0,10]];
  box.responses[0x62]=[0x92,0x11,0x20,0x72];
  box.responses[0x74]=[0,0x72];
  box.responses[0x77]=frame=>{
    if (!frame[4] && !frame[5]) return [levels.shift(),0x72];
    return [...replies.shift(),0,0x72];
  };
  return box;
}

module.exports={fixture,phoneFixture};
