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
  let simulation = null;
  function inSimulation() {
    return (
      device instanceof EmulatedTwister &&
      device.opened &&
      loader?.io === io &&
      loader?.stage === 2 &&
      !!loader.simulatedShell
    );
  }
  for (const item of commands)
    item.onclick = () => {
      if (busy || !inSimulation() || !simulation) return;
      if (item.dataset.command === "run") {
        page = "timer";
        tab("shell");
        el("timerCode").focus();
        return;
      }
      if (page !== "phone") {
        page = "phone";
        tab("shell");
      }
      const label = item.textContent;
      set("simTitle", label);
      try {
        const result = simulation.command(item.dataset.command);
        set("simResult", result);
        log(label + " · " + result.split("\n")[0], "SIM");
      } catch (e) {
        set("simResult", e.message);
      }
      el("simOutput").hidden = false;
      el("simOutput").scrollIntoView?.({ block: "nearest" });
    };
  function refresh() {
    const enabled = inSimulation();
    if (!enabled || simulation?.owner !== loader) {
      simulation = enabled ? new ShellDemo(loader) : null;
      el("simOutput").hidden = true;
      set("simResult", "");
    }
    for (const item of commands) item.disabled = !enabled || busy;
    set("commandStatus", enabled ? "Emulation active" : "Inactive");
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
    set("shellState", loader?.simulatedShell ? "Shell simulated" : mode);
  }
  el("shellBoot").onclick = () => el("boot").click();
  el("shellSecond").onclick = el("shellThird").onclick = () =>
    el("load").click();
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
