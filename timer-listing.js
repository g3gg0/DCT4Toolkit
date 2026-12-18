"use strict";

/** Address and timeline views share profile results by frame identity.
 * A row belongs to one sweep; late results must not update detached rows.
 */
function createTimerListing({ names, registerDetails, registers, traceAnalysis, showSingleProfile }) {
  const profiles = new WeakMap();

  function displayProfile(cell, registers, result) {
    const { opcode, confidence = 0, text } = result;
    const stars = document.createElement("span");
    stars.className = "profileStars";
    stars.textContent = "★".repeat(Math.floor(confidence));
    if (confidence % 1) {
      const half = document.createElement("span");
      half.className = "halfStar";
      half.textContent = "☆";
      stars.append(half);
    }
    stars.append("☆".repeat(5 - Math.ceil(confidence)));
    stars.title = "Behavioral confidence " + confidence + "/5 · " + result.reason;
    stars.setAttribute("aria-label", stars.title);
    cell.replaceChildren(opcode, " ", stars);
    cell.title = stars.title;
    if (result.llm?.instruction) {
      cell.append(" · LLM: " + result.llm.instruction + " (" + result.llm.confidence + "%)");
    }
    if (result.candidate && result.candidate !== opcode && result.candidate !== result.llm?.instruction)
      cell.append(" · Candidate: " + result.candidate);
    if (result.agentStatus) cell.append(" · " + result.agentStatus);
    let log = registers.querySelector(".traceAnalysisReport");
    if (!log) {
      log = document.createElement("details");
      log.className = "traceAnalysisReport";
      log.dataset.hit = "log:" + registers.querySelector("details").dataset.hit;
      const title = document.createElement("summary");
      title.textContent = "Profile log";
      log.append(title, document.createElement("pre"));
      registers.append(log);
    }
    log.querySelector("pre").textContent =
      text +
      (result.llm?.instruction
        ? "\n\nLM Studio guess (" +
          result.llm.model +
          "): " +
          result.llm.instruction +
          " · " +
          result.llm.confidence +
          "%\n" +
          result.llm.reason
        : "") +
      (result.agentStatus ? "\n\n" + result.agentStatus : "") +
      (result.agentNotes?.length ? "\n\n" + result.agentNotes.join("\n") : "") +
      (result.probes ?? [])
        .map(
          ({ label, plan, measurement, checks }) =>
            "\n\n" +
            label +
            " · " +
            plan.reason +
            "\nRegisters: " +
            plan.registers.map(({ register, value }) => "R" + register + "=0x" + fmt(value)).join(", ") +
            "\nWatch words: " +
            plan.words.map((address) => "0x" + fmt(address)).join(", ") +
            (measurement
              ? "\n" +
                measurement.after
                  .flatMap((value, i) =>
                    value === measurement.before[i]
                      ? []
                      : [names[i] + ": " + fmt(measurement.before[i]) + " → " + fmt(value)],
                  )
                  .join(", ") +
                "\n" +
                measurement.memory
                  .map(
                    ({ address, before, after }) =>
                      "0x" + fmt(address) + ": " + fmt(before) + " → " + fmt(after),
                  )
                  .join("\n")
              : "") +
            (checks
              ? "\n" +
                checks
                  .filter((c) => c.explicit || c.expected !== c.actual)
                  .map(
                    ({ name, expected, actual }) =>
                      name +
                      " expected " +
                      fmt(expected) +
                      ", observed " +
                      (actual === undefined ? "unavailable" : fmt(actual)),
                  )
                  .join("\n")
              : ""),
        )
        .join("");
  }
  const timeline = replayFlow.attach(el("flowOrder"), el("opGrid"), (hits, cell, registers) => {
    const hit = hits.findLast((f) => profiles.has(f));
    if (hit) displayProfile(cell, registers, profiles.get(hit));
  });
  function resetListing(observed = false) {
    el("singleProfile").hidden = true;
    if (!observed) timeline.reset();
    el("opBody").replaceChildren();
    const headings = el("opAddressHeading").parentElement.cells;
    headings[1].hidden = observed;
    headings[2].textContent = observed ? "Opcode" : "Instruction";
    headings[2].title = observed ? "Inferred instruction from the transition starting at this address" : "";
    headings[0].title = observed ? "Instruction address inferred from the before-capture PC" : "";
    set("opAddressHeading", "Address");
    el("opGrid").scrollTop = 0;
  }

  function insertTraceRow(address, row, ordered) {
    let lo = 0,
      hi = ordered.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ordered[mid].address < address) lo = mid + 1;
      else hi = mid;
    }
    const next = ordered[lo],
      previous = ordered[lo - 1];
    if (next) (next.heading || next.tr).before(row.tr);
    else el("opBody").append(row.tr);
    if (previous?.stride !== row.stride || previous.address + previous.stride !== address) {
      const heading = document.createElement("tr");
      heading.className = "traceBlock";
      const cell = heading.insertCell();
      cell.colSpan = 4;
      cell.textContent = "Block · " + fmt(address);
      row.tr.before(heading);
      row.heading = heading;
    }
    if (next?.stride === row.stride && next.address === address + row.stride && next.heading) {
      next.heading.remove();
      next.heading = null;
    }
    ordered.splice(lo, 0, row);
  }

  const relation = (before, after) => {
    const thumb = replayFlow.thumb(before[16]);
    if (thumb !== replayFlow.thumb(after[16])) return thumb ? "Thumb → ARM (CPSR.T)" : "ARM → Thumb (CPSR.T)";
    return (before[15] + replayFlow.stride(before[16])) >>> 0 === after[15]
      ? "fall-through candidate"
      : "non-sequential PC";
  };

  function contextFor(sweep, entry, valid) {
    const { address: pc, hits, outgoing } = entry;

    const describe = (addresses) =>
      [...new Set(addresses)]
        .filter((address) => address !== pc)
        .map((address) => {
          const row = sweep.byAddress.get(address);
          const profiled = row?.hits.map((hit) => profiles.get(hit.frame)).findLast(Boolean);
          const local = profiled ?? (row && traceAnalysis(row.outgoing));
          return {
            pc: "0x" + fmt(address),
            opcode: local?.opcode ?? "unk",
            evidence: profiled?.summary ?? local?.summary ?? "No trace row",
          };
        });
    return {
      predecessors: describe(hits.flatMap((hit) => (hit.ref ? [hit.ref.values[15]] : []))),
      successors: describe([...outgoing].map((hit) => hit.values[15]).concat(valid.map((s) => s.after[15]))),
    };
  }

  function createRow(sweep, entry, ordered) {
    const { address: pc, hits, outgoing } = entry;

    const tr = document.createElement("tr");
    for (const text of [fmt(pc), "", "", ""]) tr.insertCell().textContent = text;
    tr.cells[1].hidden = true;
    tr.classList.add("sampled");

    const { details, refresh: refreshDetails } = registerDetails(tr, () => {
      const block = document.createDocumentFragment();
      for (const hit of outgoing) {
        const to = hit.values[15];
        block.append(
          "After " +
            fmt(pc) +
            " → " +
            fmt(to) +
            " | delay " +
            hit.delay +
            " (" +
            relation(hit.ref.values, hit.values) +
            "; separate replay)\n",
          registers(hit.values, hit.ref.values, false),
          "\n\n",
        );
      }
      hits.forEach((hit, i) => {
        block.append(
          "Capture at " + fmt(pc) + " · hit " + (i + 1) + " | delay " + hit.delay + "\n",
          registers(hit.values),
          "\n\n",
        );
      });
      return block;
    });
    details.parentElement.classList.add("traceRegisters");
    const changes = document.createElement("div");
    changes.className = "traceRegisterDelta";
    details.before(changes);
    const refresh = () => {
      let hit;
      for (const sample of outgoing) if (!hit || sample.index > hit.index) hit = sample;
      const previous = hit?.ref.values;
      const delta = hit
        ? hit.values.flatMap((value, i) =>
            i === 15 || value === previous[i]
              ? []
              : [names[i] + ": " + fmt(previous[i]) + " → " + fmt(value)],
          )
        : [];
      changes.textContent = delta.join(", ") || (hit ? "No register changes" : "No comparable capture");
      changes.classList.toggle("hasChanges", delta.length > 0);
      changes.title = hit
        ? fmt(pc) +
          " → " +
          fmt(hit.values[15]) +
          " · " +
          relation(hit.ref.values, hit.values) +
          " · delay " +
          hit.delay
        : "No comparable successor capture";
      refreshDetails();
    };
    const analyze = document.createElement("button");
    analyze.type = "button";
    analyze.className = "probeOne";
    analyze.textContent = "▶";
    analyze.setAttribute("aria-label", "Profile instruction at " + fmt(pc));
    const opcodeCell = tr.cells[2];
    opcodeCell.textContent = "unk";
    opcodeCell.title = "Not analyzed yet";
    let revision = 0;
    const profile = (frame) => {
      const run = ++revision;
      const successor = [...outgoing].find((hit) =>
        hit.ref.values.every((v, i) => i === 15 || v === frame.r[i]),
      )?.values[15];

      const context = (valid) => contextFor(sweep, entry, valid);

      return showSingleProfile(pc, { ...frame, successor }, traceAnalysis(outgoing), context, (result) => {
        if (run !== revision || !tr.isConnected) return false;
        profiles.set(frame, result);
        displayProfile(opcodeCell, details.parentElement, result);
        timeline.update();
        return true;
      });
    };
    analyze.onclick = () => profile(hits.at(-1).frame);
    tr.cells[0].append(analyze);

    const row = { address: pc, stride: entry.stride, tr, profile, refresh, heading: null };
    insertTraceRow(pc, row, ordered);
    return row;
  }

  function begin(sweep) {
    const raw = sweep.frames,
      ordered = [],
      byAddress = new Map();
    resetListing(true);
    timeline.reset(raw);

    el("opGrid").onclick = (event) => {
      const button = event.target.closest("[data-trace-pc]");
      if (!button || busy) return;
      const pc = Number(button.dataset.tracePc);
      const frame = raw.find(
        (f) =>
          f.pc === pc &&
          f.delay === Number(button.dataset.traceDelay) &&
          f.delta === Number(button.dataset.traceCount),
      );
      if (frame && byAddress.has(pc)) byAddress.get(pc).profile(frame);
    };

    function render(affected) {
      for (const entry of affected) {
        if (!byAddress.has(entry.address)) byAddress.set(entry.address, createRow(sweep, entry, ordered));
        const row = byAddress.get(entry.address);
        row.tr.cells[3].textContent = entry.hits.length;
        row.refresh();
      }
      if (raw.length === 1 || raw.length % sweep.runs === 0) timeline.update();
    }
    return { render, finish: () => timeline.update() };
  }
  return { begin, resetListing };
}
