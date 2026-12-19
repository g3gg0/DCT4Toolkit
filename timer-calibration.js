"use strict";

/** Bind the shared calibration panel. Both operations release the stop button on exit. */
function bindTimerCalibration({ payloads, hardwareSession }) {
  function showCalibration([ref, ...runs]) {
    const lines = ["Reference      " + ref.count + " loops"];
    if (ref.timing) {
      lines.push(
        "RAM markers    Loops + NOPs → executed instructions",
        ...ref.timing.samples.map(
          ({ coarse, nops, instructions }) =>
            "               " + coarse + " + " + nops + " → " + instructions,
        ),
      );
    }
    if (runs.length) {
      const counts = runs.map((s) => s.count).sort((a, b) => a - b);
      const n = counts.length;
      const matches = counts.filter((value) => value === ref.count).length;
      lines.push(
        "",
        "Exact match    " +
          matches +
          "/" +
          runs.length +
          " (" +
          ((100 * matches) / runs.length).toFixed(1) +
          "%)",
      );
      if (n) {
        const mean = counts.reduce((a, b) => a + b, 0) / n;
        const median = (counts[Math.floor((n - 1) / 2)] + counts[Math.floor(n / 2)]) / 2;
        const sigma = Math.sqrt(counts.reduce((sum, c) => sum + (c - mean) ** 2, 0) / n);
        lines.push(
          "Loop count     min " +
            counts[0] +
            "   max " +
            counts[n - 1] +
            "   mean " +
            mean.toFixed(2) +
            "   median " +
            median,
          n < 2
            ? "Jitter         need two runs"
            : "Jitter         peak-to-peak " +
                (counts[n - 1] - counts[0]) +
                "   σ " +
                sigma.toFixed(3) +
                " loops",
        );
      } else lines.push("No runs · loop statistics unavailable");
    }
    set("timerCalibResult", lines.join("\n"));
  }

  el("markerHardware").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    const runs = Number(el("calibRuns").value) || 1;
    return phoneAction("RAM marker test", async () => {
      const stop = el("calibStop"),
        frames = [];
      let stopped = false;
      stop.disabled = false;
      stop.onclick = () => {
        stopped = stop.disabled = true;
      };
      el("calibMeasurements").hidden = true;
      set("timerCalibResult", "");
      set("calibHardwareState", "Verifying RAM marker and calibrating…");
      try {
        await current.markerTest(payloads["asic2-be"], runs, (sample) => {
          frames.push(sample);
          const { ref, r } = sample;
          const hist = new Map();
          for (const f of frames) {
            const key = f.nops + " NOP · " + (f.ok ? f.k + " executed" : "invalid / outside marker");
            hist.set(key, (hist.get(key) || 0) + 1);
          }
          set("calibHardwareState", "Marker " + frames.length + "/" + runs);
          set(
            "timerCalibResult",
            [
              "Reference " + ref[1] + " loops · direct selection of the marker instruction",
              "R0–R7 + Thumb/PC consistent: " + frames.filter((f) => f.ok).length + "/" + frames.length,
              "Expected marker: " +
                frames.filter((f) => f.ok && f.k === f.expected).length +
                "/" +
                frames.length,
              ...Array.from(hist, ([key, n]) => key + ": " + n),
              "Last resume PC 0x" + fmt(r[15] - 4) + " · CPSR 0x" + fmt(r[16]),
              "R0–R7 " +
                r
                  .slice(0, 8)
                  .map((x) => fmt(x))
                  .join(" "),
            ].join("\n"),
          );
          return !stopped;
        });
        set("calibHardwareState", stopped ? "Stopped" : "Complete");
      } catch (e) {
        set("calibHardwareState", "Marker test failed · " + e.message);
        throw e;
      } finally {
        stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
  el("calibHardware").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    const runs = Number(el("calibRuns").value);
    return phoneAction("Calibrate Timer Trace on UPP 1120", async () => {
      const profile = payloads["asic2-be"];
      // The remote service selects and verifies its own bundled payload.
      let bytes;
      if (!current.remote) {
        bytes = Uint8Array.from(atob(profile.data), (c) => c.charCodeAt(0));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        const hash = Array.from(digest, (b) => fmt(b, 2))
          .join("")
          .toLowerCase();
        if (
          bytes.length !== profile.length ||
          hash !== profile.sha256 ||
          profile.ramBase !== 0 ||
          profile.loadAddress !== 0x4000 ||
          profile.controlAddress !== 0x2000 ||
          profile.endianness !== "big"
        )
          throw Error("Timer Trace image or profile does not match UPP 1120");
      }
      if (current !== hardwareSession()) throw Error("Shell session changed");
      set("timerCalibResult", "");
      const state = (message) => {
        set("calibHardwareState", message);
      };
      const rows = el("calibRows"),
        measurements = el("calibMeasurements"),
        stop = el("calibStop");
      const series = [];
      let stopped = false;
      rows.replaceChildren();
      measurements.hidden = true;
      el("calibRuns").disabled = true;
      stop.disabled = !runs;
      stop.onclick = () => {
        stopped = stop.disabled = true;
        set("calibHardwareState", "Stopping after current sample…");
      };
      try {
        const reference = await current.calibrateTimer(profile.entryPoint, bytes, state, {
          profile,
          runs,
          onSample(sample, i) {
            series.push(sample);
            const { count, units, completed, status: flags } = sample;
            const mismatch = count !== series[0].count;
            const status = !i ? "Reference" : mismatch ? "Loop deviation" : "OK";
            const follow =
              measurements.scrollHeight - measurements.scrollTop <= measurements.clientHeight + 2;
            const row = rows.insertRow();
            if (mismatch) row.className = "mismatch";
            for (const value of [
              i,
              count,
              count - series[0].count,
              completed + "/" + units,
              "0x" + fmt(flags, 4),
              status,
            ])
              row.insertCell().textContent = value;
            measurements.hidden = false;
            if (follow) measurements.scrollTop = measurements.scrollHeight;
            showCalibration(series);
            set("calibHardwareState", `Jitter runs ${i}/${runs}`);
            return !stopped;
          },
        });
        if (reference?.timing) showCalibration([reference, ...series.slice(1)]);
        state(`Calibration ${stopped ? "stopped" : "complete"} · ${series.length - 1}/${runs} jitter runs`);
      } catch (e) {
        set("calibHardwareState", "Calibration failed · restart the phone before retrying");
        throw e;
      } finally {
        el("calibRuns").disabled = false;
        stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
}
