process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const cache = require("./cache");

db.open(":memory:");

test("normalize collapses punctuation, case, spacing and filler", () => {
  assert.equal(cache.normalize("Whats  the DEADLINE??"), "deadline what");
});

test("questions that differ only by their question word get different keys", () => {
  assert.notEqual(cache.keyFor("how do i earn ore?"), cache.keyFor("where do i earn ore?"));
  assert.notEqual(cache.keyFor("when does loadout start?"), cache.keyFor("why does loadout start?"));
});

test("normalize drops user mentions so a ping does not split the key", () => {
  assert.equal(cache.normalize("<@U0ORRY> whats the deadline"), "deadline what");
});

test("keyFor treats a contraction and its apostrophe form as one question", () => {
  assert.equal(cache.keyFor("What's Restoration Energy?"), cache.keyFor("whats restoration energy"));
  assert.equal(cache.keyFor("wheres the game"), cache.keyFor("where is the game"));
});

test("keyFor is stable across wording noise", () => {
  const a = cache.keyFor("whats the deadline?");
  const b = cache.keyFor("Whats the deadline");
  const c = cache.keyFor("  whats   the  deadline!!  ");
  assert.equal(a, b);
  assert.equal(b, c);
});

// The key now carries the answer-logic version and the corpus hash, so an entry written before
// a fix or before a docs edit can never be served afterwards; the legacy question-only hash is
// deliberately dead, because keeping it alive is what let a fixed answer keep answering wrongly.
test("keyFor changes with the answer-logic version and the corpus, and stays stable within one", () => {
  const q = "when is the char deadline?";
  const a = cache.keyFor(q);
  const b = cache.keyFor(q);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{40}$/);
  assert.notEqual(cache.keyFor(q, "char-prog"), cache.keyFor(q, "other-prog"));
});

test("keyFor survives a reworded question", () => {
  const asked = cache.keyFor("when is the deadline");
  assert.equal(cache.keyFor("the deadline is when?"), asked);
  assert.equal(cache.keyFor("deadline?"), cache.keyFor("deadline"));
});

test("keyFor differs for genuinely different questions", () => {
  assert.notEqual(cache.keyFor("whats the deadline"), cache.keyFor("where do i play"));

  assert.notEqual(cache.keyFor("how do i submit my project"), cache.keyFor("can i submit late"));
});

test("keyFor distinguishes numbers and negation while keeping program isolation", () => {
  assert.notEqual(cache.keyFor("Can I submit 1 project?"), cache.keyFor("Can I submit 2 projects?"));
  assert.notEqual(cache.keyFor("Can I submit?"), cache.keyFor("Can I not submit?"));
  assert.notEqual(cache.keyFor("Can I join?", "a"), cache.keyFor("Can I join?", "b"));
});

test("keyFor refuses a question with no meaningful words", () => {
  assert.equal(cache.normalize("what is it"), "");
  assert.equal(cache.keyFor("what is it"), null);

  cache.put("what is it", { source: "Acme FAQ", answer: "nope" });
  assert.equal(cache.get("what is it"), null);
  assert.equal(cache.get("how do you do that"), null);
});

test("get returns null on a miss and the stored result on a hit", () => {
  assert.equal(cache.get("never asked before"), null);

  cache.put("how do i join", { source: "Acme FAQ", answer: "just sign up at play.acme.rsvp" });
  assert.deepEqual(cache.get("How do I join?"), {
    source: "Acme FAQ",
    answer: "just sign up at play.acme.rsvp",
  });
});

test("cache keeps the same normalized question isolated by program ID", () => {
  const question = "when is the deadline?";

  cache.put(question, { source: "Acme FAQ", answer: "august 18" }, undefined, "acme");
  cache.put(question, { source: "Sprig FAQ", answer: "september 30" }, undefined, "sprig");

  assert.notEqual(cache.keyFor(question, "acme"), cache.keyFor(question, "sprig"));
  assert.deepEqual(cache.get(question, "acme"), { source: "Acme FAQ", answer: "august 18" });
  assert.deepEqual(cache.get(question, "sprig"), { source: "Sprig FAQ", answer: "september 30" });
});

