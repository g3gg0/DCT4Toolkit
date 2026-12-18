"use strict";

/** Local behavioral inference. No DOM, transport or agent requests. */
function createTimerAnalysis(names) {
  function traceAnalysis(outgoing) {
    if (!outgoing.size)
      return {
        opcode: "unk",
        summary: "No comparable captures",
        text: "Analyze: no comparable successor capture yet.",
      };
    const byTarget = new Map();
    for (const hit of outgoing) {
      const pc = hit.values[15];
      if (!byTarget.has(pc)) byTarget.set(pc, []);
      byTarget.get(pc).push({ before: hit.ref.values, after: hit.values });
    }
    const results = [...byTarget].flatMap(([pc, pairs]) =>
      instructionProfile.analyzeTrace(pairs).map((result) => {
        const [registers] = instructionProfile.analyzeTrace(pairs, { registersOnly: true });
        const registerOnly = registers.candidates.filter(
          (candidate) => !result.candidates.includes(candidate),
        );
        const changes = [
          ...new Set(
            pairs.map(({ before, after }) =>
              before
                .flatMap((value, i) =>
                  i === 15 || value === after[i]
                    ? []
                    : [names[i] + ": " + fmt(value) + " → " + fmt(after[i])],
                )
                .join(", "),
            ),
          ),
        ].filter(Boolean);
        const sequential = pairs.every(
          ({ before, after }) =>
            replayFlow.thumb(before[16]) === replayFlow.thumb(after[16]) &&
            (before[15] + replayFlow.stride(before[16])) >>> 0 === after[15],
        );
        return {
          ...result,
          pc,
          registerOnly,
          changes,
          sequential,
          candidates: result.candidates.length ? result.candidates : registerOnly,
        };
      }),
    );
    const candidates = [...new Set(results.flatMap((result) => result.candidates))];
    const mnemonics = new Set(candidates.map((candidate) => candidate.split(" ")[0]));
    const opcode =
      results.every((result) => result.candidates.length) && mnemonics.size === 1
        ? candidates.length === 1
          ? candidates[0]
          : [...mnemonics][0]
        : "unk";
    const summary =
      candidates.length === 1
        ? "Candidate: " + candidates[0]
        : candidates.length > 1
          ? candidates.length + " candidates"
          : "No instruction identified";
    const text =
      "Analyze · " +
      outgoing.size +
      " comparable successor captures\n" +
      "Thumb reference model, not a decoded opcode or a target architecture claim. No bytes read. Separate replays may span multiple instructions; memory effects are not measured.\n" +
      results
        .map(({ from, pc, count, changed, candidates, registerOnly, changes, sequential }) => {
          const effects = changed.map((i) => names[i]).join(", ") || "none";
          const match = candidates.slice(0, 8).join(" / ");
          const missing =
            sequential && !changed.length
              ? "No observable effect; cannot distinguish a no-op from a store or unchanged result."
              : "No match in the modeled Thumb instructions.";
          return (
            fmt(from) +
            " → " +
            fmt(pc) +
            " · " +
            count +
            " pairs · register/flag changes: " +
            effects +
            "\n" +
            (match
              ? "Candidates: " +
                match +
                (candidates.length > 8 ? " / +" + (candidates.length - 8) + " more" : "")
              : missing) +
            (registerOnly.length
              ? "\nMatches without assuming Thumb flags or PC stride: " + registerOnly.join(" / ")
              : "") +
            (changes.length
              ? "\nObserved: " + changes.slice(0, 8).join(" | ") + (changes.length > 8 ? " | …" : "")
              : "")
          );
        })
        .join("\n\n");
    return {
      opcode,
      summary,
      text,
      unique: candidates.length === 1 && results.length === 1,
      strict: results.every((r) => r.candidates.length && !r.registerOnly.includes(r.candidates[0])),
    };
  }

  function analyzePairs(pairs) {
    return traceAnalysis(
      new Set(pairs.map(({ before, after }) => ({ ref: { values: before }, values: after }))),
    );
  }

  function registerEffects(valid) {
    const effects = [];
    let literal;
    for (let i = 0; i < 17; i++) {
      if (i === 15 || !valid.some((s) => s.after[i] !== s.before[i])) continue;
      const outputs = new Set(valid.map((s) => s.after[i]));
      const depends = [];
      const base = valid.find((s) => s.label === "Trace");
      if (base)
        for (let j = 0; j < 8; j++) {
          if (
            valid.some(
              (s) =>
                s.before[j] !== base.before[j] &&
                s.before.every((v, k) => k === j || v === base.before[k]) &&
                s.after[i] !== base.after[i],
            )
          )
            depends.push(names[j]);
        }
      const fixed = outputs.size === 1 && new Set(valid.map((s) => s.before[i])).size > 1;
      if (fixed && i < 8 && valid[0].after[i] > 255)
        literal = "LDR " + names[i] + ", =0x" + fmt(valid[0].after[i]);
      const effect = fixed
        ? "constant 0x" +
          fmt(valid[0].after[i]) +
          (i < 8 && valid[0].after[i] > 255
            ? " · Thumb equivalent: LDR " +
              names[i] +
              ", =0x" +
              fmt(valid[0].after[i]) +
              " (pseudo, source unknown)"
            : "")
        : outputs.size + " output values" + (depends.length ? " · sensitive to " + depends.join(", ") : "");
      effects.push(names[i] + ": " + effect);
    }

    return { effects, literal };
  }

  /** Keep confidence in a behavioral match separate from eligibility for validation. */
  function activeProfile(pc, samples, valid, complete) {
    let analysis = analyzePairs(valid);
    const { effects, literal } = registerEffects(valid);

    const pseudo =
      analysis.opcode === "unk" &&
      literal &&
      effects.length === 1 &&
      valid.every((s) => s.before[16] & s.after[16] & 32 && s.after[15] === pc + 2);
    if (pseudo) analysis.opcode = literal;
    const distinct = new Set(valid.map((s) => s.before.join(","))).size;

    const coverage = distinct >= 33 ? 5 : distinct >= 17 ? 4 : distinct >= 9 ? 3 : distinct >= 3 ? 2 : 1;
    const limit =
      analysis.opcode === "unk" ? 0 : pseudo ? 3 : !analysis.unique ? 2 : !analysis.strict ? 3 : 5;
    analysis.confidence = Math.min(coverage, limit, complete ? 5 : 2);
    analysis.reason =
      distinct +
      " distinct inputs · " +
      (pseudo
        ? "constant result, source unknown"
        : !limit
          ? "no match"
          : !analysis.unique
            ? "ambiguous match"
            : !analysis.strict
              ? "register-only match"
              : "unique model match") +
      (complete ? "" : " · incomplete");
    const linkHalf =
      valid.some((s) => s.before[14] !== s.after[14]) &&
      valid.every(
        (s) =>
          s.before[16] & 32 &&
          s.after[15] === pc + 2 &&
          s.before.every((v, i) => i === 14 || i === 15 || v === s.after[i]),
      );
    if (linkHalf) {
      analysis.opcode = "BL (1/2)";
      analysis.confidence = 2.5;
      analysis.reason = "50% heuristic · only R14 changed, PC advanced by 2";
    }
    const branch = instructionProfile.profileBranch(samples);
    if (branch) {
      Object.assign(analysis, branch);
      if (!complete) analysis.confidence = Math.min(2, analysis.confidence);
    }
    analysis.summary = analysis.opcode + " · " + analysis.confidence + "/5 · " + analysis.reason;
    analysis.text =
      analysis.summary +
      "\nActive SPI/FIQ · " +
      valid.length +
      " pairs · delay " +
      valid[0].entryDelay +
      " → " +
      valid[0].delay +
      "\n" +
      effects.join("\n") +
      "\n" +
      analysis.text;
    const lines = samples.map(
      ({ label, before, after, valid }) =>
        label +
        " → " +
        fmt(after[15]) +
        (valid
          ? " · " +
            (after
              .flatMap((v, i) =>
                i === 15 || v === before[i] ? [] : [names[i] + ": " + fmt(before[i]) + " → " + fmt(v)],
              )
              .join(", ") || "unchanged")
          : " · rejected"),
    );
    analysis = { ...analysis, localEvidence: analysis.text, text: analysis.text + "\n\n" + lines.join("\n") };
    const resolved = branch
      ? branch.confidence === 5
      : analysis.unique && analysis.strict && !pseudo && !linkHalf;

    return { analysis, resolved };
  }

  function ineffectiveWrite(plan, base) {
    const overrides = new Map(plan.registers.map(({ register, value }) => [register, value]));
    const unchanged = plan.expectedRegisters.filter(
      ({ register, value }) => register < 15 && (overrides.get(register) ?? base[register]) === value,
    );
    return unchanged.length
      ? "Expected write already equals the input: " +
          unchanged.map(({ register, value }) => names[register] + "=0x" + fmt(value)).join(", ") +
          ". Choose a different input for written registers; omit unchanged registers."
      : null;
  }

  /** Compare all registers and watched words. Omitted predictions mean unchanged,
   * except for the normal fall-through PC. */
  function compareProbe(pc, plan, measurement) {
    const { before, after, memory } = measurement;
    const fallthrough = (pc + replayFlow.stride(before[16])) >>> 0;
    const registers = new Map(plan.expectedRegisters.map(({ register, value }) => [register, value]));
    const words = new Map(plan.expectedWords.map(({ address, value }) => [address, value]));
    return [
      ...before.map((value, register) => {
        const reference = register === 15 ? fallthrough : value;
        return {
          name: names[register],
          expected: registers.get(register) ?? reference,
          actual: after[register],
          reference,
          explicit: registers.has(register),
        };
      }),
      ...plan.words.map((address) => {
        const word = memory.find((x) => x.address === address);
        return {
          name: "0x" + fmt(address),
          expected: words.get(address) ?? word?.before,
          actual: word?.after,
          reference: word?.before,
          explicit: words.has(address),
        };
      }),
    ];
  }

  return { traceAnalysis, analyzePairs, activeProfile, ineffectiveWrite, compareProbe };
}
