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
const records = [];
function append(entry) {
  if (!el("wire")?.checked && ["TX", "RX"].includes(entry.type)) return;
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
