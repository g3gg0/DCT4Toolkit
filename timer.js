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
    el("timerObjectSave").disabled = !payload.relocatable;
    set(
      "timerPayloadInfo",
      payload.endianness +
        " endian · RAM 0x" +
        fmt(payload.loadAddress) +
        " · Entry 0x" +
        fmt(payload.entryPoint),
    );
  }
  function refreshUpload(){
    el("calibHardware").disabled = busy || !hardwareSession();
  }
  function hardwareSession() {
    return device?.opened && loader?.io === io &&
      loader?.asic === 0x1120 && loader.liveShell === "u_shell_v5.fia" ? loader : null;
  }
  el("calibHardware").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    if (!window.confirm("Run the ASIC 2 BE Timer Trace on the connected phone? This writes RAM, replaces interrupt vectors and changes clocks. Restart the phone afterwards."))
      return;
    return phoneAction("Calibrate Timer Trace on UPP 1120", async () => {
      const profile = payloads["asic2-be"];
      const bytes = Uint8Array.from(atob(profile.data), c => c.charCodeAt(0));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hash = Array.from(digest, b => fmt(b, 2)).join("").toLowerCase();
      if (bytes.length !== profile.length || hash !== profile.sha256 ||
          profile.ramBase !== 0 || profile.loadAddress !== 0x4000 ||
          profile.controlAddress !== 0x2000 || profile.endianness !== "big")
        throw Error("Timer Trace image or profile does not match UPP 1120");
      if (current !== hardwareSession()) throw Error("Shell session changed");
      set("timerCalibResult", "");
      const state = (message) => {
        set("calibHardwareState", message);
        log(message);
      };
      try {
        const { count, delta, phase, timer } = await current.calibrateTimer(profile.entryPoint, bytes, state);
        el("timerCalibLog").value = `Calib: 0x${fmt(count)} 0x${fmt(delta)} (${fmt(phase)}:${fmt(timer)})`;
        el("timerCalibRead").onclick();
        state("Hardware calibration complete · restart the phone after use");
      } catch (e) {
        set("calibHardwareState", "Calibration failed · restart the phone before retrying");
        throw e;
      }
    });
  };
  el("timerPayload").onchange = () => {
    showPayload();
    refreshUpload();
  };

  function saveBuild(relocatable) {
    const name = el("timerPayload").value;
    const profile = payloads[name];
    const artifact = relocatable ? profile.relocatable : profile;
    if (!artifact) return;
    const bytes = Uint8Array.from(atob(artifact.data), (c) => c.charCodeAt(0));
    if (bytes.length !== artifact.length) {
      error(Error("Trace artifact length does not match the manifest"));
      return;
    }
    const extension = relocatable ? ".rel.o" : ".bin";
    download("timer-trace-" + name + extension, bytes);
  }
  el("timerObjectSave").onclick = () => saveBuild(true);
  el("timerPayloadSave").onclick = () => saveBuild(false);
  showPayload();
  const names = [
    ...Array.from({ length: 16 }, (_, i) => "R" + i),
    "CPSR",
    "Calib",
  ];
  el("timerCalibRead").onclick = () => {
    const line = el("timerCalibLog").value;
    const match = /Calib:\s+0x([0-9a-f]{1,8})\s+0x([0-9a-f]{1,8})\s+\(([0-9a-f]{1,8}):([0-9a-f]{1,8})\)/i.exec(line);
    if (!match) {
      set("timerCalibResult", "Expected a Calib line with four hex values.");
      return;
    }
    const [count, delta, phase, timer] = match.slice(1).map(word => parseInt(word, 16));
    set("timerCalibResult", [
      "Calib (loop count)   "+count+"   0x"+fmt(count),
      "System timer delta  "+delta+" ticks   0x"+fmt(delta),
      "Timer at IRQ        "+fmt(phase, 4)+":"+fmt(timer, 4),
    ].join("\n"));
  };
  const stride = 72;
  let samples = [],
    order = [],
    generation = 0;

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
          throw Error("Expected 18 hex words per register row.");
        rows.push(Uint32Array.from(words, (w) => Number(w)));
      }
      if (rows.length) return rows;
      throw Error("No register rows found.");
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
  return { open, refreshUpload };
})();
