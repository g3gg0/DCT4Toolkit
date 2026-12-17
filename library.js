"use strict";
const library = [];
const decodeFia = (data) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer;
function addFile(name, buffer, local = false) {
  const f = parseFIA(name, buffer);
  const kind = f.type === 0xa0 ? "second" : "flash";
  library.push({
    ...f,
    kind,
    key: String(library.length),
    size: buffer.byteLength,
    buffer,
    local,
  });
}
if (typeof catalog !== "undefined") {
  for (const [name, encoded] of Object.entries(catalog)) {
    try {
      addFile(
        name,
        decodeFia(encoded),
        true,
      );
    } catch (e) {
      log(name + " · " + e.message, "NOTICE");
    }
  }
}
for (const { name, arch, ids, sha256, data } of shellInventory) {
  try {
    const buffer = decodeFia(data);
    const file = parseFIA(name, buffer);
    if (file.type !== 0xa1 || !ids.every((id) => file.asics.includes(parseInt(id, 16))))
      throw Error("Shell loader does not match its catalog entry");
    library.push({
      ...file, arch, ids, sha256, buffer, size: buffer.byteLength,
      kind: "shell", key: "shell:" + name, local: true,
    });
  } catch (e) {
    log(name + " · " + e.message, "NOTICE");
  }
}
function selected() {
  return library.find((file) => file.key === el("fia").value);
}
function shellFilter() {
  const picker = el("shellUpp");
  const previous = picker.dataset.preview || "";
  const ids = new Set(library.flatMap((file) => file.asics));
  if (loader?.asic != null) ids.add(loader.asic);
  const choices = Array.from(ids)
    .sort((a, b) => a - b)
    .map((id) => new Option("0x" + fmt(id, 4), id));
  picker.replaceChildren(new Option("All IDs", ""), ...choices);
  picker.disabled = loader?.asic != null;
  picker.value = picker.disabled ? String(loader.asic) : previous;
  return picker.value === "" ? null : Number(picker.value);
}
el("shellUpp").onchange = () => {
  el("shellUpp").dataset.preview = el("shellUpp").value;
  el("search").value = "";
  renderFiles();
};
function candidateReason(file, id) {
  if (!file) return "No matches for this selection";
  if (id == null) return "Select a UPP ID or read it from the phone";
  if (!file.asics.includes(id)) return "UPP ID does not match";
  if (file.type === 0xa0)
    return loader?.stage > 0 ? "Second boot complete" : "A0 · UPP ID matches";
  if (!loader?.config)
    return "A1 · UPP ID matches; check the flash ID after second boot";
  const chip = loader.matchingFlashChip(file);
  return chip
    ? "A1 · UPP ID and flash ID " + fmt(chip.id) + " match"
    : "A1 · No matching flash ID";
}
function renderFiles() {
  const picker = el("fia");
  const old = selected();
  const pattern = el("search").value.trim().toLowerCase().replace(/^0x/, "");
  const id = shellFilter();
  const files = library;
  const visible = files.filter((file) => {
    const terms = [
      file.name,
      file.arch ?? "",
      ...file.asics.map((n) => fmt(n, 4)),
    ];
    if (!terms.some((term) => term.toLowerCase().includes(pattern)))
      return false;
    if (id != null && !file.asics.includes(id)) return false;
    if (loader?.asic == null) return true;
    if (loader.stage >= 1) return loader.supportsA1(file);
    return loader.matches(file) || loader.pendingFile === file;
  });
  const groups = [];
  for (const [kind, label] of [
    ["second", "A0 · Second Boot"],
    ["flash", "A1 · Stock Flash Loader"],
    ["shell", "A1 · Shell Loader"],
  ]) {
    const filesInGroup = visible.filter((file) => file.kind === kind);
    if (!filesInGroup.length) continue;
    const group = document.createElement("optgroup");
    group.label = label;
    filesInGroup.sort((a, b) => a.name.localeCompare(b.name));
    for (const file of filesInGroup) {
      const suffix = file.local === false ? " · Import" : "";
      group.append(new Option(file.name + suffix, file.key));
    }
    groups.push(group);
  }
  picker.replaceChildren(...groups);
  const preferred = active === "shell" && loader?.stage === 1
    ? visible.find((file) => file.kind === "shell")
    : null;
  if (visible.includes(old)) picker.value = old.key;
  else if (visible.includes(loader?.confirmed[1])) picker.value = loader.confirmed[1].key;
  else if (preferred) picker.value = preferred.key;
  else if (picker.options.length) picker.selectedIndex = 0;
  set("summary", visible.length + " / " + files.length);
  set(
    "source",
    library.filter((f) => f.local).length +
      " local FIA files available · " +
      library.filter((f) => f.local === false).length +
      " imported",
  );
  showFile();
}
function renderFileDetails(file) {
  const info = file
    ? file.name + " · " + (file.size == null ? "Missing" : file.size + " B")
    : "No matching file. Change the filters or import more FIA files.";
  set(
    "fiaFileInfo",
    info +
      (file?.sections
        ? "\n" + fmt(file.type, 2) + " · Header " + file.end + " B"
        : ""),
  );
  set("fiaHash", file?.sha256 ? "SHA-256 · " + file.sha256 : "");
  const rows = el("fiaHeaderRows");
  rows.replaceChildren();
  el("fiaHeader").hidden = !file?.sections;
  if (!file?.sections) return;
  function addRow(name, value, raw, id) {
    const row = rows.insertRow();
    row.insertCell().textContent = name;
    if (id !== undefined) row.cells[0].title = "ID " + fmt(id, 2);
    row.insertCell().textContent = value;
    row.insertCell().textContent = raw;
  }
  const known = {
    0xc2: ["Platform", () => file.platform],
    0xc3: ["Algorithm", () => file.algorithm],
    0xc8: ["Erase area"],
    0xc9: ["VPP"],
    0xca: ["VCC"],
    0xcb: ["HW config byte"],
    0xcc: ["HW config offset"],
    0xcd: ["2nd boot speed"],
    0xce: ["Algorithm speed"],
    0xcf: ["Program speed"],
    0xd0: ["Secret info"],
    0xd1: ["Message read speed"],
    0xd3: ["Claudia info"],
    0xd4: ["ASIC IDs", () => file.asics.map((id) => fmt(id, 4)).join(" ")],
    0xd5: ["VCC off time"],
    0xd8: [
      "Revision",
      (bytes) => (bytes.length === 2 ? hex(bytes).replace(" ", "") : ""),
    ],
    0xd9: ["Program options"],
    0xda: ["FPS8 options"],
    0xdb: [
      "Version",
      (bytes) =>
        bytes.length === 3 ? Array.from(bytes, (b) => fmt(b, 2)).join(".") : "",
    ],
    0xde: ["FPS8 timeouts"],
    0xdf: ["MM bus config"],
    0xe0: ["MM open config"],
    0xe1: ["MM part config"],
    0xe3: ["MM program config"],
  };
  for (const [id, bytes] of file.sections) {
    const [name, decode] = known[id] ?? [fmt(id, 2)];
    addRow(name, decode?.(bytes) ?? "", hex(bytes), id);
  }
  if (file.flash && file.kind === "flash")
    addRow(
      "Flash IDs",
      [...file.flash].map((id) => fmt(id)).join(" ") || "No flash IDs listed",
      "",
    );
}
function showFile() {
  const f = selected();
  button(
    "load",
    loader?.stage === 2
      ? "A1 active"
      : loader?.stage === 1
        ? "Load A1"
        : "Load A0",
  );
  const info = f?.kind === "shell" ? f : null;
  el("load").disabled = busy || !loader?.matches(f);
  el("saveFia").disabled = !f?.buffer;
  renderFileDetails(f);
  shell.refresh();

  if (info) {
    const status =
      loader?.liveShell === info.name
        ? "A1 · Live shell active"
        : loader?.stage === 2
          ? "A1 · Compatible · Detect the phone again before switching"
          : valueForShell(info);
    set("shellReason", status);
    set("hint", status);
    return;
  }
  const value = el("shellUpp").value;
  set(
    "shellReason",
    loader?.stage === 2 && f === loader.confirmed[1]
      ? "A1 · Selected loader active"
      : candidateReason(f, value === "" ? null : Number(value)),
  );
  set(
    "hint",
    !loader
      ? "Detect the ASIC first."
      : loader.stage === 2
        ? "Detecting again starts a new session."
        : loader.matches(f)
          ? "Starts the selected file on the phone."
          : loader.stage === 1
            ? "A1 must match the ASIC and flash ID."
            : "A0 must match the ASIC ID.",
  );
}
function valueForShell(file) {
  return loader?.stage === 1 && loader.supportsA1(file)
    ? "A1 · Shell Loader · UPP ID matches"
    : "A1 · Shell Loader · Start after a matching A0";
}
el("fia").onchange = showFile;
el("search").oninput = renderFiles;
el("saveFia").onclick = () => download(selected().name, selected().buffer);
el("import").onclick = () => el("files").click();
async function importFiles(files) {
  const count = library.length;
  for (const f of files) {
    try {
      if (library.some((entry) => entry.kind === "shell" &&
          entry.name.toLowerCase() === f.name.toLowerCase())) {
        log(f.name + " · Shell loader is already in the local catalog");
        continue;
      }
      addFile(f.name, await f.arrayBuffer());
    } catch (e) {
      error(Error(f.name + " · " + e.message));
    }
  }
  el("search").value = "";
  renderFiles();
  log(library.length - count + " FIA files imported");
}
el("files").onchange = async (e) => {
  await importFiles(Array.from(e.target.files));
  e.target.value = "";
};
el("load").onclick = () => {
  const f = selected();
  if (!loader?.matches(f)) return;
  return phoneAction("Transferring " + f.name, async () => {
    const current = loader;
    await current.load(f, showLoaderStages);
    if (loader !== current) throw Error("Loader session changed");
    mode = current.liveShell ? "Flash · A1 · Shell" : "Flash · " + fmt(f.type, 2);
    el("search").value = "";
    log(f.name + " · startup confirmed", "OK");
  });
};

