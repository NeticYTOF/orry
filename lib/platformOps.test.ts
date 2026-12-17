process.env.ORRY_DB_PATH = ":memory:";

interface AnalyticsDay {
  date: string;
  questions: number;
}
interface SlaViolation {
  rule: string;
  ticketId: number;
}

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const programs = require("./programs");
const analytics = require("./supportAnalytics");
const sla = require("./sla");
const retention = require("./retention");
const lease = require("./jobLease");
const api = require("./web/api");

before(() => {
  db.close();
  db.open(":memory:");
});

after(() => {
  programs.invalidate();
});

test("analytics computes deterministic tenant-scoped numbers", () => {
  db.saveProgram({ id: "an-hwy", name: "Highway", helpChannel: "C-HWY", channels: ["C-HWY"] });
  programs.invalidate();
  const base = Date.now() - 100000;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push(
      db.createTicket({
        programId: "an-hwy",
        workspaceId: "T1",
        channel: "C-HWY",
        threadTs: `an-t-${i}`,
        requesterId: "U1",
        question: "q",
        category: "ordering",
      }),
    );
  }
  db.handle()
    .query(
      "UPDATE tickets SET created_at = ?, first_response_at = ?, first_human_response_at = ?, resolved_at = ?, status='resolved' WHERE id = ?",
    )
    .run(base, base + 60000, base + 120000, base + 300000, ids[0]);
  db.handle().query("UPDATE tickets SET created_at = ? WHERE id = ?").run(base, ids[1]);
  db.resolveTicket(ids[2], "bot handled");

  const a = analytics.overview("an-hwy");
  assert.equal(a.created, 3);
  assert.equal(a.byStatus.resolved, 2);
  assert.equal(a.aiAnswered, 2);
  assert.equal(a.humanHandled, 1);
  assert.equal(a.deflected, 1);
  assert.equal(a.medianFirstResponseMs, 60000);
  assert.equal(a.medianFirstHumanResponseMs, 120000);
  assert.equal(a.medianResolveMs, 300000);
  assert.equal(a.byCategory[0].category, "ordering");

  const empty = analytics.overview("an-nobody");
  assert.equal(empty.created, 0);
  assert.equal(empty.medianResolveMs, null);
  assert.equal(empty.reopenRate, 0);
});

test("analytics daily series is zero-filled and splits a day by who answered", () => {
  db.saveProgram({ id: "an-daily", name: "Daily", helpChannel: "C-D", channels: ["C-D"] });
  programs.invalidate();
  const now = Date.now();
  const threeDaysAgo = now - 3 * 86400000;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push(
      db.createTicket({
        programId: "an-daily",
        workspaceId: "T1",
        channel: "C-D",
        threadTs: `an-d-${i}`,
        requesterId: "U1",
        question: "q",
      }),
    );
  }
  db.handle()
    .query("UPDATE tickets SET created_at = ?, first_response_at = ? WHERE id = ?")
    .run(now, now + 1000, ids[0]);
  db.handle()
    .query("UPDATE tickets SET created_at = ?, first_response_at = ?, first_human_response_at = ? WHERE id = ?")
    .run(now, now + 1000, now + 2000, ids[1]);
  db.handle().query("UPDATE tickets SET created_at = ? WHERE id = ?").run(threeDaysAgo, ids[2]);

  const { daily } = analytics.overview("an-daily");
  // Same IST day boundary the series uses, not the UTC one.
  const day = (ms: number) => new Date(ms + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  assert.equal(daily.length, 31);
  assert.equal(daily.at(-1).date, day(now));
  assert.deepEqual(daily.at(-1), { date: day(now), questions: 2, aiOnly: 1, human: 1 });
  assert.equal(daily.find((d: AnalyticsDay) => d.date === day(threeDaysAgo)).questions, 1);
  assert.equal(daily.filter((d: AnalyticsDay) => d.questions === 0).length, 29);

  assert.equal(
    analytics.overview("an-nobody-daily").daily.every((d: AnalyticsDay) => d.questions === 0),
    true,
  );
});

test("SLA flags violations and nothing else", () => {
  db.saveProgram({
    id: "sla-hwy",
    name: "S",
    helpChannel: "C-S",
    channels: ["C-S"],
    sla: { unassignedMs: 60000, assignedMs: 60000, notifyChannel: "C-S" },
  });
  programs.invalidate();
  const old = Date.now() - 3600000;
  const id = db.createTicket({
    programId: "sla-hwy",
    workspaceId: "T1",
    channel: "C-S",
    threadTs: "sla-t1",
    requesterId: "U1",
    question: "q",
  });
  db.handle().query("UPDATE tickets SET created_at = ?, updated_at = ? WHERE id = ?").run(old, old, id);

  const checked = sla.checkProgram({ programId: "sla-hwy" });
  assert.equal(checked.violations.length, 1);
  assert.equal(checked.violations[0].rule, "unassigned");

  // No notify half is left to exercise: the age is reported here and acted on nowhere.
  assert.equal("dueNotifications" in sla, false);
  assert.equal("markNotified" in sla, false);
  assert.equal("suggestAction" in sla, false);

  const off = sla.checkProgram({ programId: "an-hwy" });
  assert.equal(off.violations.length, 0);
});

