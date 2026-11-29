/**
 * lib/pv-stream.js — pure Edge stream underrun policy (issue #33)
 *
 * This file is deliberately a classic script: offscreen.html may load it
 * lazily in a browser, while the Node export keeps the policy unit-testable.
 */

// Decide whether an audio element may resume after an underrun.  Before the
// first underrun playback is allowed immediately.  Later underruns require
// progressively more buffered media, while a completed stream can always
// resume so it can drain to the end.
const EDGE_RESUME_THRESHOLDS = [6, 10, 15, 20];

function shouldResumeEdgeStream({ rate, aheadSec, underruns, streamEnded } = {}) {
  const parsedRate = Number(rate);
  const nRate = Number.isFinite(parsedRate) ? parsedRate : 1;
  const nAhead = Number(aheadSec);
  const count = Math.max(0, Math.floor(Number(underruns) || 0));

  if (streamEnded || count <= 0) return true;

  const baseThreshold = EDGE_RESUME_THRESHOLDS[Math.min(count, EDGE_RESUME_THRESHOLDS.length) - 1];
  const threshold = Math.max(2, Math.min(20, baseThreshold * nRate));
  return nAhead >= threshold;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { shouldResumeEdgeStream };
}
