// Who gets credit for resolving a ticket: the newest helper_reply from anyone on the program's
// helper list, else the assignee, else whoever resolved it. "On the helper list" means a
// program_helpers row for that program, so a removed helper still has a row and their reply still
// earns the credit. That is deliberate and it is pinned in lib/ticketSql.test.ts.
// The one-time backfill in db.ts and the live metric in ticketMetrics.ts have to agree or the same
// ticket scores differently before and after the backfill, so the expression lives here once. db.ts
// cannot import ticketMetrics (that would be a cycle), which is why this is its own module.
export const CREDIT_SQL = `COALESCE(
  t.resolved_credit_id,
  (SELECT e.actor_id FROM ticket_events e
   WHERE e.ticket_id = t.id AND e.program_id = t.program_id
     AND e.event_type = 'helper_reply' AND e.actor_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM program_helpers ph
                 WHERE ph.program_id = t.program_id AND ph.user_id = e.actor_id)
   ORDER BY e.created_at DESC, e.id DESC LIMIT 1),
  t.assignee_id,
  t.resolved_by
)`;