let trace = null;
const labels = Array.from({ length: 81 }, (_, i) =>
  i < 16
    ? "R" + i
    : i === 16
      ? "CPSR"
      : "0x" +
        fmt(i < 65 ? 0x600c800 + (i - 17) * 4 : 0x6100000 + (i - 65) * 2),
);
function showRow() {
  const i = Number(el("row").value);
  el("prev").disabled = !trace || i === 0;
  el("next").disabled = !trace || i >= trace.rows.length - 1;
  if (!trace) return;
  const row = trace.rows[i];
  set(
    "info",
    i +
      1 +
      " / " +
      trace.rows.length +
      " · PC " +
      fmt(row[15]) +
      " · Delay " +
      trace.delay +
      " · " +
      (trace.little ? "Little" : "Big") +
      " Endian",
  );
  const previous = trace.rows[i - 1];
  const changes = [];
  const cells = row.map((v, j) => {
    const cell = document.createElement("div"),
      key = document.createElement("span");
    key.textContent = labels[j];
    cell.append(key, fmt(v));
    if (previous && previous[j] !== v) {
      cell.className = "changed";
      changes.push(labels[j].padEnd(12) + fmt(previous[j]) + " → " + fmt(v));
    }
    return cell;
  });
  set(
    "shellChanges",
    previous ? changes.join("\n") || "No changes" : "First snapshot",
  );
  el("regs").replaceChildren(...cells.slice(0, 17));
  el("hw").replaceChildren(...cells.slice(17));
}
el("row").oninput = showRow;
el("prev").onclick = () => {
  el("row").stepDown();
  showRow();
};
el("next").onclick = () => {
  el("row").stepUp();
  showRow();
};
el("openTrace").onclick = () => el("trace").click();
async function openTrace(file) {
  if (!file) return;
  try {
    const next = parseTrace(await file.arrayBuffer());
    if (!next.rows.length) throw Error("Buffer contains no snapshots");
    trace = next;
    el("row").max = trace.rows.length - 1;
    el("row").value = 0;
    el("viewer").hidden = el("csv").disabled = false;
    el("placeholder").hidden = el("notice").hidden = true;
    showRow();
    log(file.name + " · " + trace.rows.length + " Snapshots", "TRACE");
  } catch (e) {
    error(e);
  }
}
el("trace").onchange = async (e) => {
  await openTrace(e.target.files[0]);
  e.target.value = "";
};
el("csv").onclick = () => {
  const csv = [
    labels.join(","),
    ...trace.rows.map((r) => r.map((v) => "0x" + fmt(v)).join(",")),
  ].join("\r\n");
  download("ufs-register.csv", csv, "text/csv");
};
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const list = Array.from(e.dataTransfer.files);
  if (!list.length) return;
  if (active === "shell" && shell.page === "timer") timerTrace.open(list[0]);
  else if (active === "shell" && shell.page === "dump") shell.open(list[0]);
  else if (active === "shell" && shell.page === "trace") openTrace(list[0]);
  else if (active === "memory" && list.every((f) => /\.bin$/i.test(f.name)))
    memoryView.loadFiles(list).catch(error);
  else if (list.every((f) => /\.fia$/i.test(f.name))) {
    if (active !== "shell") tab("phone");
    importFiles(list);
  } else {
    tab("trace");
    openTrace(list[0]);
  }
});
showRow();
refresh();
if (navigator.usb) {
  set("foot", "WebUSB ready");
  log("WebUSB available · " + library.length + " local FIA loaders");
  navigator.usb.addEventListener("disconnect", (e) => {
    if (e.device !== device) return;
    device = io = null;
    invalidate("Offline");
    log("USB device removed · selection saved", "NOTICE");
    refresh();
  });
  navigator.usb.addEventListener("connect", () => restore().catch(error));
  restore().catch(error);
} else {
  set("foot", "WebUSB unavailable");
  error(Error("WebUSB unavailable. Open in Edge."));
}
