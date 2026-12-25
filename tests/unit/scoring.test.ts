import test from "node:test";
import assert from "node:assert/strict";
import {
  QUESTION_DURATION_MS,
  SCORE_BASE_OFFSET,
  SCORE_MULTIPLIER,
  calcPoints,
  scoreFromRanked,
} from "../../shared/index.js";

test("calcPoints returns 850 for correct answer with 7000ms left (3s elapsed)", () => {
  assert.equal(calcPoints(true, 7_000), 850);
});

test("calcPoints returns 1000 at full duration and 750 at halfway", () => {
  assert.equal(calcPoints(true, QUESTION_DURATION_MS), 1_000);
  assert.equal(calcPoints(true, QUESTION_DURATION_MS / 2), 750);
});

test("calcPoints returns 0 for wrong, missing, zero, or negative time left", () => {
  assert.equal(calcPoints(false, 7_000), 0);
  assert.equal(calcPoints(false, QUESTION_DURATION_MS), 0);
  assert.equal(calcPoints(true, 0), 0);
  assert.equal(calcPoints(true, -500), 0);
});

test("calcPoints clamps overflows and tiny positive values", () => {
  assert.equal(calcPoints(true, QUESTION_DURATION_MS + 5_000), 1_000);
  assert.equal(calcPoints(true, 1), 500);
});

test("scoreFromRanked maps base offset and non-positive values to 0", () => {
  assert.equal(scoreFromRanked(SCORE_BASE_OFFSET), 0);
  assert.equal(scoreFromRanked(0), 0);
  assert.equal(scoreFromRanked(-1_000), 0);
});

test("scoreFromRanked breaks ties by lower responseMs while preserving displayed score", () => {
  const points = calcPoints(true, 7_000); // 850
  const fasterRanked = SCORE_BASE_OFFSET + points * SCORE_MULTIPLIER - 3_000;
  const slowerRanked = SCORE_BASE_OFFSET + points * SCORE_MULTIPLIER - 4_000;

  assert.ok(fasterRanked > slowerRanked);
  assert.equal(scoreFromRanked(fasterRanked), 850);
  assert.equal(scoreFromRanked(slowerRanked), 850);
});

test("scoreFromRanked stays exact across 99 questions at max responseMs", () => {
  let ranked = SCORE_BASE_OFFSET;
  const pointsPerQ = 500;

  for (let q = 0; q < 99; q++) {
    ranked += pointsPerQ * SCORE_MULTIPLIER - QUESTION_DURATION_MS;
  }

  assert.equal(scoreFromRanked(ranked), 99 * pointsPerQ);
});
