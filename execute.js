"use strict";

const executePanel = (() => {
  const panel = el("executeRegisters");
  const source = el("executeSource");
  const button = el("executeGo");
  const status = el("executeStatus");
  const asset = tracePayloads.assembly.thumb_execute;
  const origin = asset.loadAddress + asset.length;
  attachExecuteHelp(source, origin);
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

  function refresh() {
    button.disabled = running || busy || !session();
  }

  button.onclick = async () => {
    const target = session();
    if (!target || busy || running) return;

    running = true;
    refresh();
    for (const output of outputs) output.value = "-";
    try {
      const registers = inputs.map((input, i) => {
        const value = input.value.trim();
        if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(value))
          throw Error("R" + i + " needs a 32-bit hex value");
        return Number.parseInt(value, 16);
      });
      status.textContent = "Assembling…";
      const code = thumbAssembler(source.value, origin);
      if (target !== session() || busy) throw Error("Phone session changed before execution");

      await phoneAction("Execute Thumb snippet", async current => {
        status.textContent = "Running on UPP 1120…";
        try {
          const values = await current.executeThumb(code, registers);
          if (current !== session()) return;
          values.forEach((value, i) => { outputs[i].value = "0x" + fmt(value); });
          status.textContent = "Returned";
        } catch (error) {
          status.textContent = error.message;
          throw error;
        }
      }, { onRecovery: message => { status.textContent = message; } });
    } catch (error) {
      status.textContent = error.message;
    } finally {
      running = false;
      refresh();
    }
  };

  return { refresh };
})();
