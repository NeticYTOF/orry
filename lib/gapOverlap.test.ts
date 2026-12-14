const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pairOverlap, tokenSetCache, KEYWORD_SIM } = require("./gapOverlap") as typeof import("./gapOverlap");

// pairOverlap takes an optional token-set lookup, which is what lets these tests use fixed sets
// instead of depending on how retrieve.tokenize happens to split a sentence today.
function lookup(sets: Record<string, string[]>) {
  return (question: string) => new Set<string>(sets[question] || []);
}

const A = "authentication failure timeout retry";
const B = "authenticationx other things";

test("identical token sets overlap completely", () => {
  const sets = lookup({ [A]: ["alpha", "beta"], [B]: ["alpha", "beta"] });
  assert.equal(pairOverlap(A, B, sets), 1);
});

test("overlap is measured against the smaller set, not the union", () => {
  const sets = lookup({ [A]: ["alpha", "beta", "gamma"], [B]: ["alpha", "beta"] });
  assert.equal(pairOverlap(A, B, sets), 1);
});

test("disjoint short tokens overlap by nothing", () => {
  const sets = lookup({ [A]: ["alpha"], [B]: ["beta"] });
  assert.equal(pairOverlap(A, B, sets), 0);
});

test("an empty side never overlaps", () => {
  const sets = lookup({ [A]: [], [B]: ["alpha"] });
  assert.equal(pairOverlap(A, B, sets), 0);
});

test("a long token contained in the other question floors the result at the keyword similarity", () => {
  // No token is shared, so the set overlap is 0, but "authentication" sits inside "authenticationx".
  const sets = lookup({
    [A]: ["authentication", "failure", "timeout", "retry"],
    [B]: ["authenticationx", "other", "things"],
  });
  assert.equal(pairOverlap(A, B, sets), KEYWORD_SIM);
});

test("tokenSetCache returns the same set for the same question", () => {
  const cached = tokenSetCache(["repeat me twice", "another question"]);
  const first = cached("repeat me twice");
  assert.equal(cached("repeat me twice"), first);
  assert.equal(cached("never seen before"), cached("never seen before"));
});

export {};
