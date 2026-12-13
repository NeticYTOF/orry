// The program-scoped list read both answerOutcomes and outboundLog expose: same program
// check, same default seven-day window, same since/until validation, same page clamp.
// It lived twice; a window rule that lives twice drifts.
const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface WindowParams {
  since?: string | number | null;
  until?: string | number | null;
  limit?: string | number | null;
  offset?: string | number | null;
}

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function parseListWindow(
  programId: string,
  params: WindowParams = {},
): { error: string } | { since: number; until: number; limit: number; offset: number } {
  if (!programId || !require("./programs").get(programId)) return { error: "unknown program" };
  const until = present(params.until) ? Number(params.until) : Date.now();
  const since = present(params.since) ? Number(params.since) : until - DEFAULT_WINDOW_MS;
  if (!Number.isFinite(since) || !Number.isFinite(until))
    return { error: "since and until must be epoch milliseconds" };
  if (since >= until) return { error: "since must be before until" };
  const limit = Math.min(Math.max(Math.trunc(Number(params.limit)) || 100, 1), 500);
  const offset = Math.max(Math.trunc(Number(params.offset)) || 0, 0);
  return { since, until, limit, offset };
}

export = { parseListWindow, present };
