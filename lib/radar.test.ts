process.env.ORRY_DB_PATH = ":memory:";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db") as unknown as TestDb;
const radar = require("./radar") as typeof import("./radar");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-14T12:00:00Z");
const PROGRAM = "radar-stale";

before(() => {
  db.close();
  db.open(":memory:");
  db.saveProgram({
    id: PROGRAM,
    name: "Radar Stale",
    posture: "passive",
    workspaceId: "ws-radar",
    helpChannel: "C-radar",
    channels: ["C-radar"],
    ticketVisibility: "dashboard",
  } as unknown as import("./types").Program);
});

// One ticket, aged exactly ageMs behind NOW, in the given status.
let seq = 0;
function seed(ageMs: number, status = "open", programId = PROGRAM) {
  seq += 1;
  const id = db.createTicket({
    programId,
    workspaceId: "ws-radar",
    channel: "C-radar",
    threadTs: `radar-${seq}`,
    requesterId: `U-radar-${seq}`,
    question: `question ${seq}`,
  });
  db.handle()
    .query("UPDATE tickets SET status = ?, created_at = ?, updated_at = ? WHERE id = ?")
    .run(status, NOW - ageMs, NOW - ageMs, id);
  return id;
}

test("no open tickets is no signal", () => {
  assert.equal(radar.detectStaleTickets("no-such-program", NOW), null);
});

test("a ticket under 12h old is not stale, and neither is one exactly 12h old", () => {
  seed(11 * HOUR + 59 * MINUTE);
  assert.equal(radar.detectStaleTickets("under-12h", NOW), null);
  const exact = seed(12 * HOUR, "open", "exactly-12h");
  assert.equal(radar.detectStaleTickets("exactly-12h", NOW), null, "the filter is strictly older than 12h");
  assert.ok(exact > 0);
});

test("one ticket just over 12h old raises a MEDIUM backlog signal", () => {
  seed(12 * HOUR + MINUTE, "open", "one-stale");
  const finding = radar.detectStaleTickets("one-stale", NOW);
  assert.ok(finding, "a stale ticket must raise a finding");
  assert.equal(finding.type, "STALE_TICKETS");
  assert.equal(finding.severity, "MEDIUM");
  assert.equal(finding.title, "1 ticket waiting >12h");
  assert.equal(finding.summary, "Oldest has waited 12h.");
  assert.equal(finding.fingerprint, "backlog");
  assert.equal(finding.evidence.count, 1);
  assert.equal(finding.evidence.oldestWaitMs, 12 * HOUR + MINUTE);
  assert.deepEqual(finding.evidence.statuses, ["open"]);
});

test("severity turns HIGH only past 24h, not at it", () => {
  seed(24 * HOUR, "open", "at-24h");
  const atDay = radar.detectStaleTickets("at-24h", NOW);
  assert.ok(atDay);
  assert.equal(atDay.severity, "MEDIUM", "exactly 24h is still MEDIUM");

  seed(24 * HOUR + MINUTE, "open", "past-24h");
  const pastDay = radar.detectStaleTickets("past-24h", NOW);
  assert.ok(pastDay);
  assert.equal(pastDay.severity, "HIGH");
  assert.equal(pastDay.summary, "Oldest has waited 24h.");
});

test("only the six open statuses count: resolved and ai_answered tickets never raise a backlog signal", () => {
  for (const status of ["resolved", "closed", "ai_answered"]) {
    seed(3 * 24 * HOUR, status, `status-${status}`);
    assert.equal(
      radar.detectStaleTickets(`status-${status}`, NOW),
      null,
      `${status} tickets must not be counted as stale`,
    );
  }
  for (const status of ["open", "waiting_for_helper", "assigned", "claimed", "escalated", "reopened"]) {
    seed(3 * 24 * HOUR, status, `open-${status}`);
    const finding = radar.detectStaleTickets(`open-${status}`, NOW);
    assert.ok(finding, `${status} is an open status and must count`);
    assert.equal(finding.severity, "HIGH");
  }
});

test("the count covers every stale ticket while the sample stops at the five oldest", () => {
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    // i = 0 is the youngest, so the seed order is the reverse of the age order
    ids.push(seed(13 * HOUR + i * MINUTE, "open", "sample-cap"));
  }
  const finding = radar.detectStaleTickets("sample-cap", NOW);
  assert.ok(finding);
  assert.equal(finding.evidence.count, 7);
  // oldest first: the last five seeds, reversed, because i = 6 is the oldest
  assert.deepEqual(finding.evidence.sampleTicketIds, [ids[6], ids[5], ids[4], ids[3], ids[2]]);
  assert.equal(finding.evidence.oldestWaitMs, 13 * HOUR + 6 * MINUTE);
  assert.equal(finding.title, "7 tickets waiting >12h");
});

test("statuses are deduplicated and the oldest wait rounds to whole hours", () => {
  seed(13 * HOUR + 40 * MINUTE, "open", "dedupe");
  seed(14 * HOUR, "claimed", "dedupe");
  seed(14 * HOUR + 20 * MINUTE, "open", "dedupe");
  const finding = radar.detectStaleTickets("dedupe", NOW);
  assert.ok(finding);
  assert.equal(finding.evidence.count, 3);
  assert.deepEqual(finding.evidence.statuses, ["open", "claimed"]);
  assert.equal(finding.summary, "Oldest has waited 14h.", "14h20m rounds to 14h");
});

test("a second program's tickets are not counted", () => {
  seed(20 * HOUR, "open", "tenant-a");
  seed(20 * HOUR, "open", "tenant-b");
  const finding = radar.detectStaleTickets("tenant-a", NOW);
  assert.ok(finding);
  assert.equal(finding.evidence.count, 1);
});

export {};
