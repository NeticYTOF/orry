// The day window every analytics endpoint accepts: 1 to 365 days, defaulting to 30 when the
// caller sends nothing usable. It was written out four times across the API and the dashboard,
// which is four chances for the window one surface offers to drift from the other.
function analyticsDays(query: { days?: unknown } = {}): number {
  return Math.min(Math.max(Number(query.days) || 30, 1), 365);
}

export = { analyticsDays };
