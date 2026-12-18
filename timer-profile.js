"use strict";

/** One selected instruction at a time. The request generation prevents a superseded
 * profile from updating the active panel after a delayed agent reply. */
function createTimerProfiler({ payloads, hardwareSession, names, analysisModel }) {
  const { analyzePairs, activeProfile, ineffectiveWrite, compareProbe } = analysisModel;

  let latestProfile = 0;

  async function agentProfile({ pc, frame, analysis, samples, context, resolved, publish, stopped, signal }) {
    const session = hardwareSession();
    const { start, end, markerBase } = Loader.guidedProbe;
    const probes = (analysis.probes = []);
    const notes = (analysis.agentNotes = []);
    const valid = samples.filter((s) => s.valid);
    const base = valid[0].before;
    const state = (values, ref) =>
      Object.fromEntries(
        values.flatMap((value, i) => (value === ref?.[i] ? [] : [[names[i], "0x" + fmt(value)]])),
      );
    const evidence = {
      sourcePC: "0x" + fmt(pc),
      normalFlow: state([...frame.r.slice(0, 15), pc, frame.r[16]]),
      baselineBefore: state(base),
      context: context(valid),
      testRAM: { start, endExclusive: end, markerBase },
      observations: samples.map(({ label, before, after, valid }) => ({
        label,
        beforeOverrides: state(before, base),
        afterChanges: state(after, before),
        valid,
      })),
    };
    const update = (status) => {
      analysis.agentStatus = status;
      return publish(analysis) && !stopped();
    };
    let phase = "LM Studio";
    const ask = traceAgents.connect({
      signal,
      stopped,
      onRetry: ({ attempt, total, reason }) => {
        notes.push(phase + " · " + reason + " · retry " + attempt + "/" + total);
        update(phase + " · retry " + attempt + "/" + total + "…");
      },
    });
    const replay = async (label, plan) => {
      if (busy || !session || hardwareSession() !== session)
        throw Error("Hardware session changed or is busy");
      const step = { label, plan };
      probes.push(step);
      if (!update(label + " · measuring…")) return;
      await phoneAction(label + " · " + fmt(pc), async (current) => {
        step.measurement = await current.profileTracePC(payloads["asic2-be"], frame, {
          guided: plan,
          stopped: () => stopped() || hardwareSession() !== current,
          progress: (message) => set("singleTiming", label + " · " + message),
        });
      });
      if (stopped()) return;
      if (!step.measurement?.valid) throw Error("No verified replay result; see the hardware log");
      return step;
    };
    const requestEvidence = (localEvidence, localAnalysis) => ({
      ...evidence,
      localEvidence,
      localAnalysis,
      probes: probes.flatMap(({ label, plan, measurement }) =>
        measurement
          ? [
              {
                label,
                plan,
                beforeOverrides: state(measurement.before, base),
                afterChanges: state(measurement.after, measurement.before),
                memory: measurement.memory.map(({ address, before, after }) => ({
                  address: "0x" + fmt(address),
                  before: "0x" + fmt(before),
                  after: "0x" + fmt(after),
                })),
              },
            ]
          : [],
      ),
    });
    try {
      for (let attempt = 0; attempt <= traceAgents.maxProbes; attempt++) {
        if (stopped()) break;
        const all = [...valid, ...probes.flatMap((step) => (step.measurement ? [step.measurement] : []))];
        const local = attempt ? analyzePairs(all) : analysis;
        const branch = attempt && instructionProfile.profileBranch(all);
        const exact = attempt ? (branch ? branch.confidence === 5 : local.unique && local.strict) : resolved;
        let candidate = exact ? (branch?.opcode ?? local.opcode) : null;
        const input = requestEvidence(local.localEvidence ?? local.text, local.summary);
        let guess, analysisFailure;
        if (!candidate) {
          phase = "LM Studio analysis";
          if (!update(phase + " · " + (attempt + 1) + "/" + (traceAgents.maxProbes + 1) + "…")) break;
          try {
            guess = await ask("analysis", input);
          } catch (e) {
            if (!e.retryable) throw e;
            analysisFailure = "Analysis returned no candidate · " + e.message;
            notes.push("Attempt " + (attempt + 1) + " · " + analysisFailure);
          }
          if (stopped()) break;
          if (guess) {
            analysis.llm = guess;
            if (!guess.needsGuidedProbe && !/^unk$/i.test(guess.instruction.trim()))
              candidate = guess.instruction;
          }
        }
        if (candidate) {
          analysis.candidate = candidate;
          phase = "Validator";
          if (!update("Validator · planning counterprobe…")) break;
          let plan = await ask("validator", { ...input, candidate });

          if (stopped()) break;
          const planFeedback = ineffectiveWrite(plan, base);
          if (planFeedback) {
            notes.push("Validator rejected plan · " + planFeedback);
            if (!update("Validator · replanning counterprobe…")) break;
            plan = await ask("validator", { ...input, candidate, rejectedPlan: plan, planFeedback });
          }
          if (stopped()) break;
          const rejected = ineffectiveWrite(plan, base);
          if (rejected) {
            update("Counterprobe inconclusive · " + rejected);
            return;
          }
          const step = await replay("Validator", plan);
          if (!step || stopped()) break;

          const checks = (step.checks = compareProbe(pc, plan, step.measurement));

          update(
            checks.some((check) => check.actual === undefined || check.actual !== check.expected)
              ? "Counterprobe did not match"
              : checks.some((check) => check.expected !== check.reference)
                ? "Counterprobe matched"
                : "Counterprobe inconclusive · no distinguishing effect",
          );
          return;
        }
        if (attempt === traceAgents.maxProbes) {
          update("No candidate after " + attempt + " guided probes");
          return;
        }
        phase = "Guided probe " + (attempt + 1) + "/" + traceAgents.maxProbes;
        if (!update(phase + (analysisFailure ? " · planning after analysis failure…" : " · planning…")))
          break;
        const plan = await ask("probing", { ...input, guess, analysisFailure });
        if (stopped() || !(await replay(phase, plan))) break;
      }
      update("Agent profiling stopped");
    } catch (e) {
      update(
        stopped()
          ? "Agent profiling stopped"
          : phase + " · " + (e.name === "TimeoutError" ? "request timed out" : e.message),
      );
    }
  }
  function showSingleProfile(pc, frame, analysis, context, publish) {
    if (busy) return;
    const profileId = ++latestProfile;
    const panel = el("singleProfile"),
      stop = el("singleStop"),
      current = hardwareSession();
    const samples = [],
      completed = new Set();
    const requests = new AbortController();
    let cancelled = false;
    panel.hidden = false;
    set("singleTitle", "Active profile · 0x" + fmt(pc));
    set("singleTiming", "Trace: DMA " + frame.c[4] + " · delay " + frame.delay + " · " + analysis.summary);
    // The full measurement log belongs to the selected trace row.
    el("singleClose").onclick = () => {
      panel.hidden = true;
    };
    el("singleSave").onclick = () =>
      download(
        "trace-behavior-" + fmt(pc) + ".json",
        JSON.stringify({ source: { pc, frame }, analysis, samples }),
        "application/json",
      );
    panel.setAttribute("role", "status");
    if (!current) {
      set("singleTiming", "Connect the UPP shell for active profiling");
      return;
    }
    stop.hidden = false;
    stop.onclick = () => {
      cancelled = true;
      requests.abort();
    };
    const progress = (message) => set("singleTiming", "Direct entry · " + message);
    progress("Calibrating SPI/FIQ…");
    let status = "Complete";
    return phoneAction(
      "Active profile " + fmt(pc),
      async (current) => {
        if (cancelled) return;
        try {
          await current.profileTracePC(payloads["asic2-be"], frame, {
            stopped: () => cancelled || hardwareSession() !== current,
            progress,
            sample: (s) => samples.push(s),
            completed,
          });
          status = cancelled ? "Stopped" : "Complete";
        } catch (e) {
          status = e.message;
          if (e.name === "TimeoutError" || /RAM verification|transfer|execute|write/i.test(status)) throw e;
        }
      },
      {
        retryLimit: 5,
        stopped: () => cancelled,
        onRecovery: (message) => {
          status = message;
          progress(message);
        },
      },
    )
      .finally(async () => {
        const valid = samples.filter((s) => s.valid);
        progress(
          status + " · " + valid.length + "/" + samples.length + " usable · R12 = entry, SP = harness",
        );
        if (valid.length) {
          const complete = status === "Complete" && valid.length === samples.length;

          const result = activeProfile(pc, samples, valid, complete);
          analysis = result.analysis;
          if (publish(analysis) && complete)
            await agentProfile({
              pc,
              frame,
              analysis,
              samples,
              context,
              resolved: result.resolved,
              publish,
              stopped: () => cancelled || profileId !== latestProfile,
              signal: requests.signal,
            });
        }
      })
      .finally(() => {
        if (profileId === latestProfile) stop.hidden = true;
      });
  }

  return showSingleProfile;
}
