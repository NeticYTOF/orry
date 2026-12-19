// Messages being handled right now. A deploy waits for this set to empty so a
// restart cannot kill an answer that was already claimed.
const active = new Set<string>();

function begin(ts: string | null | undefined) {
  if (ts) active.add(String(ts));
}

function end(ts: string | null | undefined) {
  if (ts) active.delete(String(ts));
}

function activeIds(): string[] {
  return [...active];
}

async function drain(timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  while (active.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return [...active];
}

export = { begin, end, activeIds, drain };
