"use strict";

/** Offline RBUF viewer. Sorting affects display/export, never the source row used for deltas. */
function bindTimerViewer(names) {
  const stride = 72;
  let samples = [],
    order = [],
    generation = 0;

  function parse(buffer, binary) {
    const bytes = new Uint8Array(buffer);
    if (!bytes.length) throw Error("Empty trace");
    if (!binary && bytes.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126))) {
      const rows = [];
      for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        if (!/^0x[0-9a-f]{8}$/i.test(words[0])) continue;
        if (words.length !== 18 || !words.every((w) => /^0x[0-9a-f]{8}$/i.test(w)))
          throw Error("Expected 18 hex words per register row.");
        rows.push(Uint32Array.from(words, (w) => Number(w)));
      }
      if (rows.length) return rows;
      throw Error("No register rows found.");
    }
    if (bytes.length % stride) throw Error("Incomplete RBUF sample. Expected multiples of 72 bytes.");
    const view = new DataView(buffer);
    return Array.from({ length: bytes.length / stride }, (_, i) =>
      Uint32Array.from(names, (_, j) => view.getUint32(i * stride + j * 4, false)),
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
    set("timerDelta", prev ? changes.join("\n") || "No register changes" : "First sample");
    set("timerCount", pos + 1 + " / " + order.length + " · Source #" + (index + 1));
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
    if (sort !== "source") order.sort((a, b) => samples[a][sort] - samples[b][sort]);
    el("timerIndex").max = order.length - 1;
    el("timerIndex").value = 0;
    show();
  }
  function display(rows, source) {
    samples = rows;
    set("timerSource", source);
    set("timerMessage", rows.length + " samples · Changes relative to previous source row");
    el("timerViewer").hidden = el("timerSave").disabled = el("timerCSV").disabled = false;
    reorder();
  }
  async function open(file) {
    if (!file) return;
    const token = ++generation;
    try {
      if (file.size > 8 * 1024 * 1024) throw Error("Trace exceeds 8 MiB.");
      const buffer = await file.arrayBuffer();
      if (token === generation) display(parse(buffer, /\.rbuf$/i.test(file.name)), file.name);
    } catch (e) {
      if (token === generation) set("timerMessage", e.message);
    }
  }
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
      samples[index].forEach((value, j) => view.setUint32(i * stride + j * 4, value, false)),
    );
    download("timer-trace.rbuf", view.buffer);
  };
  el("timerCSV").onclick = () => {
    const lines = order.map((index) => Array.from(samples[index], (v) => "0x" + fmt(v)).join(","));
    download("timer-trace.csv", [names.join(","), ...lines].join("\r\n"), "text/csv");
  };

  return { open };
}