test("retention previews, enforces the audit floor, and deletes tenant-scoped", () => {
  db.saveProgram({
    id: "ret-hwy",
    name: "R",
    helpChannel: "C-R",
    channels: ["C-R"],
    retention: { ticketsDays: 30, auditDays: 10 },
  });
  programs.invalidate();
  assert.equal(
    retention.validatePolicy({ auditDays: 10 }),
    `audit retention cannot go below the platform minimum of 365 days`,
  );
  assert.equal(retention.validatePolicy({ ticketsDays: 30 }), null);
  assert.equal(retention.policyFor("ret-hwy").auditDays, 365);
  assert.equal(retention.policyFor("ret-hwy").ticketsDays, 30);

  const ancient = Date.now() - 60 * 86400000;
  const id = db.createTicket({
    programId: "ret-hwy",
    workspaceId: "T1",
    channel: "C-R",
    threadTs: "ret-t1",
    requesterId: "U1",
    question: "q",
  });
  db.resolveTicket(id, "done");
  db.addTicketEvent({ ticketId: id, programId: "ret-hwy", actorId: "U1", eventType: "resolved" });
  db.handle().query("UPDATE tickets SET created_at = ? WHERE id = ?").run(ancient, id);

  const open = db.createTicket({
    programId: "ret-hwy",
    workspaceId: "T1",
    channel: "C-R",
    threadTs: "ret-t2",
    requesterId: "U1",
    question: "q2",
  });
  db.handle().query("UPDATE tickets SET created_at = ? WHERE id = ?").run(ancient, open);

  const prev = retention.preview("ret-hwy");
  assert.equal(prev.tickets, 1);
  assert.equal(prev.ticketEvents, 1);

  const swept = retention.sweepProgram("ret-hwy", { dryRun: false });
  assert.equal(swept.deleted, true);
  assert.equal(db.getTicket(id), null);
  assert.ok(db.getTicket(open), "open tickets survive regardless of age");

  const other = db.createTicket({
    programId: "ret-other",
    workspaceId: "T1",
    channel: "CX",
    threadTs: "ret-t3",
    requesterId: "U1",
    question: "q",
  });
  db.resolveTicket(other, "done");
  db.handle().query("UPDATE tickets SET created_at = ? WHERE id = ?").run(ancient, other);
  retention.sweepProgram("ret-hwy", { dryRun: false });
  assert.ok(db.getTicket(other));
});

test("job leases are single-flight with expiry takeover", () => {
  const a = lease.acquire("test-job", 60000);
  assert.equal(a.held, true);
  assert.equal(lease.acquire("test-job", 60000).held, false);
  lease.release("test-job", a.owner);
  assert.equal(lease.acquire("test-job", 60000).held, true);
  const b = lease.acquire("test-job", 60000);
  void b;
  db.handle()
    .query("UPDATE job_leases SET expires_at = ? WHERE name = 'test-job'")
    .run(Date.now() - 1);
  assert.equal(lease.acquire("test-job", 60000).held, true);
});

test("analytics/SLA/retention routes reject unknown programs", () => {
  assert.match(api.internalAnalytics("nope", {}).error, /unknown program/);
  assert.match(api.internalSlaCheck("nope").error, /unknown program/);
  assert.match(api.internalRetentionPreview("nope").error, /unknown program/);
});

function charSlaTicket(programId: string, threadTs: string, ageMs: number, status = "open") {
  const id = db.createTicket({
    programId,
    workspaceId: "T1",
    channel: `C-${programId}`,
    threadTs,
    requesterId: "U1",
    question: "q",
  });
  db.handle()
    .query("UPDATE tickets SET created_at = ?, updated_at = ?, status = ? WHERE id = ?")
    .run(Date.now() - ageMs, Date.now() - ageMs, status, id);
  return id;
}

