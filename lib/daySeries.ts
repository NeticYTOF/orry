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

// The buckets are IST days (UTC+05:30, no daylight saving), not UTC days. A UTC boundary
// turns the day over at 05:30 IST, so a ticket filed at 09:00 on Monday was counted as
// Sunday's until 05:30 on Tuesday, and "resolved today" was really "resolved since 05:30".
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// The IST calendar day an instant falls in: exactly the UTC day of the instant shifted by
// the offset, which keeps the UTC rendering as the one primitive underneath.
function dayOf(ms: number): string {
  return utcDay(ms + IST_OFFSET_MS);
}

// The instant the IST day containing ms began.
function dayStart(ms: number): number {
  return Date.parse(`${dayOf(ms)}T00:00:00Z`) - IST_OFFSET_MS;
}

function dailySeries<T extends DayRow>(rows: T[], cutoff: number, now: number): DayPoint[] {
  const days = new Map<string, DayPoint>();
  for (let t = dayStart(cutoff); t <= now; t += 86400000) {
    const date = dayOf(t);
    days.set(date, { date, questions: 0, aiOnly: 0, human: 0 });
  }
  for (const row of rows) {
    const day = days.get(dayOf(row.created_at));
    if (!day) continue;
    day.questions += 1;
    if (row.first_human_response_at) day.human += 1;
    else if (row.first_response_at) day.aiOnly += 1;
  }
  return [...days.values()];
}

export = { dayOf, dayStart, dailySeries };
