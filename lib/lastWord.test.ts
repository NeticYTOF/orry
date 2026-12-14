process.env.ORRY_DB_PATH = ":memory:";

type TestAny = any;
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db") as typeof import("./db");
const { helperLastWord, LAST_WORD_QUIET_MS } = require("./lastWord") as typeof import("./lastWord");

const NOW = Date.parse("2026-12-14T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

before(() => {
  db.close();
  db.open(":memory:");
  db.saveProgram({ id: "prog-lw", name: "Last Word" } as TestAny);
  db.syncHelper({ programId: "prog-lw", userId: "U-help", source: "manual" } as TestAny);
});

test("a helper who spoke last, after the quiet period, is returned with the time they spoke", () => {
  const at = NOW - 3 * DAY;
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    rows: [{ ts: at, userId: "U-help" }],
    now: NOW,
  });
  assert.deepEqual(result, { helperId: "U-help", at });
});

test("a helper who spoke inside the quiet period is not returned", () => {
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    rows: [{ ts: NOW - 60 * 1000, userId: "U-help" }],
    now: NOW,
  });
  assert.equal(result, null);
});

test("the requester speaking last is not a helper last word", () => {
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    rows: [
      { ts: NOW - 4 * DAY, userId: "U-help" },
      { ts: NOW - 3 * DAY, userId: "U-asker" },
    ],
    now: NOW,
  });
  assert.equal(result, null);
});

test("someone who is not a helper is not returned", () => {
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    rows: [{ ts: NOW - 3 * DAY, userId: "U-stranger" }],
    now: NOW,
  });
  assert.equal(result, null);
});

test("bot messages are skipped when looking for the last human", () => {
  const at = NOW - 3 * DAY;
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    rows: [
      { ts: at, userId: "U-help" },
      { ts: NOW - 60 * 1000, userId: "U-bot", isBot: true },
    ],
    now: NOW,
  });
  assert.deepEqual(result, { helperId: "U-help", at });
});

test("the thread starter is skipped, and second-precision timestamps are read as seconds", () => {
  const atMs = NOW - 3 * DAY;
  const result = helperLastWord({
    programId: "prog-lw",
    requesterId: "U-asker",
    threadTs: "1700000000.000100",
    rows: [
      { ts: "1700000000.000100", userId: "U-help" },
      { ts: Math.round(atMs / 1000), userId: "U-help" },
    ],
    now: NOW,
  });
  assert.deepEqual(result, { helperId: "U-help", at: Math.round(atMs / 1000) * 1000 });
});

test("an empty thread has no last word", () => {
  assert.equal(helperLastWord({ programId: "prog-lw", requesterId: "U-asker", rows: [], now: NOW }), null);
  assert.equal(LAST_WORD_QUIET_MS, 2 * DAY);
});

export {};
