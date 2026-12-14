const { test } = require("node:test");
const assert = require("node:assert/strict");
const { stateFingerprint, decisionKey } = require("./decisionKey") as typeof import("./decisionKey");

const state = {
  message: "why is checkout failing",
  conversationContext: ["a", "b"],
  program: "loadout",
  channelPosture: "help",
  addressed: true,
};

test("the fingerprint carries the five conversation fields in a fixed order and drops the rest", () => {
  assert.deepEqual(Object.keys(stateFingerprint(state)), [
    "message",
    "conversationContext",
    "program",
    "channelPosture",
    "addressed",
  ]);
  // A caller's own fields must not reach the fingerprint. Passed through a variable because
  // an object literal here is checked against the parameter type, which is the point.
  const withProvider: Record<string, unknown> = { ...state, provider: "openrouter" };
  assert.deepEqual(Object.keys(stateFingerprint(withProvider)), [
    "message",
    "conversationContext",
    "program",
    "channelPosture",
    "addressed",
  ]);
});

test("a field the caller left out keeps its slot instead of shifting the others", () => {
  assert.deepEqual(Object.keys(stateFingerprint({ message: "hi" })), [
    "message",
    "conversationContext",
    "program",
    "channelPosture",
    "addressed",
  ]);
});

test("the key is the sha256 of the JSON the engines build, provider fields in front", () => {
  // Pinned so a change to the field set or their order fails here rather than quietly
  // invalidating every cache entry the two decision engines share.
  const parts = { model: "gpt-5.4-nano", ...stateFingerprint(state) };
  assert.equal(
    JSON.stringify(parts),
    '{"model":"gpt-5.4-nano","message":"why is checkout failing","conversationContext":["a","b"],"program":"loadout","channelPosture":"help","addressed":true}',
  );
  assert.equal(decisionKey(parts), "a56f7bcc3045e82a7af7671a296feee342e7269e749ffc9de74fe265c5b7255c");
});

test("the same state hashes to the same key twice", () => {
  const parts = { model: "gpt-5.4-nano", ...stateFingerprint(state) };
  assert.equal(decisionKey(parts), decisionKey({ ...parts }));
});

test("one changed conversation field is a different key", () => {
  const base = { model: "gpt-5.4-nano", ...stateFingerprint(state) };
  assert.notEqual(
    decisionKey(base),
    decisionKey({ model: "gpt-5.4-nano", ...stateFingerprint({ ...state, addressed: false }) }),
  );
  assert.notEqual(
    decisionKey(base),
    decisionKey({ model: "gpt-5.4-nano", ...stateFingerprint({ ...state, program: "other" }) }),
  );
});

test("a different provider in front is a different key", () => {
  assert.notEqual(
    decisionKey({ model: "gpt-5.4-nano", ...stateFingerprint(state) }),
    decisionKey({ model: "gpt-5.4", ...stateFingerprint(state) }),
  );
});

export {};
