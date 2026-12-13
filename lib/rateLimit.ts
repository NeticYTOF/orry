import db = require("./db");

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = Number(process.env.ORRY_RATE_LIMIT_MAX ?? process.env.RIVET_RATE_LIMIT_MAX) || 8;

// The one user-facing sentence for a rate limit. Callers import this instead of
// keeping their own copy, so an edit lands in every surface at once.
const RATE_LIMIT_NOTICE = "woah slow down a sec \u2014 gimme a minute to catch up :pls:";

interface RateLimitIdentity {
  userId?: string | null;
  scope?: string | null;
}
interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  dm?: boolean;
}

function decision(allowed: boolean, retryInMs: number, reason: string) {
  return { allowed, retryInMs, reason };
}

function resolveIdentity(identity: string | RateLimitIdentity | null): { userId: string | null; scope: string } {
  if (identity && typeof identity === "object") {
    return { userId: identity.userId || null, scope: identity.scope || "global" };
  }
  return { userId: typeof identity === "string" ? identity : null, scope: "global" };
}

function reservationKey(userId: string, scope: string) {
  // A scoped reservation is keyed by its channel; an unscoped one keeps the bare
  // user key it has always used, so the rows already in the table still count.
  return scope === "global" ? userId : `${scope}:${userId}`;
}

function check(
  identity: string | RateLimitIdentity | null,
  { windowMs = WINDOW_MS, max = MAX_PER_WINDOW, dm = false }: RateLimitOptions = {},
) {
  const resolved = resolveIdentity(identity);
  const userId = resolved.userId;

  if (!userId) {
    return dm ? decision(false, 0, "missing_identity") : decision(true, 0, "no_identity");
  }

  const key = reservationKey(userId, resolved.scope);
  const legacyKey = userId;
  const now = Date.now();
  const result = db
    .handle()
    .query(
      `INSERT INTO rate_limits (user_id, created_at)
       SELECT ?, ?
       WHERE (SELECT COUNT(*) FROM rate_limits
              WHERE user_id IN (?, ?) AND created_at > ?) < ?`,
    )
    .run(key, now, key, legacyKey, now - windowMs, max);

  return result.changes > 0 ? decision(true, 0, "reserved") : decision(false, windowMs, "limit");
}

export = { check, RATE_LIMIT_NOTICE, WINDOW_MS, MAX_PER_WINDOW };
