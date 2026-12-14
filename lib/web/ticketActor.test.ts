process.env.ORRY_DB_PATH = ":memory:";

type TestAny = any;
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db") as typeof import("../db");
const { ticketActorAllowed } = require("./ticketActor") as typeof import("./ticketActor");

before(() => {
  db.close();
  db.open(":memory:");
  db.saveProgram({ id: "prog-a", name: "Prog A" } as TestAny);
  db.saveProgram({ id: "prog-empty", name: "Prog Empty" } as TestAny);
  db.syncHelper({ programId: "prog-a", userId: "U-helper", source: "manual" } as TestAny);
});

test("a program helper is allowed", () => {
  assert.equal(ticketActorAllowed("prog-a", "U-helper"), true);
});

test("someone who is not a helper is not allowed", () => {
  assert.equal(ticketActorAllowed("prog-a", "U-stranger"), false);
});

test("a null actor is never allowed", () => {
  assert.equal(ticketActorAllowed("prog-a", null), false);
});

test("a program with no helpers allows nobody, not even a helper of another program", () => {
  assert.equal(ticketActorAllowed("prog-empty", "U-helper"), false);
});

test("an unknown program is refused rather than throwing", () => {
  assert.equal(ticketActorAllowed("prog-missing", "U-helper"), false);
});

export {};
