"use strict";

/** Known RAM tests and individual listing replays share a table, not a capture sweep.
 * Recovery keeps completed samples and starts a fresh comparison set per attempt.
 */
function bindTimerRam({ payloads, hardwareSession, names, registerDetails, registers, resetListing }) {
  function listingRow(address, hex, initial, describe) {
    const tr = el("opBody").insertRow();
    for (const text of [fmt(address), hex, "unk", initial]) tr.insertCell().textContent = text;
    const probe = Loader.probeForHex(hex);
    const branch = Loader.ramBranchProbes.find((op) => fmt(op, 4) === hex);
    const supported = probe !== null || branch !== undefined;
    const play = document.createElement("button");
    play.className = "probeOne";
    play.textContent = "▶";
    play.title = supported ? "Profile in test RAM" : "Analyze logged opcode in test RAM";
    play.setAttribute("aria-label", "Profile " + fmt(address) + " · " + hex);
    play.disabled = busy;
    tr.cells[0].append(play);
    let evidence = null;
    const failures = [];
    const { details, refresh } = registerDetails(tr, () => {
      const block = document.createDocumentFragment();
      if (evidence)
        block.append(
          "RAM replay · " + hex + "\n",
          !supported
            ? loggedOpcodeDetails(evidence)
            : branch === undefined
              ? probeDetails(evidence, probe)
              : branchDetails(evidence),
          "Original frames\n",
        );
      block.append(describe());
      if (failures.length) block.append("\nRecovery history\n" + failures.join("\n"));
      return block;
    });
    if (supported)
      play.title =
        "Profile " +
        hex +
        " in test RAM · " +
        (branch === undefined ? "four input vectors" : "16 NZCV combinations");
    play.onclick = () => {
      if (busy) return;
      details.open = true;
      refresh();
      const current = hardwareSession();
      if (!current) {
        set("opStatus", "Log analysis only · connect the UPP 1120 shell to replay");
        return;
      }
      const stop = el("profStop"),
        frames = [],
        completed = new Set();
      failures.length = 0;
      evidence = null;
      let stopped = false;
      const status = (msg) => set("opStatus", fmt(address) + " · " + hex + " · RAM replay · " + msg);
      stop.hidden = stop.disabled = false;
      stop.onclick = () => {
        stopped = true;
        stop.disabled = true;
        status("Stopping after current call…");
      };
      return phoneAction(
        "Profile " + hex,
        async (current, attempt) => {
          if (stopped) return;
          let result = null;
          const attemptFrames = [];
          const cancelled = () => stopped || hardwareSession() !== current;
          status("Attempt " + (attempt + 1) + "/6 · calibrating…");
          play.textContent = "…";
          details.open = true;
          try {
            if (!supported) {
              await current.profileLoggedOpcode(
                payloads["asic2-be"],
                hex,
                cancelled,
                (f) => {
                  frames.push({ ...f, attempt: attempt + 1 });
                  evidence = frames;
                  status(frames.length + "/9 input pairs");
                  refresh();
                },
                completed,
              );
              status(
                (stopped ? "Stopped" : "Complete") + " · " + frames.length + "/9 input pairs · see Registers",
              );
            } else if (branch !== undefined) {
              let valid = 0;
              await current.profileRamBranches(
                payloads["asic2-be"],
                cancelled,
                (f) => {
                  frames.push({ ...f, attempt: attempt + 1 });
                  attemptFrames.push(f);
                  evidence = frames;
                  if (f.valid) valid++;
                  tr.cells[2].textContent = instructionProfile.branchLabel(attemptFrames, address + 4);
                  tr.cells[2].title = "RAM · measured NZCV and successor PC in test RAM";
                  status(valid + "/" + frames.length + " valid · " + tr.cells[2].textContent);
                  refresh();
                },
                branch,
              );
              status(
                (stopped ? "Stopped" : "Complete") + " · " + valid + "/16 valid · " + tr.cells[2].textContent,
              );
            } else {
              await current.profileInstructions(
                payloads["asic2-be"],
                cancelled,
                (f) => {
                  frames.push({ ...f, attempt: attempt + 1 });
                  attemptFrames.push(f);
                  if (f.name !== probe) return;
                  evidence = frames;
                  result = instructionProfile.analyze(attemptFrames).find((p) => p.name === probe);
                  tr.cells[2].textContent = instructionProfile.label(result);
                  tr.cells[2].title = "RAM · " + result.status + " · " + result.candidates.join(" / ");
                  status(result.valid + "/" + result.total + " valid · " + tr.cells[2].textContent);
                  refresh();
                },
                probe,
              );
              status(
                (stopped ? "Stopped" : "Complete") +
                  " · " +
                  (result ? result.valid + "/4 valid · " + result.status : "no new frames"),
              );
            }
          } catch (e) {
            failures.push("Attempt " + (attempt + 1) + " failed · " + e.message);
            status(failures[failures.length - 1]);
            refresh();
            throw e;
          }
        },
        { retryLimit: 5, stopped: () => stopped, onRecovery: status },
      ).finally(() => {
        stop.disabled = stop.hidden = true;
        stop.onclick = null;
        play.textContent = "▶";
        refresh();
      });
    };
    const update = (label, hits, title) => {
      tr.cells[2].textContent = label;
      tr.cells[2].title = title;
      tr.cells[3].textContent = hits;
      tr.classList.toggle("sampled", !!hits && hits !== "\u2014");
      refresh();
    };
    return update;
  }
  function loggedOpcodeDetails(frames) {
    const block = document.createDocumentFragment();
    const changedRegisters = new Set(),
      capturedPCs = new Set();
    let ramChanged = false;
    const passes = document.createDocumentFragment();
    for (const { changed, inputs, memory, data, fallthrough, control, measured, attempt } of frames) {
      const observed =
        measured.r && control.atFallthrough && inputs.every((value, i) => value === control.r[i]);
      const writes = measured.after.flatMap((value, i) =>
        value === memory[i] ? [] : ["0x" + fmt(data + 4 * i) + ": " + fmt(memory[i]) + " → " + fmt(value)],
      );
      if (measured.pc !== null) capturedPCs.add("0x" + fmt(measured.pc));
      if (writes.length) ramChanged = true;
      if (observed && measured.atFallthrough)
        measured.r.forEach((value, i) => {
          if (i !== 15 && value !== control.r[i]) changedRegisters.add(names[i]);
        });
      passes.append(
        "Attempt " + attempt + " · ",
        changed < 0 ? "Baseline inputs" : "Varied R" + changed,
        "\nInput: ",
        registers(inputs),
        "\n",
        measured.returned
          ? "Returned before capture"
          : measured.atFallthrough
            ? "Captured at fall-through"
            : "Captured elsewhere; immediate jump target and effects not established",
        " (test fall-through 0x" + fmt(fallthrough) + ")\n",
      );
      if (measured.r)
        passes.append(
          registers(
            [...measured.r.slice(0, 15), measured.pc, measured.r[16]],
            observed ? [...control.r.slice(0, 15), control.pc, control.r[16]] : null,
          ),
          "\n",
        );
      if (!observed) passes.append("No usable register comparison\n");
      passes.append(
        writes.length
          ? "Test RAM changed: " + writes.join(", ")
          : "No net change in test RAM (reads and same-value writes are not ruled out)",
        "\n\n",
      );
    }
    block.append(
      "Observed · changed registers/flags at fall-through: ",
      [...changedRegisters].join(", ") || "none confirmed",
      " · sampled PC: ",
      [...capturedPCs].join(", ") || "not captured",
      " · test RAM: ",
      ramChanged ? "changed" : "no net change",
      "\n\n",
      passes,
    );
    return block;
  }
  function branchDetails(frames) {
    return (
      frames
        .map(
          (x) =>
            "NZCV=" +
            x.flags.toString(2).padStart(4, "0") +
            " → " +
            fmt(x.pc) +
            " · " +
            (!x.valid ? "rejected" : x.pc === 0x3410 ? "taken" : "fall-through"),
        )
        .join("\n") + "\n"
    );
  }

  function probeDetails(frames, name) {
    const block = document.createDocumentFragment();
    const stack = name === "PUSH" || name === "POP";
    for (const x of frames.filter((x) => x.name === name)) {
      const base = frames.find(
        (y) => y.name === "NOP" && y.index === x.index && y.attempt === x.attempt && y.valid,
      );
      const before = x.valid && base ? [...base.r.slice(0, 15), stack ? 0x3402 : 0x3400, base.r[16]] : null;
      if (before && stack) before[13] = x.inputs[4];
      block.append(
        "Pass " + (x.index + 1) + (x.valid ? "" : " | rejected"),
        before ? " | vs input + NOP control" : " | no reference",
        "\nInput: ",
        registers(x.inputs),
        "\n",
        registers([...x.r.slice(0, 15), x.pc, x.r[16]], before),
        "\nRAM 3500: " +
          x.memory.map((v, i) => fmt(v) + (v === x.after[i] ? "" : " -> " + fmt(x.after[i]))).join(" "),
        "\n\n",
      );
    }
    return block;
  }
  function profileListing(frames, rows, f) {
    const p = instructionProfile.analyze(frames).find((x) => x.name === f.name);
    if (!rows.has(f.name)) {
      // Stack snippets set SP first; BX switches to the ARM wait loop.
      const stack = f.ops[0] === 0x46a5;
      const ops = stack ? f.ops.slice(1) : f.ops[0] === 0x4778 ? [f.ops[0]] : f.ops;
      rows.set(
        f.name,
        listingRow(stack ? 0x3402 : 0x3400, ops.map((x) => fmt(x, 4)).join(" "), "\u2014", () =>
          probeDetails(frames, f.name),
        ),
      );
    }
    rows.get(f.name)(
      instructionProfile.label(p),
      p.valid + "/" + p.total,
      p.status + " | " + p.candidates.join(" / "),
    );
  }
  el("branchGo").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    return phoneAction("RAM branch test", async () => {
      const groups = new Map(),
        stop = el("profStop");
      resetListing();
      el("profExport").hidden = true;
      let stopped = false,
        count = 0,
        valid = 0;
      stop.disabled = stop.hidden = false;
      stop.onclick = () => {
        stopped = true;
        stop.disabled = true;
      };
      set("opStatus", "Calibrating RAM branch test…");
      try {
        await current.profileRamBranches(
          payloads["asic2-be"],
          () => stopped || hardwareSession() !== current,
          (f) => {
            if (!groups.has(f.op)) {
              const frames = [];
              const update = listingRow(0x340c, fmt(f.op, 4), "—", () => branchDetails(frames));
              groups.set(f.op, { frames, update });
            }
            const { frames, update } = groups.get(f.op);
            frames.push(f);
            count++;
            if (f.valid) valid++;
            update(
              instructionProfile.branchLabel(frames),
              frames.filter((x) => x.valid).length + "/" + frames.length,
              "Measured NZCV truth table",
            );
            set("opStatus", "RAM branch test · " + count + "/48");
          },
        );
        set(
          "opStatus",
          (stopped ? "Stopped" : "Complete") +
            " · " +
            valid +
            "/" +
            count +
            " valid · expand Registers for NZCV and successor PC",
        );
      } finally {
        stop.hidden = stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
  el("profGo").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    return phoneAction("RAM instruction profiling", async () => {
      const frames = [],
        stop = el("profStop"),
        save = el("profExport");
      let stopped = false;
      stop.disabled = false;
      stop.onclick = () => {
        stopped = true;
        stop.disabled = true;
        set("opStatus", "Stopping…");
      };
      save.disabled = true;
      save.onclick = () =>
        download(
          "ram-profile.json",
          JSON.stringify({ frames, results: instructionProfile.analyze(frames) }),
          "application/json",
        );
      resetListing();
      const rows = new Map();
      stop.hidden = save.hidden = false;
      set("opStatus", "Calibrating…");
      try {
        await current.profileInstructions(
          payloads["asic2-be"],
          () => stopped || current !== hardwareSession(),
          (f) => {
            frames.push(f);
            save.disabled = false;
            profileListing(frames, rows, f);
            set(
              "opStatus",
              (f.index ? "2 · Refining" : "1 · Measuring effects") + " · " + frames.length + "/64",
            );
          },
        );
        set(
          "opStatus",
          (stopped ? "Stopped" : "Complete") +
            " · " +
            frames.filter((f) => f.valid).length +
            "/" +
            frames.length +
            " valid frames",
        );
      } catch (e) {
        set("opStatus", "Failed · " + e.message);
        throw e;
      } finally {
        stop.hidden = stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
}
