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
function validateTraceStart(start, repeats) {
  if (!Number.isInteger(start) || start < 0 || start > 0xfffffffe || (start & 1) ||
      !Number.isInteger(repeats) || repeats < 1 || repeats > 100)
    throw Error("Use an even Thumb start address and 1–100 repeats.");
  for (const [lo,hi] of [[0,0x1000],[0x2000,0x202c],[0x3000,0x3100],
    [0x3800,0x3a9c],[0x4000,0x5000],[0x4b5a0,0x4b6f4]])
    if (start >= lo && start < hi) throw Error("Start address overlaps trace RAM or stacks.");
}

// Skip stable plateaus, but retain the adjacent samples when a change is
// found. Bound each hop: a replay can revisit the same state after a branch.
async function findTraceChange(current, lastDelay, probe, sameState, maxStride = 16) {
  let before = current;
  for (let stride = 1; before.delay > lastDelay; stride = Math.min(stride * 2, maxStride)) {
    let after = await probe(Math.max(lastDelay, before.delay - stride));
    if (!after) return null;
    if (sameState(current, after)) {
      before = after;
      continue;
    }
    while (before.delay - after.delay > 1) {
      const middle = await probe(Math.floor((before.delay + after.delay) / 2));
      if (!middle) return null;
      if (sameState(current, middle)) before = middle;
      else after = middle;
    }
    return { before, after };
  }
  return null;
}

// Static Thumb-1 edges within the selected code. Never infer a unique
// predecessor at a join. Indirect transfers have no static destination.
function traceEdges(start, bytes) {
  const edges = new Map(), rows = [];
  const word = i => bytes[i] * 256 + bytes[i+1];
  function edge(pc, row) {
    pc >>>= 0;
    if (!edges.has(pc)) edges.set(pc,new Set());
    edges.get(pc).add(row);
  }
  for (let i=0; i<bytes.length; i+=2) {
    const address = start+i, op = word(i);
    const row = { address, op, hits: [] };
    rows.push(row);
    if ((op & 0xf800) === 0xf000 && i+3 < bytes.length && (word(i+2)&0xf800)===0xf800) {
      row.low = word(i+2);
      edge(address+4+((op<<21)>>9)+((row.low&2047)<<1),row);
      i+=2;
    } else if ((op&0xf800)===0xe000) {
      edge(address+4+((op<<21)>>20),row);
    } else if ((op&0xff00)===0x4700 || (op&0xff00)===0xbd00 ||
               (op&0xff87)===0x4687 || (op&0xff87)===0x4487 || op>=0xf000 ||
               (op>=0xde00 && op<0xe000)) {
      row.indirect = true;
    } else {
      edge(address+2,row);
      if ((op&0xf000)===0xd000) edge(address+4+((op<<24)>>23),row);
    }
  }
  return { rows, edges };
}

