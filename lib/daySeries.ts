// The day-bucket series behind both the support analytics view and the dashboard volume
// chart: same buckets from the cutoff day to now, same three counters. It was written twice.
interface DayRow {
  created_at: number;
  first_response_at?: number | null;
  first_human_response_at?: number | null;
}

interface DayPoint {
  date: string;
  questions: number;
  aiOnly: number;
  human: number;
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function dailySeries<T extends DayRow>(rows: T[], cutoff: number, now: number): DayPoint[] {
  const days = new Map<string, DayPoint>();
  for (let t = Date.parse(`${utcDay(cutoff)}T00:00:00Z`); t <= now; t += 86400000) {
    const date = utcDay(t);
    days.set(date, { date, questions: 0, aiOnly: 0, human: 0 });
  }
  for (const row of rows) {
    const day = days.get(utcDay(row.created_at));
    if (!day) continue;
    day.questions += 1;
    if (row.first_human_response_at) day.human += 1;
    else if (row.first_response_at) day.aiOnly += 1;
  }
  return [...days.values()];
}

export = { utcDay, dailySeries };
