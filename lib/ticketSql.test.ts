process.env.ORRY_DB_PATH = ":memory:";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const programs = require("./programs");
const metrics = require("./ticketMetrics");

// A file, not ":memory:", because the point is what happens on the next boot:
// close and reopen so the one-time backfill actually runs over seeded rows.
const FILE = path.join(os.tmpdir(), `orry-ticket-sql-${process.pid}-${Date.now()}.db`);
const P = "sql-prog";
const OTHER = "sql-other-prog";

const T = {
  latestReply: 0,
  replyBeatsAssignee: 0,
  strangerReply: 0,
  removedHelperReply: 0,
  resolverFallback: 0,
  nothingAtAll: 0,
  otherProgramEvent: 0,
};

function ticket(
  key: string,
  { assignee = null, resolvedBy = null }: { assignee?: string | null; resolvedBy?: string | null } = {},
) {
  const row = db
    .handle()
    .query(
      `INSERT INTO tickets
      (program_id, channel, thread_ts, requester_id, question, status, assignee_id,
       category, created_at, updated_at, resolved_at, resolved_by, resolved_credit_id)
     VALUES (?, 'C-sql', ?, 'U-ASKER', ?, 'resolved', ?, 'support', 1000, 1000, 2000, ?, NULL)`,
    )
    .run(P, key, key, assignee, resolvedBy);
  return Number(row.lastInsertRowid);
}

function helperReply(ticketId: number, actorId: string | null, createdAt: number, programId = P) {
  db.handle()
    .query(
      `INSERT INTO ticket_events (ticket_id, program_id, actor_id, event_type, created_at)
     VALUES (?, ?, ?, 'helper_reply', ?)`,
    )
    .run(ticketId, programId, actorId, createdAt);
}

function credit(ticketId: number): string | null {
  const row = db.handle().query("SELECT resolved_credit_id FROM tickets WHERE id = ?").get(ticketId);
  return row.resolved_credit_id;
}

function credited(programId: string, userId: string): number {
  return metrics.helperTotals(programId, userId, { since: 0 }).resolved;
}

before(() => {
  db.close();
  db.open(FILE);
  db.saveProgram({ id: P, name: "SQL credit", helpChannel: "C-sql", channels: ["C-sql"] });
  db.saveProgram({ id: OTHER, name: "Other", helpChannel: "C-sql-other", channels: ["C-sql-other"] });
  programs.invalidate();
  for (const userId of ["U-ONE", "U-TWO", "U-FORMER"]) db.syncHelper({ programId: P, userId });
  db.removeHelper({ programId: P, userId: "U-FORMER" });
  db.syncHelper({ programId: OTHER, userId: "U-ELSEWHERE" });

  T.latestReply = ticket("latest-reply", { assignee: "U-ONE", resolvedBy: "U-TWO" });
  helperReply(T.latestReply, "U-ONE", 3000);
  helperReply(T.latestReply, "U-TWO", 4000);

  T.replyBeatsAssignee = ticket("reply-beats-assignee", { assignee: "U-TWO" });
  helperReply(T.replyBeatsAssignee, "U-ONE", 3000);

  T.strangerReply = ticket("stranger-reply", { assignee: "U-TWO" });
  helperReply(T.strangerReply, "U-STRANGER", 3000);

  T.removedHelperReply = ticket("removed-helper-reply", { assignee: "U-TWO" });
  helperReply(T.removedHelperReply, "U-FORMER", 3000);

  T.resolverFallback = ticket("resolver-fallback", { resolvedBy: "U-TWO" });

  T.nothingAtAll = ticket("nothing-at-all");

  T.otherProgramEvent = ticket("other-program-event", { assignee: "U-ONE" });
  helperReply(T.otherProgramEvent, "U-ELSEWHERE", 3000, OTHER);
});

after(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(FILE + suffix, { force: true });
});

test("before the backfill the live expression still credits the right person", () => {
  assert.equal(credited(P, "U-TWO"), 3, "latest-reply, stranger-reply's assignee, resolver-fallback");
  assert.equal(credited(P, "U-ONE"), 2, "reply-beats-assignee, other-program-event's assignee");
  assert.equal(credited(P, "U-FORMER"), 1);
});

test("the backfill stores the same credit the live metric was already computing", () => {
  const before = { one: credited(P, "U-ONE"), two: credited(P, "U-TWO"), former: credited(P, "U-FORMER") };

  db.handle().query("DELETE FROM ticket_metrics_migrations WHERE version = 'resolved_credit_v1'").run();
  db.close();
  db.open(FILE);

  assert.deepEqual(
    {
      latestReply: credit(T.latestReply),
      replyBeatsAssignee: credit(T.replyBeatsAssignee),
      strangerReply: credit(T.strangerReply),
      removedHelperReply: credit(T.removedHelperReply),
      resolverFallback: credit(T.resolverFallback),
      nothingAtAll: credit(T.nothingAtAll),
      otherProgramEvent: credit(T.otherProgramEvent),
    },
    {
      latestReply: "U-TWO",
      replyBeatsAssignee: "U-ONE",
      strangerReply: "U-TWO",
      removedHelperReply: "U-FORMER",
      resolverFallback: "U-TWO",
      nothingAtAll: null,
      otherProgramEvent: "U-ONE",
    },
  );

  const afterBackfill = { one: credited(P, "U-ONE"), two: credited(P, "U-TWO"), former: credited(P, "U-FORMER") };
  assert.deepEqual(afterBackfill, before, "storing the credit moved nobody: backfill and live metric agree");
});

test("the backfill runs once, and a second boot leaves stored credit alone", () => {
  db.handle().query("UPDATE tickets SET resolved_credit_id = 'U-HAND-SET' WHERE id = ?").run(T.resolverFallback);
  db.close();
  db.open(FILE);

  assert.equal(credit(T.resolverFallback), "U-HAND-SET", "the migration guard keeps the stored value");
});

export {};
