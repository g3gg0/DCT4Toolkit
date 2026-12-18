"use strict";

/** Composition root for the offline scripts. Shell and library use only refreshUpload/open. */
const timerTrace = (() => {
  const payloads = tracePayloads.payloads;

  const names = [...Array.from({ length: 16 }, (_, i) => "R" + i), "CPSR", "Calib"];

  function refreshUpload() {
    const disabled = busy || !hardwareSession();
    for (const id of ["branchGo", "profGo", "opGo", "calibHardware", "markerHardware"])
      el(id).disabled = disabled;
    for (const button of el("opGrid").querySelectorAll(".probeOne")) button.disabled = busy;
  }
  function hardwareSession() {
    return device?.opened &&
      loader?.io === io &&
      loader?.asic === 0x1120 &&
      loader.liveShell === "u_shell_v5.fia"
      ? loader
      : null;
  }

  function registerDetails(row, render) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Registers";
    const pre = document.createElement("pre");
    details.append(summary, pre);
    row.insertCell().append(details);
    const refresh = () => {
      if (details.open) pre.replaceChildren(render());
    };
    details.ontoggle = refresh;
    return { details, refresh };
  }

  function registers(values, previous, highlightPC = true) {
    const block = document.createDocumentFragment();
    values.forEach((v, i) => {
      if (i) block.append(i % 4 === 0 ? "\n" : "  ");
      const field = document.createElement("span");
      field.textContent = names[i] + "=" + fmt(v);
      if (previous && previous[i] !== v && (highlightPC || i !== 15)) {
        field.className = "regChanged";
        field.title = names[i] + ": " + fmt(previous[i]) + " → " + fmt(v);
      }
      block.append(field);
    });
    return block;
  }

  function bindBuildSelector() {
    for (const [name, payload] of Object.entries(payloads)) {
      el("timerPayload").add(new Option(name + " · " + payload.length + " B", name));
    }
    function showPayload() {
      const payload = payloads[el("timerPayload").value];
      el("timerObjectSave").disabled = !payload.relocatable;
      set(
        "timerPayloadInfo",
        payload.endianness +
          " endian · RAM 0x" +
          fmt(payload.loadAddress) +
          " · Entry 0x" +
          fmt(payload.entryPoint),
      );
    }

    el("timerPayload").onchange = () => {
      showPayload();
      refreshUpload();
    };

    function saveBuild(relocatable) {
      const name = el("timerPayload").value;
      const profile = payloads[name];
      const artifact = relocatable ? profile.relocatable : profile;
      if (!artifact) return;
      const bytes = Uint8Array.from(atob(artifact.data), (c) => c.charCodeAt(0));
      if (bytes.length !== artifact.length) {
        error(Error("Trace artifact length does not match the manifest"));
        return;
      }
      const extension = relocatable ? ".rel.o" : ".bin";
      download("timer-trace-" + name + extension, bytes);
    }
    el("timerObjectSave").onclick = () => saveBuild(true);
    el("timerPayloadSave").onclick = () => saveBuild(false);
    showPayload();
  }

  function bindCapture(listing) {
    el("opGo").onclick = () => {
      const current = hardwareSession();
      if (busy || !current) return;
      let start;
      const runs = Number(el("opRuns").value);
      try {
        const value = el("opStart").value.trim();
        if (!/^(?:0x)?[0-9a-f]{1,8}$/i.test(value)) throw Error("Enter a hexadecimal start address.");
        start = parseInt(value, 16);
        validateTraceStart(start, runs);
      } catch (e) {
        set("opStatus", e.message);
        return;
      }
      return phoneAction("Opcode trace", async () => {
        let stopped = false;
        const sweep = new TimerSweep(start, runs, replayFlow);
        const stop = el("opStop");

        const fields = ["opStart", "opRuns"];
        fields.forEach((id) => (el(id).disabled = true));
        stop.disabled = false;
        stop.onclick = () => {
          stopped = true;
          stop.disabled = true;
          set("opStatus", "Stopping after current call…");
        };
        el("opSave").disabled = true;
        el("opSave").onclick = () => download("opcode-trace.json", JSON.stringify(sweep), "application/json");

        const view = listing.begin(sweep);
        const summary = () =>
          sweep.byAddress.size +
          " observed PCs · " +
          (sweep.attempts.length || sweep.frames.length) +
          " attempts";

        set("opStatus", "Calibrating…");
        try {
          await current.traceFrom(payloads["asic2-be"], start, runs, {
            stopped: () => stopped || hardwareSession() !== current,
            onAttempt(frame) {
              sweep.attempts.push(frame);
            },
            onSample(frame) {
              const { pc, delay, coarse, nops, referenceInstructions } = frame;
              const timing =
                coarse === undefined
                  ? String(delay)
                  : referenceInstructions +
                    " RAM instruction budget · " +
                    coarse +
                    " loops + " +
                    nops +
                    " NOP";

              view.render(sweep.record(frame));

              el("opSave").disabled = false;

              set("opStatus", summary() + " · " + timing + " · resume 0x" + fmt(pc) + " · " + frame.status);

              return !stopped && !sweep.exhausted;
            },
          });

          const reason = sweep.exhausted ? "No new address in recent captures" : "Sweep finished";

          set(
            "opStatus",
            (stopped ? "Stopped" : reason) + " · " + summary() + " · expand registers for all hits",
          );
        } catch (e) {
          set("opStatus", "Trace failed · " + e.message + " · " + sweep.frames.length + " attempts retained");
          throw e;
        } finally {
          view.finish();
          fields.forEach((id) => (el(id).disabled = false));
          stop.disabled = true;
          stop.onclick = null;
        }
      });
    };
  }

  const analysisModel = createTimerAnalysis(names);
  const showSingleProfile = createTimerProfiler({ payloads, hardwareSession, names, analysisModel });
  const listing = createTimerListing({
    names,
    registerDetails,
    registers,
    traceAnalysis: analysisModel.traceAnalysis,
    showSingleProfile,
  });
  bindTimerRam({
    payloads,
    hardwareSession,
    names,
    registerDetails,
    registers,
    resetListing: listing.resetListing,
  });
  bindTimerCalibration({ payloads, hardwareSession });
  bindBuildSelector();
  bindCapture(listing);
  const { open } = bindTimerViewer(names);

  return { open, refreshUpload };
})();
