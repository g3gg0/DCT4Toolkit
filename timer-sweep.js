"use strict";

/**
 * One acquisition, independent of the DOM and USB transport.
 * Keep every frame for export, but index only usable captures. A hit belongs
 * to its observed PC; its incoming comparison belongs to the predecessor's
 * outgoing set. Neither link implies that the captures ran consecutively.
 */
class TimerSweep {
  frames = [];
  attempts = [];
  byAddress = new Map();
  #windows = new Map();
  #delta;
  #idle = 0;

  constructor(start, runs, flow) {
    this.start = start;
    this.runs = runs;
    this.flow = flow;
  }

  // Exclude the cyclic comparison graph from the public trace file.
  toJSON() {
    const { start, runs, frames, attempts } = this;
    return { start, runs, frames, attempts };
  }

  get exhausted() {
    return this.#idle >= this.runs * 128;
  }

  #classify({ c, r, pc, nopScan, delta }) {
    if (c[1] === 3) return "returned";
    if (!this.flow.thumb(r[16]) && pc % 4) return "unaligned 32-bit-mode PC";
    if (c[4] !== (nopScan?.count ?? delta)) return "wrong transfer length";
    if (pc >= 0x4000 && pc < 0x5000) return "before entry";
    if (pc % 2) return "unaligned PC";
    return "observed";
  }

  /** Return all addresses whose captures or outgoing comparisons changed. */
  record(frame) {
    const { delta, delay, pc, r } = frame;
    if (this.#delta !== delta) {
      this.#delta = delta;
      this.#idle = 0;
    }
    this.#idle++;
    this.frames.push(frame);
    frame.status = this.#classify(frame);
    if (frame.status !== "observed") return new Set();

    if (!this.byAddress.has(pc)) {
      this.byAddress.set(pc, {
        address: pc,
        stride: this.flow.stride(r[16]),
        hits: [],
        outgoing: new Set(),
      });
      this.#idle = 0;
    }
    const entry = this.byAddress.get(pc);
    const hit = {
      frame,
      delta,
      delay,
      index: this.frames.length,
      ref: null,
      values: [...r.slice(0, 15), pc, r[16]],
    };
    entry.hits.push(hit);
    const affected = new Set([entry]);
    const key = `${delta}:${delay}`;
    if (!this.#windows.has(key)) this.#windows.set(key, { states: new Map(), hits: [] });
    const bucket = this.#windows.get(key);
    bucket.hits.push(hit);
    const state = bucket.states.get(pc);
    const conflict = state && !state.mixed && hit.values.some((v, i) => v !== state.first.values[i]);
    if (!state) bucket.states.set(pc, { first: hit, mixed: false });
    else if (conflict) state.mixed = true;

    // A new PC or conflicting register state can invalidate existing links
    // in this delay bucket and the next one (delay counts down).
    if (!state || conflict) {
      for (const neighbor of [bucket, this.#windows.get(`${delta}:${delay - 1}`)]) {
        for (const sample of neighbor?.hits ?? []) this.#link(sample, affected);
      }
    } else {
      this.#link(hit, affected);
    }
    return affected;
  }

  #reference({ values, delta, delay }) {
    const pc = values[15],
      cpsr = values[16];
    const predecessor = (pc - this.flow.stride(cpsr)) >>> 0;
    const same = this.#windows.get(`${delta}:${delay}`)?.states;
    const earlier = this.#windows.get(`${delta}:${delay + 1}`)?.states;
    for (const state of [same?.get(predecessor), earlier?.get(predecessor)]) {
      if (state && !state.mixed && this.flow.thumb(state.first.values[16]) === this.flow.thumb(cpsr))
        return state.first;
    }
    // Only a single unambiguous earlier PC can suggest a non-sequential edge.
    if (earlier?.size !== 1) return null;
    const [state] = earlier.values();
    return state.mixed || state.first.values[15] === pc ? null : state.first;
  }

  #link(hit, affected) {
    const ref = this.#reference(hit);
    if (ref === hit.ref) return;
    if (hit.ref) {
      const previous = this.byAddress.get(hit.ref.values[15]);
      previous.outgoing.delete(hit);
      affected.add(previous);
    }
    hit.ref = ref;
    if (ref) {
      const source = this.byAddress.get(ref.values[15]);
      source.outgoing.add(hit);
      affected.add(source);
    }
  }
}

if (typeof module !== "undefined") module.exports = TimerSweep;