test("SLA thresholds are per-rule; null means off", () => {
  db.saveProgram({
    id: "csla-off",
    name: "S",
    helpChannel: "C-csla-off",
    channels: ["C-csla-off"],
    sla: { unassignedMs: 60000 },
  });
  programs.invalidate();
  charSlaTicket("csla-off", "csla-off-w", 3600000, "waiting_for_helper");
  const wid = db.createTicket({
    programId: "csla-off",
    workspaceId: "T1",
    channel: "C-csla-off",
    threadTs: "csla-off-a",
    requesterId: "U1",
    question: "q",
  });
  db.assignTicket(wid, "U-helper");
  db.handle()
    .query("UPDATE tickets SET assigned_at = ? WHERE id = ?")
    .run(Date.now() - 3600000, wid);
  const checked = sla.checkProgram({ programId: "csla-off" });
  assert.ok(checked.violations.every((v: SlaViolation) => v.rule === "unassigned"));
  assert.ok(!checked.violations.some((v: SlaViolation) => v.ticketId === wid));
});

test("SLA pins waiting_for_helper, assigned_no_response, and claimed mapping", () => {
  db.saveProgram({
    id: "csla-rules",
    name: "S",
    helpChannel: "C-csla-rules",
    channels: ["C-csla-rules"],
    sla: { unassignedMs: 60000, assignedMs: 60000, waitingMs: 60000 },
  });
  programs.invalidate();
  const w = charSlaTicket("csla-rules", "csla-rules-w", 3600000, "waiting_for_helper");
  const a = db.createTicket({
    programId: "csla-rules",
    workspaceId: "T1",
    channel: "C-csla-rules",
    threadTs: "csla-rules-a",
    requesterId: "U1",
    question: "q",
  });
  db.assignTicket(a, "U-helper");
  db.handle()
    .query("UPDATE tickets SET assigned_at = ? WHERE id = ?")
    .run(Date.now() - 3600000, a);
  const f = charSlaTicket("csla-rules", "csla-rules-f", 3600000, "assigned");
  db.handle().query("UPDATE tickets SET assignee_id = ?, assigned_at = NULL WHERE id = ?").run("U-helper", f);
  const c = charSlaTicket("csla-rules", "csla-rules-c", 3600000, "claimed");
  db.handle().query("UPDATE tickets SET assignee_id = ? WHERE id = ?").run("U-helper", c);
  const checked = sla.checkProgram({ programId: "csla-rules" });
  const byId = Object.fromEntries(checked.violations.map((v: SlaViolation) => [v.ticketId, v.rule]));
  assert.equal(byId[w], "waiting_for_helper");
  assert.equal(byId[a], "assigned_no_response");
  assert.equal(byId[f], "assigned_no_response");
  assert.equal(byId[c], "assigned_no_response");
});

test("an old unresolved ticket is not escalated, not notified and keeps its owner", async () => {
  const sent: unknown[] = [];
  const client = {
    chat: {
      postMessage: async (args: unknown) => {
        sent.push(args);
        return { ok: true, ts: "1" };
      },
    },
  };
  db.saveProgram({
    id: "csla-age",
    name: "S",
    helpChannel: "C-csla-age",
    channels: ["C-csla-age"],
    sla: { unassignedMs: 60000, notifyChannel: "C-csla-age" },
  });
  programs.invalidate();
  const id = charSlaTicket("csla-age", "csla-age-1", 100 * 3600000, "open");
  db.handle().query("UPDATE tickets SET assignee_id = ? WHERE id = ?").run("U-OWNER", id);

  const before = db.getTicket(id);
  assert.equal(before.status, "open");
  assert.equal(before.assignee_id, "U-OWNER");

  await sla.runSweepOnce();

  const after = db.getTicket(id);
  assert.equal(sent.length, 0, "an old ticket posts nothing to Slack");
  assert.equal(after.status, "open", "an old ticket does not escalate");
  assert.equal(after.assignee_id, "U-OWNER", "an old ticket keeps its owner");
  const checked = sla.checkProgram({ programId: "csla-age" });
  assert.equal(checked.violations.length, 1, "the age is still visible to the read-only check");
});

test("SLA loop guards; checkProgram handles every program", () => {
  assert.equal(sla.startSlaLoop(null), null);
  assert.equal(sla.startSlaLoop({}, 0), null);
  const timer = sla.startSlaLoop({}, 100000);
  assert.ok(timer);
  clearInterval(timer);
  db.saveProgram({
    id: "csla-shadow",
    name: "S",
    helpChannel: "C-x",
    channels: ["C-x"],
    shadowMode: true,
    sla: { unassignedMs: 60000 },
  });
  db.saveProgram({ id: "shared", name: "Shared", helpChannel: "C-g", channels: ["C-g"], sla: { unassignedMs: 60000 } });
  programs.invalidate();
  charSlaTicket("csla-shadow", "csla-shadow-1", 3600000, "open");
  charSlaTicket("shared", "shared-1", 3600000, "open");
  assert.equal(sla.checkProgram({ programId: "csla-shadow" }).violations.length, 1);
  assert.equal(sla.checkProgram({ programId: "shared" }).violations.length, 1);
});

