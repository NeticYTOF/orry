process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const programs = require("./programs");
const { parseListWindow, present } = require("./listWindow");

db.open(":memory:");

export {};

test("present treats null, undefined and empty string as absent", () => {
  assert.equal(present(null), false);
  assert.equal(present(undefined), false);
  assert.equal(present(""), false);
  assert.equal(present(0), true);
  assert.equal(present("0"), true);
});

test("parseListWindow refuses a program that does not exist", () => {
  assert.deepEqual(parseListWindow("nope"), { error: "unknown program" });
  assert.deepEqual(parseListWindow(""), { error: "unknown program" });
});

test("parseListWindow defaults to the seven days before now", () => {
  programs.saveProgram({ id: "lw", name: "List Window" });
  const before = Date.now();
  const win = parseListWindow("lw");
  assert.ok("since" in win && "until" in win);
  assert.ok(win.until >= before && win.until <= Date.now());
  assert.equal(win.until - win.since, 7 * 24 * 60 * 60 * 1000);
  assert.equal(win.limit, 100);
  assert.equal(win.offset, 0);
});

test("parseListWindow rejects a window that is not numeric", () => {
  assert.deepEqual(parseListWindow("lw", { since: "abc" }), {
    error: "since and until must be epoch milliseconds",
  });
  assert.deepEqual(parseListWindow("lw", { until: "abc" }), {
    error: "since and until must be epoch milliseconds",
  });
});

test("parseListWindow rejects an empty or inverted window", () => {
  assert.deepEqual(parseListWindow("lw", { since: 500, until: 500 }), {
    error: "since must be before until",
  });
  assert.deepEqual(parseListWindow("lw", { since: 900, until: 500 }), {
    error: "since must be before until",
  });
});

test("parseListWindow clamps the page and keeps explicit bounds", () => {
  const big = parseListWindow("lw", { since: 1, until: 2, limit: 5000, offset: -4 });
  assert.deepEqual(big, { since: 1, until: 2, limit: 500, offset: 0 });
  const small = parseListWindow("lw", { since: 1, until: 2, limit: 0, offset: 3 });
  assert.equal(small.limit, 100);
  assert.equal(small.offset, 3);
});
