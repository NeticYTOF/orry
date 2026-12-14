const { test } = require("node:test");
const assert = require("node:assert/strict");
const { analyticsDays } = require("./analyticsDays") as typeof import("./analyticsDays");

test("no window given means thirty days", () => {
  assert.equal(analyticsDays(), 30);
  assert.equal(analyticsDays({}), 30);
});

test("a usable window is passed through", () => {
  assert.equal(analyticsDays({ days: 7 }), 7);
  assert.equal(analyticsDays({ days: "12" }), 12);
  assert.equal(analyticsDays({ days: 365 }), 365);
});

test("zero and nonsense fall back to thirty rather than becoming a window", () => {
  // Number(0) || 30 is 30, and so is Number("abc") || 30: a missing or broken value must not
  // read as "today only", which would silently empty every chart.
  assert.equal(analyticsDays({ days: 0 }), 30);
  assert.equal(analyticsDays({ days: "abc" }), 30);
  assert.equal(analyticsDays({ days: null }), 30);
});

test("the window is clamped to one day at the bottom and a year at the top", () => {
  assert.equal(analyticsDays({ days: -5 }), 1);
  assert.equal(analyticsDays({ days: 400 }), 365);
  assert.equal(analyticsDays({ days: 1 }), 1);
});

export {};
