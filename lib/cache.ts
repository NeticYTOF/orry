import crypto = require("node:crypto");
import db = require("./db");
import retrieve = require("./retrieve");

interface CacheRow {
  question_hash?: string;
  question: string;
  source: string | null;
  answer: string;
  ask_count: number;
  written_at: number;
}

interface CacheResult {
  source?: string | null;
  answer: string;
}

interface CacheOptions {
  refreshed?: boolean;
}

const VOLATILE_SOURCE = "Program timeline";

function isVolatile(source: string | null | undefined) {
  // Volatile timeline
  if (!source) return false;
  return String(source).trim().toLowerCase() === VOLATILE_SOURCE.toLowerCase();
}

function normalize(question: string) {
  const text = (question || "").replace(/<@[^>]+>/g, " ").toLowerCase();
  const terms = retrieve.tokenize(text);
  // Retrieval deliberately removes numbers and negation for fuzzy matching;
  // answer identity must retain them because they can reverse a grounded answer.
  const identityTerms =
    text.match(
      /\b(?:\d+(?:\.\d+)?|not|no|never|cannot|cant|dont|doesnt|didnt|wont|isnt|arent|wasnt|werent|shouldnt|couldnt|wouldnt|hasnt|havent|without|except)\b/g,
    ) || [];
  terms.push(...identityTerms);
  // So does the question word: "how do i earn ore?" and "where do i earn ore?" differ. A question
  // word alone names nothing, so it never makes a key by itself.
  if (terms.length)
    for (const [, word] of text.matchAll(/\b(what|when|where|why|how|who|which)(?:'?s)?\b/g)) terms.push(word);
  return [...new Set(terms)].sort().join(" ");
}

// The key carries what the answer was derived from: the answer logic version and the corpus
// the answer was built from. Without them a shipped fix or a docs edit kept serving the old
// answer until the entry aged out, which made every measurement after it fiction.
const CACHE_KEY_VERSION = 3;

function corpusStamp(programId: string | null) {
  try {
    return require("./knowledge").corpusHash(programId);
  } catch {
    return "nocorpus";
  }
}

function keyFor(question: string, programId: string | null = null) {
  const normalized = normalize(question);
  if (!normalized) return null;
  const scope = programId ? `${programId}:${normalized}` : normalized;
  const input = `v${CACHE_KEY_VERSION}:${corpusStamp(programId)}:${scope}`;
  return crypto.createHash("sha1").update(input).digest("hex");
}

function get(question: string, programId: string | null = null) {
  const key = keyFor(question, programId);
  if (!key) return null;
  const hit = getCachedAnswer(key);
  if (!hit) return null;
  if (isVolatile(hit.source) && hit.ageMs > db.CACHE_FRESH_MS) return null;
  return { source: hit.source, answer: hit.answer };
}

function put(
  question: string,
  result: CacheResult,
  options: CacheOptions | string = {},
  programId: string | null = null,
) {
  // Legacy overload
  if (typeof options === "string") {
    programId = options;
    options = {};
  }
  const key = keyFor(question, programId);
  if (!key) return;
  putCachedAnswer(key, question, result, options || {}, programId);
}

function cacheRow(hash: string) {
  return db
    .handle()
    .query(
      "SELECT source, answer, ask_count, COALESCE(refreshed_at, created_at) AS written_at FROM answer_cache WHERE question_hash = ?",
    )
    .get(hash) as CacheRow | null;
}

function peekCachedAnswer(hash: string) {
  const row = cacheRow(hash);
  if (!row) return null;
  return { source: row.source, answer: row.answer, askCount: row.ask_count, ageMs: db.now() - row.written_at };
}

function getCachedAnswer(hash: string) {
  const hit = peekCachedAnswer(hash);
  if (!hit) return null;
  db.handle()
    .query("UPDATE answer_cache SET ask_count = ask_count + 1, last_asked_at = ? WHERE question_hash = ?")
    .run(db.now(), hash);
  return hit;
}

function putCachedAnswer(
  hash: string,
  question: string,
  result: CacheResult,
  { refreshed = false }: CacheOptions = {},
  programId: string | null = null,
) {
  const t = db.now();
  db.handle()
    .query(
      `INSERT INTO answer_cache (question_hash, question, source, answer, created_at, last_asked_at, refreshed_at, program_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(question_hash) DO UPDATE SET
         source = excluded.source, answer = excluded.answer, refreshed_at = excluded.refreshed_at, program_id = excluded.program_id`,
    )
    .run(hash, question, result.source || null, result.answer, t, refreshed ? null : t, t, programId);
}

function staleCacheEntries(staleAfterMs: number, limit: number) {
  return db
    .handle()
    .query(
      `SELECT question_hash, question, ask_count, program_id FROM answer_cache
       WHERE COALESCE(refreshed_at, created_at) < ?
       ORDER BY ask_count DESC, COALESCE(refreshed_at, created_at) ASC
       LIMIT ?`,
    )
    .all(db.now() - staleAfterMs, limit);
}

function cachedCount() {
  const row = db.handle().query("SELECT COUNT(*) AS n FROM answer_cache").get() as { n: number } | null;
  return row?.n || 0;
}

function topCached(limit = 5): CacheRow[] {
  return db
    .handle()
    .query(
      "SELECT question_hash, question, ask_count, source, COALESCE(refreshed_at, created_at) AS written_at FROM answer_cache ORDER BY ask_count DESC, question LIMIT ?",
    )
    .all(limit) as CacheRow[];
}

function clearCache() {
  db.handle().query("DELETE FROM answer_cache").run();
}

function clearProgramCache(programId: string | null) {
  if (programId === null) return db.handle().query("DELETE FROM answer_cache WHERE program_id IS NULL").run().changes;
  return db.handle().query("DELETE FROM answer_cache WHERE program_id = ?").run(programId).changes;
}

function forget(hash: string) {
  db.handle().query("DELETE FROM answer_cache WHERE question_hash = ?").run(hash);
}

export = {
  get,
  put,
  keyFor,
  normalize,
  isVolatile,
  getCachedAnswer,
  peekCachedAnswer,
  putCachedAnswer,
  staleCacheEntries,
  cachedCount,
  topCached,
  clearCache,
  clearProgramCache,
  forget,
};
