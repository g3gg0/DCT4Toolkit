"use strict";

/** The panel is shared. Each selected capture gets its own measurements and cancellation signal. */
function createTimerProfiler({ payloads, hardwareSession, names, analysisModel }) {
  const payload = payloads["asic2-be"];
  let activeRun;

  function showSingleProfile(pc, frame, analysis, context, publish) {
    if (busy) return;
    activeRun?.cancel();
    activeRun = new ProfileRun(pc, frame, analysis, context, publish);
    return activeRun.run();
  }

  class ProfileRun {
    requests = new AbortController();
    samples = [];
    status = "Complete";

    constructor(pc, frame, analysis, context, publish) {
      this.pc = pc;
      this.frame = frame;
      this.analysis = analysis;
      this.context = context;
      this.publish = publish;
    }

    async run() {
      this.openPanel();
      if (!hardwareSession()) {
        set("singleTiming", "Connect the UPP shell for active profiling");
        return;
      }

      try {
        await this.measureBaseline();
        const valid = this.samples.filter((sample) => sample.valid);
        this.progress(`${this.status} · ${valid.length}/${this.samples.length} usable · R12 = entry, SP = harness`);
        if (!valid.length) return;

        // Partial measurements are useful for the log, but not for automated probes.
        const complete = this.status === "Complete" && valid.length === this.samples.length;
        const result = analysisModel.activeProfile(this.pc, this.samples, valid, complete);
        this.analysis = result.analysis;
        if (!this.publish(this.analysis) || !complete || this.stopped()) return;

        if (typeof traceAgents !== "undefined") await this.identifyInstruction(valid, result.resolved);
      } finally {
        if (this === activeRun) el("singleStop").hidden = true;
      }
    }

    /** A probe adds evidence, not a verdict. Reconsider all evidence after each
     * measurement, including once more after the last permitted probe. */
    async identifyInstruction(valid, resolved) {
      this.startAgents(valid);
      try {
        await this.runRounds(resolved);
      } catch (error) {
        if (!this.stopped()) {
          const reason = error.name === "TimeoutError" ? "request timed out" : error.message;
          this.report(`${this.phase} · ${reason}`);
        }
      } finally {
        if (this.stopped()) this.report("Agent profiling stopped");
      }
    }

    async runRounds(resolved) {
      let local = this.analysis;
      let candidate = resolved ? local.opcode : null;

      while (!this.stopped()) {
        const input = this.agentInput(local);
        if (candidate) return this.validateCandidate(candidate, input);

        const answer = await this.askForCandidate(input);
        if (this.stopped()) return;
        if (answer.candidate) return this.validateCandidate(answer.candidate, input);

        if (this.probes.length === traceAgents.maxProbes) {
          this.report(`No candidate after ${this.probes.length} guided probes`);
          return;
        }

        await this.measureGuidedProbe({ ...input, ...answer });
        if (this.stopped()) return;
        local = analysisModel.analyzePairs(this.measurements);
        candidate = this.localCandidate(local);
      }
    }

    localCandidate(local) {
      const branch = instructionProfile.profileBranch(this.measurements);
      if (branch) return branch.confidence === 5 ? branch.opcode : null;
      if (local.unique && local.strict) return local.opcode;
      return null;
    }

    /** A retryable analysis failure still allows the planner to request a measurement. */
    async askForCandidate(input) {
      this.phase = "LM Studio analysis";
      const round = this.probes.length + 1;
      this.report(`${this.phase} · ${round}/${traceAgents.maxProbes + 1}…`);
      if (this.stopped()) return;

      try {
        const guess = await this.ask("analysis", input);
        if (this.stopped()) return;
        this.analysis.llm = guess;
        if (guess.needsGuidedProbe || /^unk$/i.test(guess.instruction.trim())) return { guess };
        return { candidate: guess.instruction };
      } catch (error) {
        if (!error.retryable) throw error;
        const analysisFailure = `Analysis returned no candidate · ${error.message}`;
        this.notes.push(`Attempt ${round} · ${analysisFailure}`);
        return { analysisFailure };
      }
    }

    async measureGuidedProbe(input) {
      this.phase = `Guided probe ${this.probes.length + 1}/${traceAgents.maxProbes}`;
      const message = input.analysisFailure ? "planning after analysis failure…" : "planning…";
      this.report(`${this.phase} · ${message}`);
      if (this.stopped()) return;

      const plan = await this.ask("probing", input);
      const step = await this.replay(plan);
      if (step) this.measurements.push(step.measurement);
    }

    /** Predict before measuring. A destination already equal to its predicted
     * value cannot demonstrate a write, so allow one corrected plan. */
    async validateCandidate(candidate, input) {
      this.analysis.candidate = candidate;
      this.phase = "Validator";
      this.report("Validator · planning counterprobe…");
      if (this.stopped()) return;

      const request = { ...input, candidate };
      let plan = await this.ask("validator", request);
      if (this.stopped()) return;
      const planFeedback = analysisModel.ineffectiveWrite(plan, this.baseline);
      if (planFeedback) {
        this.notes.push(`Validator rejected plan · ${planFeedback}`);
        this.report("Validator · replanning counterprobe…");
        if (this.stopped()) return;
        plan = await this.ask("validator", { ...request, rejectedPlan: plan, planFeedback });
        if (this.stopped()) return;
        const rejection = analysisModel.ineffectiveWrite(plan, this.baseline);
        if (rejection) {
          this.report(`Counterprobe inconclusive · ${rejection}`);
          return;
        }
      }

      const step = await this.replay(plan);
      if (!step) return;
      step.checks = analysisModel.compareProbe(this.pc, plan, step.measurement);
      this.report(counterprobeVerdict(step.checks));
    }

    // Hardware operations ----------------------------------------------------

    async measureBaseline() {
      // Recovery can replace the loader. Resume with the same completed vector set.
      const completed = new Set();
      this.progress("Calibrating SPI/FIQ…");
      await phoneAction(
        `Active profile ${fmt(this.pc)}`,
        async (current) => {
          if (this.stopped()) return;
          try {
            await current.profileTracePC(payload, this.frame, {
              stopped: () => this.stopped() || hardwareSession() !== current,
              progress: (message) => this.progress(message),
              sample: (sample) => this.samples.push(sample),
              completed,
            });
            this.status = this.stopped() ? "Stopped" : "Complete";
          } catch (error) {
            this.status = error.message;
            if (error.name === "TimeoutError" || /RAM verification|transfer|execute|write/i.test(error.message))
              throw error;
          }
        },
        {
          retryLimit: 5,
          stopped: () => this.stopped(),
          onRecovery: (message) => {
            this.status = message;
            this.progress(message);
          },
        },
      );
    }

    async replay(plan) {
      if (this.stopped()) return;
      // A delayed model reply must never drive a different shell session.
      if (busy || !this.session || hardwareSession() !== this.session)
        throw Error("Hardware session changed or is busy");

      const label = this.phase;
      const step = { label, plan };
      this.probes.push(step);
      this.report(`${label} · measuring…`);
      if (this.stopped()) return;
      await phoneAction(`${label} · ${fmt(this.pc)}`, async (current) => {
        step.measurement = await current.profileTracePC(payload, this.frame, {
          guided: plan,
          stopped: () => this.stopped() || hardwareSession() !== current,
          progress: (message) => set("singleTiming", `${label} · ${message}`),
        });
      });
      if (this.stopped()) return;
      if (!step.measurement?.valid) throw Error("No verified replay result; see the hardware log");
      return step;
    }

    // Agent evidence --------------------------------------------------------

    startAgents(valid) {
      this.session = hardwareSession();
      this.measurements = [...valid];
      this.baseline = valid[0].before;
      this.probes = [];
      this.notes = [];
      this.analysis.probes = this.probes;
      this.analysis.agentNotes = this.notes;
      this.evidence = this.baselineEvidence(valid);
      this.ask = traceAgents.connect({
        signal: this.requests.signal,
        stopped: () => this.stopped(),
        onRetry: ({ attempt, total, reason }) => {
          this.notes.push(`${this.phase} · ${reason} · retry ${attempt}/${total}`);
          this.report(`${this.phase} · retry ${attempt}/${total}…`);
        },
      });
    }

    baselineEvidence(valid) {
      const { start, end, markerBase } = Loader.guidedProbe;
      const { r } = this.frame;
      return {
        sourcePC: hex(this.pc),
        normalFlow: registerState([...r.slice(0, 15), this.pc, r[16]]),
        baselineBefore: registerState(this.baseline),
        context: this.context(valid),
        testRAM: { start, endExclusive: end, markerBase },
        observations: this.samples.map((sample) => ({
          label: sample.label,
          ...this.registerChanges(sample),
          valid: sample.valid,
        })),
      };
    }

    // Inputs are relative to the baseline; outputs are relative to that probe's actual inputs.
    registerChanges({ before, after }) {
      return {
        beforeOverrides: registerState(before, this.baseline),
        afterChanges: registerState(after, before),
      };
    }

    agentInput(local) {
      return {
        ...this.evidence,
        localEvidence: local.localEvidence ?? local.text,
        localAnalysis: local.summary,
        probes: this.probes.map(({ label, plan, measurement }) => ({
          label,
          plan,
          ...this.registerChanges(measurement),
          memory: measurement.memory.map(({ address, before, after }) => ({
            address: hex(address),
            before: hex(before),
            after: hex(after),
          })),
        })),
      };
    }

    // Panel and row lifetime ------------------------------------------------

    openPanel() {
      const panel = el("singleProfile");
      panel.hidden = false;
      panel.setAttribute("role", "status");
      set("singleTitle", `Active profile · ${hex(this.pc)}`);
      set("singleTiming", `Trace: DMA ${this.frame.c[4]} · delay ${this.frame.delay} · ${this.analysis.summary}`);
      el("singleClose").onclick = () => { panel.hidden = true; };
      el("singleSave").onclick = () => this.save();
      el("singleStop").hidden = !hardwareSession();
      el("singleStop").onclick = () => this.cancel();
    }

    save() {
      const { pc, frame, analysis, samples } = this;
      const data = { source: { pc, frame }, analysis, samples };
      download(`trace-behavior-${fmt(pc)}.json`, JSON.stringify(data), "application/json");
    }

    progress(message) {
      if (this === activeRun) set("singleTiming", `Direct entry · ${message}`);
    }

    report(status) {
      this.analysis.agentStatus = status;
      if (!this.publish(this.analysis)) this.cancel();
    }

    stopped() {
      return this.requests.signal.aborted;
    }

    cancel() {
      this.requests.abort();
    }
  }

  function hex(value) {
    return "0x" + fmt(value);
  }

  function registerState(values, reference) {
    const state = {};
    values.forEach((value, index) => {
      if (value !== reference?.[index]) state[names[index]] = hex(value);
    });
    return state;
  }

  function counterprobeVerdict(checks) {
    if (checks.some((check) => check.actual === undefined || check.actual !== check.expected))
      return "Counterprobe did not match";
    if (checks.some((check) => check.expected !== check.reference)) return "Counterprobe matched";
    return "Counterprobe inconclusive · no distinguishing effect";
  }

  return showSingleProfile;
}
