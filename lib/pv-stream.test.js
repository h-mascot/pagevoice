const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shouldResumeEdgeStream } = require("./pv-stream.js");

test("shouldResumeEdgeStream starts immediately with zero underruns", () => {
  assert.equal(
    shouldResumeEdgeStream({ rate: 1, aheadSec: 0, underruns: 0, streamEnded: false }),
    true,
    "the initial part is allowed to start"
  );
  for (const [underruns, threshold] of [[1, 6], [2, 10], [3, 15], [4, 20]]) {
    assert.equal(
      shouldResumeEdgeStream({ rate: 1, aheadSec: threshold - 0.001, underruns, streamEnded: false }),
      false,
      `underrun ${underruns} holds just below ${threshold}s`
    );
    assert.equal(
      shouldResumeEdgeStream({ rate: 1, aheadSec: threshold, underruns, streamEnded: false }),
      true,
      `underrun ${underruns} resumes at ${threshold}s`
    );
  }
});
test("shouldResumeEdgeStream scales thresholds by playback rate", () => {
  for (const rate of [0.5, 1, 2, 3]) {
    for (const [underruns, baseThreshold] of [[1, 6], [2, 10], [3, 15], [4, 20]]) {
      const threshold = Math.min(20, baseThreshold * rate);
      assert.equal(
        shouldResumeEdgeStream({ rate, aheadSec: threshold - 0.001, underruns, streamEnded: false }),
        false,
        `rate ${rate}, underrun ${underruns} holds below ${threshold}s`
      );
      assert.equal(
        shouldResumeEdgeStream({ rate, aheadSec: threshold, underruns, streamEnded: false }),
        true,
        `rate ${rate}, underrun ${underruns} resumes at ${threshold}s`
      );
    }
  }
});

test("shouldResumeEdgeStream applies the 2-second floor and 20-second cap", () => {
  assert.equal(
    shouldResumeEdgeStream({ rate: 0.1, aheadSec: 2 - 0.001, underruns: 1, streamEnded: false }),
    false,
    "a direct sub-clamp rate still honors the 2-second floor"
  );
  assert.equal(
    shouldResumeEdgeStream({ rate: 0.1, aheadSec: 2, underruns: 1, streamEnded: false }),
    true
  );
  assert.equal(
    shouldResumeEdgeStream({ rate: 3, aheadSec: 20 - 0.001, underruns: 4, streamEnded: false }),
    false,
    "high rates cap the threshold at 20 seconds"
  );
  assert.equal(
    shouldResumeEdgeStream({ rate: 3, aheadSec: 20, underruns: 4, streamEnded: false }),
    true
  );
  assert.equal(
    shouldResumeEdgeStream({ rate: 1, aheadSec: 20 - 0.001, underruns: 7, streamEnded: false }),
    false,
    "counts beyond the fourth row keep the 20-second cap"
  );
  assert.equal(
    shouldResumeEdgeStream({ rate: 1, aheadSec: 20, underruns: 7, streamEnded: false }),
    true
  );
});

test("shouldResumeEdgeStream resumes at EOS even below the threshold", () => {
  for (const underruns of [1, 2, 3, 4, 5]) {
    assert.equal(
      shouldResumeEdgeStream({ rate: 1, aheadSec: 0, underruns, streamEnded: true }),
      true,
      `underruns ${underruns} resumes after EOS with no extra buffer`
    );
  }
});