class Loader {
  async unlockCbusFromFlash() {
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia")
      throw Error("CBUS FAID upload requires the live UPP 1120 shell");
    const source = 0x0100002c, entry = 0x30000;
    // The target copies flash → RAM itself. Neither the flash FAID nor its
    // temporary RAM copy is fetched into JavaScript.
    // Linked ARMv4T words from assets/cbus_unlock.s. The ROM uploader is
    // specific to this UPP profile; never substitute another handset's FAID.
    const words = [
      0x477846c0,0xe92d41f0,0xe10f6000,0xe38600c0,
      0xe121f000,0xe59f404c,0xe59f504c,0xe3a02000,
      0xe7d40002,0xe7c50002,0xe2822001,0xe352000e,
      0x1afffffa,0xe1a00005,0xe5d5100d,0xe3a0200b,
      0xe3a03000,0xe59f4028,0xe1a0e00f,0xe12fff14,
      0xe59f5018,0xe5850000,0xe121f006,0xe8bd41f0,
      0xe3a00001,0xe12fff1e,source,0x30080,0x30090,0x0084001f,
    ];
    const image = new Uint8Array(0x94);
    const view = new DataView(image.buffer);
    words.forEach((value,i)=>view.setUint32(i*4,value));
    const write = async (address,bytes) => {
      const [ack] = await this.#shellRequest(0x32,address,[0,bytes.length,...bytes],1);
      if (ack !== 0x55) throw Error("FAID uploader RAM write rejected");
      const actual = await this.readShell(address,bytes.length);
      if (actual.length !== bytes.length || !actual.every((byte,i)=>byte===bytes[i]))
        throw Error("FAID uploader RAM verification failed");
    };
    return this.#withTraceScratch(entry,image.length,write,async()=>{
      await write(entry,image);
      this.report("Uploading handset FAID from flash through ROM CBUS routine");
      const [ack] = await this.#shellRequest(0x31,entry|1,[],1);
      if (ack !== 0x55)
        throw new DOMException("FAID uploader did not return; restart phone","TimeoutError");
      const bytes = await this.readShell(0x30090,4);
      return {source,bytes:14,romReturn:new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0)};
    });
  }
  async readCbus(device, register, countCode, {initializeClock=false,adcChannel=null} = {}) {
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia")
      throw Error("CBUS read requires the live UPP 1120 shell");
    const fields = [[device,7],[register,31],[countCode,31]];
    if (!fields.every(([value,max])=>Number.isInteger(value) && value>=0 && value<=max))
      throw Error("Invalid CBUS device, register or count code");
    if (adcChannel!==null && (!Number.isInteger(adcChannel) || adcChannel<0 || adcChannel>13 ||
        device!==1 || register!==0x1a || countCode!==15))
      throw Error("Invalid UEM ADC request");
    const entry = 0x30000, paramOffset = 0x180;
    const image = new Uint8Array(paramOffset+36);
    const view = new DataView(image.buffer);
    // Linked big-endian ARMv4T payload from assets/cbus_read.s.
    const words = [
      0x477846c0, 0xe92d00f0, 0xe59f4120, 0xe59f5120,
      0xe10f6000, 0xe38600c0, 0xe121f000, 0xe5950014,
      0xe3500000, 0x0a000008, 0xe59f3108, 0xe3a0002c,
      0xe1c300b2, 0xe3a00040, 0xe1c300b0, 0xe3a00008,
      0xe1c300b2, 0xe3a00024, 0xe1c300b0, 0xe3a01901,
      0xe3a07001, 0xe1d420b2, 0xe3120b01, 0x1a000002,
      0xe2511001, 0x1afffffa, 0xea00002a, 0xe5950020,
      0xe3500000, 0x0a00000f, 0xe3a010ef, 0xe1c410b0,
      0xe59f10b4, 0xe1c410b2, 0xe1c400b6, 0xe3a01801,
      0xe2511001, 0x1afffffd, 0xe3a01901, 0xe3a07003,
      0xe1d420b2, 0xe3120b01, 0x1a000002, 0xe2511001,
      0x1afffffa, 0xea000017, 0xe5950000, 0xe1c400b0,
      0xe5950004, 0xe1c400b2, 0xe1d400b2, 0xe585001c,
      0xe1d400b0, 0xe5850018, 0xe3a01c02, 0xe2511001,
      0x1afffffd, 0xe3a01901, 0xe3a07002, 0xe1d420b2,
      0xe3120b01, 0x1a000002, 0xe2511001, 0x1afffffa,
      0xea000004, 0xe1d400b4, 0xe1d410b6, 0xe1810800,
      0xe585000c, 0xe3a07000, 0xe5857008, 0xe5852010,
      0xe121f006, 0xe8bd00f0, 0xe3a00001, 0xe12fff1e,
      0x06010420, 0x00030180, 0x06010034, 0x00000239,
    ];
    words.forEach((value,i)=>view.setUint32(i*4,value));
    view.setUint32(paramOffset,countCode);
    view.setUint32(paramOffset+4,0x100 | (device<<5) | register);
    view.setUint32(paramOffset+8,0xffffffff);
    view.setUint32(paramOffset+20,initializeClock?1:0);
    view.setUint32(paramOffset+32,adcChannel===null?0:((adcChannel<<12)|0x800));
    const write = async (address,bytes) => {
      for (let offset=0;offset<bytes.length;offset+=256) {
        const chunk=bytes.subarray(offset,offset+256);
        const [ack]=await this.#shellRequest(0x32,address+offset,[chunk.length>>8,chunk.length&255,...chunk],1);
        if (ack!==0x55) throw Error("CBUS scratch write rejected");
      }
      const actual=await this.#readTraceBytes(address,bytes.length);
      if (actual.length!==bytes.length || !actual.every((value,i)=>value===bytes[i]))
        throw Error("CBUS scratch verification failed");
    };
    return this.#withTraceScratch(entry,image.length,write,async()=>{
      await write(entry,image);
      const [ack]=await this.#shellRequest(0x31,entry|1,[],1);
      if (ack!==0x55) throw new DOMException("CBUS payload did not return","TimeoutError");
      const bytes=await this.readShell(entry+paramOffset+8,24);
      const output=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const status=output.getUint32(0), command=output.getUint32(8);
      if (status>3) throw Error("CBUS payload returned an invalid status");
      return {status,command,value:status===0?output.getUint32(4):null,
        configAfterIssue:status===1||status===3?null:output.getUint32(16),
        commandAfterIssue:status===1||status===3?null:output.getUint32(20)};
    });
  }
  async identifyCoprocessor(onResult) {
    return this.#runCoprocessorProbes([
      {label:"CP15 Main ID",instruction:0xee100f10},
      {label:"CP15 Cache Type",instruction:0xee100f30},
    ],onResult);
  }
  async scanCoprocessors(onResult) {
    const probes = Array.from({length:16},(_,cp)=>({
      label:"CP"+cp,
      instruction:0xee100010 | (cp<<8),
      presenceOnly:true,
    }));
    return this.#runCoprocessorProbes(probes,onResult);
  }
  async #runCoprocessorProbes(probes,onResult) {
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia")
      throw Error("Coprocessor probe requires the live UPP 1120 shell");
    const entry = 0x30000, resultAddress = 0x30080;
    // Big-endian ARM words from assets/cp_ident.s.
    const words = [
      0x477846c0, // Thumb BX PC; NOP; then ARM.
      0xe10f3000, 0xe203001f, 0xe3500010, 0x0a000013, 0xe350001b, 0x0a000011,
      0xe38300c0, 0xe121f000, 0xe59fc050, 0xe3a00024, 0xe5901000, 0xe28f2024,
      0xe5802000, 0xe3a02001, 0xe3a00000, 0xe7f000f0, 0xe88c0005, 0xe3a00024,
      0xe5801000, 0xe121f003, 0xe3a00001, 0xe12fff1e, 0xe3a02002, 0xe1b0f00e,
      0xe59fc010, 0xe3a00000, 0xe3a02003, 0xe88c0005, 0xe3a00001, 0xe12fff1e, resultAddress
    ];
    const image = new Uint8Array(0x88);
    const view = new DataView(image.buffer);
    words.forEach((word,index) => view.setUint32(index*4,word));
    const vector = await this.readShell(0x24,4);
    const write = async (address,bytes) => {
      const [ack] = await this.#shellRequest(0x32,address,[0,bytes.length,...bytes],1);
      if (ack !== 0x55) throw Error("CP15 scratch write rejected");
      const readback = await this.readShell(address,bytes.length);
      if (readback.length !== bytes.length || !readback.every((byte,i)=>byte===bytes[i]))
        throw Error("CP15 scratch verification failed");
    };
    await this.#withTraceScratch(entry,image.length,write,async () => {
      for (const {label,instruction,presenceOnly} of [
        {label:"Exception self-test",instruction:0xe7f000f0},
        ...probes,
      ]) {
        view.setUint32(0x40,instruction);
        // For presence tests only store the completion/exception status.
        view.setUint32(0x44,presenceOnly?0xe58c2004:0xe88c0005);
        await write(entry,image);
        const [ack] = await this.#shellRequest(0x31,entry|1,[],1);
        if (ack !== 0x55) throw new DOMException("CP15 probe did not return; restart phone","TimeoutError");
        const returnedVector = await this.readShell(0x24,4);
        if (returnedVector.length !== 4 || !returnedVector.every((byte,i)=>byte===vector[i]))
          throw new DOMException("UNDEF vector did not restore; restart phone","TimeoutError");
        const bytes = await this.readShell(resultAddress,8);
        const result = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        const value = result.getUint32(0), status = result.getUint32(4);
        if (status===3) throw Error("Shell is not in a supported privileged ARM mode");
        if ((status!==1 && status!==2) || (instruction===0xe7f000f0 && status!==2))
          throw Error("CP15 exception self-test failed");
        onResult({label,value:presenceOnly?null:value,trapped:status===2});
      }
    });
  }
  async #readTraceBytes(address, length) {
    const bytes = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += 256)
      bytes.set(await this.readShell(address + offset, Math.min(256, length - offset)), offset);
    return bytes;
  }
  async #withTraceScratch(address, length, write, fn) {
    const saved = await this.#readTraceBytes(address, length);
    let failure;
    try {
      return await fn();
    } catch (e) {
      failure = e;
      throw e;
    } finally {
      if (failure?.name !== "TimeoutError") {
        try {
          await write(address, saved);
        } catch (e) {
          if (!failure) throw e;
          this.report("Scratch RAM restore failed · " + e.message, "ERROR");
          if (e.name === "TimeoutError")
            throw new DOMException(failure.message + " · Scratch RAM restore: " + e.message,
              "TimeoutError");
        }
      }
    }
  }
  async #prepareTrace(profile, start, short) {
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia")
      throw Error("Wrong shell");
    const image = Uint8Array.from(atob(profile.data), (c) => c.charCodeAt(0));
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", image)),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
    if (
      hash !==
      "6652e9920b0b6f3d6bc7d67c15ebcc98abf19419815449c10410354abddfa7e1"
    )
      throw Error("Unsupported marker build");
    const v = new DataView(image.buffer);
    const units = short ? 16 : 256;
    v.setUint32(profile.symbols.romcall_addr - 0x4000, start + 1);
    const write = async (a, b) => {
      for (let i = 0; i < b.length; i += 256) {
        const part = b.slice(i, i + 256);
        if (
          (
            await this.#shellRequest(
              0x32,
              a + i,
              [part.length >> 8, part.length & 255, ...part],
              1,
            )
          )[0] !== 85
        )
          throw Error("write");
      }
      const check = await this.#readTraceBytes(a, b.length);
      if (
        !b.every((x, i) => (a === 0x2000 && i >= 8 && i < 16) || check[i] === x)
      )
        throw Error("Trace RAM verification failed at 0x" + fmt(a));
    };

    await write(0x4000, image);
    await write(0x4b5a8, new Uint8Array(4));
    const call = async (cmd, loops = 0, nops = 0, count = units) => {
      const b = new Uint8Array(20);
      b[3] = cmd;
      new DataView(b.buffer).setUint32(12, count);
      new DataView(b.buffer).setUint32(16, (nops << 16) | loops);
      await write(0x2000, b);
      if ((await this.#shellRequest(0x31, profile.entryPoint, [], 1))[0] !== 85)
        throw Error("execute");
      const response = await words(0x2000, 5);
      if ((cmd === 2 || cmd === 3) && (response[0] !== cmd || response[2] !== count ||
          !(response[3] & 0x800) || response[4] !== count))
        throw Error("Incomplete transfer: " + response);
      return response;
    };
    const words = async (a, n) => {
      const b = await this.#readTraceBytes(a, n * 4);
      return Array.from({ length: n }, (_, i) =>
        new DataView(b.buffer, b.byteOffset).getUint32(i * 4),
      );
    };

    if ((await call(1))[1] !== 1) throw Error("Trace initialization failed");
    const ref = await call(2);
    if (ref[1] < 20 || ref[1] >= 65536) throw Error("Invalid loop reference: " + ref);
    return { ref, call, words, write };
  }
  async #withTraceMarker(profile, trace, measure) {
    const entry = 0x3400;
    const marker = new Uint8Array(386);
    for (let i = 0; i < 192; i++) {
      marker[2 * i] = 0x20 + (i % 7);
      marker[2 * i + 1] = i + 1;
    }
    marker.set([0xe7, 0xfe], 384);
    const target = new Uint8Array(4);
    new DataView(target.buffer).setUint32(0, entry | 1);
    const { call, words, write } = trace;
    const capture = async (delay, count) => {
      const coarse = delay >> 2, nops = delay & 3;
      const c = await call(3, coarse, nops, count);
      if (c[0] !== 3 || c[1] !== 2) throw Error("Marker capture failed: " + c);
      const r = await words(0x4b6b0, 17);
      const k = (r[15] - 4 - entry) / 2;
      const ok = Number.isInteger(k) && k >= 0 && k <= 192 &&
        !!(r[16] & 32) && r[7] === (entry | 1) &&
        r.slice(0, 7).every((x, j) => x === (k <= j ? 0 : k - ((k - 1 - j) % 7)));
      if(ok && r.slice(8,13).some(value=>value!==0))
        throw Error("Unexpected R8–R12 marker state: "+r.slice(8,13).map(value=>fmt(value)).join(" "));
      return { coarse, nops, c, r, k, ok };
    };
    const pointer = profile.symbols.romcall_addr;
    return this.#withTraceScratch(entry, marker.length, write, async () => {
      await write(entry, marker);
      return this.#withTraceScratch(pointer, target.length, write, async () => {
        await write(pointer, target);
        return measure(capture);
      });
    });
  }
  async #calibrateTraceTiming(trace, capture) {
    // Measure four phases and the next loop boundary. The register markers
    // prove the executed count independently of the interrupted PC.
    const anchor = (trace.ref[1] - 5) * 4;
    const samples = [];
    for (let phase = 0; phase <= 4; phase++) {
      const sample = await capture(anchor + phase, trace.ref[4]);
      if (!sample.ok || sample.k === 0 || sample.k >= 192 ||
          (phase && sample.k !== samples[0].instructions - phase))
        throw Error("Fine calibration did not resolve consecutive instruction boundaries");
      samples.push({ coarse: sample.coarse, nops: sample.nops, instructions: sample.k });
    }
    return { zeroDelay: anchor + samples[0].instructions, samples };
  }
  async #scanNopGap(before, after, phases, capture, stopped) {
    // Both calibrated pairs straddle the same gap. Their residues differ
    // by two, covering all four NOPs without moving a sample in time.
    const target = before.pc + 2;
    for (const phase of phases) {
      for (const delay of [before.delay, after.delay]) {
        if (stopped()) return [];
        if (delay + phase.shift < 4) continue;
        const sample = await capture(delay, phase);
        if (!sample || sample.c[1] !== 2 || !(sample.r[16] & 32) || sample.pc !== target) continue;
        const confirm = await capture(delay, phase);
        if (confirm && confirm.c[1] === 2 && sample.r.every((v,i) => v === confirm.r[i]))
          return [sample, confirm];
      }
    }
    return [];
  }
  static ramProbes() {
    // All snippets run from private RAM; the terminal branch preserves flags
    // and registers until FIQ. No arbitrary bytes or entry points from the UI.
    return [
      ["NOP",0x46c0], ["ADD",0x1840], ["SUB",0x1a40], ["MUL",0x4348],
      ["AND",0x4008], ["ORR",0x4308], ["EOR",0x4048], ["CMP",0x4288],
      ["LDR immediate",0x6850], ["LDR indexed",0x58d0],
      ["STR immediate",0x6050], ["STR indexed",0x50d0],
      ["PUSH",0x46a5,0xb403], ["POP",0x46a5,0xbc03],
      ["BL",0xf000,0xf800],
      ["BX PC",0x4778,0x46c0,0xeaff,0xfffe]
    ];
  }
  static probeForHex(hex) {
    for (const [name,...ops] of Loader.ramProbes()) {
      const instruction = name==="BX PC" ? ops.slice(0,1) :
        name==="PUSH" || name==="POP" ? ops.slice(1) : ops;
      if (instruction.map(x=>x.toString(16).padStart(4,"0")).join(" ")===hex.toLowerCase())
        return name;
    }
    return null;
  }
  static ramBranchProbes = [0xd000, 0xdc00, 0xe000];
  async profileRamBranches(profile, stopped, sample, only = null) {
    const probes = Loader.ramBranchProbes.filter(op => only === null || op === only);
    if (!probes.length) throw Error("Unsupported RAM branch probe");
    const {call,words,write,ref}=await this.#prepareTrace(profile,0x3400,true);
    const loops = ref[1];
    await this.#withTraceScratch(0x3400,18,write,async()=>{
      for(const op of probes){
        // BX PC; padding; ARM MSR CPSR_f,R5; BX R6; Thumb branch;
        // two separate self-loops at fall-through and taken target.
        await write(0x3400,Uint8Array.of(0x47,0x78,0x46,0xc0,0xe1,0x28,0xf0,0x05,
          0xe1,0x2f,0xff,0x16,op>>>8,op&255,0xe7,0xfe,0xe7,0xfe));
        for(let flags=0;flags<16;flags++){
          if(stopped())return;
          await write(profile.symbols.romcall_r5,Uint8Array.of(flags<<4,0,0,0,0,0,0x34,0x0d));
          const c=await call(3,loops-19,1);
          if(c[0]!==3||c[1]!==2)throw Error("Invalid FIQ response: "+c);
          const r=await words(0x4b6b0,17),pc=(r[15]-4)>>>0;
          sample({op,flags,r,pc,valid:(r[16]>>>28)===flags && !!(r[16]&32) && [0x340e,0x3410].includes(pc)});
        }
      }
    });
  }
  async profileInstructions(profile, stopped, sample, only=null) {
    const probes=Loader.ramProbes().filter(([name])=>only===null || name==="NOP" || name===only);
    if(only!==null && !probes.some(([name])=>name===only))throw Error("Unsupported RAM probe");
    const vectors = [[5,3,4],[0x80000000,1,8],[7,7,12],[0x12345678,0xf00000ff,0]];
    const {call,words,write,ref} = await this.#prepareTrace(profile,0x3400,true);
    const loops = ref[1];
    const pack = data => {
      const bytes=new Uint8Array(data.length*4);
      data.forEach((v,i)=>new DataView(bytes.buffer).setUint32(i*4,v));
      return bytes;
    };
    const run=async()=>{
    for(const [index,[a,b,offset]] of vectors.entries()){
      const inputs=[a,b,0x3500,offset,0x3520,0x1555,0x2666];
      const memory=Array.from({length:10},(_,i)=>(0xa5010000+index*256+i)>>>0);
      if(stopped())return;
      await write(profile.symbols.romcall_r0,pack(inputs));
      for(const [name,...ops] of probes){
        if(stopped())return;
        const arm=name==="BX PC";
        const expected=arm?0x3404:0x3400+2*ops.length;
        const code=Uint8Array.from([...ops,0xe7fe].flatMap(x=>[x>>>8,x&255]));
        await write(0x3400,code);
        await write(0x3500,pack(memory));
        if(stopped())return;
        const c=await call(3,loops-15,1);
        if(c[0]!==3||c[1]!==2)throw Error("Invalid FIQ response: "+c);
        const r=await words(0x4b6b0,17), after=await words(0x3500,10);
        const pc=(r[15]-4)>>>0;
        sample({name,index,ops,ref,inputs,memory,after,r,c,pc,
          valid:pc===expected && !!(r[16]&32)!==arm});
      }
    }
    };
    if(only===null)await run();
    else await this.#withTraceScratch(0x3400,0x128,write,run);
  }
  static profileInputs(op, changed, data = 0x3500) {
    const inputs = [0, 0x10, 0x20, 0x40, 0x80, 0x100, 0x120, 0x140];
    if (op >= 0x5000 && op < 0x9000) {
      const base = (op >> 3) & 7;
      const index = op < 0x6000 ? (op >> 6) & 7 : -1;
      // When both operands name one register, the CPU adds it twice.
      inputs[base] += base === index ? data / 2 : data;
    } else if (op >= 0x4400 && op !== 0x46c0) {
      throw Error("Use a low-register ALU or register/immediate load/store instruction");
    }
    if (changed >= 0) inputs[changed] += 4;
    return inputs;
  }
  async profileLoggedOpcode(profile, hex, stopped, sample, completed = new Set(), differential = false) {
    if (!/^[\da-f]{4}(?: [\da-f]{4})?$/i.test(hex))
      throw Error("Expected one Thumb halfword or a paired BL");
    const ops = hex.split(" ").map(word => parseInt(word, 16));
    if (ops.length === 2 && ((ops[0]&0xf800)!==0xf000 || (ops[1]&0xf800)!==0xf800))
      throw Error("Expected a paired Thumb BL");
    if (differential) {
      if (ops.length !== 1) throw Error("Expected one 16-bit Thumb instruction");
      Loader.profileInputs(ops[0], -1);
    }
    const entry=0x3400, data=0x3500, size=differential?0x300:0x280, fallthrough=0x3402+ops.length*2;
    const trace=await this.#prepareTrace(profile,entry,true);
    const {call,words,write,ref}=trace;
    let delay = (ref[1]-15)*4 + 1;
    if (differential) {
      const timing = await this.#withTraceMarker(profile, trace,
        capture => this.#calibrateTraceTiming(trace, capture));
      // Let the literal load and the instruction retire in the RAM loop.
      delay = timing.zeroDelay - 48;
    }
    const pack=values=>{
      const bytes=new Uint8Array(values.length*4), view=new DataView(bytes.buffer);
      values.forEach((value,i)=>view.setUint32(i*4,value));
      return bytes;
    };
    const capture=async (snippet,inputs,memory)=>{
      const code=new DataView(new ArrayBuffer(16));
      code.setUint16(0,0x4f02); // Load the R7 test input from the literal at 0x340c.
      snippet.forEach((op,i)=>code.setUint16(2+i*2,op));
      code.setUint16(fallthrough-entry,0xe7fe);
      code.setUint32(12,inputs[7]);
      await write(entry,new Uint8Array(code.buffer));
      await write(data,pack(memory));
      const c=await call(3,delay >> 2,delay & 3);
      if(c[0]!==3 || ![2,3].includes(c[1]))throw Error("Invalid FIQ response: "+c);
      if(c[1]===3)return {returned:true,r:null,pc:null,atFallthrough:false,after:await words(data,size/4)};
      const r=await words(0x4b6b0,17), pc=(r[15]-4)>>>0;
      return {returned:false,r,pc,atFallthrough:pc===fallthrough && !!(r[16]&32),
        after:await words(data,size/4)};
    };
    await this.#withTraceScratch(entry,data+size-entry,write,async()=>{
      for(let changed=-1;changed<8;changed++){
        if(stopped())return;
        if(completed.has(changed))continue;
        const inputs=differential ? Loader.profileInputs(ops[0],changed,data) :
          Array.from({length:8},(_,i)=>data+i*0x40+(i===changed?4:0));
        const memory=Array.from({length:size/4},(_,i)=>differential ?
          (0xa5017dc3 + Math.imul(i,0x79358b17))>>>0 : 0xa5010000+i);
        await write(profile.symbols.romcall_r0,pack(inputs.slice(0,7)));
        if (!differential) this.report("Opcode " + hex + " · " + (changed < 0 ? "baseline" : "R" + changed) + " · NOP control");
        const control=await capture(ops.map(()=>0x46c0),inputs,memory);
        if(stopped())return;
        if (!differential) this.report("Opcode " + hex + " · " + (changed < 0 ? "baseline" : "R" + changed) + " · executing opcode");
        const measured=await capture(ops,inputs,memory);
        sample({changed,inputs,memory,data,fallthrough,control,measured,delay});
        completed.add(changed);
      }
    });
  }
  async #profileBatches(trace, cases, before, baseline, entryDelay, delay, {stopped, progress, sample, completed}) {
    const batchSize=8, address=0x5000, header=24, inputBytes=17*4, resultBytes=18*4;
    const results=address+header+batchSize*inputBytes;
    const packDelay=value=>((value&3)<<16)|(value>>2);
    if(!completed.has("Trace")){
      sample({label:"Trace",before,after:baseline,entryDelay,delay,valid:true});
      completed.add("Trace");
    }
    const pending=cases.filter(({label})=>!completed.has(label));
    if(!pending.length || stopped())return;
    await this.#withTraceScratch(address,header+batchSize*(inputBytes+resultBytes),trace.write,async()=>{
      for(let offset=0;offset<pending.length && !stopped();offset+=batchSize){
        const batch=pending.slice(offset,offset+batchSize);
        const request=new DataView(new ArrayBuffer(header+batch.length*inputBytes));
        [batch.length,packDelay(entryDelay),packDelay(delay),trace.ref[4],baseline[15],0]
          .forEach((value,i)=>request.setUint32(i*4,value));
        batch.forEach(({input},index)=>input.forEach((value,i)=>request.setUint32(header+index*inputBytes+i*4,value)));
        progress("On-device batch · "+completed.size+"/"+(cases.length+1)+" vectors returned");
        await trace.write(address,new Uint8Array(request.buffer));
        if(stopped())return;
        const response=await trace.call(4);
        if(response[0]!==4 || response[1]!==4)throw Error("Invalid profile batch response");
        const [count]=await trace.words(address+20,1);
        if(count>batch.length)throw Error("Invalid profile batch length: "+count);
        const words=await trace.words(results,(count+(count<batch.length?1:0))*18);
        for(let i=0;i<count;i++){
          const status=words[i*18], after=words.slice(i*18+1,(i+1)*18);
          if(status!==0 && status!==1)throw Error("Invalid profile vector status: "+status);
          after[15]=(after[15]-4)>>>0;
          const {label,input}=batch[i];
          sample({label,before:input,after,entryDelay,delay,valid:status===1});
          completed.add(label);
        }
        if(count<batch.length){
          const label=batch[count].label;
          throw Error(words[count*18]===3?"Entry drift: "+label:"No FIQ snapshot in batch: "+label);
        }
      }
    });
  }
  #profileEntryOffsets = new Map();

  static guidedProbe = Object.freeze({start:0x3500,end:0x3600,markerBase:0xa5c10000});

  static validateGuidedProbe(plan) {
    const {start,end}=Loader.guidedProbe;
    const scratch=value=>Number.isInteger(value) && value>=start && value<end;
    if(!Array.isArray(plan?.registers) || plan.registers.length>8 ||
       !Array.isArray(plan.words) || plan.words.length>8 ||
       !plan.registers.length && !plan.words.length ||
       plan.registers.some(r=>!Number.isInteger(r?.register) || r.register<0 || r.register>7 ||
         !(Number.isInteger(r.value) && r.value>=0 && r.value<=255 || scratch(r.value))) ||
       plan.words.some(address=>!scratch(address) || address%4) ||
       new Set(plan.registers.map(r=>r.register)).size!==plan.registers.length ||
       new Set(plan.words).size!==plan.words.length)
      throw Error("Guided probe requires distinct R0–R7 inputs (0–255 or test RAM pointers) and aligned test RAM words");
  }

  async profileTracePC(profile, frame, {stopped, progress, sample, completed=new Set(), guided}) {
    const {pc,r}=frame, entry=0x3200;
    const {start,end,markerBase}=Loader.guidedProbe;
    validateTraceStart(pc,1);
    if(guided){
      Loader.validateGuidedProbe(guided);
      if(pc>=start && pc<end)throw Error("Guided probe target overlaps test RAM");
    }
    if(!r || r.length!==17 || (!(r[16]&32) && pc%4) ||
       (pc>=entry && pc<entry+112) || (pc>=0x5000 && pc<0x5478))
      throw Error("Need a captured entry outside the profiling scratch RAM.");
    const reserved=[0xdeadbeef,0xdeadbabe,0xbabeface,0xc01dface];
    if(reserved.includes(r[6]))throw Error("R6 conflicts with FIQ control values");
    const trace=await this.#prepareTrace(profile,entry,true);
    const {write,call,words}=trace;
    const timing=await this.#withTraceMarker(profile,trace,
      capture=>this.#calibrateTraceTiming(trace,capture));
    // BX via R12 leaves R0–11, LR and NZCV free. Keep the harness SP.
    // POP {PC} instead of BX skipped the first boundary on the RAM ADD probe.
    const stub=new DataView(new ArrayBuffer(84));
    [0x477846c0,0xe59f700c,0xe128f007,0xe28f7008,0xe8975fff,
      0xe12fff1c,r[16],...r.slice(0,12),pc|((r[16]>>>5)&1),r[14]]
      .forEach((v,i)=>stub.setUint32(i*4,v));
    const capture=async (delay,allowOverrun=false)=>{
      const c=await call(3,delay>>2,delay&3);
      if(c[1]===3 && allowOverrun)return null;
      if(c[1]!==2)throw Error("No FIQ snapshot at delay "+delay);
      const values=await words(0x4b6b0,17);
      values[15]=(values[15]-4)>>>0;
      return values;
    };
    const run=()=>this.#withTraceScratch(entry,stub.byteLength,write,async()=>{
      await write(entry,new Uint8Array(stub.buffer));
      const thumb=!!(r[16]&32);
      // The direct-entry stub costs about 26 calibrated steps on UPP 1120.
      // A cached offset is a starting point, never a substitute for a capture.
      const offset=this.#profileEntryOffsets.get(thumb)??26;
      let before,baseline,delay=Math.max(4,timing.zeroDelay-offset),entryDelay;
      const earliest=Math.max(4,timing.zeroDelay-96);
      let canRewind=delay<timing.zeroDelay;
      for(;delay>=earliest && !stopped();delay--){
        progress("Finding first FIQ boundary · delay "+delay);
        const state=await capture(delay,canRewind && !before);
        if(state?.[15]===pc){
          if(!r.slice(0,15).every((v,i)=>i===12 || i===13 || v===state[i]) ||
             ((state[16]^r[16])&0xf0000020))throw Error("Entry registers differ from trace");
          before=state;
          entryDelay=delay;
        }else if(before){
          baseline=state;
          break;
        }else if(state && state[15]>=entry && state[15]<entry+36){
          canRewind=false;
        }else if(canRewind){
          // A seed that already overshot cannot find entry by executing more.
          canRewind=false;
          delay=timing.zeroDelay+1;
        }else{
          throw Error("No confirmed entry boundary at "+fmt(pc));
        }
      }
      if(stopped())return;
      if(!before || !baseline || delay!==entryDelay-1)
        throw Error("No distinct successor within calibration window");
      const same=(a,b)=>a.every((v,i)=>v===b[i]);
      if(baseline[15]===pc+4 && frame.successor===pc+2 && !((before[16]^baseline[16])&32))
        throw Error("FIQ skipped the observed successor");
      if(baseline[15]===pc || !same(baseline,await capture(delay)))
        throw Error("Unstable first successor; no profile inferred");
      this.#profileEntryOffsets.set(thumb,timing.zeroDelay-entryDelay);
      if(guided){
        const input=before.slice();
        for(const {register,value} of guided.registers)input[register]=value;
        const image=new DataView(new ArrayBuffer(end-start));
        for(let offset=0;offset<image.byteLength;offset+=4)
          image.setUint32(offset,markerBase+offset);
        await write(start,new Uint8Array(image.buffer));
        const memoryBefore=[];
        for(const address of guided.words)memoryBefore.push((await words(address,1))[0]);
        let measured;
        await this.#profileBatches(trace,[{label:"Guided probe",input}],before,baseline,entryDelay,delay,
          {stopped,progress,completed:new Set(["Trace"]),sample:value=>{measured=value;}});
        if(!measured || stopped())return;
        if(!measured.valid)throw Error("Guided probe did not reach a verified successor");
        const memory=[];
        for(const [i,address] of guided.words.entries())
          memory.push({address,before:memoryBefore[i],after:(await words(address,1))[0]});
        return {...measured,memory};
      }
      const cases=[];
      for(const delta of [4,16,128,256]){
        for(let i=0;i<8;i++){
          const input=before.slice();
          input[i]=(input[i]+delta)>>>0;
          if(reserved.includes(input[6]))continue;
          cases.push({label:"R"+i+" +0x"+delta.toString(16),input});
        }
      }
      for(let shift=0;shift<4;shift++){
        const input=before.slice();
        for(let i=0;i<8;i++)input[i]=[0,16,32,64,128,256,512,1024][(i+shift)%8];
        cases.push({label:"Pattern "+shift,input});
      }
      const overlap=before.slice();
      // Give each pair a shared bit and distinct bits to separate OR, XOR and ADD.
      for(let i=0;i<8;i++)overlap[i]=0x100|(1<<i);
      cases.push({label:"Pattern overlap",input:overlap});
      // Test even a baseline fall-through: it could be an untaken branch.
      for(let flags=0;flags<16;flags++){
        const input=before.slice();
        input[16]=((before[16]&0x0fffffff)|(flags<<28))>>>0;
        cases.push({label:"NZCV "+flags.toString(2).padStart(4,"0"),input});
      }
      await this.#profileBatches(trace,cases,before,baseline,entryDelay,delay,{stopped,progress,sample,completed});
    });
    return guided?this.#withTraceScratch(start,end-start,write,run):run();
  }
  async traceFrom(profile, start, repeats, { stopped, onSample, onAttempt = () => {} }) {
    validateTraceStart(start, repeats);
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia")
      throw Error("Trace requires the UPP 1120 shell");
    // Start near entry, then try the longer window unless the caller stops.
    for (const short of [true, false]) {
      if (stopped()) return;
      const trace = await this.#prepareTrace(profile, start, short);
      const { ref, call, words } = trace;
      const timing = await this.#withTraceMarker(profile, trace,
        capture => this.#calibrateTraceTiming(trace, capture));
      const delta = ref[4];
      let alternate;
      const capture = async (delay, phase) => {
        if (stopped()) return null;
        const actualDelay = delay + (phase?.shift ?? 0);
        const coarse = actualDelay >> 2, nops = actualDelay & 3;
        const c = await call(3, coarse, nops, phase?.ref[4]);
        if (c[0] !== 3 || ![2, 3].includes(c[1])) throw Error("Capture failed: " + c);
        const r = await words(0x4b6b0, 17);
        // LR_fiq names the resume instruction plus four, not the opcode.
        const pc = (r[15] - 4) >>> 0;
        const frame = { ref: phase?.ref ?? ref, delay, coarse, nops, c, r, pc, delta,
          referenceInstructions: timing.zeroDelay - delay };
        if (phase) frame.nopScan = { actualDelay, count: phase.ref[4] };
        onAttempt(frame);
        return frame;
      };
      const cache = new Map();
      const probe = async delay => {
        if (stopped()) return null;
        if (!cache.has(delay)) cache.set(delay, await capture(delay));
        return cache.get(delay);
      };
      const sameState = (a, b) => a.c[1] === b.c[1] && a.r.every((value, i) => value === b.r[i]);
      let current = await probe(timing.zeroDelay);
      while (current && !stopped()) {
        if (onSample(current) === false) return;
        let stable = true;
        for (let i = 1; i < repeats; i++) {
          const sample = await capture(current.delay);
          if (!sample || onSample(sample) === false) return;
          if (!sameState(current, sample)) stable = false;
        }
        // Do not skip windows next to a non-repeatable capture.
        const lastDelay = Math.max(4, current.delay - (stable ? 128 : 1));
        if (lastDelay === current.delay) break;
        const next = stable
          ? await findTraceChange(current, lastDelay, probe, sameState)
          : { before: current, after: await probe(lastDelay) };
        if (!next?.after) break;
        if (next.before !== current && onSample(next.before) === false) return;
        const { before, after } = next;
        if (!stopped() && after.pc === before.pc + 4 &&
            before.c[1] === 2 && after.c[1] === 2 &&
            (before.r[16] & 32) && (after.r[16] & 32)) {
          // Calibrate once per window, only if a halfword is missing.
          if (!alternate) {
            alternate = [];
            await this.#withTraceMarker(profile, trace, async marker => {
              // The phase of a given count can change after a shell restart.
              // Select complementary phases from this session's measurements.
              const candidates = new Map();
              for (const count of short ? [17, 18, 19, 20, 21, 22, 23, 24] :
                                          [255, 254, 253, 252, 251, 250, 249, 248]) {
                if (stopped()) return;
                const ref = await call(2, 0, 0, count);
                if (ref[1] < 20 || ref[1] >= 65536) throw Error("Invalid NOP scan reference");
                const fine = await this.#calibrateTraceTiming({ref}, marker);
                const phase = { ref, shift: fine.zeroDelay - timing.zeroDelay };
                const residue = phase.shift & 3;
                candidates.set(residue, phase);
                const opposite = candidates.get(residue ^ 2);
                if (opposite) {
                  alternate.push(opposite, phase);
                  break;
                }
              }
              if (!alternate.length) alternate.push(...candidates.values());
            });
          }
          const hits = await this.#scanNopGap(before, after, alternate, capture, stopped);
          for (const hit of hits) if (onSample(hit) === false) return;
        }
        current = next.after;
        for (const delay of cache.keys()) if (delay > current.delay) cache.delete(delay);
      }
    }
  }
  async markerTest(profile, runs, onSample) {
    const trace = await this.#prepareTrace(profile, 0x3400, true);
    return this.#withTraceMarker(profile, trace, async capture => {
      const timing = await this.#calibrateTraceTiming(trace, capture);
      for (let i = 0; i < runs; i++) {
        const expected = 6 + i % 4;
        const sample = await capture(timing.zeroDelay - expected);
        if (onSample({ ...sample, ref: trace.ref, expected }) === false) break;
      }
    });
  }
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
    throw new DOMException(
      "TX waiting for " + Number(high) + " · Bus " + fmt(this.bus, 2),
      "TimeoutError",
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
  async calibrateTimer(entry, image, report, { runs = 0, onSample = () => {}, profile } = {}) {
    if (!Number.isInteger(runs) || runs < 0 || runs > 500)
      throw Error("Expected 0 to 500 jitter runs");
    if (this.asic !== 0x1120 || this.liveShell !== "u_shell_v5.fia" ||
        !image.length || image.length > 4096 || !(entry & 1) ||
        entry < 0x4001 || entry - 1 >= 0x4000 + image.length)
      throw Error("Timer calibration requires the ASIC 2 BE profile on UPP 1120");
    if (profile) {
      if (profile.entryPoint !== entry) throw Error("Calibration profile entry mismatch");
      const trace = await this.#prepareTrace(profile, 0x3400, true);
      const toSample = ([, count, completed, status, units]) => ({ count, completed, status, units });
      const reference = toSample(trace.ref);
      for (let i = 0; i <= runs; i++) {
        const sample = i === 0 ? reference : toSample(await trace.call(2));
        if (!sample.count) throw Error("Missing reference count at run " + i);
        if (onSample(sample, i) === false) return reference;
      }
      reference.timing = await this.#withTraceMarker(profile, trace,
        capture => this.#calibrateTraceTiming(trace, capture));
      return reference;
    }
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
    for (const [address, length] of [[0x20, 32], [0x7e0, 32], [0xfe0, 32], [control, 20],
      [loadAddress, image.length], [0x4b5a0, 0x158]])
      await this.readShell(address, length);
    for (let i = 0; i < image.length; i += 256)
      await write(loadAddress + i, image.subarray(i, i + 256));
    const uploaded = await this.readShell(loadAddress, image.length);
    if (uploaded.length !== image.length || !uploaded.every((byte, i) => byte === image[i]))
      throw Error("Timer Trace RAM readback did not match the image");
    const [init, ok] = await execute(1);
    if (init !== 1 || ok !== 1)
      throw Error("Timer Trace initialization did not set its success flag");
    let reference;
    for (let i = 0; i <= runs; i++) {
      const [command, count, completed, status, units] = await execute(2);
      if (command !== 2 || !count || units !== 16 || completed !== units || !(status & 0x800))
        throw Error("Timer Trace did not produce a calibration sample at run " + i);
      const sample = { count, completed, status, units };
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
  module.exports = { parseFIA, parseConfig, parseTrace, Loader, traceEdges, validateTraceStart, findTraceChange };
