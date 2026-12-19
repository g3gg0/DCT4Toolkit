"use strict";

const executePanel = (() => {
  const panel = el("executeRegisters");
  const source = el("executeSource");
  const button = el("executeGo");
  const status = el("executeStatus");
  const asset = tracePayloads.assembly.thumb_execute;
  const origin = asset.loadAddress + asset.length;
  const measure = el("executeMeasure");
  const full = el("executeFull");
  const payload = el("executePayload");
  let preview;
  let selected;
  let measuredSession = null;
  const inputs = [];
  const outputs = [];
  let running = false;

  function field(id, value, readOnly = false) {
    const input = document.createElement("input");
    input.id = id;
    input.type = "text";
    input.value = value;
    input.readOnly = readOnly;
    input.maxLength = 10;
    input.spellcheck = false;
    return input;
  }

  for (let i = 0; i < 8; i++) {
    const cell = document.createElement("div");
    const label = document.createElement("label");
    label.htmlFor = "executeIn" + i;
    label.textContent = "R" + i;
    const input = field(label.htmlFor, "0x00000000");
    const output = field("executeOut" + i, "-", true);
    output.setAttribute("aria-label", "Returned R" + i);
    inputs.push(input);
    outputs.push(output);
    cell.append(label, input, output);
    panel.append(cell);
  }

  function session() {
    return device?.opened && loader?.io === io && loader.asic === 0x1120 &&
      loader.liveShell === "u_shell_v5.fia" ? loader : null;
  }

  function registers()
  {
      return inputs.map((input, i) =>
      {
          const value = input.value.trim();
          if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(value))
          {
              throw Error("R" + i + " needs a 32-bit hex value");
          }
          return Number.parseInt(value, 16);
      });
  }

  function renderPayload()
  {
      let bytes = preview.bytes;
      let error = preview.error;
      if ((full.checked) && (!error))
      {
          try
          {
              bytes = phoneModel.thumbImage(bytes, registers());
          }
          catch (e)
          {
              error = e.message;
          }
      }

      payload.classList.toggle("bad", Boolean(error));
      if (error)
      {
          set("executeSize", "—");
          payload.textContent = error;
          return;
      }

      const start = full.checked ? asset.loadAddress : origin;
      const first = origin - start + (selected?.offset ?? 0);
      const end = first + (selected?.size ?? 0);
      set("executeSize", bytes.length + " B · Big-endian");
      const rows = document.createDocumentFragment();
      for (let offset = 0; offset < bytes.length; offset += 16)
      {
          const address = document.createElement("span");
          address.textContent = "0x" + fmt(start + offset) + "  ";
          const row = bytes.subarray(offset, offset + 16);
          const hex = Array.from(row, byte => fmt(byte, 2)).join(" ");
          rows.append(address);
          if ((end > first) && (first < offset + row.length) && (end > offset))
          {
              const from = Math.max(0, first - offset) * 3;
              const to = Math.min(row.length, end - offset) * 3 - 1;
              const mark = document.createElement("mark");
              mark.textContent = hex.slice(from, to);
              rows.append(hex.slice(0, from), mark, hex.slice(to));
          }
          else
          {
              rows.append(hex);
          }
          if (offset + 16 < bytes.length)
          {
              rows.append("\n");
          }
      }
      payload.replaceChildren(rows);
      const mark = payload.querySelector("mark");
      if ((mark) && (document.activeElement === source))
      {
          const top = mark.offsetTop;
          if ((top < payload.scrollTop) || (top + mark.offsetHeight > payload.scrollTop + payload.clientHeight))
          {
              payload.scrollTop = top - payload.clientHeight / 2;
          }
      }
  }

  set("executeOrigin", "0x" + fmt(origin));
  set("executeBase", "0x" + fmt(asset.loadAddress));
  attachExecuteHelp(source, origin, (listing, statement) =>
  {
      preview = listing;
      selected = statement;
      renderPayload();
  });
  full.addEventListener("change", renderPayload);
  panel.addEventListener("input", () =>
  {
      if (full.checked)
      {
          renderPayload();
      }
  });

  function refresh()
  {
      const current = session();
      button.disabled = measure.disabled = (running) || (busy) || (!current);
      if ((!current) || (measuredSession !== current))
      {
          measuredSession = null;
          set("executeSP", "shell SP − 0x" + fmt(asset.stackBytes, 2));
          set("executeSPStatus", current ? "Runs a separate two-instruction probe." : "Load the shell to measure the absolute value.");
      }
  }

  async function run(probe)
  {
      const target = session();
      if ((!target) || (busy) || (running))
      {
          return;
      }

      running = true;
      refresh();
      if (!probe)
      {
          for (const output of outputs)
          {
              output.value = "-";
          }
      }
      try
      {
          const values = probe ? Array(8).fill(0) : registers();
          const code = probe ? phoneModel.asmImage(asset.stackProbe) : thumbAssembler(source.value, origin);
          if ((target !== session()) || (busy))
          {
              throw Error("Phone session changed before execution");
          }
          await phoneAction(probe ? "Measure Thumb entry SP" : "Execute Thumb snippet", async current =>
          {
              status.textContent = probe ? "Measuring entry SP…" : "Running on UPP 1120…";
              try
              {
                  const result = await current.executeThumb(code, values);
                  if (current !== session())
                  {
                      return;
                  }
                  if (probe)
                  {
                      measuredSession = current;
                      set("executeSP", "0x" + fmt(result[0]));
                      set("executeSPStatus", "Measured in the current shell.");
                      status.textContent = "Entry SP measured";
                  }
                  else
                  {
                      result.forEach((value, i) =>
                      {
                          outputs[i].value = "0x" + fmt(value);
                      });
                      status.textContent = "Returned";
                  }
              }
              catch (error)
              {
                  status.textContent = error.message;
                  throw error;
              }
          }, { onRecovery: message => { status.textContent = message; } });
      }
      catch (error)
      {
          status.textContent = error.message;
      }
      finally
      {
          running = false;
          refresh();
      }
  }

  button.onclick = () => run(false);
  measure.onclick = () => run(true);
  refresh();
  return { refresh };
})();
