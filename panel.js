"use strict";
const el = (id) => document.getElementById(id);
const set = (key, text) => {
  el(key).textContent = text;
};
const icons = {
  box: "M3 8l5-5h13v13l-5 5H3z M3 8h13l5-5M16 8v13M6 14h3m3 0h1",
  phone: "M6 2h12v20H6zM10 5h4m-3 14h2",
  wave: "M2 14h4V6h4v12h4V6h4v8h4",
  usb: "M12 19V2m-3 3 3-3 3 3M5 10v3l7 4 7-5V8M4 8h2v2H4zm14-2h2v2h-2zm-6 13a1.5 1.5 0 1 0 .1 0",
  reset: "M4 11a8 8 0 1 1 1 5 M4 5v6h6",
  chip: "M5 5h14v14H5zM9 9h6v6H9zM8 2v3m8-3v3M8 19v3m8-3v3M2 8h3m-3 8h3M19 8h3m-3 8h3",
  down: "M6 9l6 6 6-6",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  play: "M6 3l14 9-14 9z",
  save: "M12 2v13m-5-5 5 5 5-5M4 15v6h16v-6",
  folder: "M2 6h8l2 2h10l-2 12H3zM3 11h18",
  terminal: "M4 5l7 7-7 7m9-1h8",
  clear: "M3 6h18M9 6V3h6v3m-10 0 2 15h10l2-15M10 10v7m4-7v7",
};
function icon(key) {
  return (
    '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[key] +
    '"/></svg>'
  );
}
for (const n of document.querySelectorAll("[data-icon]")) {
  const img = icon(n.dataset.icon);
  n.insertAdjacentHTML(
    "afterbegin",
    n.tagName === "I" ? img : "<i>" + img + "</i>",
  );
}
function button(id, label) {
  const b = el(id);
  b.replaceChildren(b.firstElementChild, document.createTextNode(label));
}
const prefs = {
  read(key) {
    try {
      return JSON.parse(localStorage.getItem("ufs2." + key));
    } catch {
      return null;
    }
  },
  save(key, value) {
    try {
      localStorage.setItem("ufs2." + key, JSON.stringify(value));
    } catch {}
  },
};
const records = [];
function append(entry) {
  if (!el("wire").checked && ["TX", "RX"].includes(entry.type)) return;
  const div = document.createElement("div");
  for (const [tag, value] of [
    ["time", entry.time],
    ["b", entry.type],
    ["span", entry.text],
  ]) {
    const node = document.createElement(tag);
    node.textContent = value;
    div.append(node);
  }
  div.className =
    entry.type === "OK"
      ? "good"
      : ["ERROR", "NOTICE"].includes(entry.type)
        ? "bad"
        : "";
  const l = el("log"),
    bottom = l.scrollTop + l.clientHeight >= l.scrollHeight - 32;
  l.append(div);
  if (l.children.length > 500) l.firstChild.remove();
  if (bottom) l.scrollTop = l.scrollHeight;
}
function log(text, type = "INFO") {
  const now = new Date();
  const time =
    now.toLocaleTimeString("en-GB") +
    "." +
    String(now.getMilliseconds()).padStart(3, "0");
  const entry = { time, text, type };
  records.push(entry);
  if (records.length > 3000) records.shift();
  append(entry);
}
function download(name, data, type = "application/octet-stream") {
  const a = document.createElement("a");
  a.download = name;
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
el("clear").onclick = () => {
  records.length = 0;
  el("log").replaceChildren();
};
el("wire").onchange = () => {
  el("log").replaceChildren();
  records.forEach(append);
  el("log").scrollTop = el("log").scrollHeight;
};
el("saveLog").onclick = () =>
  download(
    "twister.log",
    records.map((r) => [r.time, r.type, r.text].join("\t")).join("\r\n"),
    "text/plain",
  );
el("dismiss").onclick = () => (el("notice").hidden = true);
function error(e) {
  const message = e.message || String(e);
  log(message, "ERROR");
  set("error", message);
  el("notice").hidden = false;
  el("content").scrollTop = 0;
}
const grip = el("grip");
grip.onpointerdown = (e) => grip.setPointerCapture(e.pointerId);
grip.onpointermove = (e) => {
  if (grip.hasPointerCapture(e.pointerId))
    document.body.style.setProperty(
      "--dock",
      Math.max(38, Math.min(innerHeight - 240, innerHeight - e.clientY - 26)) +
        "px",
    );
};
el("collapse").onclick = () => {
  const mini = el("dock").offsetHeight <= 40;
  document.body.style.setProperty("--dock", mini ? "" : "38px");
  el("collapse").style.transform = mini ? "" : "rotate(180deg)";
  el("collapse").ariaLabel = mini ? "Collapse log" : "Expand log";
};
let active = "box";
function tab(name) {
  active = name;
  const view = name === "shell" ? shell.page : name;
  document.querySelectorAll("[data-view]").forEach((n) => {
    const key = n.dataset.view;
    if (key === "phoneOnly") n.hidden = name !== "phone";
    else if (key === "shell") n.hidden = name !== "shell";
    else if (key === "shellPhone")
      n.hidden = name !== "shell" || view !== "phone";
    else n.hidden = !key.split(" ").includes(view);
  });
  renderFiles();
  document
    .querySelectorAll("[data-tab]")
    .forEach((n) => n.classList.toggle("active", n.dataset.tab === name));
  memoryView.render();
  el("content").scrollTop = 0;
}
document
  .querySelectorAll("[data-tab]")
  .forEach((n) => (n.onclick = () => tab(n.dataset.tab)));

let device = null,
  io = null,
  loader = null,
  busy = false,
  mode = "Offline",
  ee = null,
  details = {};
let flashRead = null;
let preferred = prefs.read("device"),
  resume = prefs.read("resume") === true;
el("auto").checked = prefs.read("auto") !== false;
el("auto").onchange = () => prefs.save("auto", el("auto").checked);
function explainLockbits(value) {
  const valid = /^[0-9A-F]{2}$/i.test(value);
  const bits = valid ? parseInt(value, 16).toString(2).padStart(8, "0") : "";
  const lines = ["Box AVR flash · UFxBoot V2.2"];
  if (valid) {
    lines.push("0x" + value + " = " + bits + " · LB2/LB1 = " + bits.slice(-2));
    lines.push(
      bits.endsWith("11")
        ? "The lock-bit check allows reads. Readback has not been tested."
        : "The bootloader blocks direct reads. It requires LB2/LB1 = 11.",
    );
  } else
    lines.push("No reading yet. Select Read box info to query the lock bits.");
  lines.push(
    "",
    "CRC32 · 128 bytes of flash from the box dump were checked against the 0x39 export.",
  );
  el("lockLabel").title = el("lock").title = lines.join("\n");
  el("lock").setAttribute("aria-label", el("lock").title);
}
function explainFuses(value) {
  const lines = ["ATmega8A · 0 = programmed"];
  if (/^[0-9A-F]{2} [0-9A-F]{2}$/i.test(value)) {
    const [lo, hi] = value.split(" ").map((x) => parseInt(x, 16));
    const bits = (x) => x.toString(2).padStart(8, "0");
    const size = 2048 >> ((hi >> 1) & 3);
    const start = "0x" + fmt(8192 - size, 4);
    lines.push(
      "Low 0x" + value.slice(0, 2) + " · " + bits(lo),
      "Brown-out-Reset " +
        (lo & 64 ? "disabled" : lo & 128 ? "at 2.7 V" : "at 4.0 V"),
      "CKSEL " +
        bits(lo).slice(4) +
        ((lo & 15) >= 10 ? " · Quarz / Keramikresonator" : ""),
      "SUT " +
        bits(lo).slice(2, 4) +
        " · CKOPT " +
        ((hi >> 4) & 1) +
        ((lo & 15) >= 10 && !(hi & 16) ? " · voller Ausgangshub" : ""),
      "",
      "High 0x" + value.slice(3) + " · " + bits(hi),
      "PC6 " +
        (hi & 128 ? "as RESET" : "as GPIO") +
        " · Watchdog " +
        (hi & 64 ? "software-controlled" : "always on"),
      "SPI programming " + (hi & 32 ? "disabled" : "enabled"),
      "Chip erase: " + (hi & 8 ? "erases EEPROM" : "preserves EEPROM"),
      "Boot section: " + size + " bytes from " + start + " (byte address)",
      "Reset starts " + (hi & 1 ? "the application" : "the bootloader"),
    );
  } else lines.push("No reading yet. Select Read box info to query the fuses.");
  el("fuseLabel").title = el("fuses").title = lines.join("\n");
  el("fuses").setAttribute("aria-label", el("fuses").title);
}
explainFuses(null);
explainLockbits(null);
function update(data) {
  Object.assign(details, data);
  if ("sn" in data)
    el("sn").title =
      data.snBase == null
        ? ""
        : "Base " + data.snBase + " + 65000 × Extension " + data.snExtension;
  if ("fuses" in data) explainFuses(data.fuses);
  if ("lock" in data) explainLockbits(data.lock);
  for (const [key, value] of Object.entries(data)) if (el(key)) set(key, value);
  set("answers", [details.uart ?? "—", details.phoneAck ?? "—"].join(" / "));
}
function clearBox() {
  update(
    Object.fromEntries(
      [
        "uart",
        "phoneAck",
        "id",
        "sn",
        "snBase",
        "snExtension",
        "bootver",
        "firmware",
        "features",
        "section1f",
        "lock",
        "fuses",
        "wordcheck",
      ].map((key) => [key, "—"]),
    ),
  );
}
function resetInfo() {
  memoryView.reset();
  clearBox();
  ee = null;
  details = {};
  el("flashProgress").value = 0;
  el("flashProgress").hidden = true;
  set("flashResult", "");
  set("rawResult", "Response in log");
  update(
    Object.fromEntries(
      [
        "id",
        "sn",
        "bootver",
        "firmware",
        "modem",
        "latency",
        "samples",
        "sum",
        "compare",
      ].map((k) => [k, "—"]),
    ),
  );
  set("testState", "");
  for (const key of ["testState", "sum", "compare"]) el(key).className = "";
}
function flashAvailable() {
  return (
    !!io?.d.opened && !io.stale && (mode === "Bootloader" || mode === "UART")
  );
}
function showLoaderStages() {
  set("second", loader?.stageLabel(0) ?? "A0 pending");
  set("third", loader?.stageLabel(1) ?? "A1 pending");
}
function refresh() {
  const connected = !!io && io.d.opened;
  document.body.classList.toggle("online", connected);
  document.body.classList.toggle("linked", loader?.asic != null);
  set(
    "state",
    connected ? "Connected" : device?.opened ? "USB open" : "Offline",
  );
  set("product", device?.productName || "UFS2 SarasSoft");
  set(
    "selection",
    "0888 : 5508 · " + (device ? "Selected" : preferred ? "Saved" : "Select"),
  );
  set("modeLabel", mode);
  set("boxStep", mode);
  set(
    "link",
    mode.startsWith("Flash") ? "2 MBaud" : mode === "UART" ? "115200" : "BUS",
  );
  set("stats", "TX " + (io?.tx || 0) + " B · RX " + (io?.rx || 0) + " B");
  button("start", device?.opened ? "Disconnect" : "Connect");
  el("start").disabled = busy;
  el("start").title = device?.opened ? "Disconnect" : "Connect";
  el("choose").disabled = busy || !navigator.usb || !!device?.opened;
  el("choose").title = device?.opened
    ? "Disconnect before switching devices"
    : "Select another box";
  for (const key of [
    "init",
    "identify",
    "test",
    "status",
    "eeprom",
    "mode",
    "boot",
    "raw",
  ])
    el(key).disabled = busy || !connected;
  el("saveEE").disabled = !ee;
  el("read39").disabled = busy || !flashAvailable();
  el("read39").title =
    "Download 128 bytes of flash and 64 bytes of internal EEPROM as a BIN file" +
    (mode === "Bootloader" ? " · Restarts the box and initializes UART" : "");
  el("readFlash").disabled = busy || !flashAvailable();
  el("readFlash").title =
    mode === "UART"
      ? "Restarts the box in bootloader mode. Startup may set lock bits."
      : "";
  el("cancelFlash").disabled = !flashRead || flashRead.signal.aborted;
  el("cancelFlash").hidden = !flashRead;
  if (el("query").value === "119" && !mode.startsWith("Flash"))
    el("raw").disabled = true;
  button("boot", loader?.asic != null ? "Detect again" : "Detect ASIC");
  set("asic", loader?.asic == null ? "—" : "0x" + fmt(loader.asic, 4));
  showLoaderStages();
  const cfg = loader?.config;
  set(
    "chips",
    cfg
      ? [
          "CFG " + fmt(cfg.cfg, 2) + "   ExtBUSC " + hex(cfg.ext),
          ...cfg.chips.map(
            (c) =>
              "CS " +
              fmt(c.address, 2) +
              "   ID " +
              fmt(c.id) +
              "   Rev " +
              fmt(c.rev, 2) +
              "   Sector " +
              fmt(c.sector, 4),
          ),
        ].join("\n")
      : "Available after the A0 loader starts.",
  );
  renderFiles();
  memoryView.render();
}
async function run(title, fn) {
  if (busy) return;
  busy = true;
  el("notice").hidden = true;
  set("foot", title + " …");
  log(title);
  refresh();
  try {
    await fn();
    set(
      "foot",
      navigator.usb ? "WebUSB ready" : "WebUSB unavailable",
    );
  } catch (e) {
    if (e.name === "NotFoundError" && !device?.opened)
      log("No new device selected");
    else error(e);
    set("foot", "Operation ended");
  } finally {
    busy = false;
    refresh();
  }
}
function invalidate(next) {
  loader = null;
  mode = next;
}
async function initialize(identifyOnly = false) {
  invalidate("Initializing");
  clearBox();
  const current = io;
  try {
    if (identifyOnly) {
      await current.identify();
      mode = "Bootloader";
    } else {
      await current.init();
      mode = "UART";
    }
    log("Box ready · " + mode, "OK");
  } catch (e) {
    if (io === current) invalidate("Retry initialization");
    throw e;
  }
}
async function connect(choose = false) {
  if (!device || choose) {
    if (!navigator.usb)
      throw Error("WebUSB unavailable");
    const picked = await navigator.usb.requestDevice({ filters: [filter] });
    device = picked;
  }
  resetInfo();
  preferred = { serial: device.serialNumber || "" };
  prefs.save("device", preferred);
  resume = true;
  prefs.save("resume", true);
  const next = new Twister(device, log, update);
  try {
    await next.open();
  } catch (e) {
    if (device?.opened) mode = "Interface busy";
    throw Error(
      "USB access failed. Check for other tabs or applications using the device. " +
        e.message,
    );
  }
  io = next;
  mode = "USB ready";
  refresh();
  if (el("auto").checked) await initialize();
}
async function disconnect() {
  if (device?.opened) await device.close();
  resume = false;
  prefs.save("resume", false);
  io = null;
  invalidate("Offline");
  log("USB closed · device selection retained", "USB");
}
async function restore() {
  if (!navigator.usb || busy || device?.opened || !preferred) return;
  const d = selectKnown(await navigator.usb.getDevices(), preferred);
  if (!d || busy || device?.opened) return;
  device = d;
  refresh();
  if (resume) await run("Reconnect USB", () => connect());
}
el("start").onclick = () =>
  device?.opened
    ? run("Disconnect", disconnect)
    : run("Connect", () => connect());
el("choose").onclick = () => run("Select USB device", () => connect(true));
el("init").onclick = el("mode").onclick = () =>
  run("Initialize box", () => initialize());
el("identify").onclick = () => run("Read box info", () => initialize(true));
el("status").onclick = () =>
  run("FTDI-Status", async () => {
    const { modem, latency } = await io.status();
    log("Modem " + modem + " · latency " + latency + " ms", "USB");
  });
async function checkEE() {
  ee = null;
  el("saveEE").disabled = true;
  set("sum", "—");
  set("compare", "—");
  const result = await io.readEEPROM();
  ee = result.bytes;
  const pass = result.expected === result.actual;
  set(
    "sum",
    fmt(result.actual, 4) +
      (pass ? " · valid" : " ≠ " + fmt(result.expected, 4)),
  );
  el("sum").className = pass ? "good" : "bad";
  log(
    "FTDI · 128 B · stored " +
      fmt(result.actual, 4) +
      " · calculated " +
      fmt(result.expected, 4),
    pass ? "OK" : "NOTICE",
  );
  return pass;
}
el("eeprom").onclick = () =>
  run("Read EEPROM", () => {
    set("testState", "");
    return checkEE();
  });
el("saveEE").onclick = () => download("twister-ftdi-128.bin", ee);
el("read39").onclick = () =>
  run("ATmega · Read 0x39 data window", async () => {
    if (!flashAvailable()) throw Error("Read box info first");
    const current = io;
    set("flashResult", "");
    if (mode === "Bootloader") await initialize();
    if (io !== current || mode !== "UART") throw Error("UART not ready");
    let bytes;
    try {
      bytes = await current.readWindow39();
    } catch (e) {
      if (io === current) invalidate("0x39 failed · reinitialize");
      throw e;
    }
    if (io !== current) throw Error("USB connection changed");
    memoryView.live.window39 = bytes;
    download("twister-avr-39.bin", bytes);
    set("flashResult", "0x39 · 192 Bytes · Flash 1780–17FF + EEPROM 01C0–01FF");
    log(el("flashResult").textContent, "OK");
  });
el("readFlash").onclick = () =>
  run("Read AVR flash using CRC", async () => {
    if (!flashAvailable()) throw Error("Read box info first");
    if (mode === "UART") {
      const session = io;
      await initialize(true);
      if (io !== session || !flashAvailable())
        throw Error("USB connection changed");
    }
    const start = 0,
      length = 0x2000;
    const current = io,
      controller = new AbortController();
    flashRead = controller;
    el("flashProgress").hidden = false;
    refresh();
    try {
      const result = await current.readFlash(start, length, {
        signal: controller.signal,
        onProgress: (done, total) => {
          el("flashProgress").max = total;
          el("flashProgress").value = done;
          set(
            "flashResult",
            done +
              " / " +
              total +
              " Bytes" +
              (done === total ? " · Checking full flash CRC …" : ""),
          );
          set("stats", "TX " + current.tx + " B · RX " + current.rx + " B");
        },
      });
      if (io !== current) throw Error("USB connection changed during the read");
      set(
        "flashResult",
        length +
          " Bytes · CRC32 " +
          hexCRC(result.crc) +
          " · Full CRC check passed",
      );
      memoryView.live.flash = result.bytes;
      download("twister-avr-flash-0000-2000.bin", result.bytes);
      log(
        "AVR-Flash 0x" +
          fmt(start, 4) +
          " · " +
          length +
          " bytes reconstructed · CRC32 " +
          hexCRC(result.crc),
        "OK",
      );
    } catch (e) {
      if (e.name === "AbortError") {
        set("flashResult", "Canceled · no complete dump");
        log("Flash read canceled between requests", "NOTICE");
      } else {
        set("flashResult", "Read failed · no BIN export");
        if (io === current) invalidate("Flash read failed · read box info");
        throw e;
      }
    } finally {
      flashRead = null;
    }
  });
el("cancelFlash").onclick = () => {
  flashRead?.abort();
  refresh();
};
el("test").onclick = () =>
  run("USB diagnostics", async () => {
    const current = io;
    set("testState", "Running …");
    el("testState").className = "";
    try {
      for (let i = 1; i <= 10; i++) {
        await current.status();
        set("samples", i + " / 10");
      }
      const ok = await checkEE();
      const second = await current.readEEPROM();
      const same = ee.every((v, i) => v === second.bytes[i]);
      set("compare", same ? "2× identical" : "Mismatch");
      el("compare").className = same ? "good" : "bad";
      if (!ok || !same)
        throw Error("FTDI EEPROM check · data or checksum mismatch");
      set("testState", "Passed");
      el("testState").className = "good";
      log("10 status and latency queries · 2 identical EEPROM reads", "OK");
    } catch (e) {
      set("testState", "Failed");
      el("testState").className = "bad";
      throw e;
    }
  });
async function detectPhone(clearFilter = true) {
  if (mode !== "UART") await initialize();
  const next = new Loader(io, log);
  const id = await next.boot();
  if (io !== next.io) throw Error("USB connection changed");
  loader = next;
  mode = "Flash · ASIC";
  if (clearFilter) el("search").value = "";
  log("ASIC " + fmt(id, 4), "OK");
  return next;
}
async function transferPhoneLoader(current, file) {
  await current.load(file, showLoaderStages);
  if (loader !== current) throw Error("Loader session changed");
  mode = current.liveShell ? "Flash · A1 · Shell" : "Flash · " + fmt(file.type, 2);
  log(file.name + " · startup confirmed", "OK");
}
function phoneAction(title, fn, { onRecovery, retryLimit = 0, stopped = () => false } = {}) {
  return run(title, async () => {
    for (let restarts = 0; ; restarts++) {
      const previous = loader;
      const files = previous?.liveShell ? previous.confirmed.slice() : [];
      try {
        await fn(previous, restarts);
        return;
      } catch (e) {
        const recover = e.name === "TimeoutError" && files.length === 2 &&
          io === previous.io && device?.opened && loader === previous;
        if (io && (!previous || io === previous.io)) invalidate("Detect phone again");
        if (!recover) throw e;
        log(title + " interrupted · " + e.message, "ERROR");
        if (retryLimit && restarts >= retryLimit) {
          const message = title + " stopped after " + retryLimit +
            " loader restarts · " + e.message;
          onRecovery?.(message);
          throw Error(message, { cause: e });
        }
        const message = "Phone stopped responding · reloading A0 and A1" +
          (retryLimit ? " · restart " + (restarts + 1) + "/" + retryLimit : "");
        log(message);
        set("foot", message);
        onRecovery?.(message);
        try {
          const next = await detectPhone(false);
          if (next.io !== previous.io || next.asic !== previous.asic)
            throw Error("Connected phone no longer matches UPP " + fmt(previous.asic, 4));
          for (const file of files) {
            log("Reloading " + file.name);
            await transferPhoneLoader(next, file);
          }
        } catch (recoveryError) {
          if (io === previous.io) invalidate("Detect phone again");
          const message = "Automatic loader recovery failed · " + recoveryError.message +
            " · Restart the phone and read UPP ID again.";
          onRecovery?.(message);
          throw Error(message, { cause: recoveryError });
        }
        const retry = retryLimit && !stopped();
        const ready = retry ? "Shell restored · retrying " + title :
          "Shell restored · operation stopped, not retried";
        log(ready, "OK");
        if (onRecovery) onRecovery(ready);
        else error(Error(title + " interrupted · " + ready));
        if (!retry) return;
      }
    }
  });
}
el("boot").onclick = () =>
  phoneAction("Detect ASIC", () => detectPhone());
el("query").onchange = refresh;
el("raw").onclick = () =>
  run("Raw query", async () => {
    const cmd = Number(el("query").value);
    let reply;
    if (cmd === 119 && loader) {
      try {
        await loader.receive(0);
      } catch (e) {
        if (io) invalidate("Detect phone again");
        throw e;
      }
      reply = hex([loader.bus, 0x72]);
    } else if (cmd === 5 || cmd === 10) {
      const view = await io.control(cmd, 0, cmd === 5 ? 2 : 1);
      reply = hex(
        new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
      );
    } else throw Error("Flash mode required");
    set("rawResult", fmt(cmd, 2) + " → " + reply);
    log(el("rawResult").textContent, "USB");
  });
