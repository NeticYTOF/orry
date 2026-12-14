process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db") as typeof import("./db");
const helperRoute = require("./helperRoute") as typeof import("./helperRoute");
const assignmentLifecycle = require("./assignmentLifecycle") as typeof import("./assignmentLifecycle");

db.open(":memory:");

function prog(id: string, helpers: string[] = []): void {
  db.saveProgram({ id, name: id, helpChannel: `C-${id}`, channels: [`C-${id}`] });
  for (const h of helpers) db.syncHelper({ programId: id, userId: h, source: "manual" });
}

function newTicket(programId: string, overrides: { category?: string | null } = {}): ReturnType<typeof db.getTicket> {
  const id = db.createTicket({
    programId,
    channel: `C-${programId}`,
    threadTs: `t-${programId}-${Math.random().toString(36).slice(2)}`,
    requesterId: "U-req",
    question: "q",
    category: (overrides.category || null) as unknown as null,
  });
  return db.getTicket(id);
}

test("pingFatigue counts only offers targeting this helper, ignoring pool offers and other helpers", () => {
  prog("fatigue-a", ["U-A", "U-B"]);
  const ticket = newTicket("fatigue-a");
  assignmentLifecycle.recordOffer({ ticket, to: null, source: "queue" });
  assignmentLifecycle.recordOffer({ ticket, to: "U-A", source: "ping" });
  const ticket2 = newTicket("fatigue-a");
  assignmentLifecycle.recordOffer({ ticket: ticket2, to: "U-B", source: "ping" });

  const fatigue = helperRoute.pingFatigue("fatigue-a", "U-A");
  assert.equal(fatigue.count, 1);
  assert.ok(fatigue.lastPingAt !== null);

  const untouched = helperRoute.pingFatigue("fatigue-a", "U-nobody");
  assert.equal(untouched.count, 0);
  assert.equal(untouched.lastPingAt, null);
});

test("pingFatigue only counts offers within the trailing 24h window", () => {
  prog("fatigue-b", ["U-A"]);
  const ticket = newTicket("fatigue-b");
  const old = Date.now() - 30 * 60 * 60 * 1000;
  db.addTicketEvent({
    ticketId: ticket.id,
    programId: "fatigue-b",
    eventType: "helper_assignment_offered",
    detail: { to: "U-A", source: "ping" } as unknown as null,
  });
  db.handle()
    .query(
      "UPDATE ticket_events SET created_at = ? WHERE program_id = 'fatigue-b' AND event_type = 'helper_assignment_offered'",
    )
    .run(old);

  const fatigue = helperRoute.pingFatigue("fatigue-b", "U-A");
  assert.equal(fatigue.count, 0, "an offer outside the 24h window must not count toward fatigue");
});

test("fatigue is a small penalty that can only break a near-tie, never outrank real category expertise", () => {
  const specialist = helperRoute.scoreHelper(
    { user_id: "U-specialist", role: "member" },
    {
      tag: "review",
      expertise: [{ tag: "review", solved_count: 5, reply_count: 0 }],
      load: 0,
      fatigue: { count: 5, lastPingAt: Date.now() },
    },
  );
  const allRounder = helperRoute.scoreHelper(
    { user_id: "U-allrounder", role: "member" },
    { tag: "review", expertise: [], load: 0, fatigue: { count: 0, lastPingAt: null } },
  );
  assert.ok(
    specialist.score > allRounder.score,
    "5 verified resolutions must still beat a fresh, unpinged all-rounder",
  );
});

test("fatigue breaks a near-tie in favor of the less-recently/less-frequently pinged helper", () => {
  const fresh = helperRoute.scoreHelper(
    { user_id: "U-fresh", role: "member" },
    {
      tag: "review",
      expertise: [{ tag: "review", solved_count: 1, reply_count: 0 }],
      load: 0,
      fatigue: { count: 0, lastPingAt: null },
    },
  );
  const fatigued = helperRoute.scoreHelper(
    { user_id: "U-fatigued", role: "member" },
    {
      tag: "review",
      expertise: [{ tag: "review", solved_count: 1, reply_count: 0 }],
      load: 0,
      fatigue: { count: 3, lastPingAt: Date.now() - 5 * 60 * 1000 },
    },
  );
  assert.ok(fresh.score > fatigued.score, "the less-pinged helper must win an otherwise-equal comparison");
  assert.ok(fresh.score - fatigued.score < 2, "the fatigue gap must stay smaller than a single category-match point");
});

test("recommend never returns an inactive or non-roster helper", () => {
  prog("fair-active", ["U-active"]);
  db.syncHelper({ programId: "fair-active", userId: "U-inactive", source: "manual" });
  db.removeHelper({ programId: "fair-active", userId: "U-inactive" });
  const ranked = helperRoute.recommend({ programId: "fair-active", limit: 10 });
  assert.ok(ranked.every((r) => r.userId !== "U-inactive"));
});

