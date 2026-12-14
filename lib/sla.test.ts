process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const sla = require("./sla");

db.open(":memory:");

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

function program(id: string, thresholds: Record<string, unknown> = {}) {
  db.handle()
    .query(
      `INSERT OR REPLACE INTO programs
        (id, name, updated_at, sla_unassigned_ms, sla_assigned_ms, sla_waiting_ms, sla_notify_channel)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      id,
      NOW,
      thresholds.unassigned ?? null,
      thresholds.assigned ?? null,
      thresholds.waiting ?? null,
      thresholds.channel ?? null,
    );
}

let threadSeq = 0;
function ticket(programId: string, status: string, createdAt: number, assignedAt: number | null = null) {
  threadSeq += 1;
  const id = db.createTicket({
    programId,
    channel: "C-SLA",
    threadTs: `sla-${programId}-${threadSeq}`,
    requesterId: "U-ASKER",
    question: "how do i ship",
    createdAt,
  });
  db.handle()
    .query("UPDATE tickets SET status = ?, assigned_at = ?, updated_at = ? WHERE id = ?")
    .run(status, assignedAt, createdAt, id);
  return id;
}

function violationsOf(programId: string, now = NOW) {
  const result = sla.checkProgram({ programId, now });
  if ("error" in result) throw new Error(result.error);
  return result.violations;
}

test("unassigned rule fires past the threshold and not at it", () => {
  program("p-unassigned", { unassigned: HOUR });
  const past = ticket("p-unassigned", "open", NOW - HOUR - 1000);
  ticket("p-unassigned", "open", NOW - HOUR);
  const violations = violationsOf("p-unassigned");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].ticketId, past);
  assert.equal(violations[0].rule, "unassigned");
  assert.equal(violations[0].thresholdMs, HOUR);
});

test("assigned_no_response measures from the moment it was assigned", () => {
  program("p-assigned", { assigned: HOUR });
  const stale = ticket("p-assigned", "assigned", NOW - 10 * HOUR, NOW - HOUR - 1);
  ticket("p-assigned", "claimed", NOW - 10 * HOUR, NOW - 60 * 1000);
  const violations = violationsOf("p-assigned");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].ticketId, stale);
  assert.equal(violations[0].rule, "assigned_no_response");
  assert.equal(violations[0].ageMs, HOUR + 1);
});

test("waiting_for_helper uses the ticket age", () => {
  program("p-waiting", { waiting: HOUR });
  const stale = ticket("p-waiting", "waiting_for_helper", NOW - 2 * HOUR);
  const violations = violationsOf("p-waiting");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].ticketId, stale);
  assert.equal(violations[0].rule, "waiting_for_helper");
});

test("a null or zero threshold never fires", () => {
  program("p-nothreshold", { unassigned: 0 });
  ticket("p-nothreshold", "open", NOW - 100 * HOUR);
  assert.deepEqual(violationsOf("p-nothreshold"), []);
});

test("a closed ticket is not swept at all", () => {
  program("p-closed", { unassigned: HOUR });
  ticket("p-closed", "resolved", NOW - 100 * HOUR);
  assert.deepEqual(violationsOf("p-closed"), []);
});

test("checkProgram without a program id says so", () => {
  assert.deepEqual(sla.checkProgram({}), { error: "programId required" });
});

test("checkProgram returns the program's notify channel", () => {
  program("p-channel", { unassigned: HOUR, channel: "C-ORGANIZERS" });
  ticket("p-channel", "open", NOW - 2 * HOUR);
  const result = sla.checkProgram({ programId: "p-channel", now: NOW });
  if ("error" in result) throw new Error(result.error);
  assert.equal(result.notifyChannel, "C-ORGANIZERS");
});

test("an old unresolved ticket is reported but nothing acts on its age", () => {
  program("p-age", { unassigned: HOUR, channel: "C-ORGANIZERS" });
  ticket("p-age", "open", NOW - 100 * HOUR);
  const violations = violationsOf("p-age");
  assert.equal(violations.length, 1, "the read-only check still reports the age");
  assert.equal(violations[0].rule, "unassigned");
  // No notify path is left in the module, and nothing writes the notification ledger.
  assert.equal("dueNotifications" in sla, false);
  assert.equal("markNotified" in sla, false);
  assert.equal("suggestAction" in sla, false);
  const rows = db.handle().query("SELECT COUNT(*) AS n FROM sla_notifications WHERE program_id = ?").get("p-age") as {
    n: number;
  };
  assert.equal(rows.n, 0, "no sla_notifications row is written for an old ticket");
});

test("waiting_for_helper fires past the threshold and not at it", () => {
  program("p-waiting-edge", { waiting: HOUR });
  const past = ticket("p-waiting-edge", "waiting_for_helper", NOW - HOUR - 1);
  ticket("p-waiting-edge", "waiting_for_helper", NOW - HOUR);
  const violations = violationsOf("p-waiting-edge");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].ticketId, past);
  assert.equal(violations[0].rule, "waiting_for_helper");
});
export {};
