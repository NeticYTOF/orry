// A ratio rounded to three places, or null when there is nothing to divide by.
// This lived as three identical private copies (helperStats, ticketMetrics and
// web/dashboardApi) and the leaderboard reads more than one of them, so one
// definition keeps the same ticket scoring the same everywhere.
function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Number((numerator / denominator).toFixed(3)) : null;
}

export = { rate };
