"use strict";
const shell = (() => {
  const profiles = new Map([
    [0x1120, "ASIC 2"],
    [0x2031, "ASIC 2"],
    [0x1052, "ASIC 7 · TIKU"],
    [0x2051, "ASIC 7 · TIKU"],
    [0x3040, "ASIC 11"],
  ]);
  const menu = document.querySelectorAll("[data-shell]");
  let page = "phone";
  for (const item of menu)
    item.onclick = () => {
      page = item.dataset.shell;
      tab("shell");
    };
  const commands = document.querySelectorAll("#shellCommands [data-command]");
  let owner = null;
  let readAddress = 0, readLength = 64;
  let following = false;
  let showLive = false;
  let previousRead = null;
  const profile = () => asicProfiles.get(loader?.asic);
  const regions = () => profile()?.regions ?? [];
  const regionAt = (start) => regions().find(r => start >= r.base && start < r.base + r.length);
  const byId = (id) => regions().find(r => r.id === id);
  const readControls = new Set(["address", "length", "read", "live"]);
  const liveCommand = (key) => readControls.has(key) || byId(key)?.kind === "MMIO";
  function inLiveShell() {
    return device?.opened && loader?.io === io && !!loader?.liveShell;
  }
  function output(label, result) {
    set("shellOutputMode", "Live · UPP " + fmt(loader.asic, 4));
    set("shellOutputTitle", label);
    set("shellResult", result);
    el("shellOutput").hidden = false;
    el("shellOutput").scrollIntoView?.({ block: "nearest" });
  }
  function readRange(start, length) {
    const stop = start + length;
    if (!Number.isInteger(length) || length < 1 || length > 4096)
      throw Error("Read length must be 1–4096 bytes");
    if (stop > 0x100000000) throw Error("Read range exceeds the 32-bit address space");
    const region = regions().find(r => r.kind === "MMIO" && start < r.base + r.length && stop > r.base);
    if (region && (start < region.base || stop > region.base + region.length || start % 2 || length % 2))
      throw Error("Select an even address and length within one register block");
    return !!region;
  }
  function resetLiveResult() {
    previousRead = null;
    el("liveHex").replaceChildren();
    set("liveStatus", "Ready");
    renderRegisters();
  }
  function renderRegisters(snapshot) {
    const region = byId(el("liveRegion").value);
    const panel = el("liveRegisters");
    panel.hidden = !region?.registers?.length;
    const rows = el("liveRegisterRows");
    const expanded = new Set(Array.from(rows.querySelectorAll("details[open]"), row => row.id));
    rows.replaceChildren();
    if (panel.hidden) return;
    set("liveRegisterTitle", region.label + " · Named registers");
    for (const reg of region.registers) {
      const addr = region.base + reg.offset;
      const width = reg.width ?? region.width;
      const offset = addr - (snapshot?.start ?? 0);
      const value = snapshot && offset >= 0 && offset + width <= snapshot.bytes.length
        ? snapshot.bytes.subarray(offset, offset + width).reduce((sum, byte) => sum * 256 + byte, 0)
        : null;
      const row = document.createElement("details");
      row.id = "liveReg" + fmt(addr);
      row.open = expanded.has(row.id);
      const summary = document.createElement("summary");
      summary.textContent = `${fmt(addr)}  ${reg.name}  ·  ${width * 8}-bit  ·  ${value === null ? "—" : fmt(value, width * 2)}`;
      row.append(summary);
      const fields = document.createElement("ul");
      for (const { lsb, width, name } of reg.fields ?? []) {
        const field = document.createElement("li");
        const bits = width === 1 ? String(lsb) : `${lsb + width - 1}:${lsb}`;
        const decoded = value === null ? "—" : "0x" + fmt(Math.floor(value / 2 ** lsb) % 2 ** width, Math.ceil(width / 4));
        field.textContent = `[${bits}] ${name}: ${decoded}`;
        fields.append(field);
      }
      if (fields.childElementCount) row.append(fields);
      const jump = document.createElement("button");
      jump.textContent = "Read register";
      jump.disabled = busy;
      jump.onclick = () => {
        el("liveAddress").value = fmt(addr);
        el("liveLength").value = width;
        el("liveWidth").value = width;
        syncRegion();
        resetLiveResult();
        return watchMemory(false);
      };
      row.append(jump);
      rows.append(row);
    }
  }
  function drawLive(start, bytes, compare = true) {
    const old = compare && previousRead?.start === start && previousRead.bytes.length === bytes.length
      ? previousRead.bytes : null;
    const width = Number(el("liveWidth").value);
    const content = document.createDocumentFragment();
    let changes = 0;
    for (let i = 0; i < bytes.length; i += 16) {
      const row = bytes.subarray(i, i + 16);
      content.append(fmt(start + i) + "  ");
      for (let j = 0; j < row.length; j++) {
        const value = fmt(row[j], 2);
        if (old && old[i + j] !== row[j]) {
          const mark = document.createElement("mark");
          mark.textContent = value;
          mark.title = "Was " + fmt(old[i + j], 2);
          content.append(mark);
          changes++;
        } else content.append(value);
        if ((j + 1) % width === 0 || j + 1 === row.length) content.append(" ");
      }
      const ascii = Array.from(row, byte => byte >= 32 && byte < 127
        ? String.fromCharCode(byte) : ".").join("");
      content.append(" ".repeat((16 - row.length) * 2 + 16 / width - Math.ceil(row.length / width) + 2) + ascii + "\n");
    }
    el("liveHex").replaceChildren(content);
    previousRead = { start, bytes };
    renderRegisters(previousRead);
    if (compare) set("liveStatus", bytes.length + " B · " + changes + " changed · " + new Date().toLocaleTimeString());
  }
  function watchMemory(repeat) {
    if (busy || !inLiveShell()) return;
    try {
      const start = address("liveAddress");
      const length = el("liveLength").valueAsNumber;
      const halfwords = readRange(start, length);
      const region = regionAt(start);
      if (repeat && (region?.kind !== "RAM" || start + length > region.base + region.length))
        throw Error("Auto-refresh is only available within a described RAM region");
      const current = loader;
      following = repeat;
      return phoneAction("Live Memory · 0x" + fmt(start), async () => {
        try {
          do {
            const bytes = await current.readShell(start, length, halfwords);
            if (loader !== current) throw Error("Loader session changed");
            drawLive(start, bytes);
            if (following && active === "shell" && page === "phone")
              await pause(750);
            else break;
          } while (following && active === "shell" && page === "phone");
        } finally {
          following = false;
        }
        if (repeat) set("liveStatus", "Paused · " + length + " B");
      });
    } catch (e) {
      set("liveStatus", e.message);
    }
  }
  el("liveRefresh").onclick = () => watchMemory(false);
  el("liveStart").onclick = () => watchMemory(true);
  el("liveStop").onclick = () => {
    following = false;
    el("liveStop").disabled = true;
    set("liveStatus", "Pausing after the current read");
  };
  function selectRegion(region) {
    el("liveRegion").value = region.id;
    el("liveAddress").value = fmt(region.base);
    el("liveWidth").value = region.width ?? 1;
    el("liveLength").value = Math.min(region.length, 64);
    resetLiveResult();
  }
  function syncRegion() {
    const text = el("liveAddress").value.trim();
    const region = /^(?:0x)?[0-9a-f]{1,8}$/i.test(text) ? regionAt(parseInt(text, 16)) : null;
    el("liveRegion").value = region?.id ?? "";
  }
  el("liveRegion").onchange = () => {
    const region = byId(el("liveRegion").value);
    if (region) selectRegion(region);
  };
  for (const key of ["liveAddress", "liveLength"])
    el(key).oninput = () => {
      syncRegion();
      resetLiveResult();
    };
  el("liveWidth").onchange = () => {
    if (previousRead) drawLive(previousRead.start, previousRead.bytes, false);
  };
  for (const key of ["liveAddress", "liveLength"])
    el(key).onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        return watchMemory(false);
      }
    };
  for (const [key, direction] of [["livePrev", -1], ["liveNext", 1]])
    el(key).onclick = () => {
      try {
        const length = el("liveLength").valueAsNumber;
        const start = address("liveAddress");
        const next = start + direction * length;
        if (!Number.isInteger(next) || next < 0 || next > 0xffffffff)
          throw Error("No next page in that direction");
        const region = regionAt(start);
        if (region && (next < region.base || next + length > region.base + region.length))
          throw Error("End of region; choose another address to leave it");
        readRange(next, length);
        el("liveAddress").value = fmt(next);
        el("liveAddress").oninput();
        return watchMemory(false);
      } catch (e) {
        set("liveStatus", e.message);
      }
    };
  function liveRead(key, label) {
    try {
      if (key === "live") {
        showLive = true;
        el("liveMemory").hidden = false;
        el("shellOutput").hidden = true;
        el("liveAddress").focus();
        return;
      }
      if (key === "address") {
        const value = window.prompt("Read address (hex)", "0x" + fmt(readAddress));
        if (value === null) return;
        if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(value.trim())) throw Error("Invalid hex address");
        readAddress = parseInt(value, 16);
        return output(label, "Address 0x" + fmt(readAddress));
      }
      if (key === "length") {
        const value = window.prompt("Read bytes (1–4096)", String(readLength));
        if (value === null) return;
        if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(value.trim()) ||
            Number(value) < 1 || Number(value) > 4096)
          throw Error("Read length must be 1–4096 bytes");
        readLength = Number(value);
        return output(label, readLength + " bytes");
      }
      const region = byId(key);
      const start = key === "read" ? readAddress : region.base;
      const length = key === "read" ? readLength : region.length;
      const halfwords = readRange(start, length);
      const current = loader;
      return phoneAction(label + " · 0x" + fmt(start), async () => {
        el("shellOutput").hidden = true;
        const data = await current.readShell(start, length, halfwords);
        if (loader !== current) throw Error("Loader session changed");
        const lines = [data.length + " B · " + (halfwords ? "16-bit registers" : "byte read")];
        for (let i = 0; i < data.length; i += 16)
          lines.push(fmt(start + i) + "   " + hex(data.subarray(i, i + 16)));
        output(label, lines.join("\n"));
        log(label + " · 0x" + fmt(start) + " · " + lines[0], "OK");
      });
    } catch (e) {
      output(label, e.message);
    }
  }
  for (const item of commands)
    item.onclick = () => {
      const key = item.dataset.command;
      if (busy || !inLiveShell() || !liveCommand(key)) return;
      if (page !== "phone") {
        page = "phone";
        tab("shell");
      }
      return liveRead(key, item.textContent);
    };
  function refresh() {
    const live = inLiveShell();
    const current = live ? loader : null;
    if (owner !== current) {
      owner = current;
      readAddress = profile()?.ramBase ?? 0;
      readLength = 64;
      el("shellOutput").hidden = true;
      set("shellResult", "");
      showLive = false;
      el("liveAddress").value = fmt(readAddress);
      el("liveLength").value = 64;
      el("liveWidth").value = 1;
      el("liveRegion").replaceChildren(new Option("Custom address", ""),
        ...regions().map(r => new Option(r.label, r.id)));
      set("liveMapTitle", "Memory map" + (live ? " · UPP " + fmt(loader.asic, 4) : ""));
      el("liveMap").replaceChildren(...regions().map(r => {
        const button = document.createElement("button");
        button.textContent = r.label + " · " + fmt(r.base) + "–" + fmt(r.base + r.length - 1);
        button.onclick = () => {
          if (busy) return;
          selectRegion(r);
          return watchMemory(false);
        };
        return button;
      }));
      syncRegion();
      resetLiveResult();
    }
    el("liveMemory").hidden = !live || !showLive || active !== "shell" || page !== "phone";
    for (const key of ["liveRegion", "liveAddress", "liveLength", "liveWidth", "liveRefresh", "liveStart", "livePrev", "liveNext"])
      el(key).disabled = busy || !live;
    for (const button of document.querySelectorAll("#liveMap button, #liveRegisterRows button"))
      button.disabled = busy;
    el("liveStop").disabled = !following;
    timerTrace.refreshUpload();
    for (const item of commands)
      item.disabled = busy || !(live && liveCommand(item.dataset.command));
    set("commandStatus", live ? "Live · read only" : "Inactive");
    for (const item of menu)
      item.setAttribute("aria-pressed", String(item.dataset.shell === page));
    if (active !== "shell") return;
    const preview = el("shellUpp").value;
    const id = loader?.asic ?? (preview === "" ? null : Number(preview));
    set(
      "shellProfile",
      id == null
        ? "UPP pending"
        : (loader ? "" : "Preview · ") +
            (profiles.get(id) ?? "UPP " + fmt(id, 4)),
    );
    el("shellBoot").disabled = el("boot").disabled;
    el("shellSecond").disabled = loader?.stage !== 0 || el("load").disabled;
    el("shellThird").disabled = loader?.stage !== 1 || el("load").disabled;
    set("shellState", mode);
  }
  el("shellBoot").onclick = () => el("boot").click();
  for (const key of ["shellSecond", "shellThird"])
    el(key).onclick = () => { if (!el(key).disabled) return el("load").onclick(); };
  const pageSize = 256;
  let bytes,
    base = 0,
    start = 0,
    end = 0,
    offset = 0,
    request = 0,
    hit = -1;
  function show() {
    const width = Number(el("dumpWidth").value);
    const little = el("dumpOrder").value === "le";
    el("dumpOrder").disabled = width === 1;
    if (!bytes) return;
    const stop = Math.min(end, offset + pageSize);
    const rows = [];
    for (let i = offset; i < stop; i += 16) {
      const line = bytes.subarray(i, Math.min(stop, i + 16));
      const groups = [];
      for (let j = 0; j < line.length; j += width) {
        const part = line.slice(j, j + width);
        if (little) part.reverse();
        groups.push(Array.from(part, (b) => fmt(b, 2)).join(""));
      }
      const ascii = Array.from(line, (b) =>
        b >= 32 && b < 127 ? String.fromCharCode(b) : ".",
      ).join("");
      rows.push(
        fmt(base + i) +
          "   " +
          groups.join(" ").padEnd(32 + 16 / width) +
          "  " +
          ascii,
      );
    }
    set("dumpHex", rows.join("\n"));
    set(
      "dumpPage",
      fmt(base + offset) +
        "–" +
        fmt(base + stop - 1) +
        " · " +
        (end - start) +
        " B selected",
    );
    el("dumpPrev").disabled = offset === start;
    el("dumpNext").disabled = stop === end;
    if (el("dumpFind").disabled)
      el("dumpPrev").disabled = el("dumpNext").disabled = true;
    el("dumpSave").disabled = el("dumpFind").disabled;
  }
  function address(key) {
    const text = el(key).value.trim();
    if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(text))
      throw Error("Invalid hex address");
    return parseInt(text, 16);
  }
  function selectRange() {
    const origin = address("dumpBase");
    const first = address("dumpStart") - origin;
    const length = el("dumpLength").valueAsNumber;
    if (
      origin + bytes.length > 0x100000000 ||
      first < 0 ||
      !Number.isInteger(length) ||
      length < 1 ||
      first + length > bytes.length
    )
      throw Error("Range outside the dump");
    base = origin;
    start = offset = first;
    end = first + length;
    hit = -1;
    el("dumpFind").disabled = false;
    set("dumpResult", "");
    show();
  }
  async function open(file) {
    if (!file) return;
    const token = ++request;
    try {
      if (!file.size || file.size > 0x100000000)
        throw Error("Invalid file size");
      const data = new Uint8Array(await file.arrayBuffer());
      if (token !== request) return;
      bytes = data;
      el("dumpBase").value = el("dumpStart").value = "00000000";
      el("dumpLength").value = data.length;
      el("dumpRead").disabled = el("dumpFind").disabled = false;
      set("dumpName", file.name + " · " + data.length + " B");
      el("notice").hidden = true;
      selectRange();
    } catch (e) {
      if (token === request) error(e);
    }
  }
  el("dumpOpen").onclick = () => el("dumpFile").click();
  el("dumpFile").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    return open(file);
  };
  for (const key of ["dumpBase", "dumpStart", "dumpLength"])
    el(key).oninput = () => {
      el("dumpSave").disabled = el("dumpFind").disabled = true;
      el("dumpPrev").disabled = el("dumpNext").disabled = true;
      set("dumpResult", "Select Show range to apply the selection");
    };
  el("dumpRead").onclick = () => {
    try {
      selectRange();
    } catch (e) {
      set("dumpResult", e.message);
    }
  };
  el("dumpPrev").onclick = () => {
    offset -= pageSize;
    show();
  };
  el("dumpNext").onclick = () => {
    offset += pageSize;
    show();
  };
  el("dumpWidth").onchange = el("dumpOrder").onchange = show;
  el("dumpSave").onclick = () =>
    download(
      "dct4-" + fmt(base + start) + "-" + fmt(base + end - 1) + ".bin",
      bytes.subarray(start, end),
    );
  el("dumpPattern").oninput = () => {
    hit = -1;
    set("dumpResult", "");
  };
  el("dumpFind").onclick = () => {
    const pattern = el("dumpPattern").value.replace(/\s/g, "");
    if (!/^(?:[\da-f]{2})+$/i.test(pattern))
      return set("dumpResult", "Enter complete hex bytes");
    const needle = Uint8Array.from(pattern.match(/../g), (s) =>
      parseInt(s, 16),
    );
    const area = bytes.subarray(start, end);
    let pos = area.indexOf(needle[0], hit + 1);
    while (pos >= 0 && pos + needle.length <= area.length) {
      if (needle.every((b, i) => area[pos + i] === b)) {
        hit = pos;
        offset = start + Math.floor(pos / pageSize) * pageSize;
        show();
        set("dumpResult", "Match at 0x" + fmt(base + start + pos));
        return;
      }
      pos = area.indexOf(needle[0], pos + 1);
    }
    set(
      "dumpResult",
      hit < 0 ? "No match" : "End reached · search again from the start",
    );
    hit = -1;
  };
  show();
  return {
    get page() {
      return page;
    },
    refresh,
    open,
  };
})();
