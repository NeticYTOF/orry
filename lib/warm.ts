const knowledge = require("./knowledge");
const cache = require("./cache");
const db = require("./db");
const log = require("./log");
const lookup = require("./lookup");
const programs = require("./programs");

const CYCLE_MS = 5 * 60 * 1000;
const PER_CYCLE = 4;
const SPACING_MS = 8000;

let timer: ReturnType<typeof setInterval> | null = null;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function warmOne(
  question: string,
  { refreshed = false, programId = null }: { refreshed?: boolean; programId?: string | null } = {},
) {
  const program = programId ? programs.get(programId) : null;
  const result = await lookup.answerOrChat(question, "", { program, skipCache: true });
  if (!result?.source) return false;

  if (refreshed) cache.put(question, result, { refreshed: true }, programId);
  return true;
}

function faqQuestions(): string[] {
  return knowledge
    .faqQuestions()
    .map((q: string) => (q || "").trim())
    .filter(Boolean);
}

function fairFaqEntries() {
  const entries =
    typeof knowledge.faqEntries === "function"
      ? knowledge.faqEntries()
      : knowledge.faqQuestions().map((question: string) => ({ question, programId: null }));
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const key = entry.programId || "shared";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const queues = [...groups.values()];
  const fair = [];
  while (queues.some((queue) => queue.length)) {
    for (const queue of queues) if (queue.length) fair.push(queue.shift());
  }
  return fair;
}

async function warmFaq({ limit = 2, spacingMs = 15000 }: { limit?: number; spacingMs?: number } = {}) {
  const entries = fairFaqEntries()
    .filter((entry) => !cache.get(entry.question, entry.programId))
    .slice(0, limit);
  const questions = entries.map((entry) => entry.question);
  if (questions.length === 0) {
    log.debug("warm", "faq already warm");
    return 0;
  }

  log.info("warm", `pre-warming ${questions.length} FAQ question(s)`);
  let warmed = 0;
  for (const entry of entries) {
    try {
      if (await warmOne(entry.question, { programId: entry.programId })) warmed += 1;
    } catch (error: unknown) {
      log.debug(
        "warm",
        `could not pre-warm "${entry.question.slice(0, 40)}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await sleep(spacingMs);
  }

  log.info("warm", `pre-warmed ${warmed}/${questions.length} FAQ answers`);
  return warmed;
}

async function refreshStale({
  limit = PER_CYCLE,
  spacingMs = SPACING_MS,
}: { limit?: number; spacingMs?: number } = {}) {
  const stale = cache.staleCacheEntries(db.CACHE_FRESH_MS, limit);
  if (stale.length === 0) return 0;

  let refreshed = 0;
  for (const entry of stale) {
    try {
      const ok = await warmOne(entry.question, { refreshed: true, programId: entry.program_id });
      if (ok) {
        refreshed += 1;
        log.debug("warm", `refreshed "${entry.question.slice(0, 40)}" (asked ${entry.ask_count}x)`);
      }
      // A row the docs no longer cover, or one keyed to an older corpus, is never written again:
      // left in place it stays stale and is regenerated every cycle. A provider error throws
      // above and keeps the row.
      if (!ok || cache.keyFor(entry.question, entry.program_id) !== entry.question_hash)
        cache.forget(entry.question_hash);
    } catch (error: unknown) {
      log.debug(
        "warm",
        `could not refresh "${entry.question.slice(0, 40)}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await sleep(spacingMs);
  }

  if (refreshed > 0) log.info("warm", `refreshed ${refreshed} cached answer(s)`);
  return refreshed;
}

function start({ cycleMs = CYCLE_MS }: { cycleMs?: number } = {}) {
  if (timer) return timer;

  warmFaq().catch((error: unknown) =>
    log.error("warm", "faq pre-warm failed:", error instanceof Error ? error.message : String(error)),
  );

  timer = setInterval(() => {
    refreshStale().catch((error: unknown) =>
      log.error("warm", "refresh pass failed:", error instanceof Error ? error.message : String(error)),
    );
  }, cycleMs);
  if (timer.unref) timer.unref();
  return timer;
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

export = { start, stop, warmFaq, refreshStale, warmOne, faqQuestions, fairFaqEntries, CYCLE_MS, PER_CYCLE, SPACING_MS };
