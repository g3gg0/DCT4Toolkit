"use strict";
const timerTrace = (() => {
  const payloads = tracePayloads.payloads;
  for (const [name, payload] of Object.entries(payloads)) {
    el("timerPayload").add(
      new Option(name + " · " + payload.length + " B", name),
    );
  }
  function showPayload() {
    const payload = payloads[el("timerPayload").value];
    set(
      "timerPayloadInfo",
      payload.endianness +
        " endian · RAM 0x" +
        fmt(payload.loadAddress) +
        " · Entry 0x" +
        fmt(payload.entryPoint),
    );
  }
  el("timerPayload").onchange = showPayload;
  el("timerPayloadSave").onclick = () => {
    const name = el("timerPayload").value;
    const payload = payloads[name];
    const bytes = Uint8Array.from(atob(payload.data), (c) => c.charCodeAt(0));
    if (bytes.length !== payload.length) {
      error(Error("Trace payload length does not match the manifest"));
      return;
    }
    download("timer-trace-" + name + ".bin", bytes);
  };
  showPayload();
  const names = [
    ...Array.from({ length: 16 }, (_, i) => "R" + i),
    "CPSR",
    "Timer",
  ];
  const stride = 72;
  let samples = [],
    order = [],
    generation = 0;

  // Interpret a bounded arithmetic subset in local registers only.
  function simulate(text) {
    const tokens = text.trim().split(/\s+/);
    if (!tokens.every((t) => /^[0-9a-f]{4}$/i.test(t)))
      throw Error("Enter four hex digits per Thumb instruction.");
    const code = tokens.map((t) => parseInt(t, 16));
    const regs = new Uint32Array(18);
    const rows = [];
    let pc = 0,
      flags = 0x30;
    for (let tick = 0; tick < 10000; tick++) {
      const op = code[pc];
      if (op === undefined)
        throw Error("PC outside program. End with BX LR (4770).");
      regs[15] = pc * 2;
      regs[16] = flags;
      regs[17] = tick;
      rows.push(regs.slice());
      if (op === 0x4770) return rows;
      const group = op >>> 11;
      const dest = (op >>> 8) & 7;
      const imm = op & 255;
      let next = pc + 1;
      if (group >= 4 && group <= 7) {
        const a = regs[dest];
        const subtract = group === 5 || group === 7;
        const result = (group === 4 ? imm : subtract ? a - imm : a + imm) >>> 0;
        if (group !== 5) regs[dest] = result;
        flags =
          (flags & 0x30000000) |
          0x30 |
          (result & 0x80000000) |
          (result === 0 ? 0x40000000 : 0);
        if (group !== 4) {
          const carry = subtract ? a >= imm : result < a;
          const overflow =
            (subtract ? a ^ imm : ~(a ^ imm)) & (a ^ result) & 0x80000000;
          flags =
            (flags & 0xc0000030) |
            (carry ? 0x20000000 : 0) |
            (overflow ? 0x10000000 : 0);
        }
      } else if ((op & 0xfe00) === 0xd000) {
        const zero = !!(flags & 0x40000000);
        if (zero === !(op & 256)) next = pc + 2 + ((imm << 24) >> 24);
      } else if (group === 28) {
        next = pc + 2 + ((op << 21) >> 21);
      } else
        throw Error(
          "Unsupported instruction " + fmt(op, 4) + " at " + fmt(pc * 2),
        );
      pc = next;
    }
    throw Error("Stopped after 10,000 instructions.");
  }

  function parse(buffer, binary) {
    const bytes = new Uint8Array(buffer);
    if (!bytes.length) throw Error("Empty trace");
    if (
      !binary &&
      bytes.every(
        (b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126),
      )
    ) {
      const rows = [];
      for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        if (!/^0x[0-9a-f]{8}$/i.test(words[0])) continue;
        if (
          words.length !== 18 ||
          !words.every((w) => /^0x[0-9a-f]{8}$/i.test(w))
        )
          throw Error("Expected 18 hex words per TriX row.");
        rows.push(Uint32Array.from(words, (w) => Number(w)));
      }
      if (rows.length) return rows;
      throw Error("No TriX register rows found.");
    }
    if (bytes.length % stride)
      throw Error("Incomplete RBUF sample. Expected multiples of 72 bytes.");
    const view = new DataView(buffer);
    return Array.from({ length: bytes.length / stride }, (_, i) =>
      Uint32Array.from(names, (_, j) =>
        view.getUint32(i * stride + j * 4, false),
      ),
    );
  }

  function show() {
    const pos = Number(el("timerIndex").value);
    const index = order[pos];
    const row = samples[index],
      prev = samples[index - 1];
    const changes = [];
    const cells = names.map((name, i) => {
      const cell = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = name;
      cell.append(label, fmt(row[i]));
      if (prev && i < 17 && prev[i] !== row[i]) {
        cell.className = "changed";
        changes.push(name + " " + fmt(prev[i]) + " → " + fmt(row[i]));
      }
      return cell;
    });
    el("timerRegs").replaceChildren(...cells);
    set(
      "timerDelta",
      prev ? changes.join("\n") || "No register changes" : "First sample",
    );
    set(
      "timerCount",
      pos + 1 + " / " + order.length + " · Source #" + (index + 1),
    );
    el("timerPrev").disabled = pos === 0;
    el("timerNext").disabled = pos === order.length - 1;
  }
  function reorder() {
    if (!samples.length) return;
    const seen = new Set();
    order = [];
    samples.forEach((row, i) => {
      if (el("timerUnique").checked) {
        const key = row.subarray(0, 17).join(",");
        if (seen.has(key)) return;
        seen.add(key);
      }
      order.push(i);
    });
    const sort = el("timerSort").value;
    if (sort !== "source")
      order.sort((a, b) => samples[a][sort] - samples[b][sort]);
    el("timerIndex").max = order.length - 1;
    el("timerIndex").value = 0;
    show();
  }
  function display(rows, source) {
    samples = rows;
    set("timerSource", source);
    set(
      "timerMessage",
      rows.length + " samples · Changes relative to previous source row",
    );
    el("timerViewer").hidden =
      el("timerSave").disabled =
      el("timerCSV").disabled =
        false;
    reorder();
  }
  async function open(file) {
    if (!file) return;
    const token = ++generation;
    try {
      if (file.size > 8 * 1024 * 1024) throw Error("Trace exceeds 8 MiB.");
      const buffer = await file.arrayBuffer();
      if (token === generation)
        display(parse(buffer, /\.rbuf$/i.test(file.name)), file.name);
    } catch (e) {
      if (token === generation) set("timerMessage", e.message);
    }
  }
  el("timerRun").onclick = () => {
    generation++;
    try {
      display(simulate(el("timerCode").value), "Thumb simulation");
    } catch (e) {
      set("timerMessage", e.message);
    }
  };
  el("timerOpen").onclick = () => el("timerFile").click();
  el("timerFile").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    return open(file);
  };
  el("timerSort").onchange = el("timerUnique").onchange = reorder;
  el("timerIndex").oninput = show;
  el("timerPrev").onclick = () => {
    el("timerIndex").stepDown();
    show();
  };
  el("timerNext").onclick = () => {
    el("timerIndex").stepUp();
    show();
  };
  el("timerSave").onclick = () => {
    const view = new DataView(new ArrayBuffer(order.length * stride));
    order.forEach((index, i) =>
      samples[index].forEach((value, j) =>
        view.setUint32(i * stride + j * 4, value, false),
      ),
    );
    download("timer-trace.rbuf", view.buffer);
  };
  el("timerCSV").onclick = () => {
    const lines = order.map((index) =>
      Array.from(samples[index], (v) => "0x" + fmt(v)).join(","),
    );
    download(
      "timer-trace.csv",
      [names.join(","), ...lines].join("\r\n"),
      "text/csv",
    );
  };
  return { open };
})();