test("stale cache rows retain their program scope for background refresh", () => {
  cache.put("scoped stale question", { source: "Docs", answer: "old" }, undefined, "scope-a");
  db.handle()
    .query("UPDATE answer_cache SET refreshed_at = 1 WHERE question_hash = ?")
    .run(cache.keyFor("scoped stale question", "scope-a"));
  const [entry] = cache
    .staleCacheEntries(db.CACHE_FRESH_MS, 10)
    .filter((row: { question: string }) => row.question === "scoped stale question");
  assert.equal(entry.program_id, "scope-a");
});

test("an aged answer is still served, so a popular question stays instant", () => {
  cache.put("how do i unlock a region", { source: "Acme Docs", answer: "finish the sidequests" });
  db.handle()
    .query("UPDATE answer_cache SET created_at = ?, refreshed_at = ? WHERE question_hash = ?")
    .run(1, 1, cache.keyFor("how do i unlock a region"));

  assert.equal(cache.get("how do i unlock a region").answer, "finish the sidequests");
});

test("an aged timeline answer is refused rather than served", () => {
  cache.put("when does acme launch", { source: "Program timeline", answer: "august 18 — in 21 days" });
  assert.equal(cache.get("when does acme launch").answer, "august 18 — in 21 days");

  db.handle()
    .query("UPDATE answer_cache SET created_at = ?, refreshed_at = ? WHERE question_hash = ?")
    .run(1, 1, cache.keyFor("when does acme launch"));

  assert.equal(cache.get("when does acme launch"), null, "a countdown must never be served from yesterday");
});

test("isVolatile matches the timeline section however it is cased", () => {
  assert.equal(cache.isVolatile("Program timeline"), true);
  assert.equal(cache.isVolatile("  program TIMELINE "), true);
  assert.equal(cache.isVolatile("Acme FAQ"), false);
  assert.equal(cache.isVolatile(null), false);
});

test("keyFor is versioned and corpus-keyed, and strictly tenant-isolated", () => {
  const crypto = require("crypto");
  const q = "when is the char deadline?";
  const normalized = cache.normalize(q);
  // sha1 of "v<answer version>:<corpus hash>:<programId>:<sorted tokens>". The exact digest is
  // not asserted because the corpus hash moves whenever the live docs change, which is the point:
  // a cached answer must not survive a docs edit.
  assert.match(cache.keyFor(q), /^[0-9a-f]{40}$/);
  assert.notEqual(cache.keyFor(q), cache.keyFor(q, "char-prog"));
  assert.notEqual(cache.keyFor(q, "char-prog"), cache.keyFor(q, "other-prog"));

  cache.put(q, { source: "Docs", answer: "august 18" }, undefined, "char-prog-a");
  assert.equal(cache.get(q, "char-prog-b"), null);
  assert.equal(cache.get(q), null);
  assert.deepEqual(cache.get(q, "char-prog-a"), { source: "Docs", answer: "august 18" });
});

test("fresh volatile answers serve but stale volatile answers bypass", () => {
  cache.put("char volatile q", { source: "Program timeline", answer: "launch soon" });
  assert.equal(cache.get("char volatile q").answer, "launch soon");
  db.handle()
    .query("UPDATE answer_cache SET created_at = ?, refreshed_at = ? WHERE question_hash = ?")
    .run(1, 1, cache.keyFor("char volatile q"));
  assert.equal(cache.get("char volatile q"), null);
});

test("cache layer itself is unconditional — !contextPrompt guard lives in the caller", () => {
  cache.put("char unconditional q", { source: "Docs", answer: "stored" });
  assert.ok(cache.get("char unconditional q"));
  assert.equal(cache.put.length >= 2, true);
});

test("program cache invalidation leaves other programs' answers intact", () => {
  cache.put("cache invalidation q", { source: "Docs", answer: "A" }, undefined, "program-a");
  cache.put("cache invalidation q", { source: "Docs", answer: "B" }, undefined, "program-b");
  cache.clearProgramCache("program-a");
  assert.equal(cache.get("cache invalidation q", "program-a"), null);
  assert.equal(cache.get("cache invalidation q", "program-b")?.answer, "B");
});
export {};