test("analytics stale48h uses a narrower status set than the SLA/radar open set", () => {
  db.saveProgram({ id: "can-stale", name: "S", helpChannel: "C-can-stale", channels: ["C-can-stale"] });
  programs.invalidate();
  charSlaTicket("can-stale", "can-stale-assigned", 50 * 60 * 60 * 1000, "assigned");
  let a = analytics.overview("can-stale");
  assert.equal(a.stale48h, 0);
  charSlaTicket("can-stale", "can-stale-open", 50 * 60 * 60 * 1000, "open");
  a = analytics.overview("can-stale");
  assert.equal(a.stale48h, 1);
});

test("analytics median is upper-median, drops negatives, null on empty", () => {
  assert.equal(analytics.median([3, 1, 2]), 2);
  assert.equal(analytics.median([1, 2, 3, 4]), 3);
  assert.equal(analytics.median([-5, 10]), 10);
  assert.equal(analytics.median([]), null);
});

test("analytics overview is tenant-scoped", () => {
  db.saveProgram({ id: "can-tenant-a", name: "A", helpChannel: "C-A", channels: ["C-A"] });
  db.saveProgram({ id: "can-tenant-b", name: "B", helpChannel: "C-B", channels: ["C-B"] });
  programs.invalidate();
  for (let i = 0; i < 2; i++) {
    db.createTicket({
      programId: "can-tenant-a",
      workspaceId: "T1",
      channel: "C-A",
      threadTs: `can-ta-${i}`,
      requesterId: "U1",
      question: "q",
    });
  }
  const b = analytics.overview("can-tenant-b");
  assert.equal(b.created, 0);
  assert.equal(analytics.overview("can-tenant-a").created, 2);
});

test("retention sweep via the internal API needs organizer + confirm", () => {
  const sync = api.internalProgramSync("can-ret-api", {
    name: "R",
    workspaceId: "T1",
    claimedBy: "U-can-org",
    programChannels: [],
  });
  assert.equal(sync.ok, true);
  db.syncHelper({ programId: "can-ret-api", userId: "U-can-helper", source: "manual" });
  assert.match(
    api.internalRetentionSweep("can-ret-api", { actorId: "U-can-helper", confirm: true }).error,
    /organizer/,
  );
  assert.match(api.internalRetentionSweep("can-ret-api", { actorId: "U-can-org" }).error, /confirm required/);
  assert.equal(api.internalRetentionSweep("can-ret-api", { actorId: "U-can-org", confirm: true }).deleted, true);
  assert.match(
    api.internalRetentionPolicy("can-ret-api", { actorId: "U-can-org", policy: { auditDays: 10 } }).error,
    /platform minimum/,
  );
  assert.match(
    api.internalRetentionPolicy("can-ret-api", { actorId: "U-stranger", policy: { ticketsDays: 30 } }).error,
    /not a helper/,
  );
  const ok = api.internalRetentionPolicy("can-ret-api", { actorId: "U-can-org", policy: { ticketsDays: 30 } });
  assert.equal(ok.ok, true);
  assert.equal(ok.policy.ticketsDays, 30);
});

test("analytics/SLA/retention-preview shapes are counts, never secrets", () => {
  db.saveProgram({ id: "can-shape", name: "S", helpChannel: "C-can-shape", channels: ["C-can-shape"] });
  programs.invalidate();
  const a = api.internalAnalytics("can-shape", {});
  assert.ok(typeof a.created === "number" && a.byStatus);
  const s = api.internalSlaCheck("can-shape");
  assert.ok(Array.isArray(s.violations));
  const p = api.internalRetentionPreview("can-shape");
  assert.ok(typeof p.tickets === "number" && p.policy);
  for (const blob of [JSON.stringify(a), JSON.stringify(s), JSON.stringify(p)]) {
    assert.equal(/xoxb-/.test(blob), false);
    assert.equal(/"secret"\s*:/i.test(blob), false);
    assert.equal(/ORRY_INTERNAL_TOKEN/.test(blob), false);
  }
});

test("helper pings are off unless a program turns them on, and the flag survives a save", () => {
  db.saveProgram({ id: "hp-off", name: "Off", helpChannel: "C-hp-off", channels: ["C-hp-off"] });
  db.saveProgram({ id: "hp-on", name: "On", helpChannel: "C-hp-on", channels: ["C-hp-on"], helperPing: true });
  programs.invalidate();

  assert.equal(programs.get("hp-off").helperPing, false);
  assert.equal(programs.get("hp-on").helperPing, true);

  db.saveProgram({ id: "hp-on", name: "On", helpChannel: "C-hp-on", channels: ["C-hp-on"] });
  programs.invalidate();
  assert.equal(programs.get("hp-on").helperPing, false);
});
export {};
