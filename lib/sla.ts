import db = require("./db");

interface DbRow {
  id?: number;
  program_id?: string;
  status?: string;
  created_at?: number;
  first_response_at?: number | null;
  resolved_at?: number | null;
  [key: string]: unknown;
}

interface Thresholds extends DbRow {
  sla_unassigned_ms?: number | null;
  sla_assigned_ms?: number | null;
  sla_waiting_ms?: number | null;
  sla_notify_channel?: string | null;
}

interface SlaTicket extends DbRow {
  id: number;
  status: string;
  created_at: number;
  assigned_since: number;
}

interface Violation {
  ticketId: number;
  rule: string;
  ageMs: number;
  thresholdMs: number;
}

const SLA_OPEN_STATUSES = ["open", "waiting_for_helper", "assigned", "claimed", "escalated", "reopened"];
const SLA_ASSIGNED_STATUSES = ["assigned", "claimed", "escalated", "reopened"];
const SLA_LOOP_DEFAULT_MIN = 15;
const SLA_LEASE_NAME = "sla-check";

function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) return String((error as { message?: unknown }).message);
  return String(error);
}

function programThresholds(programId: string): Thresholds {
  const row = db
    .handle()
    .query(
      "SELECT sla_unassigned_ms, sla_assigned_ms, sla_waiting_ms, sla_target_ms, sla_notify_channel FROM programs WHERE id = ?",
    )
    .get(programId) as Thresholds | null;
  return row || {};
}

function openTickets(programId: string): SlaTicket[] {
  return db
    .handle()
    .query(
      `SELECT id, status, assignee_id, created_at, updated_at, COALESCE(assigned_at, created_at) AS assigned_since
     FROM tickets WHERE program_id = ? AND status IN (${SLA_OPEN_STATUSES.map(() => "?").join(",")})`,
    )
    .all(programId, ...SLA_OPEN_STATUSES) as SlaTicket[];
}

function violationForTicket(ticket: SlaTicket, t: Thresholds, now: number): Violation | null {
  const age = now - ticket.created_at;
  if (ticket.status === "open" && t.sla_unassigned_ms && age > t.sla_unassigned_ms) {
    return { ticketId: ticket.id, rule: "unassigned", ageMs: age, thresholdMs: t.sla_unassigned_ms };
  }
  if (
    SLA_ASSIGNED_STATUSES.includes(ticket.status) &&
    t.sla_assigned_ms &&
    now - ticket.assigned_since > t.sla_assigned_ms
  ) {
    return {
      ticketId: ticket.id,
      rule: "assigned_no_response",
      ageMs: now - ticket.assigned_since,
      thresholdMs: t.sla_assigned_ms,
    };
  }
  if (ticket.status === "waiting_for_helper" && t.sla_waiting_ms && age > t.sla_waiting_ms) {
    return { ticketId: ticket.id, rule: "waiting_for_helper", ageMs: age, thresholdMs: t.sla_waiting_ms };
  }
  return null;
}

// Read-only: which tickets are past a program's thresholds, for the dashboard to show.
// Nothing acts on this answer any more (see startSlaLoop).
function checkProgram({ programId, now = Date.now() }: { programId?: string; now?: number } = {}):
  { error: string } | { violations: Violation[]; notifyChannel: string | null } {
  if (!programId) return { error: "programId required" };
  const t = programThresholds(programId);
  const violations = [];
  for (const ticket of openTickets(programId)) {
    const violation = violationForTicket(ticket, t, now);
    if (violation) violations.push(violation);
  }
  return { violations, notifyChannel: t.sla_notify_channel || null };
}

// A ticket being old is never a reason to escalate, notify, or change its owner (Aarav,
// 2026-12-14). This loop used to post a "stale tickets need attention" digest to the
// program's notify channel on every age threshold breach, stamping sla_notifications to
// keep a 24h cooldown per ticket and rule. All of that is gone on purpose.
//
// What is left is the helper-offer timeout sweep: an unaccepted offer expires and moves to
// the next candidate. That is about an offer nobody answered, not about ticket age, and it
// never changes the owner of a ticket that has one.
//
// One pass over every program, exported so a test can run it without waiting for the
// interval to fire.
async function runSweepOnce(): Promise<{ swept: number }> {
  const log = require("./log");
  const programs = require("./programs");
  let swept = 0;
  for (const prog of programs.all()) {
    if (!prog) continue;
    if (prog.shadowMode === true) continue;
    try {
      const result = require("./assignmentLifecycle").sweepProgramTimeouts({ programId: prog.id });
      swept += Number(result.swept || 0);
      if (result.swept > 0) log.info("assignmentLifecycle", `${prog.id}: timed out ${result.swept} unclaimed offer(s)`);
    } catch (e: unknown) {
      log.warn("assignmentLifecycle", `timeout sweep failed for ${prog.id}: ${errorMessage(e)}`);
    }
  }
  return { swept };
}

function startSlaLoop(
  _client: unknown,
  intervalMin = Number((process.env.ORRY_SLA_CHECK_MIN ?? process.env.RIVET_SLA_CHECK_MIN) || SLA_LOOP_DEFAULT_MIN),
): ReturnType<typeof setInterval> | null {
  if (!_client || !intervalMin || intervalMin <= 0) return null;
  const log = require("./log");
  const lease = require("./jobLease");
  const timer = setInterval(
    () => {
      lease
        .runOnce(SLA_LEASE_NAME, intervalMin * 60 * 1000, async () => {
          await runSweepOnce();
        })
        .catch((e: unknown) => log.error("sla", `loop failed: ${errorMessage(e)}`));
    },
    intervalMin * 60 * 1000,
  );
  if (timer.unref) timer.unref();
  return timer;
}

export = { checkProgram, runSweepOnce, startSlaLoop };