test("recommend prefers the less-recently-pinged helper between two similarly-qualified candidates", () => {
  prog("fair-tiebreak", ["U-quiet", "U-busy"]);
  helperRoute.recordResolution({ programId: "fair-tiebreak", userId: "U-quiet", category: "general_support" });
  helperRoute.recordResolution({ programId: "fair-tiebreak", userId: "U-busy", category: "general_support" });

  const _ticket = newTicket("fair-tiebreak");
  for (let i = 0; i < 3; i += 1) {
    const t = newTicket("fair-tiebreak");
    assignmentLifecycle.recordOffer({ ticket: t, to: "U-busy", source: "ping" });
  }

  const [top] = helperRoute.recommend({ programId: "fair-tiebreak", category: "general_support", limit: 2 });
  assert.equal(top.userId, "U-quiet");
});

test("recommend still lets a genuine specialist win even against a fatigued but broader all-rounder", () => {
  prog("fair-specialist", ["U-specialist", "U-allrounder"]);
  helperRoute.recordResolution({ programId: "fair-specialist", userId: "U-specialist", category: "hardware" });
  helperRoute.recordResolution({ programId: "fair-specialist", userId: "U-specialist", category: "hardware" });
  helperRoute.recordResolution({ programId: "fair-specialist", userId: "U-specialist", category: "hardware" });
  helperRoute.recordResolution({ programId: "fair-specialist", userId: "U-allrounder", category: "general_support" });
  helperRoute.recordResolution({ programId: "fair-specialist", userId: "U-allrounder", category: "shop_orders" });

  const [top] = helperRoute.recommend({ programId: "fair-specialist", category: "hardware", limit: 2 });
  assert.equal(top.userId, "U-specialist");
});

test("recommend excludes caller-supplied ids and Orry's bot user", () => {
  const { config } = require("./config");
  const saved = config.slack.botUserId;
  config.slack.botUserId = "U-BOTEX";
  try {
    prog("fair-exclude", ["U-BOTEX", "U-KEEP"]);
    helperRoute.recordResolution({ programId: "fair-exclude", userId: "U-BOTEX", category: "general" });
    const ranked = helperRoute.recommend({ programId: "fair-exclude", limit: 5, exclude: ["U-KEEP"] });
    assert.deepEqual(ranked, [], "every candidate excluded means no recommendation, never a fallback stranger");
    const kept = helperRoute.recommend({ programId: "fair-exclude", limit: 5 });
    assert.equal(kept[0].userId, "U-KEEP", "the bot user is excluded even without an explicit exclude list");
  } finally {
    config.slack.botUserId = saved;
  }
});

test("expertiseRouting off selects by plain workload in roster order", () => {
  prog("fair-plain", ["U-old-expert", "U-new-idle"]);
  for (let i = 0; i < 4; i += 1) {
    helperRoute.recordResolution({ programId: "fair-plain", userId: "U-old-expert", category: "pcb" });
  }
  for (let i = 0; i < 3; i += 1) {
    const id = db.createTicket({
      programId: "fair-plain",
      channel: "C-fair-plain",
      threadTs: `t-fair-plain-${i}`,
      requesterId: "U-req",
      question: "q",
    });
    db.assignTicket(id, "U-old-expert");
  }
  const [top] = helperRoute.recommend({ programId: "fair-plain", category: "pcb", limit: 2, expertiseRouting: false });
  assert.equal(top.userId, "U-new-idle", "load decides when expertise routing is off");
  assert.ok(!top.reasons.some((r) => /verified|declared|resolutions/.test(r)), "plain reasons never cite expertise");
  assert.ok(top.reasons.some((r) => /no open assigned tickets/.test(r)));

  prog("fair-plain-tie", ["U-first", "U-second"]);
  const a = helperRoute.recommend({ programId: "fair-plain-tie", limit: 2, expertiseRouting: false });
  const b = helperRoute.recommend({ programId: "fair-plain-tie", limit: 2, expertiseRouting: false });
  assert.deepEqual(a, b);
  assert.equal(a[0].userId, "U-first");
});

test("a helper who paused pings stays on the roster but is never recommended", () => {
  db.syncHelper({ programId: "ping-opt", userId: "U-quiet", source: "manual" });
  db.syncHelper({ programId: "ping-opt", userId: "U-loud", source: "manual" });
  assert.equal(db.setHelperPingEligible({ programId: "ping-opt", userId: "U-quiet", eligible: false }), true);
  assert.equal(db.isHelper("ping-opt", "U-quiet"), true, "still a helper for commands and manual assignment");
  const ids = helperRoute.recommend({ programId: "ping-opt", limit: 10 }).map((r) => r.userId);
  assert.deepEqual(ids, ["U-loud"]);
  db.setHelperPingEligible({ programId: "ping-opt", userId: "U-quiet", eligible: true });
  assert.ok(
    helperRoute
      .recommend({ programId: "ping-opt", limit: 10 })
      .map((r) => r.userId)
      .includes("U-quiet"),
  );
});
export {};
