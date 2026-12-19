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
  let owner = null;
  let following = false;
  let previousRead = null;
  let cbusClockOwner = null;
  let cbusScanStopped = false;
  const profile = () => asicProfiles.get(loader?.asic);
  const regions = () => profile()?.regions ?? [];
  const regionAt = (start) => regions().find(r => start >= r.base && start < r.base + r.length);
  const byId = (id) => regions().find(r => r.id === id);
  function inLiveShell() {
    return device?.opened && loader?.io === io && !!loader?.liveShell;
  }
  function address(key) {
    const text = el(key).value.trim();
    if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(text))
      throw Error("Invalid hex address");
    return parseInt(text, 16);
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
            if (following && active === "shell" && page === "dump")
              await pause(750);
            else break;
          } while (following && active === "shell" && page === "dump");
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
  function refresh() {
    const live = inLiveShell();
    el("cpIdentify").disabled = busy || !live || loader.asic !== 0x1120 ||
      loader.liveShell !== "u_shell_v5.fia";
    el("cpScan").disabled = el("cpIdentify").disabled;
    for (const id of ["cbusRead","cbusDevice","cbusRegister","cbusCount","uemUnlockRead"])
      el(id).disabled = el("cpIdentify").disabled;
    if (active !== "shell" || page !== "dump") following = false;
    set("liveMode", live ? "Live Memory" : "Connect via UPP & Loader");
    const current = live ? loader : null;
    if (owner !== current) {
      owner = current;
      cbusClockOwner = null;
      el("cbusScanTable").hidden = true;
      set("cbusScanStatus","Load flash FAID before scanning.");
      el("liveAddress").value = fmt(profile()?.ramBase ?? 0);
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
    el("cbusScan").disabled = el("cbusRead").disabled || !cbusClockOwner || cbusClockOwner !== current;
    for (const key of ["liveRegion", "liveAddress", "liveLength", "liveWidth", "liveRefresh", "liveStart", "livePrev", "liveNext"])
      el(key).disabled = busy || !live;
    for (const button of document.querySelectorAll("#liveMap button, #liveRegisterRows button"))
      button.disabled = busy;
    el("liveStop").disabled = !following;
    timerTrace.refreshUpload();
    executePanel.refresh();
    for (const item of menu)
      item.setAttribute("aria-pressed", String(item.dataset.shell === page));
    if (active !== "shell") return;
    const preview = el("shellUpp")?.value ?? "";
    const id = loader?.asic ?? (preview === "" ? null : Number(preview));
    set(
      "shellProfile",
      id == null
        ? "UPP pending"
        : (loader ? "" : "Preview · ") +
            (profiles.get(id) ?? "UPP " + fmt(id, 4)),
    );
    if (el("boot"))
    {
        el("shellBoot").disabled = el("boot").disabled;
        el("shellSecond").disabled = (loader?.stage !== 0) || (el("load").disabled);
        el("shellThird").disabled = (loader?.stage !== 1) || (el("load").disabled);
    }
    set("shellState", mode);
  }
  if (el("boot")) el("shellBoot").onclick = () => el("boot").click();
  el("cbusCount").oninput = () => {
    const count=el("cbusCount").valueAsNumber;
    set("cbusWidth",Number.isInteger(count) && count>=0 && count<=31
      ? "Estimated width: "+(count+1)+" bits (count + 1)" : "");
  };
  el("cbusCount").oninput();
  el("cbusRead").onclick = () => {
    if (el("cbusRead").disabled) return;
    const fields=["cbusDevice","cbusRegister","cbusCount"].map(el);
    if (fields.some(input=>!input.value || !input.validity.valid)) {
      set("cbusResult","Enter device 0–7, register 0–31 and count code 0–31.");
      return;
    }
    const [device,register,count]=fields.map(input=>input.valueAsNumber);
    return performCbusRead(device,register,count);
  };
  el("uemUnlockRead").onclick=()=>performCbusRead(1,0x1a,15,{loadFaid:true});
  el("cbusScanStop").onclick=()=>{
    cbusScanStopped = true;
    el("cbusScanStop").disabled = true;
  };
  el("cbusScan").onclick=()=>{
    if (el("cbusScan").disabled) return;
    const countField=el("cbusCount");
    const count=countField.valueAsNumber;
    if (!Number.isInteger(count) || !countField.validity.valid) {
      set("cbusScanStatus","Enter count code 0–31 before scanning.");
      return;
    }
    const table=el("cbusScanTable");
    const stop=el("cbusScanStop");
    return phoneAction("CBUS device scan",async current=>{
      cbusScanStopped=false;
      const devices=8, registers=32, total=devices*registers;
      table.tHead.replaceChildren();
      const row=table.tHead.insertRow();
      for (let i=0; i<=devices; i++) {
        const cell=document.createElement("th");
        cell.scope="col";
        cell.textContent=i===0?"Register":"Device "+(i-1);
        row.append(cell);
      }
      const body=table.tBodies[0];
      body.replaceChildren();
      const rows=Array.from({length:registers},(_,reg)=>{
        const line=body.insertRow(), label=document.createElement("th");
        label.scope="row";
        label.textContent="0x"+fmt(reg,2);
        line.append(label);
        for (let dev=0; dev<devices; dev++) line.insertCell().textContent="—";
        return line;
      });
      table.hidden=false;
      stop.hidden=false;
      stop.disabled=false;
      let completed=0, timeouts=0;
      const nonzero=new Set();
      const report=state=>set("cbusScanStatus",state+" · "+completed+"/"+total+" reads · count code "+
        count+" · "+timeouts+" timeouts · nonzero data: "+
        ([...nonzero].map(dev=>"Device "+dev).join(", ") || "none")+" (zeros do not confirm a device).");
      try {
        report("Scanning");
        for (let dev=0; dev<devices && !cbusScanStopped; dev++) {
          for (let reg=0; reg<registers && !cbusScanStopped; reg++) {
            const result=await current.readCbus(dev,reg,count);
            const cell=rows[reg].cells[dev+1];
            if (result.status===0) {
              cell.textContent="0x"+fmt(result.value);
              if (result.value!==0) nonzero.add(dev);
            } else {
              cell.textContent="Timeout";
              cell.title=cbusTimeouts[result.status];
              timeouts++;
            }
            completed++;
            report("Scanning");
          }
        }
        report(cbusScanStopped && completed<total?"Stopped":"Scan complete");
      } catch (e) {
        report("Scan failed: "+e.message);
        throw e;
      } finally {
        stop.disabled=true;
        stop.hidden=true;
      }
    });
  };
  const cbusTimeouts=[null,"Timeout before command (no request sent)","Timeout waiting for transfer",
    "Timeout after ADC trigger"];
  function performCbusRead(device,register,count,{loadFaid=false}={}) {
    if (el("cbusRead").disabled) return;
    const current=loader;
    return phoneAction("CBUS read",async()=>{
      const prefix="Device "+device+" · register 0x"+fmt(register,2)+" · count "+count;
      set("cbusResult",prefix+" · reading…");
      const setup=[];
      try {
        if (loadFaid) {
          set("cbusResult",prefix+" · loading handset FAID from flash…");
          const uploaded=await current.unlockCbusFromFlash();
          setup.push("Copied "+uploaded.bytes+" bytes from flash 0x"+fmt(uploaded.source)+
            "; ROM uploader returned 0x"+fmt(uploaded.romReturn)+" (acceptance not yet confirmed).");
          set("cbusResult",setup.join("\n")+"\nReading UEM…");
        }
        const result=await current.readCbus(device,register,count,{initializeClock:loadFaid});
        if (loadFaid && result.status!==1 && cbusClockOwner!==current) {
          cbusClockOwner=current;
          set("cbusScanStatus","Clock initialized. Scan devices is available.");
        }
        const message=result.status===0 ? "Raw data: 0x"+fmt(result.value) : cbusTimeouts[result.status];
        const lines=[prefix,...setup];
        if (result.status===0 && result.value===0)
          lines.push("Only zeros returned. Device response not confirmed.");
        lines.push(message,"Final COMMAND: 0x"+fmt(result.command,4));
        if (result.configAfterIssue!==null) {
          lines.push("Immediately after issue: CONFIG 0x"+fmt(result.configAfterIssue,4)+
            " · COMMAND 0x"+fmt(result.commandAfterIssue,4));
          if (result.status===0 && !(result.commandAfterIssue&0x400))
            lines.push("Controller transitioned BUSY → READY.");
        }
        if (loadFaid && result.status===0 && result.value!==0) {
          const version=(result.value & 0xfc00)>>>10;
          lines.push("Version field (NHL4 mapping): 0x"+fmt(version,2));
        }
        set("cbusResult",lines.join("\n"));
      } catch (e) {
        set("cbusResult",[prefix,...setup,e.message].join("\n"));
        throw e;
      }
    });
  }
  function runCoprocessorProbe(scan) {
    if (el(scan?"cpScan":"cpIdentify").disabled) return;
    const current = loader;
    return phoneAction(scan?"Coprocessor scan":"CP15 identification", async () => {
      const lines = [];
      set("cpResult","Checking Undefined Instruction handling…");
      try {
        const probe = scan ? current.scanCoprocessors : current.identifyCoprocessor;
        await probe.call(current,({label,value,trapped}) => {
          lines.push(label + ": " + (label==="Exception self-test" ? "passed" :
            trapped ? "Undefined Instruction" : value===null?"MRC accepted":"0x"+fmt(value)));
          set("cpResult",lines.join("\n"));
        });
        if (scan) lines.push("One read encoding per slot. Undefined does not prove a coprocessor is absent.");
        lines.push("Cache data/debug access: not tested by this probe.");
        set("cpResult",lines.join("\n"));
      } catch (e) {
        set("cpResult",[...lines,e.message].join("\n"));
        throw e;
      }
    });
  }
  el("cpIdentify").onclick = () => runCoprocessorProbe(false);
  el("cpScan").onclick = () => runCoprocessorProbe(true);
  if (el("load"))
  {
      for (const key of ["shellSecond", "shellThird"])
      {
          el(key).onclick = () =>
          {
              if (!el(key).disabled)
              {
                  return el("load").onclick();
              }
          };
      }
  }
  return {
    get page() {
      return page;
    },
    refresh,
  };
})();
