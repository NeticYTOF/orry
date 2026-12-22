const knowledge = require("./knowledge");
const answer = require("./answer");
const cache = require("./cache");
const program = require("./program");
const programs = require("./programs");
const link = require("./link");
const db = require("./db");
const log = require("./log");
const brand = require("./brand");
const retrieve = require("./retrieve");
const firecrawl = require("./firecrawl");
const validator = require("./validator");
const grounding = require("./grounding");
import type { Program, ProgramSource } from "./types";

type ProgramLike = Partial<Program> & { id?: string };
type SourceLike = Partial<ProgramSource> & {
  siteUrl?: string;
  hidden?: boolean;
  dynamic?: boolean;
  content?: unknown;
  paths?: string[];
};
interface AnswerResult {
  source?: string | null;
  answer?: string;
  unclear?: boolean;
  silent?: boolean;
  personality?: string;
  direct?: boolean;
  groundingVerdict?: unknown;
  evidence?: unknown[];
  fixtureClaims?: unknown[];
  unresolved?: string[];
  citationEvidence?: unknown[];
  passageCitations?: unknown[];
  groundedAnswer?: string;
  uncertaintyReply?: string;
  suggestedSource?: { name: string; url?: string | null } | null;
}
interface AnswerOptions {
  onText?: ((text: string) => void) | null;
  inHelpChannel?: boolean;
  program?: ProgramLike | string | null;
  channel?: string | null;
  allowWebSearch?: boolean;
  isPing?: boolean;
  skipCache?: boolean;
  previousQuestion?: string | null;
  answerMode?: "program" | "general";
}
interface WebResult {
  title?: string;
  url?: string;
  markdown?: string;
}

type AnswerMode = "docs-only" | "help-only" | "always";
const DOCS_ONLY: AnswerMode = "docs-only";

function idOf(program: ProgramLike | string | null | undefined) {
  if (!program) return null;
  return typeof program === "string" ? program : program.id || null;
}

function cacheScope(program: ProgramLike | string | null | undefined) {
  const id = idOf(program);
  return id;
}

function programSources(record: ProgramLike | string | null | undefined): SourceLike[] {
  const resolved: ProgramLike | null =
    (typeof record === "string" ? (programs.get(record) as ProgramLike) : record) || null;
  const shared = resolved && resolved.sharedSources === false ? [] : programs.shared().sources || [];
  return [...(resolved?.sources || []), ...shared];
}

function likelySource(passages: Array<{ source: string; kind?: string }>, prog: ProgramLike | string | null) {
  for (const passage of passages) {
    if (passage.kind !== "source") continue;
    const source = programSources(prog).find(
      (candidate) => candidate.name?.toLowerCase() === passage.source.toLowerCase() && !candidate.hidden,
    );
    if (!source?.name) continue;
    const possibleUrl = source.siteUrl || knowledge.getSourceUrl(source.name);
    let url: string | null = null;
    try {
      const parsed = possibleUrl ? new URL(possibleUrl) : null;
      if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) url = parsed.href;
    } catch (_error: unknown) {
      url = null;
    }
    return { name: source.name, url };
  }
  return null;
}

function suggestedSourceForQuestion(
  question: string,
  prog: ProgramLike | string | null = null,
  query: string | null = null,
) {
  // Reuse the query the answer already retrieved with. Recomputing it here dropped the previous
  // question and ran a second retrieval for the same answer.
  const { passages } = knowledge.getEvidenceContext(query || retrievalQuery(question, "", prog), idOf(prog));
  return likelySource(passages, prog);
}

function cacheHit(question: string, contextPrompt: string, programId: string | null = null, skipCache = false) {
  if (contextPrompt || skipCache) return null;
  const hit = cache.get(question, programId);
  if (!hit) return null;
  const citedSource = programSources(programId).find(
    (source) =>
      source?.dynamic === true &&
      (source.name?.trim().toLowerCase() === hit.source?.trim().toLowerCase() ||
        knowledge.sourceContainsCitation(source, hit.source || "")),
  );
  if (citedSource && !knowledge.sourceEligibility(citedSource).exactClaimsAllowed) {
    log.debug("grounding", `bypassing cache entry from stale dynamic source "${citedSource.name}"`);
    return null;
  }
  // shortcut: cached doc answers lack passage evidence, re-enable when the cache stores citation IDs.
  if (hit.source) return null;
  log.debug("respond", "cache hit");
  db.recordMetric("cache_hit");
  return hit;
}

function dateFallback(question: string, _contextPrompt: string, prog: ProgramLike | string | null = null) {
  const record = typeof prog === "string" ? programs.get(prog) : prog;
  const milestones = record
    ? record.sharedSources === false
      ? record.milestones || []
      : record.milestones || programs.shared().milestones
    : programs.shared().milestones;

  const direct = program.directAnswer(question, new Date(), milestones, record);
  return direct;
}

async function repoValidatorAnswer(question: string) {
  const isCheckQuery = /\b(?:check|inspect|validate|review|audit|ready for submission|submission check)\b/i.test(
    question,
  );
  const parsed = validator.parseGithubUrl(question);
  if (parsed && (isCheckQuery || /^\s*https?:\/\/github\.com\/[^\s]+\s*$/i.test(question))) {
    const report = await validator.validateRepository(parsed.url);
    if (report && report.ok) {
      db.recordMetric("answer_validator");
      return {
        source: "Repo Validator",
        direct: true,
        answer: validator.formatValidationReport(report),
      };
    }
  }
  return null;
}

async function runCodeStages(question: string) {
  const validated = await repoValidatorAnswer(question);
  if (validated) return validated;

  return null;
}

const AUTHORITATIVE_ONLY_RES = [
  /\b(?:first|second|third|1st|2nd|3rd)\s+pass\b/i,
  /\bfraud\s*review\b/i,
  /\breview\w*\s+(?:queue|status|state)\b/i,
  /\breview\w*\b[^.!?\n]{0,40}\b(?:how\s+long|eta|timing|take|takes|taking|taken|duration|when|available|availability|waiting|wait|pending|stuck|slow)\b/i,
  /\b(?:how\s+long|eta|when)\b[^.!?\n]{0,25}\breview\w*\b/i,
  /\bwhy\b[^.!?\n]{0,40}\b(?:review\w*|approved|passed|waiting|pending|stuck)\b/i,
  /\bwill\s+(?:my|this|it|the\s+project)\b[^.!?\n]{0,25}\b(?:pass|fail|get\s+(?:approved|rejected))\b/i,
  /\bdeflat\w*\b/i,
  /\bcount(?:s|ed|ing)?\s+(?:as|toward|towards|for|into)\b/i,
  /\b(?:does|do|is|are|would|will)\b[^.!?\n]{0,40}\bcount\b/i,
  /\b(?:research|learning|tutorial)\s+time\b/i,
  /\buncommitted\b[^.!?\n]{0,20}\bsession/i,
  /\bwhat\s+evidence\b/i,
  /\bhand[- ]?drawn\b|\bhandwritten\b/i,
  /\bai\s+(?:limit|percentage|cap|allowance|policy)\b/i,
  /\bhow\s+much\s+ai\b/i,
  /\bfraud\b/i,
  /\b(?:banned?|appeal\w*|penalt\w*|violat\w*)\b/i,
  /\bpayout\w*\b[^.!?\n]{0,25}\b(?:when|how\s+much|exact|amount|timing)\b/i,
  /\b(?:when|how\s+long)\b[^.!?\n]{0,25}\bpayout\w*\b/i,
  /\bshipping\s+(?:time|eta|when|status)\b/i,
  /\bwhen\b[^.!?\n]{0,20}\b(?:ship|shipped|arrive|arrives)\b/i,
  /\bcustoms\b/i,
  /\bgrant\w*\b[^.!?\n]{0,25}\b(?:status|when|amount)\b/i,
  /\border\s+status\b|\btracking\s+number\b/i,
  /\b(?:policy|rule|rules|eligible|eligibility|allowed|prohibited|forbidden|tax|expense|locally)\b/i,
];

function isAuthoritativeOnlyTopic(question: string, result: AnswerResult | null) {
  if (result?.direct) return false;
  const text = String(question || "");
  return AUTHORITATIVE_ONLY_RES.some((re) => re.test(text));
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};
const NUMBER_WORD_ALTERNATION = Object.keys(NUMBER_WORDS).join("|");
const NUMERIC_UNIT = "(?:percent|px|pixels?|hours?|hrs?|days?|weeks?|months?|dollars?|points?|bolts?|xp)";
const NUMERIC_CLAIM_RE = new RegExp(
  [
    "\\$\\s?\\d+(?:,\\d{3})*(?:\\.\\d+)?",
    "\\b\\d[\\d,.]*\\s?%",
    `\\b\\d[\\d,.]*[\\s-]?${NUMERIC_UNIT}\\b`,
    `\\b(?:${NUMBER_WORD_ALTERNATION})[\\s-]?(?:%|${NUMERIC_UNIT}\\b)`,
  ].join("|"),
  "gi",
);
const WORD_NUMBER_BEFORE_UNIT = new RegExp(`\\b(${NUMBER_WORD_ALTERNATION})(?=[\\s-]?(?:%|${NUMERIC_UNIT}\\b))`, "gi");

// Brings a claim and a passage to one form: no currency symbols or thousands separators, no trailing
// punctuation after a number, number words from one to twenty written as digits before a unit, and
// single spacing. "$1,000." and "1000 dollars" then compare equal, and "five days" equals "5 days".
function normalizeNumericText(text: string) {
  return String(text || "")
    .toLowerCase()
    .replace(/[$€£¥]/g, "")
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/(\d)\.(?!\d)/g, "$1")
    .replace(/(\d)-(?=[a-z%])/g, "$1 ")
    .replace(WORD_NUMBER_BEFORE_UNIT, (word: string) => String(NUMBER_WORDS[word.toLowerCase()]))
    .replace(/\s+/g, " ")
    .replace(/\s+%/g, "%")
    .replace(/[.,;:!?]+$/, "")
    .trim();
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasNumericClaim(text: string) {
  return (String(text || "").match(NUMERIC_CLAIM_RE) || []).length > 0;
}

// A number in the answer must appear, as a whole number, in the text it is checked against. The
// caller decides that text: the cited passages when there are any, never the user's question.
function numericClaimsGrounded(answerText: string, corpusText: string) {
  if (!corpusText) return true;
  const claims = String(answerText || "").match(NUMERIC_CLAIM_RE) || [];
  if (claims.length === 0) return true;
  const corpusNorm = normalizeNumericText(corpusText);
  return claims.every((claim) => {
    const claimNorm = normalizeNumericText(claim);
    if (!claimNorm) return true;
    return new RegExp(`(?<![\\d.])${escapeRegExp(claimNorm)}(?!\\d)`).test(corpusNorm);
  });
}

function evidencePrompt(passages: Array<{ id: string; source: string; heading?: string; text: string }>) {
  return passages
    .map(
      ({ source, heading, text }, index) => `### ${source} [E${index + 1}]${heading ? ` — ${heading}` : ""}\n${text}`,
    )
    .join("\n\n");
}

function normalizeForExpansion(question: string) {
  return String(question || "")
    .toLowerCase()
    .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(?:orry|please|hey|hi|hello|so|um|uh|like|just|actually|the|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev: number[] = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = temp;
    }
  }
  return prev[b.length];
}

// One expansion per normalised question. A typo ("waht are the four traks") reuses the entry
// written for the clean spelling, so the two do not drift apart.
// Bumped whenever the way a question is turned into searches changes. An entry written under an
// older version is a query the current code would not have produced, so serving it means the fix
// never reaches the question it was written for.
const EXPANSION_CACHE_VERSION = "v2";

async function stableExpansions(question: string, prog: ProgramLike | string | null, channel: string | null) {
  const key = `${EXPANSION_CACHE_VERSION}:${normalizeForExpansion(question)}`;
  if (!key) return answer.expandSearchQueries(question, prog, channel);
  try {
    db.handle().exec("CREATE TABLE IF NOT EXISTS expansion_cache (norm_key TEXT PRIMARY KEY, queries TEXT NOT NULL, created_at INTEGER NOT NULL)");
    // Only entries from this version: a cached query list outlives the retrieval code that made it.
    const rows = db.handle().query("SELECT norm_key, queries FROM expansion_cache WHERE norm_key LIKE ?").all(`${EXPANSION_CACHE_VERSION}:%`) as Array<{ norm_key: string; queries: string }>;
    const exact = rows.find((row) => row.norm_key === key);
    const near = exact || rows.find((row) => editDistance(row.norm_key, key) <= 2);
    if (near) {
      log.info("answer", `expansion_cache hit key="${near.norm_key}"`);
      return JSON.parse(near.queries) as string[];
    }
    const fresh = await answer.expandSearchQueries(question, prog, channel);
    db.handle().query("INSERT OR REPLACE INTO expansion_cache (norm_key, queries, created_at) VALUES (?, ?, ?)").run(key, JSON.stringify(fresh), Date.now());
    log.info("answer", `expansion_cache write key="${key}"`);
    return fresh;
  } catch (error) {
    log.info("answer", `expansion_cache failed ${String(error).slice(0, 80)}`);
    return answer.expandSearchQueries(question, prog, channel);
  }
}

async function evidenceForQuestion(
  query: string,
  question: string,
  programId: string | null,
  prog: ProgramLike | string | null,
  channel: string | null,
  semanticFallback = true,
) {
  const initial = knowledge.getEvidenceContext(query, programId, {
    semanticFallback: false,
    matchQuestion: question,
  });
  // The docs answer a rejection in their own words ("if we return a submission for fixes"),
  // and those words are only added by retrievalQuery. When the plain question already matches
  // well the expansion never runs, so the answering passage was never retrieved and a model
  // hiccup turned into a refusal. Merge in the docs-words pass, deterministically.
  const docsWords = retrievalQuery(question, "", prog);
  // Compare against the plain question, not against the query: the caller already built that
  // query with the same expansion, so comparing to it meant this pass never ran at all.
  if (docsWords && docsWords !== question) {
    // A separate pass, not one longer query: getEvidenceContext searches each query on its
    // own and merges, so the docs' own words ("resubmit", "returned for fixes") can add the
    // answering passage without diluting the plain question's score.
    const merged = knowledge.getEvidenceContext(query, programId, {
      semanticFallback: false,
      additionalQueries: [docsWords],
      matchQuestion: question,
    });
    const seenIds = new Set(initial.passages.map((passage: any) => passage.id));
    const extra = (merged.passages || []).filter((passage: any) => !seenIds.has(passage.id));
    if (extra.length) {
      initial.passages = [...initial.passages, ...extra];
      initial.context = initial.passages
        .map((passage: any) => `### ${passage.source} [${passage.id}]${passage.heading ? ` — ${passage.heading}` : ""}\n${passage.text}`)
        .join("\n\n");
    }
  }
  if (!semanticFallback || !initial.weakMatch) return initial;

  // A model-written expansion is not repeatable, so the same question retrieved a different
  // passage set on every run and everything downstream inherited that. The expansion is now
  // computed once per normalised question and reused, in its own table, with no expiry.
  const queries = await stableExpansions(question, prog, channel);
  const plain = () => knowledge.getEvidenceContext(query, programId, { semanticFallback: true, matchQuestion: question });
  if (!queries.length) return plain();
  const expanded = knowledge.getEvidenceContext(query, programId, {
    semanticFallback: true,
    additionalQueries: queries,
    matchQuestion: question,
  });
  // A model-written expansion is not repeatable: on some runs it finds nothing
  // even though the plain semantic pass finds the answer. Never let the
  // expansion leave retrieval worse than not expanding at all.
  if (!expanded.weakMatch) return expanded;
  const fallback = plain();
  return fallback.weakMatch ? expanded : fallback;
}

function canonicalFaqQuestion(question: string, prog: ProgramLike | string | null) {
  const resolved = typeof prog === "string" ? (programs.get(prog) as ProgramLike) : prog;
  const programName = resolved?.name?.trim();
  const cleaned = withoutBotName(question)
    .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const normalized = cleaned
    .trim()
    .replace(/^(?:no\s+)?(?:i\s+)?(?:just\s+)?meant\s+/i, "")
    .replace(/\bthsi\b/gi, "this")
    .replace(/[?.!]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (programName && /^what\s+(?:is\s+)?(?:this\s+)?(?:ysws|program|project)(?:\s+is)?$/.test(normalized)) {
    return `What is ${programName}?`;
  }
  if (programName?.toLowerCase() === "loadout") {
    if (/\b(?:bolts?\s*(?:vs\.?|versus|and)|track\s*xp\s*(?:vs\.?|versus|and))\b/i.test(normalized)) {
      return "What currency do I earn?";
    }
    // "Is research mode a track?" is not "how many tracks are there?". The docs answer it
    // directly ("Is Research Mode a fifth track? No."), so the question is left as asked.
    // "What are the four tracks?" asks for the names, not the count. Rewriting it to the
    // count question made the bot answer "there are four tracks" and never name one.
    if (/\bhow many\b|\bnumber of\b/i.test(normalized) && /\btracks?\b/i.test(normalized)) {
      return "How many tracks are there?";
    }
    if (/\b(?:four|which|what|list|name)\b/i.test(normalized) && /\btracks?\b/i.test(normalized)) {
      return "What are the tracks?";
    }
    if (
      /\b(?:criteria|judg(?:e|ed|ing)|scor(?:e|ed|ing)|grading)\b/i.test(normalized) &&
      /\bproject\b/i.test(normalized)
    ) {
      return "How do projects earn Bolts?";
    }
    if (
      /\b(?:lead|org|organiz|co-organiz|co-organis)\w*\b/i.test(normalized) &&
      /\b(?:loadout|ysws)\b/i.test(normalized) &&
      !/\b(?:made|built|created)\b/i.test(normalized)
    ) {
      return "Who is the org of this YSWS?";
    }
    if (/\bteam\b/i.test(normalized) && /\bwork\b/i.test(normalized)) {
      return "Can I work across tracks or with a team?";
    }
    if (/\brequisitions?\b/i.test(normalized)) return "What are Requisitions?";
    if (/\bcustom\s+orders?\b/i.test(normalized) && /\b(?:tier|level|unlock)\b/i.test(normalized)) {
      return "What if what I want is not in the shop?";
    }
    if (/\b(?:maximum|max|cap)\b/i.test(normalized) && /\btrack\s+(?:level|levels)\b/i.test(normalized)) {
      return "Are there levels and what do they do?";
    }
  }
  return cleaned || question;
}

function isFaqAlias(question: string, prog: ProgramLike | string | null) {
  const cleaned = withoutBotName(question)
    .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return canonicalFaqQuestion(question, prog).toLowerCase() !== cleaned;
}

// The docs FAQ is a list of questions with one-line answers under them. A question that matches a
// FAQ heading is answered from that heading's body verbatim: no model, no sentence chooser, no
// hedge check. That is the only way a one-line docs answer can come back identical every time, and
// it is the path that should have fired for "is research mode a track?" and never did.
function faqHeadingAnswer(
  question: string,
  passages: Array<{ source?: string; heading?: string | null; text?: string }>,
  programId: string | null = null,
) {
  // The retrieved passages plus every question-shaped heading in the corpus. Retrieval is
  // written by a model and returns a different set on different runs, which is why the same
  // question answered from the FAQ tier in a probe and missed it in the battery.
  const candidates = [...passages];
  try {
    for (const chunk of require("../knowledge").faqHeadingChunks(programId)) candidates.push(chunk);
  } catch (error: unknown) {
    log.debug("answer", `faq heading index unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const normalize = (text: string) =>
    (retrieve.tokenize(String(text || "").toLowerCase()) as string[]).filter(
      (token: string) => token.length > 1 && !QUESTION_STOPWORDS.has(token),
    );
  const asked = normalize(question);
  if (asked.length < 2) return null;
  // A money question never takes this path: the docs answer those by not answering them.
  if (/\b(?:usd|dollars?|money|cash|paypal|paid|pay|currency|exchange rate)\b/i.test(question)) return null;
  let best: { answer: string; source: string | null; score: number } | null = null;
  for (const passage of candidates) {
    const heading = String(passage.heading || "")
      .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!heading) continue;
    // Only a heading that is itself a question answers a question. "Ore to spend" matched
    // "what can i spend ore on?" on words alone and answered with the earning rate from the
    // section under it, which is a different question.
    if (!/\?$/.test(heading) && !/^(?:is|are|do|does|can|could|should|will|would|what|how|when|where|who|why|which)\b/i.test(heading))
      continue;
    const headingTokens = normalize(heading);
    if (headingTokens.length < 2) continue;
    const hits = asked.filter((token: string) =>
      headingTokens.some((h: string) => h === token || tokensOverlap(h, token)),
    ).length;
    const coverage = hits / asked.length;
    if (coverage < 0.8) continue;
    const body = String(passage.text || "")
      .split("\n")
      .map((line) =>
        line
          .replace(/^#{1,6}\s*/, "")
          .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .filter((line) => !/^(?:previous|next|start here|on this page)\b/i.test(line))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (!body) continue;
    const bodyText = body.toLowerCase().startsWith(heading.toLowerCase())
      ? body.slice(heading.length).trim()
      : body;
    if (bodyText.length < 8) continue;
    if (!best || coverage > best.score) {
      best = {
        answer: bodyText.length > 400 ? `${bodyText.slice(0, 397).trimEnd()}...` : bodyText,
        source: passage.source || null,
        score: coverage,
      };
    }
  }
  return best;
}
function exactFaqAnswer(
  question: string,
  passages: Array<{ source: string; heading?: string; text: string }>,
): AnswerResult | null {
  const ignoredWords = new Set(["a", "an", "the", "this", "that"]);
  const normalize = (value: string) =>
    value
      .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((word) => word && !ignoredWords.has(word))
      .join(" ")
      .trim();
  const expected = normalize(question);
  if (!expected) return null;

  for (const [index, passage] of passages.entries()) {
    if (!/faq|frequently asked/i.test(`${passage.source}\n${passage.text.slice(0, 100)}`)) continue;
    if (passage.heading && normalize(passage.heading) === expected && passage.text.trim()) {
      return { source: passage.source, answer: `${passage.text.trim()} [E${index + 1}]` };
    }
    const lines = passage.text.split(/\r?\n/);
    for (let line = 0; line < lines.length; line += 1) {
      const boldMatch = lines[line].match(/^\s*\*\*([^*\n]+)\*\*\s*(.*)$/);
      const markdownMatch = lines[line].match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
      const heading = boldMatch?.[1] || markdownMatch?.[1];
      if (!heading || normalize(heading) !== expected) continue;
      const answer = [boldMatch?.[2], ...lines.slice(line + 1)].map((part) => (part || "").trim());
      const answerLines: string[] = [];
      for (const part of answer) {
        if (!part && answerLines.length) break;
        if (/^(?:\*\*[^*]+\*\*|#{1,6}\s+)/.test(part)) break;
        if (part) answerLines.push(part);
      }
      if (answerLines.length) return { source: passage.source, answer: `${answerLines.join(" ")} [E${index + 1}]` };
    }
  }
  return null;
}

function exactDocLinkAnswer(
  question: string,
  passages: Array<{
    id: string;
    source: string;
    heading?: string;
    text: string;
    programId?: string | null;
    kind?: string;
  }>,
  prog: ProgramLike | string | null,
): AnswerResult | null {
  if (!/\b(?:link|url)\b/i.test(question) || !/\b(?:docs?|documentation|page)\b/i.test(question)) return null;

  const ignored = new Set([
    "about",
    "can",
    "could",
    "doc",
    "docs",
    "documentation",
    "for",
    "give",
    "link",
    "loadout",
    "me",
    "page",
    "please",
    "the",
    "url",
    "you",
  ]);
  const requested = new Set(retrieve.tokenize(question).filter((word: string) => !ignored.has(word)));
  if (!requested.size) return null;

  const sourceUrls = programSources(prog)
    .filter((source) => !source.hidden)
    .flatMap((source) => [source.siteUrl, source.url])
    .flatMap((url) => {
      try {
        return url ? [new URL(url)] : [];
      } catch (_error: unknown) {
        return [];
      }
    });
  const allowedHosts = new Set(sourceUrls.map((url) => url.hostname.toLowerCase()));
  const docsBase = sourceUrls.find((url) => /\/docs\/?$/.test(url.pathname));
  const matches: Array<{ passage: (typeof passages)[number]; index: number; label: string; url: string }> = [];
  for (const [index, passage] of passages.entries()) {
    if (passage.kind === "generated") continue;
    const links = [
      ...[...passage.text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)].map((match) => ({
        label: match[1],
        url: match[2],
      })),
      ...[...passage.text.matchAll(/([^()\n]+?)\s+\((\/docs\/[^)\s]+)\)/g)].map((match) => ({
        label: match[1].replace(/(?:PREVIOUS|NEXT)(?=[A-Z])/g, "").trim(),
        url: match[2],
      })),
    ];
    if (passage.heading) {
      const headingUrl = passage.heading.match(/^(.*?)\s*\((https?:\/\/[^\s)]+)\)$/);
      if (headingUrl) links.push({ label: headingUrl[1], url: headingUrl[2] });
    }
    for (const { label, url: sourceUrl } of links) {
      let url = sourceUrl;
      if (url.startsWith("/")) {
        if (!docsBase) continue;
        url = new URL(url, docsBase).href;
      }
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch (_error: unknown) {
        continue;
      }
      const normalizedLabel = label.replace(/(?:PREVIOUS|NEXT)(?=[A-Z])/g, "").trim();
      const labelWords = new Set(retrieve.tokenize(normalizedLabel));
      if (
        allowedHosts.has(host) &&
        [...requested].every((word) => labelWords.has(word)) &&
        !matches.some((match) => match.url === url)
      ) {
        matches.push({ passage, index, label: normalizedLabel, url });
      }
    }
  }
  if (matches.length !== 1) return null;

  const { passage, index, label, url } = matches[0];
  return {
    source: passage.source,
    answer: `Here’s the <${url}|${label}> page. [E${index + 1}]`,
    direct: true,
    passageCitations: [passage.id],
    citationEvidence: [passage],
  };
}

function separateExplicitUncertainty(answer: string, question: string) {
  const parts = question.split(/\s+(?:and|also|as well as)\s+/i).map((part) => part.trim());
  if (parts.length < 2) return { answer, unresolved: [] as string[] };

  const marker =
    /\s+(?:(?:and|also|as well as)\s+)?(?:honestly\s+)?(?:as for|no clue|not sure|don't know|do not know|can't see|cannot see|can't confirm|cannot confirm|couldn't confirm|can't tell|cannot tell|can't determine|cannot determine|unable to confirm)\b/i;
  const match = marker.exec(answer);
  if (!match || !answer.slice(0, match.index).trim()) return { answer, unresolved: [] as string[] };

  const uncertainty = answer.slice(match.index);
  if (
    !/\b(?:no clue|not sure|don't know|do not know|can't see|cannot see|can't confirm|cannot confirm|couldn't confirm|can't tell|cannot tell|can't determine|cannot determine|unable to confirm|not something (?:i|we) can see)\b/i.test(
      uncertainty,
    )
  )
    return { answer, unresolved: [] as string[] };
  const uncertaintyTokens = new Set(uncertainty.toLowerCase().match(/[a-z0-9]+/g) || []);
  const generic = new Set([
    "what",
    "when",
    "where",
    "how",
    "who",
    "why",
    "is",
    "are",
    "was",
    "were",
    "do",
    "does",
    "did",
    "my",
    "your",
    "the",
    "a",
    "an",
    "and",
    "or",
    "project",
    "exact",
    "date",
    "status",
  ]);
  const unresolved = parts
    .slice(1)
    .filter((part) =>
      (part.toLowerCase().match(/[a-z0-9]+/g) || []).some(
        (token) => token.length > 2 && !generic.has(token) && uncertaintyTokens.has(token),
      ),
    );
  if (!unresolved.length) return { answer, unresolved: [] as string[] };

  const factualAnswer = answer
    .slice(0, match.index)
    .trim()
    .replace(/(?:,|and|also|as well as|—|:)+\s*$/i, "")
    .trim();
  return {
    answer: factualAnswer,
    unresolved: unresolved.map((part) => `this part: “${part.replace(/[?.!]+$/g, "")}”`),
  };
}

function claimKey(text: unknown) {
  return String(text || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

// The passages the answer may cite for this program, by id, with the E-number alias each one answers to.
function eligibleScope(
  passages: Array<{
    id: string;
    source: string;
    heading?: string;
    text: string;
    programId?: string | null;
    kind?: string;
  }>,
  prog: ProgramLike | string | null,
) {
  const programId = idOf(prog);
  if (!programId) return null;
  const sources = programSources(prog);
  const eligible = new Map<string, (typeof passages)[number]>();
  const aliases = new Map<string, string>();
  for (const [index, passage] of passages.entries()) {
    if (!passage.id || passage.programId !== programId) continue;
    const configured = sources.find((source) => source.name?.toLowerCase() === passage.source.toLowerCase());
    if (passage.kind === "source" && !configured) continue;
    if (configured?.hidden) continue;
    if (configured) {
      const freshness = knowledge.sourceEligibility(configured);
      if (!(freshness.exactClaimsAllowed || (freshness.authority !== "dynamic" && passage.kind === "source"))) continue;
    } else if (passage.kind !== "generated") {
      continue;
    }
    eligible.set(passage.id, passage);
    aliases.set(`E${index + 1}`, passage.id);
  }
  const evidence = [...eligible.values()].map((passage) => ({ ...passage, programId }));
  return { programId, eligible, aliases, evidence };
}

type EligibleScope = NonNullable<ReturnType<typeof eligibleScope>>;

// Splits the answer into hedges (kept as written) and factual sentences, and returns any UNRESOLVED parts.
function splitAnswer(answerText: string, question: string, aliases: Map<string, string>) {
  const separated = separateExplicitUncertainty(answerText, question);
  // Hedges are kept as written. Every other sentence is a factual claim to verify, and a claim whose
  // citation cannot be resolved is dropped without being sent to the verifier.
  type Piece = { hedge: true; text: string } | { hedge: false; index: number };
  const pieces: Piece[] = [];
  const factual: Array<{ claim: string; evidenceIds: string[]; invalid: boolean }> = [];
  for (const sentence of grounding.splitAnswerSentences(separated.answer)) {
    const claim = sentence
      .replace(/\[E\d+\]/g, "")
      .replace(/\s{2,}/g, " ")
      .trim()
      .replace(/\s+([.,!?;:])/g, "$1");
    if (!claim) continue;
    if (
      (grounding.isHedgeSentence(claim) ||
        /(?:can't|cannot|couldn't) confirm(?: this part)?\s*[:,-]?\s*[“"][^”"]+[”"]/i.test(claim)) &&
      !hasNumericClaim(claim)
    ) {
      pieces.push({ hedge: true, text: claim });
      continue;
    }
    const aliasTokens = [...sentence.matchAll(/\[(E\d+)\]/g)].map((match) => match[1]);
    const evidenceIds = [...new Set(aliasTokens.flatMap((alias) => (aliases.has(alias) ? [aliases.get(alias)!] : [])))];
    const invalid =
      aliasTokens.some((alias) => !aliases.has(alias)) || /\[[^\]\n]*\bE\d/i.test(sentence.replace(/\[E\d+\]/g, ""));
    pieces.push({ hedge: false, index: factual.length });
    factual.push({ claim, evidenceIds, invalid });
  }
  return { unresolved: separated.unresolved, pieces, factual };
}

// Asks the verifier for a verdict on the claims; a verifier that throws is logged and treated as no verdict.
async function requestVerdict(
  claims: Array<{ claim: string; evidenceIds: string[] }>,
  evidence: unknown[],
  prog: ProgramLike | string | null,
  label: string,
  coverageRequest: object | null,
) {
  try {
    return await answer.verifyGrounding(claims, evidence, prog, null, {
      ...(coverageRequest ? { requestCoverage: coverageRequest } : {}),
    });
  } catch (error: unknown) {
    log.debug("grounding", `${label} verifier failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

// Reads a claim verdict; it is unusable when present but unable to say which sentence is supported.
function readVerdict(verdict: unknown, expectedClaims: Array<{ claim: string }>) {
  if (verdict === null || verdict === undefined) return { usable: true, verified: null };
  const verified = grounding.parseGroundingVerdict(verdict);
  const usable = Boolean(
    verified.ok &&
    verified.claims.length === expectedClaims.length &&
    verified.claims.every((claim, index) => claimKey(claim.claim) === claimKey(expectedClaims[index].claim)),
  );
  return { usable, verified };
}

const MEANING_STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "your", "with", "that", "this", "these", "those",
  "from", "have", "has", "had", "was", "were", "will", "would", "can", "could", "should", "may",
  "might", "must", "its", "they", "them", "their", "there", "here", "then", "than", "also",
  "just", "only", "very", "all", "any", "some", "each", "every", "per", "out", "off", "one", "two",
  "same", "still", "even", "well", "about", "into", "over", "after", "before", "been", "being",
  "does", "did", "doing", "get", "gets", "got", "make", "makes", "made", "use", "uses", "used",
  "said", "says", "like", "more", "most", "other", "another", "such", "what", "when", "where",
  "which", "who", "why", "how", "isnt", "doesnt", "dont", "wont", "cant", "yet", "now", "long",
]);

function carriesMeaning(claim: string, passageText: string): boolean {
  const words = (String(claim).toLowerCase().match(/[a-z0-9]+/g) || []).filter(
    (word) => word.length > 2 && !MEANING_STOPWORDS.has(word),
  );
  if (words.length < 4) return false;
  const passageWords = String(passageText).toLowerCase().match(/[a-z0-9]+/g) || [];
  const hit = words.filter((word) => passageWords.some((p) => p === word || tokensOverlap(p, word))).length;
  return hit / words.length >= 0.6;
}

// Keeps each verifiable sentence the verifier supports from its cited passages, or, with no verdict, whose citations resolve.
function decideSentences(
  verifiable: Array<{ claim: string; evidenceIds: string[]; index: number }>,
  expectedClaims: Array<{ claim: string; evidenceIds: string[] }>,
  verified: ReturnType<typeof readVerdict>["verified"],
  scope: EligibleScope,
) {
  const evidenceText = (ids: string[]) => ids.map((id) => scope.eligible.get(id)?.text || "").join("\n");
  const decisions = new Map<number, { ok: boolean; ids: string[] }>();
  verifiable.forEach((item, position) => {
    const expected = expectedClaims[position];
    let ids: string[];
    let ok: boolean;
    if (verified) {
      const claim = verified.claims[position];
      ids = claim.evidenceIds;
      ok =
        claim.supported &&
        grounding.validatePassageClaims({
          verdict: { verdict: "supported", claims: [claim] },
          expectedClaims: [expected],
          evidence: scope.evidence,
          programId: scope.programId,
        }).supported;
    } else {
      // The verifier threw or timed out: accept the sentence when its citations resolve to eligible passages.
      ids = expected.evidenceIds;
      ok =
        ids.length > 0 &&
        grounding.validatePassageCitations({
          citations: ids,
          evidence: scope.evidence,
          programId: scope.programId,
        }).supported;
    }
    if (ok && !numericClaimsGrounded(item.claim, evidenceText(ids))) ok = false;
    if (!ok) {
      const cited = ids.length ? ids : expected.evidenceIds;
      const text = evidenceText(cited);
      if (cited.length && text && carriesMeaning(item.claim, text) && numericClaimsGrounded(item.claim, text)) {
        log.info("grounding", `passage_carries_the_sentence ids=${cited.join(",")} claim="${item.claim.slice(0, 140)}"`);
        ids = cited;
        ok = true;
      }
    }
    log.info("grounding", `sentence_decision ok=${ok} ids=${ids.join(",")} cited=${expected.evidenceIds.join(",")} claim="${item.claim.slice(0, 140)}"`);
    decisions.set(item.index, { ok, ids });
  });
  return decisions;
}

// True when the coverage verdict reports full coverage and supports every kept sentence as written.
function coverageVerdictHolds(
  coverageVerdict: unknown,
  keptExpected: Array<{ claim: string; evidenceIds: string[] }>,
  scope: EligibleScope,
) {
  const parsedCoverage = grounding.parseGroundingVerdict(coverageVerdict);
  return Boolean(
    parsedCoverage.ok &&
    parsedCoverage.coverage === true &&
    parsedCoverage.claims.length === keptExpected.length &&
    parsedCoverage.claims.every(
      (claim, index) => claim.supported && claimKey(claim.claim) === claimKey(keptExpected[index].claim),
    ) &&
    grounding.validatePassageClaims({
      verdict: { ...parsedCoverage, verdict: "supported" },
      expectedClaims: keptExpected,
      evidence: scope.evidence,
      programId: scope.programId,
    }).supported,
  );
}

// Sends the factual sentences to the verifier and decides each one; null when none can be verified or the verdict is unusable.
async function verifySentences(
  sentences: ReturnType<typeof splitAnswer>,
  scope: EligibleScope,
  prog: ProgramLike | string | null,
  question: string,
  contextQuestion: string | null,
  unresolved: string[],
) {
  const verifiable = sentences.factual.flatMap((item, index) => (item.invalid ? [] : [{ ...item, index }]));
  if (!verifiable.length) return null;
  const expectedClaims = verifiable.map(({ claim, evidenceIds }) => ({ claim, evidenceIds }));
  const needsCoverage = Boolean(question || unresolved.length);
  const coverageRequest = { question, contextQuestion, unresolved };
  const verdict = await requestVerdict(
    expectedClaims,
    scope.evidence,
    prog,
    "claim",
    needsCoverage ? coverageRequest : null,
  );
  const { usable, verified } = readVerdict(verdict, expectedClaims);
  if (!usable) return null;
  const decisions = decideSentences(verifiable, expectedClaims, verified, scope);
  return { verified, verifiable, expectedClaims, decisions, coverageRequest, needsCoverage };
}

// Checks that the kept sentences still cover every part of the question and every disclosed part.
async function coverageSatisfied(
  scope: EligibleScope,
  prog: ProgramLike | string | null,
  verification: NonNullable<Awaited<ReturnType<typeof verifySentences>>>,
  dropped: string[],
  disclosed: string[],
) {
  const { verified, verifiable, expectedClaims, decisions, coverageRequest, needsCoverage } = verification;
  if (!needsCoverage || !verified) return true;
  // Coverage: every part of the question must be answered or disclosed. The verifier was not
  // reachable, so there is nothing more to check and the verified sentences stand.
  let coverage = verified.coverage === true;
  if (dropped.length) {
    const keptExpected = verifiable.flatMap((item, position) =>
      decisions.get(item.index)?.ok ? [expectedClaims[position]] : [],
    );
    const coverageVerdict = await requestVerdict(keptExpected, scope.evidence, prog, "coverage", {
      ...coverageRequest,
      unresolved: disclosed,
    });
    coverage =
      coverageVerdict === null || coverageVerdict === undefined
        ? true
        : coverageVerdictHolds(coverageVerdict, keptExpected, scope);
  }
  if (!coverage) {
    log.debug("grounding", "answer did not cover the current question and unresolved parts");
    return false;
  }
  return true;
}

// Sentence-level grounding. Each factual sentence is kept only if the verifier supports it from its
// cited passages (or, when the verifier is unavailable, if its citations resolve to eligible passages).
// Unsupported sentences are dropped and named in an UNRESOLVED note. The whole answer is refused only
// when no factual sentence survives.
async function applyPassageCitations(
  result: AnswerResult | null,
  passages: Array<{
    id: string;
    source: string;
    heading?: string;
    text: string;
    programId?: string | null;
    kind?: string;
  }>,
  prog: ProgramLike | string | null,
  question = "",
  contextQuestion: string | null = null,
) {
  if (!result?.source || result.source.trim().toUpperCase() === "NONE") return result;
  const scope = eligibleScope(passages, prog);
  if (!scope) return null;
  const sentences = splitAnswer(String(result.answer || ""), question, scope.aliases);
  if (!result.unresolved?.length && sentences.unresolved.length) result.unresolved = sentences.unresolved;

  const verification = await verifySentences(
    sentences,
    scope,
    prog,
    question,
    contextQuestion,
    result.unresolved || [],
  );
  if (!verification) return null;

  const kept: string[] = [];
  const hedges: string[] = [];
  const dropped: string[] = [];
  const usedIds = new Set<string>();
  let keptFactual = 0;
  for (const piece of sentences.pieces) {
    if (piece.hedge === true) {
      hedges.push(piece.text);
      continue;
    }
    const decision = verification.decisions.get(piece.index);
    if (decision?.ok) {
      keptFactual += 1;
      kept.push(sentences.factual[piece.index].claim);
      for (const id of decision.ids) usedIds.add(id);
    } else {
      dropped.push(sentences.factual[piece.index].claim);
    }
  }
  if (!keptFactual || !usedIds.size) return null;
  if ([...usedIds].some((id) => !scope.eligible.has(id))) return null;

  const disclosed = [
    ...(result.unresolved || []),
    ...dropped.map((claim) => `this part: “${claim.replace(/[.!?]+$/, "")}”`),
  ];
  if (!(await coverageSatisfied(scope, prog, verification, dropped, disclosed))) return null;

  const validity = grounding.validatePassageCitations({
    citations: [...usedIds],
    evidence: scope.evidence,
    programId: scope.programId,
  });
  if (!validity.supported) return null;
  const cited = new Map([...usedIds].map((id) => [id, scope.eligible.get(id)!]));
  const groundedText = kept.join(" ").trim();
  if (!groundedText) return null;
  const normalizeWords = (value: string) =>
    value
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join(" ") || "";
  const groundedNorm = normalizeWords(groundedText);
  const unresolved = (result.unresolved || []).filter((part) => {
    const phrase = normalizeWords(part.replace(/^this part:\s*/i, "").replace(/[“”\"]/g, ""));
    return !phrase || !groundedNorm.includes(phrase);
  });
  result.groundedAnswer = groundedText;
  result.answer = groundedText;
  result.source = cited.values().next().value?.source || result.source;
  result.citationEvidence = [...cited.values()];
  result.passageCitations = [...cited.keys()];
  const keptHedges = hedges.filter((hedge) => {
    const match = hedge.match(/(?:can't|cannot|couldn't) confirm(?: this part)?\s*[:,-]?\s*[“"]([^”"]+)[”"]/i);
    const phrase = match?.[1] ? normalizeWords(match[1]) : "";
    return !phrase || !groundedNorm.includes(phrase);
  });
  if (keptHedges.length) result.answer += ` ${keptHedges.join(" ")}`;
  const remainingDisclosed = [...unresolved, ...dropped.map((claim) => `this part: “${claim.replace(/[.!?]+$/, "")}”`)];
  if (remainingDisclosed.length) {
    result.answer += `\n\nI couldn't confirm ${remainingDisclosed.join("; ")} in the docs, so I can't answer those parts.`;
  }
  // The personality line is not appended to answers any more. A support answer ends when the fact
  // ends; the prompt still lets the model put a flourish inside a sentence when it falls naturally,
  // which is where it belongs, and the field stays on the result for the chat path.
  result.answer = result.answer
    .replace(/I couldn't confirm this part:\s*[“"]([^”"]+)[”"][^.\n]*\./gi, (line, part) =>
      groundedNorm.includes(normalizeWords(part)) ? "" : line,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return result;
}

async function citeTimelineFallback(
  result: AnswerResult | null,
  passages: Parameters<typeof applyPassageCitations>[1],
  prog: ProgramLike | string | null,
  question = "",
  contextQuestion: string | null = null,
) {
  if (!result?.source || result.source !== "Program timeline") return result;
  const index = passages.findIndex((passage) => passage.source === "Program timeline");
  if (index < 0) return null;
  result.answer = `${result.answer || ""} [E${index + 1}]`;
  return await applyPassageCitations(result, passages, prog, question, contextQuestion);
}

function exactClaimAllowed(result: AnswerResult | null, prog: ProgramLike | string | null, question = "", corpus = "") {
  if (!result) return false;
  prog = typeof prog === "string" ? programs.get(prog) : prog;
  let structuredSupport = false;
  if (result.passageCitations || result.citationEvidence) {
    const checked = grounding.validatePassageCitations({
      citations: result.passageCitations,
      evidence: result.citationEvidence,
      programId: idOf(prog) || "",
    });
    if (!checked.supported) return false;
    structuredSupport = true;
  }
  if (result.groundingVerdict || result.evidence) {
    const programId = idOf(prog);
    if (!programId) return false;
    const checked = grounding.validateClaimSupport({
      verdict: result.groundingVerdict,
      evidence: result.evidence,
      programId,
      fixtureClaims: result.fixtureClaims || [],
    });
    if (!checked.supported) return false;
    structuredSupport = true;
  }

  const sources = programSources(prog);
  const reportedSource = result.source ? result.source.trim().toLowerCase() : "";
  const source = sources.find((candidate) => {
    if (!candidate?.name || !reportedSource) return false;
    if (candidate.name.toLowerCase() === reportedSource) return true;
    return knowledge.sourceContainsCitation(candidate, reportedSource);
  });
  if (!source) return !isAuthoritativeOnlyTopic(question, result);
  const freshness = knowledge.sourceEligibility(source);
  if (!(freshness.exactClaimsAllowed || (structuredSupport && freshness.authority !== "dynamic"))) return false;
  // Check only the factual sentences (not the UNRESOLVED note or personality line), against the cited
  // passages when there are any. The user's question is never a source of a grounded number.
  const cited = Array.isArray(result.citationEvidence) ? (result.citationEvidence as Array<{ text?: unknown }>) : [];
  const citedText = cited.length ? cited.map((passage) => String(passage?.text || "")).join("\n") : corpus;
  return numericClaimsGrounded(result.groundedAnswer ?? result.answer ?? "", citedText);
}

function applyGroundingBoundary(
  result: AnswerResult | null,
  prog: ProgramLike | string | null,
  question = "",
  corpus = "",
) {
  if (!result) return result;
  if (result.unclear) return result;
  const allowed = exactClaimAllowed(result, prog, question, corpus);
  if (!allowed) {
    log.warn(
      "grounding",
      `rejected program=${idOf(prog) || "none"} source=${result.source || "NONE"} answer_chars=${result.answer?.length || 0} authoritative_only=${isAuthoritativeOnlyTopic(question, result)}`,
    );
    return null;
  }
  return result;
}

// The bot's own name is not something people are asking about, so drop it from the
// search query when real words remain. A bare "what is orry?" keeps its name.
function withoutBotName(text: string) {
  const names = [...new Set([brand.slug(), brand.name().toLowerCase()])].map((n) =>
    n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const stripped = text
    .replace(new RegExp(`\\b(?:${names.join("|")})\\b[,:!?]*`, "gi"), " ")
    .replace(/\s+/g, " ")
    .trim();
  return retrieve.tokenize(stripped).length > 0 ? stripped : text;
}

// An acronym the docs expand on one page and define on another. "what is this ysws" retrieved the
// definition page, which never spells it out, so the expansion is added to the query itself.
const ACRONYM_EXPANSIONS: Record<string, string> = {
  ysws: "You Ship, We Ship",
  hcai: "Hack Club AI",
};

// The FAQ spells the acronym out in one sentence, and a question asking what the acronym is should
// get that sentence rather than a definition page that never expands it.
const ACRONYM_DEFINITIONS: Record<string, string> = {
  ysws: 'YSWS means "You Ship, We Ship": a family of teen-led programs that encourage teens to learn and build by offering rewards for shipped projects.',
  hcai: "HCAI is Hack Club AI, the club's AI tooling for members.",
};

function acronymDefinition(question: string): { acronym: string; answer: string } | null {
  const asked = /\bwhat(?:'s| is| are)\s+(?:this|a|an|the)?\s*(ysws|hcai)\b/i.exec(String(question || ""));
  if (!asked) return null;
  const acronym = asked[1].toLowerCase();
  const answer = ACRONYM_DEFINITIONS[acronym];
  return answer ? { acronym, answer } : null;
}

function acronymExpansion(question: string): string {
  const found: string[] = [];
  for (const [acronym, expansion] of Object.entries(ACRONYM_EXPANSIONS)) {
    if (new RegExp(`\\b${acronym}\\b`, "i").test(String(question || ""))) found.push(expansion);
  }
  return found.join(" ");
}

function retrievalQuery(question: string, contextPrompt = "", prog: ProgramLike | string | null = null) {
  let q = withoutBotName((question || "").trim());
  // The docs answer a rejection in their own words ("if we return a submission for fixes,
  // correct the unpaid work and resubmit it"), so a question about being rejected matches
  // none of them. Add the words the answer is written in.
  if (/\breject\w*|\bturned down\b|\bsent back\b|\bdidn'?t (?:pass|get accepted)\b|\bfailed review\b/i.test(q)) {
    q = `${q} resubmit submission fixes changes review`;
  }
  // "How many tracks are there?" is answered by the sentence that lists them, and asking
  // for a count does not retrieve that sentence. Ask the way the docs list.
  // The docs never say "spend ore on": they say what you can buy with it.
  if (/\bspend\b[^?]{0,24}\bore\b|\bore\b[^?]{0,24}\bspend\b/i.test(q)) {
    q = `${q} buy gear prizes shop`;
  }
  // "can i do ads asw" asks whether a thing counts as a project, in words the docs never use: the
  // answer is headed "What counts as a project?" and says "something technical you built yourself".
  if (/\basw\b|\bas a (?:project|ship)\b|\bcounts? as\b|\bcan i (?:do|use|build|make)\b[^?]{0,30}\bas\b/i.test(q)) {
    q = `${q} what counts as a project something technical you built yourself`;
  }
  // "how can i win" has no answer as asked, because nothing here is won: Ore is earned and spent on
  // prizes. Ask the way the prizes pages are written.
  if (/\bwin\b|\bwinning\b/i.test(q)) {
    q = `${q} prizes ore approved hours shop earn`;
  }
  // "how do i submit my project" retrieved 51 passages and none of them from the page that answers
  // it, because that page is headed "Submitting your ship" and never uses the words in the
  // question. Ask the way the page is written.
  if (/\bsubmit\w*|\bsubmission\w*|\bresubmit\w*|\bsend (?:it|my project|the project) in\b/i.test(q)) {
    q = `${q} submitting your ship what to send with a ship reviewers`;
  }
  // "we can work till we are 19 or 18?" asks the age rule in words the docs never use: the page
  // that answers it is headed "Who can join?" and says high-school students aged 13 to 18. Without
  // the words the page is written in, retrieval came back with a Hack Club testimonial that
  // happened to contain "(18)".
  if (
    /\b(?:how old|what age|age limit|too old|old enough|eligible|eligibility)\b/i.test(q) ||
    /\btill\b[^?]{0,24}\b(?:1[0-9]|2[0-9])\b/i.test(q) ||
    /\b1[0-9]\b\s*(?:or|and)\s*\b1[0-9]\b/i.test(q)
  ) {
    q = `${q} who can join age range 13 to 18 high school students`;
  }
  // An acronym defined on one page and expanded on another: ask with the expansion so the page
  // that spells it out is retrieved too.
  const expansion = acronymExpansion(q);
  if (expansion) q = `${q} ${expansion}`;
  const howMany = q.match(/\bhow many\s+([a-z][a-z ]{2,30}?)\s+(?:are|is)\s+(?:there|in)\b/i);
  if (howMany) q = `what are the ${howMany[1].trim()}`;
  if (!contextPrompt || !contextPrompt.trim()) return q;

  const resolved = typeof prog === "string" ? (programs.get(prog) as ProgramLike) : prog;
  const rawProgName = resolved?.name || resolved?.id || "";
  const progName = /sandbox|test|staging/i.test(rawProgName) ? "" : rawProgName;

  const isFollowUp =
    /\b(it|that|this|they|them|how|what|why|steps|more|work|works|start|join|rules)\b/i.test(q) &&
    q.split(/\s+/).length <= 8;

  if (isFollowUp) {
    if (progName && !new RegExp(`\\b${progName}\\b`, "i").test(q)) {
      q = `${q} ${progName}`;
    }
    const userMatches = [...contextPrompt.matchAll(/User:\s*([^\n]+)/gi)];
    if (userMatches.length > 0) {
      const lastUserQ = userMatches[userMatches.length - 1][1].trim();
      if (lastUserQ && canonicalFaqQuestion(lastUserQ, prog).toLowerCase() !== (question || "").trim().toLowerCase()) {
        q = `${q} ${lastUserQ}`;
      }
    }
  }

  return q;
}

async function lookupAnswer(
  question: string,
  contextPrompt = "",
  prog: ProgramLike | string | null = null,
  channel: string | null = null,
  { isPing = false, skipCache = false }: Pick<AnswerOptions, "isPing" | "skipCache"> = {},
) {
  if (!splittingAsks) {
    const asks = splitAsks(question);
    if (asks.length > 1) {
      log.info("answer", `multi_question_split parts=${asks.length} question="${String(question).slice(0, 140)}"`);
      splittingAsks = true;
      const answered: AnswerResult[] = [];
      try {
        for (const ask of asks) {
          const part = await answerOrChat(ask, contextPrompt, {
            inHelpChannel,
            program: prog,
            channel,
            allowWebSearch,
            isPing,
            skipCache: true,
            previousQuestion,
            answerMode,
          });
          const text = String((part && part.answer) || "").trim();
          if (!part || !text || (part as { silent?: boolean }).silent) continue;
          if (HEDGE_RE.test(text)) continue;
          // A part the bot cannot answer gets the help-channel line, which belongs in a reply of
          // its own and reads as a dodge in the middle of answers to the parts it did have.
          if (/^I don't have that one\b/i.test(text)) continue;
          const flat = (value: string) =>
            String(value)
              .toLowerCase()
              .replace(/\[e\d+\]/g, "")
              .replace(/[^a-z0-9 ]+/g, " ")
              .replace(/\s+/g, " ")
              .trim();
          if (answered.some((seen) => flat(String(seen.answer || "")) === flat(text))) {
            log.info("answer", `multi_question_part_deduped part="${String(ask).slice(0, 90)}"`);
            continue;
          }
          answered.push(part as AnswerResult);
        }
      } finally {
        splittingAsks = false;
      }
      if (answered.length === 1) return answered[0];
      if (answered.length > 1) {
        log.info("answer", `multi_question_answered parts=${answered.length}`);
        return {
          source: answered[0].source,
          answer: (() => {
            const seenSentences = new Set<string>();
            const keptSentences: string[] = [];
            for (const part of answered) {
              for (const sentence of String(part.answer).split(/(?<=[.!?])\s+/)) {
                const clean = sentence.trim();
                if (!clean) continue;
                const flat = clean.toLowerCase().replace(/\[e\d+\]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
                if (seenSentences.has(flat)) continue;
                seenSentences.add(flat);
                keptSentences.push(clean);
              }
            }
            return keptSentences.join(" ");
          })(),
          direct: true,
          passageCitations: answered.flatMap((part: AnswerResult) => part.passageCitations || []),
          citationEvidence: answered.flatMap((part: AnswerResult) => part.citationEvidence || []),
        } as AnswerResult;
      }
    }
  }
  question = canonicalFaqQuestion(question, prog);
  const programId = idOf(prog);
  const hit = cacheHit(question, contextPrompt, cacheScope(prog), skipCache);
  if (hit) return hit;

  const staged = await runCodeStages(question);
  if (staged) return staged;

  // The curated answers for the questions this program is actually asked. They need no
  // retrieval and no model: the doc line is quoted in the entry and posted verbatim.
  const canonical = require("./canonical").canonicalAnswer(question);
  if (canonical) {
    log.info("answer", `canonical_answer question="${question}"`);
    const answered = { source: canonical.source, answer: canonical.answer, direct: true };
    if (!contextPrompt) cache.put(question, answered, cacheScope(prog));
    return answered;
  }
  const query = retrievalQuery(question, contextPrompt, prog);
  const { passages } = await evidenceForQuestion(query, question, programId, prog, channel);

  // A short question can miss its own docs page: retrieval is model-written, and the Toolbelt
  // chunk never came back for "what are toolbelts" even though the site has a Toolbelt heading.
  // Look the subject up in the corpus index and add the chunks that contain it, so the tiers and
  // the model see the page the question is about.
  {
    const subject = subjectOf(question);
    if (subject) {
      // A prefix match, not the exact word: the tokenizer turns "orgs" into "org" and the docs say
      // "organizers", and "toolbelts" has to reach a heading that says "Toolbelt". An exact word
      // test misses both, which is why the co-orgs question retrieves nothing.
      const stem = escapeRegExp(subject.replace(/s$/, ""));
      const pattern = new RegExp(`\\b${stem}\\w*`, "i");
      const have = passages.some((p: any) => pattern.test(`${p.heading || ""} ${p.text || ""}`));
      if (!have) {
        try {
          const idx = require("./knowledge").getIndex(programId);
          const extra = (idx.docs || [])
            .map((doc: any) => doc.chunk)
            .filter((chunk: any) => chunk && pattern.test(`${chunk.heading || ""} ${chunk.text || ""}`))
            .slice(0, 3);
          if (extra.length) {
            passages.push(...extra);
            log.info("answer", `subject lookup added ${extra.length} chunks for ${subject} question="${question}"`);
          }
        } catch (error: unknown) {
          log.debug("answer", `subject lookup failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  const corpus = evidencePrompt(passages);
  // The FAQ heading shortcut is gone: the question goes to the model with the passages and the
  // model says what the docs say. Hardcoded matching answered some phrasings and refused others
  // from the same corpus ("what is this ysws" vs "what is a ysws").
  // No hardcoded producer answers before the model. A question the decision model called ours
  // goes to the answer model with the passages, and the answer model produces the answer.
  let result: any = null;
  if (!result) result = await answer.getGroundedAnswer(question, corpus, contextPrompt, prog, channel, { isPing });
  if (result) {
    if (!result.direct) result = await applyPassageCitations(result, passages, prog, question);
    result = applyGroundingBoundary(result, prog, question, corpus);
  }

  // The answer model is not deterministic even at temperature 0: the same prompt
  // and passages come back grounded on one call and SOURCE: NONE on the next.
  // Retry once, through the same grounding checks, before giving up on a question
  // the corpus can answer.
  if (!result && passages.length) {
    let retry = await answer.getGroundedAnswer(question, corpus, contextPrompt, prog, channel, { isPing });
    if (retry) {
      if (!retry.direct) retry = await applyPassageCitations(retry, passages, prog, question);
      retry = applyGroundingBoundary(retry, prog, question, corpus);
    }
    result = retry;
  }

  // A hedged reply ("I couldn't confirm this part") is the same failure as no
  // reply: the model did not stand behind the answer the docs contain. Treat it
  // as a miss and prefer the passage's own sentence.
  if (result?.answer) {
    const stripped = withoutHedge(result.answer);
    if (stripped !== result.answer) result = { ...result, answer: stripped };
  }
  const hedged = Boolean(result?.answer && HEDGE_RE.test(result.answer));
  // An empty reply must not ship either: if the answer is missing or blank and this was
  // not a deliberate silence, the passage tier gets its chance.
  const emptyReply = !result || (!result.silent && !String(result.answer || "").trim());
  const enumerationMiss = Boolean(
    result?.answer && enumeratingQuestion(question) && missesEnumeration(result.answer, passages),
  );
  // A pointer is the right answer when the question asked for one ("where do I read
  // about X?"). It is a dodge when the question asked for a fact.
  const wantsPointer = /\bwhere\b|\blink\b|\bdocs?\b|\bread about\b|\bpage\b/i.test(question);
  const pointerOnly = Boolean(result?.answer && !wantsPointer && isBarePointer(result.answer));
  const factMiss = Boolean(result?.answer && missingTheFact(question, result.answer));
  const timeMiss = Boolean(result?.answer && timeQuestionUnanswered(question, result.answer));
  // For "what are the four tracks?" the model adds nothing: the answer is a list that
  // either is in the docs or is not. Asking the model first and then checking its reply
  // left a hole, because a run whose retrieval missed the list cached a confident
  // non-answer. So an enumeration goes straight to the passage tier.
  const enumerationOnly = enumeratingQuestion(question) && Boolean(enumerationAnswer(question, passages));
  const yesNoOnly = yesNoQuestion(question) && Boolean(directPassageAnswer(question, passages));
  const why = hedged
    ? "a hedged reply"
    : enumerationMiss
      ? "a reply that names none of the items"
      : pointerOnly
        ? "a reply that only pointed at a page"
        : factMiss
          ? "a reply without the fact that was asked for"
          : timeMiss
            ? "a reply that never said when"
            : "no reply";
  // No hardcoded sentence chooser answers or refuses in the model's place. When the model comes
  // back empty or hedged, the answer stays empty and the caller says it does not know.
  if (!result) log.info("answer", `model gave ${why} question="${question}"`);
  if (result) {
    if (!contextPrompt && !result.citationEvidence) cache.put(question, result, cacheScope(prog));
    return result;
  }
  return citeTimelineFallback(dateFallback(question, contextPrompt, prog), passages, prog, question);
}

const QUESTION_STOPWORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "do", "does", "did", "can", "could",
  "i", "you", "we", "they", "it", "this", "that", "these", "those", "my", "our", "your", "their",
  "what", "which", "who", "how", "when", "where", "why", "of", "for", "to", "in", "on", "at", "and",
  "or", "not", "real", "actually", "please", "orry", "about", "any", "there",
]);

function questionTokens(text: string) {
  return retrieve
    .tokenize(String(text || "").toLowerCase())
    .filter((token: string) => token.length > 2 && !QUESTION_STOPWORDS.has(token));
}

// Words that appear in almost every question and in many headings ("my project", "what should i
// build"). They add noise to heading coverage rather than signal: "can i use ai in my project?"
// failed to match the "Can I use AI?" heading because that heading does not say "project", and
// the passage about team authorship won instead.
const HEADING_SCAFFOLD = new Set(["project", "projects", "thing", "things", "stuff", "work", "working", "build", "building"]);
  const PROGRAM_WORDS = /\b(?:loadout|orry|ore|tracks?|ship(?:ping|ped|s)?|hackatime|review|prizes?|kits?|hardware|hack ?club|proposals?|submissions?|resubmit\w*|docs?|documentation|gear|discord|swag|merch|deadline|reimburs\w*|travel|flights?|visas?|physical)\b/i;

function headingCoversQuestion(heading: string, question: string) {
  const all = questionTokens(question);
  const focused = all.filter((token: string) => !HEADING_SCAFFOLD.has(token));
  const asked = focused.length ? focused : all;
  if (!asked.length) return false;
  // A one-word question reaches the heading tier only when a heading is that word: "Toolbelt"
  // answers "what are toolbelts", while "Git and GitHub setup" does not answer "github?". The
  // test is against the headings that exist in the corpus, so a new docs heading needs no list
  // update and no word list can fall behind the docs.
  const singleWordFits = (headingTokens: string[]) => {
    const head = headingTokens.filter((h: string) => h.length > 1 && !QUESTION_STOPWORDS.has(h));
    return head.length > 0 && head.length <= 2 && head.every((h: string) => tokensOverlap(h, asked[0]));
  };
  const headingTokens = retrieve.tokenize(String(heading || "").toLowerCase()) as string[];
  if (asked.length === 1 && !singleWordFits(headingTokens)) return false;
  const hits = asked.filter((token: string) =>
    headingTokens.some((h) => h === token || (token.length >= 5 && h.startsWith(token.slice(0, 5)))),
  ).length;
  return hits / asked.length >= 0.75;
}

// A sentence worth answering with: a full one, or a short one that states a number or
// something you can do. "Buy gear for your next build." is a tagline and answers nothing.
function isSubstantive(sentence: string) {
  const said = String(sentence || "").trim();
  if (!said) return false;
  if (said.length >= 60) return true;
  if (/\d/.test(said)) return true;
  return /\b(?:you|your)\b[^.!?]{0,60}\b(?:can|could|earn|earns|earned|get|gets|need|needs|must|should|will|are|is)\b/i.test(
    said,
  );
}

// "When is the next review?" answered with "Once it passes review, we'll award Ore..." is
// true and does not answer the question. A time question needs a time in the answer.
const TIME_QUESTION_RE = /\bwhen\b|\bhow long\b|\bwhat (?:date|time|day)\b|\bdeadline\b|\bhow soon\b/i;
const TIME_ANSWER_RE =
  /\b\d|\b(?:day|days|week|weeks|month|months|year|years|today|tomorrow|tonight|soon|later|after|before|within|deadline|date|tba|as soon as|not yet|no fixed|no set|isn'?t set|hasn'?t been set)\b/i;

// "When does it start?" is answered by saying it has not started and there is no date yet: the
// docs' own line is "Not yet. You can RSVP for updates, then register when we open." A not-yet
// answer answers a when question, and it is not a dodge.
const NOT_YET_RE =
  /\bnot yet\b|\bno (?:launch|start) date\b|\bno date\b|\bnot open\b|\bwhen (?:we|it) opens?\b|\b(?:still|currently) in development\b|\b(?:hasn'?t|haven'?t|has not|have not|isn'?t|is not)\b[^.]{0,40}\b(?:yet|launched|opened|started|accepted|live)\b|\bnot been (?:launched|accepted)\b/i;

function timeQuestionUnanswered(question: string, answer: string) {
  if (!TIME_QUESTION_RE.test(String(question || ""))) return false;
  const text = String(answer || "");
  if (NOT_YET_RE.test(text)) return false;
  return !TIME_ANSWER_RE.test(text);
}

// The words that make a question specific: long enough not to match by accident.
function distinctiveTokens(question: string) {
  return questionTokens(question).filter((token: string) => token.length >= 5);
}

// The assistant's own FAQ is the wrong source for a question about the program. It is
// what a cold start answered from when the program corpus was not loaded yet, and the
// reply was "/ Why are you greedy?" to "how much ore do i get per approved hour?".
function wrongCorpus(source: string, question: string) {
  if (!/about orry/i.test(String(source || ""))) return false;
  return !/\b(?:orry|you|your|yourself)\b/i.test(question);
}

// A sentence that only restates the question is not the answer to it. The docs carry the
// heading inside the body text, so the question itself ("What if I get stuck?") can rank as
// the best sentence, and a question-shaped line then fails the clarifying-question check and
// turns a real answer into a refusal. An answer has to say something the question did not.
function restatesQuestion(question: string, sentence: string) {
  const asked = questionTokens(question);
  const said = questionTokens(sentence);
  if (!said.length) return true;
  if (/\?\s*$/.test(sentence.trim())) return true;
  return said.every((token: string) => asked.includes(token));
}

// A chunk carries its own heading inline ("Ore to spend"), and a heading is not a sentence of
// the body: with it in place, "Ore to spend Approved hours times 10 Ore" matched the question
// "what can i spend ore on?" on both nouns and beat the sentence that lists what you can buy.
// Drop the heading before the sentence is chosen.
function withoutHeading(text: string, heading: string | null | undefined) {
  const head = String(heading || "").trim();
  if (!head) return String(text || "");
  const escaped = head.replace(/[.*+?^$\(\)|\[\]\\]/g, "\\$&");
  return String(text || "").replace(new RegExp(escaped, "gi"), " ");
}

function bestSentenceFor(text: string, question: string, heading = "") {
  const body = String(text || "")
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s*/, "").replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => {
      // A bare "No." is the answer to a yes/no question, and the furniture filter throws it away
      // before the sentence after it can be joined to it. It is kept here and merged below.
      if (YES_NO_QUESTION_RE.test(question) && /^(?:yes|no)\.?$/i.test(sentence)) return true;
      return (
        Boolean(sentence) &&
        !NAV_JUNK_RE.test(sentence) &&
        !isFurniture(sentence) &&
        !restatesQuestion(question, sentence) &&
        // Symbol soup ("&&$%xi!!;& &xxi& &%%i") survived the furniture and navigation
        // filters and was offered as an answer. A sentence has letters in it.
        (sentence.match(/[a-z]/gi) || []).length / sentence.length >= 0.6
      );
    });
  if (!sentences.length) return "";
  // "No." on its own is the answer to a yes/no question, and the sentence after it says why. Split
  // apart, the bare "No." was dropped as not substantive and "is research mode a track?" was
  // answered with the sentence about submitting an experiment. They are one answer.
  for (let i = 0; i < sentences.length - 1; i += 1) {
    if (/^(?:yes|no)\.?$/i.test(sentences[i])) {
      sentences[i] = `${sentences[i].replace(/\.$/, "")}. ${sentences[i + 1]}`;
      sentences.splice(i + 1, 1);
      i -= 1;
    }
  }
  const asked = new Set(questionTokens(question));
  // "Give credit where the work appears." overlaps the question and answers nothing. When
  // the passage has a full sentence to offer, prefer one of those; short fragments are a
  // fallback, not a first choice.
  // "Buy gear for your next build." is a tagline: it is short, has no number, and makes no
  // claim about what you can do. A full sentence, a number, or a you-can/you-earn clause is
  // what makes a candidate worth answering with. If none of the passage qualifies, the
  // passage tier has nothing to say and says nothing.
  // A yes/no answer is substantive even when it is short: "No. Your research belongs in the one
  // track of its project." was filtered out for length and the passage answered the question with
  // a nearby sentence about how to submit an experiment instead.
  const yesNoAsk = YES_NO_QUESTION_RE.test(question);
  const substantive = sentences.filter(
    (sentence) => isSubstantive(sentence) || (yesNoAsk && /^(?:yes|no)\b/i.test(sentence)),
  );
  // A passage whose only sentence is short ("Buy gear for your next build.") still answers
  // "what can i spend ore on?". Short sentences are a fallback, not a first choice.
  const pool = substantive.length ? substantive : sentences;
  // A docs heading is often the answer itself ("Research Mode is a modifier, not a fifth
  // track"), and it sits on the same line as the body, so it was glued onto the first
  // sentence instead of being a candidate of its own. Stripping it fixed the glue and took
  // the answer away, so it goes into the pool as a candidate and keeps the same filters.
  const headingText = String(heading || "")
    .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
    .replace(/^#{1,6}\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    headingText &&
    !NAV_JUNK_RE.test(headingText) &&
    !isFurniture(headingText) &&
    !restatesQuestion(question, headingText) &&
    (headingText.match(/[a-z]/gi) || []).length / headingText.length >= 0.6 &&
    !pool.some((sentence) => sentence.toLowerCase() === headingText.toLowerCase())
  )
    pool.push(headingText);
  const distinctive = distinctiveTokens(question);
  // A heading that names the question ("Spend your Ore" for "what can i spend ore on?") makes
  // the sentences under it relevant even when they share none of the question words: the
  // answering line there is a tagline ("Buy gear for your next build."). Without this the
  // distinctive-word guard dropped it and the earning sentence answered a spending question.
  const headingAnswers = headingCoversQuestion(heading, question);
  let best = "";
  let bestScore = -1;
  for (const sentence of pool) {
    const tokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
    const score = tokens.filter((token: string) => asked.has(token)).length;
    // At least one specific word has to be there, or "ore" alone is enough to match
    // "Why are you greedy?".
    if (!headingAnswers && distinctive.length && !tokens.some((token: string) => distinctive.some((word) => tokensOverlap(token, word))))
      continue;
    // "What can i spend ore on?" is not a quantity question, so a sentence carrying a number
    // ("Approved hours times 10 Ore") is answering something else. On a tie, the sentence
    // without a number wins.
    const preferPlain = !QUANTITY_QUESTION_RE.test(question) && best !== "" && /\d/.test(best) && !/\d/.test(sentence);
    // A yes/no question is answered by a sentence that answers it: "No, you spend Ore on gear
    // and Track XP stays in the track you shipped in" beats a sentence that merely repeats the
    // nouns of the question ("Research Mode explains how to submit an experiment"), and the old
    // ranking could not tell them apart because both match the question's words.
    const answersYesNo =
      YES_NO_QUESTION_RE.test(question) &&
      /^(?:yes|no|nope|never|not|it|it's|there|you|you'll|we|we've|they|this|that|loadout|the program)\b/i.test(
        sentence,
      );
    const scored = score + (answersYesNo ? 2 : 0);
    if (scored > bestScore || (scored === bestScore && preferPlain)) {
      bestScore = scored;
      best = sentence;
    }
  }
  return best.length > 320 ? `${best.slice(0, 317).trimEnd()}...` : best;
}

// "What are the four tracks?" wants the rows of a table, not one sentence of it. The
// rows are the lines that end a sentence; a column header does not.
function enumerationRows(text: string) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && /[.!?]$/.test(line) && line.split(" ").length >= 4 && !NAV_JUNK_RE.test(line));
}

// The items of a list sentence ("The four tracks are Tools, Systems, Compute and
// Hardware"), used to tell a complete answer from one that names none of them.
function enumeratedItems(text: string): string[] {
  const sentences = String(text || "").split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    if ((sentence.match(/,/g) || []).length < 2) continue;
    const cut = Math.max(sentence.lastIndexOf(" are "), sentence.lastIndexOf(": "));
    const tail = sentence.slice(cut === -1 ? 0 : cut + 4);
    const items = tail
      .split(/,\s*|\s+and\s+/i)
      .map((item) => item.replace(/[^a-z0-9 ]/gi, " ").trim().split(" ")[0])
      .filter((word) => word && word.length > 2);
    if (items.length >= 3) return items;
  }
  return [];
}

function enumeratingQuestion(question: string) {
  // "how many tracks are there?" is answered by the same sentence that lists them.
  // "what are toolbelts" is a definition question, not a list request: treating every "what are"
  // as an enumeration sent it to the list tier, which could not read a sentence out of the Toolbelt
  // chunk and scored a different page instead. A list question says so: how many, list, name the,
  // which are, or what are the four/three/...
  return /\bwhich are\b|\blist\b|\bname the\b|\bhow many\b|\bwhat are (?:the )?(?:four|three|five|two|six|all|different)\b/i.test(question);
}

// A confident reply that names none of the items the passage lists is a miss, the same
// way a hedge is: the docs answer the question and the reply does not.
function missesEnumeration(answer: string, passages: Array<{ heading?: string | null; text?: string }>) {
  const said = String(answer || "").toLowerCase();
  for (const passage of passages) {
    const items = enumeratedItems(passage.text || "");
    if (items.length < 3) continue;
    const present = items.filter((item) => said.includes(item.toLowerCase())).length;
    if (present < Math.ceil(items.length / 2)) return true;
  }
  return false;
}

// The sentence that lists things: two or more commas, and long enough to be a sentence.
function enumerationSentence(text: string) {
  const body = String(text || "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join(" ")
    .trim();
  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 30 && !/\?\s*$/.test(sentence) && !NAV_JUNK_RE.test(sentence));
  let best = "";
  let bestCommas = 1;
  for (const sentence of sentences) {
    const commas = (sentence.match(/,/g) || []).length;
    if (commas > bestCommas) {
      bestCommas = commas;
      best = sentence;
    }
  }
  if (!best) return "";
  return best.length > 420 ? `${best.slice(0, 417).trimEnd()}...` : best;
}

// The model sometimes answers fully and then appends "I couldn't confirm the docs don't
// spell out the full descriptions ... so I can't answer those parts." That hedge is noise
// on top of a good answer, and it makes the whole reply read as a refusal. Drop the hedge
// sentences, but never leave nothing behind.
// "The current status page (/docs/eligibility) explains where things stand." is not an
// answer: it names a page and asserts nothing. Short, one or two sentences, and nothing
// but a pointer.
function isBarePointer(answer: string) {
  const text = String(answer || "").trim();
  if (!text || text.length > 200) return false;
  // A pointer is a link with a handful of words around it. Anything with a sentence of
  // content is an answer, even if it also names a page.
  if (!/(?:https?:\/\/|\/docs\/)/i.test(text)) return false;
  const words = text
    .replace(/https?:\/\/\S+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return words.length <= 8;
}

// Two more ways a reply can look like an answer and not be one:
// - a question that asks for a number, answered without a number
//   ("The rate doesn't depend on how the team judges the ship" for "how much ore per hour");
// - a one-clause fragment ("Give credit where the work appears.") that never answers.
const QUANTITY_QUESTION_RE = /\bhow (?:much|many|long)\b|\bprice\b|\bcost\b/i;

// Page furniture that a crawler picked up ("Research is a mode PREVIOUSWhat can I build?")
// is not an answer either.
const NAV_JUNK_RE = /\bPREVIOUS\b|\bNEXT\b|On this page|Skip to content|Was this helpful/i;

// "Spend your Ore (url) See the prizes How levels help STEP 06" is a menu, not an answer:
// no sentence in it, and it is short.
function isFurniture(answer: string) {
  const text = String(answer || "").trim();
  if (!text || text.length > 120) return false;
  // A line that carries a link is a pointer, not furniture: it was judged as furniture for not
  // ending in punctuation, and a docs answer was emptied for it.
  if (/(?:https?:\/\/|<https?:)/i.test(text)) return false;
  return !/[.!?]\s*$/.test(text);
}
const QUESTION_SHAPE_RE = /^(?:what|why|how|when|where|who|which|whose|can|could|do|does|did|is|are|was|were|should|will|would|may|might)\b/i;

function missingTheFact(question: string, answer: string) {
  const said = String(answer || "").trim();
  if (!said) return false;
  if (NAV_JUNK_RE.test(said)) return true;
  if (QUANTITY_QUESTION_RE.test(question) && !/\d/.test(said)) return true;
  // "What's the ore to usd rate?" answered "The rate is fixed, so ten approved hours earn
  // 100 Ore" implies a conversion that does not exist. A money question needs the answer
  // to say what Ore is and is not.
  if (/\b(?:usd|dollars?|money|cash|paypal|paid|pay|real currency|exchange rate)\b/i.test(question)) {
    if (!/\b(?:not money|no cash value|cannot be (?:converted|exchanged|cashed)|can'?t be (?:converted|exchanged|cashed)|isn'?t money|no monetary|not redeemable|not (?:real )?currency)\b/i.test(said)) return true;
  }
  // The canonical question has its trailing "?" stripped before it gets here, so question
  // shape has to come from the opening word, not the punctuation.
  if (said.length < 60 && QUESTION_SHAPE_RE.test(String(question || "").trim())) return true;
  return false;
}

const HEDGE_RE = /couldn'?t confirm|can'?t confirm this part|could not confirm|can'?t confirm that|can'?t answer those parts/i;

function withoutHedge(answer: string) {
  const text = String(answer || "");
  if (!HEDGE_RE.test(text)) return text;
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !HEDGE_RE.test(sentence))
    .join(" ")
    .trim();
  return kept.length >= 40 ? kept : text;
}

// A real enumeration: "The four tracks are Tools, Systems, Compute and Hardware". The
// items come after "are" or a colon, there are at least three of them, and each is a
// short noun phrase. That rules out a sentence that merely repeats the noun with a
// couple of commas in it, which is what kept being returned as the answer.
function listedItems(text: string) {
  const sentences = String(text || "")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim());
  for (const sentence of sentences) {
    const cut = Math.max(sentence.lastIndexOf(" are "), sentence.lastIndexOf(": "));
    if (cut === -1) continue;
    const tail = sentence.slice(cut + 4).replace(/\([^)]*\)/g, " ");
    const parts = tail
      .split(/,\s*|\s+and\s+/i)
      .map((part) => part.replace(/[^A-Za-z0-9 -]/g, " ").trim())
      .filter(Boolean);
    if (parts.length >= 3 && parts.every((part) => part.split(/\s+/).length <= 4)) return { sentence, items: parts };
  }
  return null;
}

// An enumeration ("what are the four tracks?") is answered by a list, and the list is
// not always under a heading that names it: the sentence "The four tracks are Tools,
// Systems, Compute and Hardware" sits under "Who it's for" on the docs page. So scan
// every retrieved passage for a list that covers the question, and never fall back to a
// single sentence, which is how "a project has exactly one track" got returned.
function enumerationAnswer(question: string, passages: Array<{ source?: string; text?: string }>): AnswerResult | null {
  const asked = questionTokens(question);
  if (!asked.length) return null;
  let best: { text: string; source: string | null; score: number } | null = null;
  for (const passage of passages) {
    if (wrongCorpus(passage.source || "", question)) continue;
    const rows = enumerationRows(passage.text || "");
    const listed = listedItems(passage.text || "");
    const candidate = listed ? listed.sentence : rows.length >= 3 ? rows.join(" ") : "";
    if (!candidate) {
      // A chunk whose heading is the question's subject but whose list extraction is empty:
      // answer with the heading's own body sentence rather than letting another chunk score.
      // The Toolbelt heading is exactly this case - it has a body sentence and no list.
      // Only a definition question takes this path. A count question ("how many hours does level 20
      // take?") is answered by the list, not by whatever sentence sits under a matching heading:
      // "As many as you like" is a real docs sentence and a wrong answer to it.
      const definition = /^\s*(?:what(?:'s| is| are)|who(?:'s| is| are)|define|explain)\b/i.test(question) && !/\bhow (?:many|much|long|soon)\b/i.test(question);
      const subject = definition ? subjectOf(question) : null;
      const headingText = String(passage.heading || "");
      if (subject && new RegExp(`\\b${escapeRegExp(subject.replace(/s$/, ""))}`, "i").test(headingText)) {
        const body = String(passage.text || "")
          .split("\n")
          .filter((line) => !line.trim().startsWith("#"))
          .join(" ")
          .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
          .replace(/https?:\/\/\S+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const sentence = body.split(/(?<=[.!?])\s+/).map((s: string) => s.trim()).find((s: string) => s.length >= 20 && s.length <= 400 && !/\?\s*$/.test(s));
        if (sentence) return { source: passage.source || null, answer: sentence, direct: true };
      }
      continue;
    }
    // "Who it's for (https://loadout.dino.icu/docs)" is page navigation, and it was served as
    // the answer to "how many tracks are there?" because it looked like a list of items.
    if (/https?:\/\//.test(candidate)) continue;
    // A candidate that mentions none of the question is an answer to something else: "what are
    // toolbelts" was answered with the tracks list because the page mentions toolbelt somewhere.
    const tokens = retrieve.tokenize(candidate.toLowerCase()) as string[];
    const covered = asked.filter((token: string) => tokens.some((t: string) => tokensOverlap(t, token))).length;
    const score = covered / asked.length;
    const countsTheItems = /\bhow many\b/i.test(question) && /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/i.test(candidate);
    if (score < 0.66 && !(countsTheItems && covered >= 1)) continue;
    if (!best || score > best.score) best = { text: candidate, source: passage.source || null, score };
  }
  if (!best) return null;
  const answer = best.text.length > 420 ? `${best.text.slice(0, 417).trimEnd()}...` : best.text;
  return { source: best.source, answer, direct: true };
}

// A sentence taken from a retrieved passage is grounded by that passage, but only if the
// citation travels with it: without the citation the grounding check calls the sentence
// unsupported and the refusal ships instead of the sentence the docs contain. That is how a
// hedge kept winning on questions the docs answer in one line. Attach the evidence the
// answer was drawn from, so the passage tier can answer on its own.
function withPassageCitations<T extends AnswerResult | null>(
  result: T,
  passages: Array<{ id?: string; source?: string; heading?: string; text?: string; programId?: string | null }>,
  prog: ProgramLike | string | null,
): T {
  if (!result) return result;
  const evidence = (passages || [])
    .filter((passage) => passage && passage.id && passage.source)
    .map((passage) => ({ ...passage, programId: passage.programId || idOf(prog) }));
  if (!evidence.length) return result;
  return {
    ...result,
    passageCitations: evidence.map((passage) => passage.id),
    citationEvidence: evidence,
  } as T;
}

// A yes/no question is answered by the docs' own sentence, not by a paraphrase of it: "is
// loadout a real hack club program?" got "Hack Club is a nonprofit community of teenagers",
// which is true and never answers the question, while the docs say "LOADOUT is a proposal for
// a Hack Club program. Acceptance hasn't been confirmed." When the heading names the question
// the sentence is the answer, the same way an enumeration is.
const YES_NO_QUESTION_RE = /^\s*(?:is|are|was|were|does|do|did|can|could|will|would|should|has|have|had|am)\b/i;
function yesNoQuestion(question: string) {
  return YES_NO_QUESTION_RE.test(String(question || ""));
}

// "What can I spend ore on?" is a listing question: the answer is a list of things, and the
// docs put that list in one sentence ("Examples listed include an ESP32 starter kit for 30 Ore,
// a soldering iron kit for 80 Ore"). Two rules follow. It searches the whole retrieved set, the
// way an enumeration does, because the listing passage often ranks below prose that repeats the
// question's nouns. And the sentence it takes has to be a listing: if the retrieved set has no
// listing sentence, the honest answer is that it cannot confirm, not the nearest sentence that
// happens to share a word - that is how the earning rate won on the spending question.
const LISTING_QUESTION_RE = /\bwhat\b[^?.!]{0,20}\b(?:can|could|do|does|should|would)\b[^?.!]{0,10}\b(?:i|we|you)\b[^?.!]{0,20}\b(?:spend|buy|get|earn|win|pick|choose|redeem|use)\b|\bwhat (?:prizes|rewards|items|gear|things)\b|\bwhat(?:'s| is) (?:available|on offer)\b/i;
const LISTING_SENTENCE_RE = /\b(?:include|includes|including|such as|for example|e\.g\.|ranging from)\b/i;
function listingQuestion(question: string) {
  return LISTING_QUESTION_RE.test(String(question || ""));
}
function looksLikeAListing(sentence: string) {
  const text = String(sentence || "");
  if (LISTING_SENTENCE_RE.test(text)) return true;
  const commas = (text.match(/,/g) || []).length;
  return commas >= 2 && /\d/.test(text);
}

function directPassageAnswer(question: string, passages: Array<{ source?: string; heading?: string | null; text?: string }>): AnswerResult | null {
  // Disabled: the answer model answers from the retrieved passages now, and a hardcoded producer
  // here answered or refused in its place. Kept as the reference for the tests that pinned its behaviour.
  return null;
  const enumerating = enumeratingQuestion(question);
  // An enumeration is a list somewhere in the retrieved set, not necessarily in the top
  // three: the row that names the items can rank below prose that repeats the noun.
  // A yes/no question needs the whole retrieved set, not the top three: the page that answers
  // it often ranks below prose that merely repeats its nouns ("is research mode a track?" -
  // the FAQ entry is a separate chunk from the research page), and the answer was unreachable.
  const listing = listingQuestion(question);
  const scope = enumerating || listing || yesNoQuestion(question) ? passages : passages.slice(0, 3);
  // The first passage whose heading fits is not the best one: "Ore to spend" and "Spend
  // your Ore" both fit "what can i spend ore on?", and the first answers a different
  // question. Score every candidate and take the best.
  const asked = new Set(questionTokens(question));
  let best: { source: string | null; answer: string; score: number } | null = null;
  for (const passage of scope) {
    if (wrongCorpus(passage.source || "", question)) continue;
    if (!headingCoversQuestion(passage.heading || "", question)) continue;
    if (enumerating) {
      const rows = enumerationRows(passage.text || "");
      if (rows.length >= 3) {
        const answer = rows.join(" ").replace(/\s+/g, " ").trim();
        return { source: passage.source || null, answer: answer.length > 420 ? `${answer.slice(0, 417).trimEnd()}...` : answer, direct: true };
      }
      // Prose instead of a table. The enumerating sentence is the one with the list in
      // it, not the one that merely repeats the word "track".
      const listed = enumerationSentence(passage.text || "");
      if (listed) return { source: passage.source || null, answer: listed, direct: true };
    }
    const sentence = bestSentenceFor(withoutHeading(passage.text, passage.heading), question, passage.heading);
    if (!sentence) continue;
    // The heading can cover the question while the sentence under it answers something else: the
    // toolbelt section's sentence is about choosing a track. A sentence that mentions none of the
    // question is not the answer.
    // A listing question only takes a listing sentence. Without this, the nearest sentence that
    // shares a word answers it, which is exactly how the earning rate answered the spending one.
    if (listing && !looksLikeAListing(sentence)) continue;
    const tokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
    let score = tokens.filter((token: string) => asked.has(token)).length;
    if (!QUANTITY_QUESTION_RE.test(question) && /\d/.test(sentence)) score -= 1;
    if (!best || score > best.score) best = { source: passage.source || null, answer: sentence, score };
  }
  if (best) return { source: best.source, answer: best.answer, direct: true };
  return null;
}

// Two tokens are the same word for matching purposes when one is a prefix of the
// other and both are long enough to mean something ("fakes"/"fake", "approved"/"approve").
function tokensOverlap(a: string, b: string) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return a.startsWith(b) || b.startsWith(a);
}

// The heading tier only fires when a heading is about the question. Plenty of answers
// sit under a heading that names the page ("What an hour is worth") rather than the
// question ("how much ore do i get per approved hour"), and those came back hedged.
// Second tier: the sentence across the top passages that covers the question best, with
// a hard floor on coverage, and a number in the sentence when the question asks for a
// quantity. Verbatim from the corpus, and it still goes through the grounding boundary.
// Used only when a refusal would otherwise ship. bodyMatchAnswer needs half the question's
// words in the sentence, and the sentence that answers "what happens if my project gets
// rejected?" shares none of them ("if we return a submission for fixes..."). Score against
// the query we searched with, which carries the docs' own words, and require a full sentence
// with real overlap so an unrelated line from the right page cannot win.
// The sentence that answers the question, taken verbatim from a passage and presented as an
// answer. Used when the model's own sentence fails the passage tier: a refusal is honest but a
// fragment is not, so the sentence has to carry the answer's predicate, not just its subject.
// "are the levels permanent?" must find "Your levels never reset", not the heading "Your field
// levels" nor the sentence about the permanent discount.

// Contract for the sentence this extractor will offer as an answer. Every rule below exists
// because a real case shipped debris without it, so changing one needs a case that proves the
// old rule was wrong:
//   1. Strip headings, URLs and breadcrumbs first. The passage heading is glued to the first
//      sentence when the page has no punctuation between them, and the answer read
//      "Levels and rewards Your levels never reset".
//   2. The sentence must share a content word with the question. "how many ore for referring a
//      friend?" was answered with "It helps us see how many people want to build through
//      LOADOUT", which shares "how many" and nothing else.
//   3. A quantity question needs a quantity in the sentence. The same case: a sentence with no
//      number cannot answer "how many".
//   4. A yes/no question needs a verdict word (never, always, not, stay, remain, reset, yes,
//      no), and the question's own adjective does not count: "are the levels permanent?" was
//      answered with "Your permanent discount on related gear grows with your track level",
//      which only echoes the word permanent back.
const ANSWER_POLARITY_RE =
  /\b(?:yes|no|never|always|not|n't|stay|stays|remain|remains|reset|resets|carry over|carries over|continue|continues|forever|keeps?|lasts?)\b/i;

function answerSentenceFor(
  question: string,
  passages: Array<{ source?: string; heading?: string | null; text?: string }>,
): AnswerResult | null {
  // Disabled: the answer model answers from the retrieved passages now, and a hardcoded producer
  // here answered in its place. Kept as the reference for the tests that pinned its behaviour.
  return null;
  const subject = subjectOf(question);
  const yesNo = yesNoQuestion(question);
  let best: { source: string | null; answer: string; score: number } | null = null;
  for (const passage of passages) {
    if (wrongCorpus(passage.source || "", question)) continue;
    const body = String(passage.text || "")
      .split("\n")
      .map((line) =>
        line
          .replace(/^#{1,6}\s*/, "")
          .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
          .replace(/<https?:\/\/[^>]*>/g, " ")
          .replace(/https?:\/\/\S+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .join(" ")
      .trim();
    for (const raw of body.split(/(?<=[.!?])\s+/)) {
      const rawSentence = raw.replace(/\s+/g, " ").trim();
      // The passage heading is glued to the first sentence when the page has no punctuation
      // between them, and a heading is not part of an answer: "Levels and rewards Your levels
      // never reset" is debris, not a sentence.
      const head = String(passage.heading || "").trim();
      const sentence =
        head && rawSentence.toLowerCase().startsWith(head.toLowerCase())
          ? rawSentence.slice(head.length).trim()
          : rawSentence;
      if (sentence.split(/\s+/).length < 6) continue;
      if (sentence.length > 320) continue;
      if (/https?:|\|/.test(sentence)) continue;
      if (NAV_JUNK_RE.test(sentence) || isFurniture(sentence) || restatesQuestion(question, sentence)) continue;
      if (/\?$/.test(sentence)) continue;
      if (subject && !new RegExp(`\\b${escapeRegExp(subject)}`, "i").test(sentence)) continue;
      // The sentence has to be about what was asked. Without this the passage's nearest
      // sentence answered "how many ore for referring a friend?" with "It helps us see how many
      // people want to build through LOADOUT": it shares "how many" and nothing else.
      const content = questionTokens(question).filter((token: string) => !QUESTION_STOPWORDS.has(token));
      const sentenceTokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
      const shared = content.some((token: string) => sentenceTokens.some((t: string) => tokensOverlap(t, token)));
      if (content.length && !shared) continue;
      // A quantity question needs a quantity in the answer.
      if (QUANTITY_QUESTION_RE.test(question) && !/\d/.test(sentence) && !/(?:one|two|three|four|five|ten|hundred|thousand)/i.test(sentence)) continue;
      // A yes/no question is only answered by a sentence that carries the verdict. Without this
      // the passage's nearest sentence answers a different question about the same subject.
      if (yesNo && !ANSWER_POLARITY_RE.test(sentence)) continue;
      const asked = new Set(questionTokens(question));
      const tokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
      const score = tokens.filter((token: string) => asked.has(token)).length;
      if (!best || score > best.score || (score === best.score && sentence.length < best.answer.length)) {
        best = { source: passage.source || null, answer: sentence, score };
      }
    }
  }
  if (!best) return null;
  const answer = /^[a-z]/.test(best.answer) ? best.answer.charAt(0).toUpperCase() + best.answer.slice(1) : best.answer;
  return { source: best.source, answer, direct: true };
}

function bestRefusalSentence(question: string, passages: Array<{ source?: string; heading?: string | null; text?: string }>): AnswerResult | null {
  // Disabled: the answer model answers from the retrieved passages now, and a hardcoded producer
  // here answered or refused in its place. Kept as the reference for the tests that pinned its behaviour.
  return null;
  const asked = new Set(retrieve.tokenize(retrievalQuery(question, "")));
  if (!asked.size) return null;
  const subject = subjectOf(question);
  let best: { sentence: string; source: string | null; covered: number } | null = null;
  for (const passage of passages) {
    const body = String(passage.text || "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join(" ")
      .trim();
    for (const raw of body.split(/(?<=[.!?])\s+/)) {
      const sentence = raw.trim();
      if (sentence.split(/\s+/).length < 8 || !/[.!?]$/.test(sentence)) continue;
      if (sentence.length > 400 || NAV_JUNK_RE.test(sentence) || isFurniture(sentence)) continue;
      if (!isSubstantive(sentence) || /\?\s*$/.test(sentence)) continue;
      const tokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
      let covered = 0;
      asked.forEach((word: unknown) => {
        if (tokens.some((token: string) => tokensOverlap(token, String(word)))) covered += 1;
      });
      if (covered < 2) continue;
      if (subject && !tokens.some((token: string) => tokensOverlap(token, subject))) continue;
      if (!best || covered > best.covered || (covered === best.covered && sentence.length > best.sentence.length)) {
        best = { sentence, source: passage.source || null, covered };
      }
    }
  }
  return best ? { source: best.source, answer: best.sentence, direct: true } : null;
}

// The subject of a question is its first content word that is not program vocabulary and not a
// filler. A sentence that never mentions it is answering something else: "did goose join work?"
// shipped a sentence about error handling because both mention commands.
// An answer that is only a heading, a breadcrumb or a link list is not an answer: "what do you
// think about goose" was answered with "From your first build session.", a fragment of a heading.
const DEBRIS_ANSWER_RE = /\bPREVIOUS\b[\s\S]*\bNEXT\b|^\s*(?:PREVIOUS|NEXT)\b|\b(?:read more|learn more|see also|back to top)\b/i;
const ANSWER_VERB_RE =
  /\b(?:is|are|was|were|be|can|could|will|would|does|do|did|has|have|had|get|gets|got|take|takes|give|gives|earn|earns|mean|means|count|counts|need|needs|must|should|keep|keeps|stay|stays|reset|resets|use|uses|build|builds|ship|ships|submit|submits|join|joins|start|starts|open|opens|work|works|require|requires|cover|covers|include|includes|allow|allows|award|awards|track|tracks)\b/i;

function debrisAnswer(text: string, question = "") {
  const body = String(text || "").replace(/\s+/g, " ").trim();
  if (!body) return true;
  // "what do you think about goose" was answered with "From your first build session.": a real
  // sentence shape, no verb, and nothing in common with the question. A short answer sharing no
  // content word with the question is a fragment of a page, not an answer to it.
  if (question) {
    const asked = questionTokens(question).filter((t: string) => !SUBJECT_FILLER.has(t));
    const bodyTokens = retrieve.tokenize(body.toLowerCase()) as string[];
    const shared = asked.some((token: string) => bodyTokens.some((t: string) => tokensOverlap(t, token)));
    // Only a fragment is dropped this way. A real sentence with a verb that happens not to repeat
    // the question's words is still an answer ("like whole project?" was dropped for sharing none).
    if (asked.length && !shared && body.split(" ").length < 8 && !ANSWER_VERB_RE.test(body)) return true;
  }
  if (DEBRIS_ANSWER_RE.test(body)) return true;
  if (/\((?:https?:\/\/|\/)[^)]*\)/.test(body)) return true;
  const words = body.split(" ").filter(Boolean);
  if (words.length < 5) return true;
  if (!ANSWER_VERB_RE.test(body) && !/[.!?]/.test(body)) return true;
  return false;
}

// The FAQ's own question headings are the best index for "Which rules can I rely on?" and "What
// if I get stuck?": the docs wrote an answer for exactly that question, and matching the asker's
// words against the answer prose misses it. This matches the question to the entry's question.
function faqHeadingAnswer(question: string, programId: string | null): AnswerResult | null {
  // Disabled: the answer model answers from the retrieved passages now, and a hardcoded producer
  // here answered or refused in its place. Kept as the reference for the tests that pinned its behaviour.
  return null;
  let chunks: any[] = [];
  try {
    chunks = require("./knowledge").faqHeadingChunks(programId) || [];
  } catch {
    return null;
  }
  const asked = questionTokens(question).filter((t: string) => !SUBJECT_FILLER.has(t));
  if (!asked.length) return null;
  const clean = (value: string) =>
    String(value || "")
      .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  let best: { source: string | null; answer: string; score: number } | null = null;
  for (const chunk of chunks) {
    const heading = clean(chunk.heading).replace(/\?+$/, "").trim();
    if (!heading) continue;
    const headingTokens = retrieve.tokenize(heading.toLowerCase()) as string[];
    if (!headingTokens.length) continue;
    const shared = asked.filter((token: string) => headingTokens.some((t: string) => tokensOverlap(t, token)));
    const ratio = shared.length / asked.length;
    // Every content word the asker used has to appear in the entry's question; a partial match
    // is how a rules table answered a question about other YSWS.
    if (ratio < 1 || shared.length < 2) continue;
    const body = String(chunk.text || "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .map((line) => clean(line))
      .filter(Boolean)
      .join(" ")
      .trim();
    const withoutHeading = body.toLowerCase().startsWith(heading.toLowerCase()) ? body.slice(heading.length).trim() : body;
    const sentence = withoutHeading.split(/(?<=[.!?])\s+/).map((s: string) => s.trim()).find((s: string) => s.length > 25);
    if (!sentence || debrisAnswer(sentence)) continue;
    const score = headingTokens.length - shared.length;
    if (!best || score < best.score) best = { source: chunk.source || null, answer: sentence, score };
  }
  if (!best) return null;
  return { source: best.source, answer: best.answer, direct: true };
}

const QUESTION_WORD_SET = new Set([
  "what", "when", "where", "who", "whom", "whose", "why", "how", "many", "much", "long", "soon",
  "is", "are", "was", "were", "be", "been", "being", "do", "does", "did", "can", "could", "will",
  "would", "should", "shall", "may", "might", "must", "the", "a", "an", "and", "or", "but", "for",
  "of", "to", "in", "on", "at", "by", "with", "from", "about", "into", "over", "after", "before",
  "i", "you", "we", "they", "he", "she", "it", "my", "your", "our", "their", "its", "me", "us",
  "them", "this", "that", "these", "those", "there", "here", "if", "then", "than", "so", "not",
  "no", "yes", "get", "got", "have", "has", "had", "make", "made", "any", "some", "all", "also",
  "like", "just", "lwk", "lowk", "yo", "shud", "still", "even", "one",
  // "Wdym from loadout?" is a question about the program itself, and its answer is the
  // definition: the ask-check must not treat "wdym" as the subject it has to find.
  "wdym", "wym", "mean", "means", "meaning", "exactly",
]);

const SUBJECT_FILLER = new Set([
  "deal", "story", "status", "point", "thing", "stuff", "difference", "happens", "happen",
  "mean", "means", "going", "gonna", "yall", "gng", "lowk", "lwk", "btw", "also", "like", "about",
  // "what are some other ysws" took "other" as the subject and answered with "Some rules are
  // settled, while others still need a decision": the question's subject was the word other.
  "other", "others", "another", "else", "some", "any", "more", "such",
]);
function subjectOf(question: string): string | null {
  const asked = questionTokens(question);
  return asked.find((token: string) => !SUBJECT_FILLER.has(token) && !PROGRAM_WORDS.test(token)) || null;
}

// The two participation questions the docs answer by defining something rather than by naming it:
// "can i do ads asw" is answered by "What counts as a project? Something technical you built
// yourself...", and "whats a good first project" by "What can I build?". The docs' own sentence is
// the whole reply: it is what the docs say, and the asker decides from it.
function participationAnswer(
  question: string,
  passages: Array<{ source?: string; heading?: string | null; text?: string }>,
  programId: string | null = null,
): AnswerResult | null {
  const asksWhetherItCounts =
    !/\bwhat counts\b/i.test(question) &&
    (/\bcounts? as a project\b|\bas a project\b|\bbe a project\b/i.test(question) ||
      /\bcan i (?:do|use|build|make|submit|count)\b[^?]{0,40}\b(?:asw|as (?:a )?(?:project|ship))\b/i.test(question));
  const asksFirstProject =
    !/\bwhat can i build\b/i.test(question) &&
    (/\b(?:first|good|starter|beginner|easy)\b[^?]{0,25}\bproject\b/i.test(question) ||
      /\bwhat should i build\b/i.test(question));
  const phrase = asksWhetherItCounts ? /\bwhat counts as a project\?/i : asksFirstProject ? /\bwhat can i build\?/i : null;
  if (!phrase) return null;
  // Retrieval is written by a model and does not always bring the passage that answers this ask, so
  // the ask went unanswered on the runs where it did not. Fetch the passage itself when it is missing.
  let candidates = passages;
  if (!candidates.some((passage) => phrase.test(String(passage.text || "")))) {
    try {
      // Neither retrieval nor the chunk index carries the homepage FAQ line, so read the sentence
      // out of the corpus text itself: that is the text the answer model is given.
      const corpusText = String(require("./knowledge").getCorpus(programId) || "");
      const at = corpusText.search(phrase);
      if (at >= 0) {
        const after = corpusText
          .slice(at)
          .replace(phrase, " ")
          .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const sentence = (after.match(/^[^.?!]{12,320}[.?!]/) || [])[0];
        if (sentence) {
          log.info("answer", `participation_sentence_from_corpus question="${question}"`);
          return { source: "Loadout site", answer: sentence.trim(), direct: true };
        }
      }
    } catch (error: unknown) {
      log.debug("answer", `participation fetch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const passage of candidates) {
    const text = String(passage.text || "").replace(/\s+/g, " ");
    const at = text.search(phrase);
    if (at < 0) continue;
    const after = text
      .slice(at)
      .replace(phrase, " ")
      .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const sentence = (after.match(/^[^.?!]{12,320}[.?!]/) || [])[0];
    if (!sentence) continue;
    return { source: passage.source || null, answer: sentence.trim(), direct: true };
  }
  return null;
}

function bodyMatchAnswer(question: string, passages: Array<{ source?: string; heading?: string | null; text?: string }>): AnswerResult | null {
  // Disabled: the answer model answers from the retrieved passages now, and a hardcoded producer
  // here answered or refused in its place. Kept as the reference for the tests that pinned its behaviour.
  return null;
  const asked = questionTokens(question);
  if (asked.length < 2) return null;
  const subject = subjectOf(question);
  const wantsNumber = /\bhow (much|many)\b|\bprice\b|\bcost\b|\bhow long\b/i.test(question);
  let best: { sentence: string; source: string | null; coverage: number } | null = null;
  for (const passage of passages.slice(0, 4)) {
    const body = String(passage.text || "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join(" ")
      // A docs heading is followed by its own anchor URL, and that slug repeats the question
      // word for word (".../faq#how-many-projects-can-i-ship"), so it scored as a perfect match
      // and shipped as the answer. A URL is never an answer: strip links before the split.
      .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    for (const raw of body.split(/(?<=[.!?])\s+/)) {
      const sentence = raw.trim();
      if (sentence.length < 20 || sentence.length > 400) continue;
      if (!/[a-z]{3,}/i.test(sentence)) continue;
      if (!isSubstantive(sentence)) continue;
      // A chunk on a Q/A page starts with the page's own question. That is not an
      // answer, and answering with it is worse than the hedge it replaced.
      if (/\?\s*$/.test(sentence) || /^Q:/.test(sentence)) continue;
      const tokens = retrieve.tokenize(sentence.toLowerCase()) as string[];
      const covered = asked.filter((token: string) => tokens.some((t: string) => tokensOverlap(t, token))).length;
      const coverage = covered / asked.length;
      if (coverage < 0.5) continue;
      // A two-word fragment sharing one word is not coverage: "what can i say gng" reached the
      // ship passage on the word "say". A short question needs every one of its words.
      if (asked.length <= 2 && covered < asked.length) continue;
      if (subject && !tokens.some((token: string) => tokensOverlap(token, subject))) continue;
      if (wantsNumber && !/\d/.test(sentence)) continue;
      if (!best || coverage > best.coverage) best = { sentence, source: passage.source || null, coverage };
    }
  }
  if (!best) {
    // Nothing covers the question lexically. If the top passage opens with its own
    // question and answers it on the next line, that answer is the page's answer to
    // this question: retrieval already decided the passage is about it.
    const top = String(passages[0]?.text || "")
      .replace(/\((?:https?:\/\/|\/)[^)]*\)/g, " ")
      .replace(/https?:\/\/\S+/g, " ");
    const sentences = top
      .split(/(?<=[.!?])\s+/)
      .map((s: string) => s.trim())
      .filter(Boolean);
    const asked = sentences.findIndex((s: string) => /\?\s*$/.test(s));
    const next = asked === -1 ? "" : sentences[asked + 1] || "";
    if (next.length >= 20) best = { sentence: next, source: passages[0].source || null, coverage: 0.5 };
  }
  if (!best) return null;
  return { source: best.source, answer: best.sentence, direct: true };
}

// Does the message name anything the program owns? Used where a silent outcome is on the
// table: a message naming nothing of the program is not a program question, so a refusal on it
// is the bot answering a question nobody asked.
// Does the answer mention anything the question asked about? Used at the call site so every
// answer path is covered, including the ones that do not run through this module's tail.
function answerAboutQuestion(question: string, answer: string): boolean {
  const asked = questionTokens(question);
  if (!asked.length) return true;
  const said = new Set(retrieve.tokenize(String(answer || "").toLowerCase()) as string[]);
  return asked.some((token: string) => [...said].some((word) => tokensOverlap(word, token)));
}
// A question about other programs is not this program's question. "what are some other ysws",
// "what else is there", "another program" all mean the asker wants something outside this
// program, and this bot has nothing to say about it.
function asksAboutOtherPrograms(text: string) {
  const t = String(text || "");
  if (/\b(?:other|another|else)\b/i.test(t) && /\b(?:ysws|yswses|programs?|events?|hackathons?|channels?)\b/i.test(t)) return true;
  return /\bwhat else (?:is|are) (?:there|out there)\b/i.test(t);
}

function namesProgram(text: string) {
  const t = String(text || "");
  if (PROGRAM_WORDS.test(t)) return true;
  // "what are some other ysws", "what else is there", "another program" - the asker wants
  // something outside this program, and this bot has nothing to say about it. Same family as
  // naming a sibling program, without naming one.
  return asksAboutOtherPrograms(t);
}

// A message carrying several questions was answered only for whichever one the canonical-FAQ
// matcher happened to catch: "what is loadout what is special about it explain tracks and
// toolbelts" got the tracks line and nothing else. Split the asks, answer each in order, and
// post them together.
// A question word opens a new ask anywhere; an auxiliary verb only opens one after a conjunction or
// the end of a sentence. Without that split, "we can work till we are 19 or 18?" became two asks -
// "we can work till we" and "are 19 or 18" - and the real question was never answered.
const ASK_WORD_RE = /^(?:what|whats|who|whos|when|whens|where|wheres|why|whys|how|hows|which|explain|tell|list|show|give)$/i;
const ASK_AUX_RE = /^(?:can|could|do|does|did|is|are|was|were|will|would|should|any)$/i;
const ASK_CONNECTOR = new Set(["and", "also", "so", "then", "plus", "or", "but", "&"]);
const FILLER_PART_RE = /^(?:and|so|also|but|ok|okay|tell me|tell us|please|thanks)$/i;
function splitAsks(text: string): string[] {
  const raw = String(text || "").trim();
  if (!raw || raw.length > 400 || /https?:\/\//i.test(raw)) return [raw];
  const words = raw.split(/\s+/);
  const parts: string[] = [];
  let current: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const bare = word.replace(/[?!.,;:]+$/g, "");
    const previousWord = i > 0 ? words[i - 1] : "";
    const previous = previousWord.replace(/[?!.,;:]+$/g, "").toLowerCase();
    const opensAsk =
      ASK_WORD_RE.test(bare) || (ASK_AUX_RE.test(bare) && (ASK_CONNECTOR.has(previous) || /[?!]$/.test(previousWord)));
    if (opensAsk && current.length >= 3) {
      parts.push(current.join(" "));
      current = [];
    }
    current.push(word);
  }
  if (current.length) parts.push(current.join(" "));
  const kept = parts
    .map((part) => part.replace(/[?!.,;:]+$/g, "").trim())
    .filter((part) => part.split(/\s+/).length >= 2 && !FILLER_PART_RE.test(part));
  const asks = kept.length >= 2 ? kept.slice(0, 4) : [raw];
  if (asks.length < 2) return [raw];
  // Splitting only fires when the whole message asks, and every part asks on its own. A banter
  // sentence that happened to contain an ask word used to be cut into fragments and each fragment
  // was answered as its own question ("ahh so there are organizers for each ysws ..." became three
  // parts, one of which was cached and answered as if someone had asked it).
  const askShaped = (value: string) => /\?/.test(value) || ASK_WORD_RE.test(value.split(/\s+/).slice(0, 3).join(" "));
  if (!askShaped(raw) || !asks.every(askShaped)) return [raw];
  return asks;
}
let splittingAsks = false;
async function answerOrChat(
  question: string,
  contextPrompt = "",
  {
    onText = null,
    inHelpChannel = false,
    program: prog = null,
    channel = null,
    allowWebSearch = false,
    isPing = false,
    skipCache = false,
    previousQuestion = null,
    answerMode = "program",
  }: AnswerOptions = {},
) {
  if (!splittingAsks) {
    const asks = splitAsks(question);
    if (asks.length > 1) {
      log.info("answer", `multi_question_split parts=${asks.length} question="${String(question).slice(0, 140)}"`);
      splittingAsks = true;
      const answered: AnswerResult[] = [];
      try {
        for (const ask of asks) {
          const part = await answerOrChat(ask, contextPrompt, {
            inHelpChannel,
            program: prog,
            channel,
            allowWebSearch,
            isPing,
            skipCache: true,
            previousQuestion,
            answerMode,
          });
          const text = String((part && part.answer) || "").trim();
          if (!part || !text || (part as { silent?: boolean }).silent) continue;
          if (HEDGE_RE.test(text)) continue;
          // A part the bot cannot answer gets the help-channel line, which belongs in a reply of
          // its own and reads as a dodge in the middle of answers to the parts it did have.
          if (/^I don't have that one\b/i.test(text)) continue;
          const flat = (value: string) =>
            String(value)
              .toLowerCase()
              .replace(/\[e\d+\]/g, "")
              .replace(/[^a-z0-9 ]+/g, " ")
              .replace(/\s+/g, " ")
              .trim();
          if (answered.some((seen) => flat(String(seen.answer || "")) === flat(text))) {
            log.info("answer", `multi_question_part_deduped part="${String(ask).slice(0, 90)}"`);
            continue;
          }
          answered.push(part as AnswerResult);
        }
      } finally {
        splittingAsks = false;
      }
      if (answered.length === 1) return answered[0];
      if (answered.length > 1) {
        log.info("answer", `multi_question_answered parts=${answered.length}`);
        return {
          source: answered[0].source,
          answer: (() => {
            const seenSentences = new Set<string>();
            const keptSentences: string[] = [];
            for (const part of answered) {
              for (const sentence of String(part.answer).split(/(?<=[.!?])\s+/)) {
                const clean = sentence.trim();
                if (!clean) continue;
                const flat = clean.toLowerCase().replace(/\[e\d+\]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
                if (seenSentences.has(flat)) continue;
                seenSentences.add(flat);
                keptSentences.push(clean);
              }
            }
            return keptSentences.join(" ");
          })(),
          direct: true,
          passageCitations: answered.flatMap((part: AnswerResult) => part.passageCitations || []),
          citationEvidence: answered.flatMap((part: AnswerResult) => part.citationEvidence || []),
        } as AnswerResult;
      }
    }
  }
  question = canonicalFaqQuestion(question, prog);
  const programId = idOf(prog);
  // An enumeration is answered from the passage tier every time, so it is never served
  // from the cache: a stale row written before that path existed would shadow it.
  const hit =
    previousQuestion || enumeratingQuestion(question)
      ? null
      : cacheHit(question, contextPrompt, cacheScope(prog), skipCache);
  if (hit) return hit;

  const staged = await runCodeStages(question);
  if (staged) return staged;

  // The curated answers for the questions this program is actually asked. They need no retrieval
  // and no model: the doc line is quoted in the entry and posted verbatim.
  const canonical = require("./canonical").canonicalAnswer(question);
  if (canonical) {
    log.info("answer", `canonical_answer question="${question}"`);
    const answered = { source: canonical.source, answer: canonical.answer, direct: true };
    if (!contextPrompt) cache.put(question, answered, cacheScope(prog));
    return answered;
  }

  const query = previousQuestion
    ? retrievalQuery(question, `User: ${previousQuestion}`, prog)
    : retrievalQuery(question, contextPrompt, prog);
  let { passages } = await evidenceForQuestion(query, question, programId, prog, channel, answerMode !== "general");
  // "What happens if my project gets rejected?" retrieved the "What happens to someone who
  // cheats?" passage, because "what happens" matched its heading, and the bot answered a
  // worried person with "fraud means a permanent ban". A fraud passage is only an answer to
  // a question about fraud, and the question's own noun has to appear in what we retrieved.
  const asksAboutFraud = /\b(?:fraud|cheat\w*|fak(?:e|ed|ing)\w*|banned?|ban)\b/i.test(question);
  let droppedFraud = false;
  if (!asksAboutFraud) {
    const kept = passages.filter((passage) => !/fraud means|permanent ban from this event/i.test(String(passage.text || "")));
    if (kept.length !== passages.length) {
      passages = kept;
      droppedFraud = true;
    }
  }
  // Only when a fraud passage had to go: ask again with the question's own noun, so the
  // answer comes from the passage that is actually about it.
  if (droppedFraud) {
    const GENERIC_QUESTION_WORDS = new Set(["happens", "project", "about", "thing", "things", "stuff", "please", "works", "doing", "going", "there", "which"]);
    const specific = questionTokens(question).filter((token: string) => token.length >= 5 && !GENERIC_QUESTION_WORDS.has(token));
    if (specific.length) {
      try {
        const extra = knowledge.getEvidenceContext(specific.join(" "), programId, { semanticFallback: true, matchQuestion: question });
        const more = (extra && extra.passages) || [];
        if (more.length) passages.push(...more);
      } catch {
        log.debug("answer", "specific-noun retrieval failed");
      }
    }
  }

  // A list question needs the passage that lists, and it does not always rank: the
  // sentence "The four tracks are Tools, Systems, Compute and Hardware" sits under a
  // heading about something else, so a run whose retrieval missed it hedged instead.
  // Ask again with the bare nouns and keep both sets.
  if (enumeratingQuestion(question) && !enumerationAnswer(question, passages)) {
    const nouns = questionTokens(question).join(" ");
    if (nouns) {
      try {
        const more = knowledge.getEvidenceContext(nouns, programId, { semanticFallback: true, matchQuestion: question });
        const extra = (more && more.passages) || [];
        if (extra.length) passages.push(...extra);
      } catch {
        log.debug("answer", "enumeration second retrieval failed");
      }
    }
  }
  // A short question can miss its own docs page: retrieval is model-written, and the Toolbelt
  // chunk never came back for "what are toolbelts" even though the site has a Toolbelt heading.
  // Look the subject up in the corpus index and add the chunks that contain it, so the tiers and
  // the model see the page the question is about.
  {
    const subject = subjectOf(question);
    if (subject) {
      const pattern = new RegExp(`\\b${escapeRegExp(subject.replace(/s$/, ""))}`, "i");
      const have = passages.some((p: any) => pattern.test(`${p.heading || ""} ${p.text || ""}`));
      if (!have) {
        try {
          const idx = require("./knowledge").getIndex(programId);
          const extra = (idx.docs || [])
            .map((doc: any) => doc.chunk)
            .filter((chunk: any) => chunk && pattern.test(`${chunk.heading || ""} ${chunk.text || ""}`))
            .slice(0, 3);
          if (extra.length) {
            passages.push(...extra);
            log.info("answer", `subject lookup added ${extra.length} chunks for ${subject} question="${question}"`);
          }
        } catch (error: unknown) {
          log.debug("answer", `subject lookup failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  const corpus = evidencePrompt(passages);
  // The FAQ heading shortcut is gone: the question goes to the model with the passages and the
  // model says what the docs say. Hardcoded matching answered some phrasings and refused others
  // from the same corpus ("what is this ysws" vs "what is a ysws").
  // No hardcoded producer answers before the model. A question the decision model called ours
  // goes to the answer model with the passages, and the answer model produces the answer.
  // "can i do ads asw" asks whether a thing counts as a project, and the docs answer that by
  // defining a project. The definition is the answer and the asker judges from it; nothing about
  // the thing asked is added. Read out of the corpus at runtime, so a docs edit carries through.
  let result: any = participationAnswer(question, passages, programId);
  if (result) {
    result = applyGroundingBoundary(withPassageCitations(result, passages, prog), prog, question, corpus);
    // Marked as the docs' own definition: it does not name the thing that was asked about (nothing
    // in the docs does), so the ask checks below would throw it away as a non-sequitur.
    if (result) result.verbatim = true;
    log.info("answer", `participation_definition source=${(result && result.source) || "NONE"} question="${question}"`);
  }
  if (!result) {
    result =
      onText && passages.length === 0
        ? await answer.getAnswerOrChatStream(question, corpus, contextPrompt, {
            onText,
            inHelpChannel,
            program: prog,
            channel,
            isPing,
            answerMode,
          })
        : await answer.getAnswerOrChat(question, corpus, contextPrompt, inHelpChannel, prog, channel, {
            isPing,
            answerMode,
          });
  }

  // The first answer, kept before the citation gate can throw it away. The gate returns null when a
  // sentence does not verify, and that null is what made the retry below regenerate the whole
  // answer: the voiced first call was dropped by our own check, not by the model.
  const firstAnswer = result;

  if (!result?.source && !result?.unclear && result?.answer?.trim().toUpperCase() !== answer.UNCLEAR_MARKER) {
    const direct = dateFallback(question, contextPrompt, prog);
    if (direct) return await citeTimelineFallback(direct, passages, prog, question);

    result =
      (await webFallback({
        question,
        contextPrompt,
        corpus,
        passages,
        prog,
        channel,
        isPing,
        inHelpChannel,
        allowWebSearch,
      })) || result;
  }

  if (!result?.direct) result = await applyPassageCitations(result, passages, prog, question, previousQuestion);
  result = applyGroundingBoundary(result, prog, question, corpus);
  if (!result && answerMode === "general" && isAuthoritativeOnlyTopic(question, null)) {
    result = { source: null, answer: "", unclear: true };
  }

  // The common failure here is a hedged reply: the model names the right page and
  // then refuses the fact ("I couldn't confirm this part"). That is a miss, not an
  // answer. When a retrieved passage's heading is about the question, answer with
  // the passage's own sentence instead, through the same grounding check.
  if (result?.answer) {
    const stripped = withoutHedge(result.answer);
    if (stripped !== result.answer) result = { ...result, answer: stripped };
  }
  const hedged = Boolean(result?.answer && HEDGE_RE.test(result.answer));
  // An empty reply must not ship either: if the answer is missing or blank and this was
  // not a deliberate silence, the passage tier gets its chance.
  const emptyReply = !result || (!result.silent && !String(result.answer || "").trim());
  // The answer model comes back UNCLEAR on a question the passages do answer about half the
  // time. Ask it again with the same evidence, pointed at the question: the retry names the
  // passages as the answer to this exact question instead of asking it to judge coverage.
  // The retry is not a second opinion. If the first call already grounded an answer, that is the one
  // that ships: the retry is for the case the first one came back empty or hedged, and letting it win
  // is what replaced a voiced answer with a flatter one.
  // The model ends a good answer with a trailing "UNRESOLVED: NONE" line, and HEDGE_RE matches the
  // word "unresolved", so the first call read as hedged and the retry replaced it.
  const firstAnswerClean = String((firstAnswer && firstAnswer.answer) || "")
    .replace(/UNRESOLVED:[\s\S]*$/i, "")
    .trim();
  const firstGrounded = Boolean(
    firstAnswer && firstAnswer.source && String(firstAnswer.source).trim().toUpperCase() !== "NONE" && firstAnswerClean && !HEDGE_RE.test(firstAnswerClean),
  );
  // If the first call grounded, it ships - with the same passage citations the retry would carry.
  // The retry is for a first call that came back empty or hedged, not a second opinion.
  if (firstGrounded && !result && firstAnswer) {
    log.info("answer", `first_answer_kept question="${question}" source=${firstAnswer.source || "NONE"} answer_from=first`);
    return withPassageCitations(firstAnswer, passages, prog);
  }
  if (!firstGrounded && (emptyReply || hedged) && passages.length) {
    const nudge = [
      contextPrompt || "",
      "The passages below were retrieved for this exact question. If one of them answers it, quote the sentence that does and give the answer from it in one or two sentences. Reply UNCLEAR only if none of the passages touches the question at all.",
    ]
      .filter(Boolean)
      .join("\n\n");
    log.info("answer", `retry_asking question="${question}" passages=${passages.length}`);
    const again = await answer.getGroundedAnswer(question, corpus, nudge, prog, channel, { isPing, inHelpChannel });
    log.info("answer", `retry_result question="${question}" source=${(again && again.source) || "NONE"} answer="${String((again && again.answer) || "").slice(0, 120)}"`);
    if (again && String(again.answer || "").trim() && !HEDGE_RE.test(String(again.answer || ""))) {
      // The model answered from the retrieved passages on the retry. Ship it: every gate below was
      // written for the hardcoded passage tier and was throwing this answer away, which is why the
      // floor line went out on questions the docs answer.
      log.info("answer", `retry_answered question="${question}" source=${again.source || "NONE"} answer_from=retry`);
      // Carry the citations the normal path carries: isGroundedAnswer validates them, and without
      // them a sourced model answer reads as ungrounded and the floor line ships instead.
      return withPassageCitations(again, passages, prog);
    }
  }

  const enumerationMiss = Boolean(
    result?.answer && enumeratingQuestion(question) && missesEnumeration(result.answer, passages),
  );
  // A pointer is the right answer when the question asked for one ("where do I read
  // about X?"). It is a dodge when the question asked for a fact.
  const wantsPointer = /\bwhere\b|\blink\b|\bdocs?\b|\bread about\b|\bpage\b/i.test(question);
  const pointerOnly = Boolean(result?.answer && !wantsPointer && isBarePointer(result.answer));
  const factMiss = Boolean(result?.answer && missingTheFact(question, result.answer));
  const timeMiss = Boolean(result?.answer && timeQuestionUnanswered(question, result.answer));
  // For "what are the four tracks?" the model adds nothing: the answer is a list that
  // either is in the docs or is not. Asking the model first and then checking its reply
  // left a hole, because a run whose retrieval missed the list cached a confident
  // non-answer. So an enumeration goes straight to the passage tier.
  const enumerationOnly = enumeratingQuestion(question) && Boolean(enumerationAnswer(question, passages));
  const yesNoOnly = yesNoQuestion(question) && Boolean(directPassageAnswer(question, passages));
  const why = hedged
    ? "a hedged reply"
    : enumerationMiss
      ? "a reply that names none of the items"
      : pointerOnly
        ? "a reply that only pointed at a page"
        : factMiss
          ? "a reply without the fact that was asked for"
          : timeMiss
            ? "a reply that never said when"
            : "no reply";
  if (
    (enumerationOnly || yesNoOnly || emptyReply || hedged || enumerationMiss || pointerOnly || factMiss || timeMiss) &&
    passages.length
  ) {
    const direct = enumeratingQuestion(question)
      ? enumerationAnswer(question, passages)
      : directPassageAnswer(question, passages);
    if (direct) {
      const groundedRaw = applyGroundingBoundary(withPassageCitations(direct, passages, prog), prog, question, corpus);
      // The passage answer has to be about the question: "what are toolbelts" got the tracks
      // sentence from this tier because the passage set overlapped and the sentence did not.
      const grounded = groundedRaw && answerAboutQuestion(question, String(groundedRaw.answer || "")) ? groundedRaw : null;
      if (grounded) {
        log.info("answer", `direct_passage_answer replaced ${why} source=${direct.source || "NONE"} question="${question}"`);
        result = grounded;
      } else {
        log.info("answer", "direct_passage_answer rejected by the grounding boundary");
      }
    } else {
      const body = bodyMatchAnswer(question, passages);
      if (body) {
        const grounded = applyGroundingBoundary(withPassageCitations(body, passages, prog), prog, question, corpus);
        if (grounded) {
          log.info("answer", `body_match replaced ${hedged ? "a hedged reply" : "no reply"} source=${body.source || "NONE"} question="${question}"`);
          result = grounded;
        } else {
          log.info("answer", "body_match rejected by the grounding boundary");
        }
      } else {
        log.info("answer", `direct_passage_answer no heading match question="${question}"`);
      }
    }
  }
  // An empty reply is not an answer either. If everything above came up with nothing and
  // this was not a deliberate silence, hand back uncertainty so the caller can say so
  // instead of posting nothing: a list question whose list was not retrieved shipped
  // silence, which reads as the bot ignoring the question.
  if (!result || (!result.silent && !String(result.answer || "").trim())) {
    result = { source: null, answer: "", unclear: true };
    log.info("answer", `empty_reply became uncertainty question="${question}"`);
  }
  // The passage tier can hand back something just as useless as what it replaced: a bare
  // link for "what happens if my project gets rejected?", or the same rate sentence for a
  // money question. If the answer still fails the same tests, say it cannot be confirmed
  // rather than shipping it.
  // A reply that was nothing but reasoning strips down to nothing. Treat that as an
  // unclear answer, so the honest line is posted instead of a bare placeholder.
  if (result?.answer && !String(result.answer).replace(/<think[\s\S]*?<\/think>/gi, "").replace(/<\/?think>/gi, "").trim()) {
    const fallback = bodyMatchAnswer(question, passages);
    const grounded = fallback ? applyGroundingBoundary(fallback, prog, question, corpus) : null;
    if (grounded) {
      log.info("answer", `reasoning_only_reply replaced by the passage answer source=${grounded.source || "NONE"} question="${question}"`);
      result = grounded;
    } else {
      log.info("answer", `empty after stripping reasoning question="${question}"`);
      result = { source: null, answer: "", unclear: true };
    }
  }

  // If a passage answers the question, a refusal must never ship. The model hedges on
  // "what happens if my project gets rejected?" and the refusal was going out while the
  // docs answer it in the passage we already had. A refusal is only honest when nothing
  // above the answer threshold exists, so the fallback is the passage sentence itself.
  const looksRefusal = (text: string) =>
    /can'?t confirm|couldn'?t confirm|could not confirm|not in the docs|closest loaded doc|still underground|don'?t have (?:that|the|any)|no information/i.test(
      text || "",
    );
  // This runs even when nothing was retrieved: on the runs that refused, retrieval came back
  // empty, so guarding the retry on passages.length is what let the refusal ship anyway.
  if (!result || result.unclear || looksRefusal(String(result.answer || ""))) {
    const faqEntry = faqHeadingAnswer(question, programId);
    const fallback = faqEntry
      ? faqEntry
      : passages.length
        ? enumeratingQuestion(question)
          ? enumerationAnswer(question, passages)
          : directPassageAnswer(question, passages)
        : null;
    let grounded = fallback ? applyGroundingBoundary(fallback, prog, question, corpus) : null;
    // The heading tier needs a heading that covers the question, and on a refusal that is
    // exactly what is missing ("no heading match"). A refusal is the moment to search the
    // passage bodies, which is where the resubmission sentence actually lives.
    if (!grounded && passages.length) {
      const byBody = bestRefusalSentence(question, passages) || bodyMatchAnswer(question, passages);
      grounded = byBody ? applyGroundingBoundary(byBody, prog, question, corpus) : null;
      if (grounded) log.info("answer", `refusal_replaced_by_body_match question="${question}"`);
    }
    if (grounded) {
      log.info("answer", `refusal_replaced_by_passage source=${grounded.source || "NONE"} question="${question}"`);
      result = grounded;
    } else {
      // The search queries are written by a model, so the same question can retrieve a
      // different set of passages on different runs, and on some runs the answering passage
      // is not in it at all. Ask again with the plain question, which is deterministic,
      // before letting a refusal ship.
      try {
        // lib/lookup.ts has no knowledge import: the first version of this called one and
        // threw, the error was swallowed, and the refusal shipped. Use this module's retrieval.
        const plain = await evidenceForQuestion(retrievalQuery(question), question, programId, prog, channel, false);
        const more = (plain && plain.passages) || [];
        // directPassageAnswer reads the top three passages, which is right for a first pass
        // and too narrow for a retry whose whole point is that the first pass missed.
        const wide = more.slice(0, 10);
        const retry = wide.length
          ? enumeratingQuestion(question)
            ? enumerationAnswer(question, wide)
            : directPassageAnswer(question, wide)
          : null;
        const groundedRetry = retry ? applyGroundingBoundary(retry, prog, question, corpus) : null;
        if (groundedRetry) {
          log.info("answer", `refusal_replaced_by_plain_retrieval source=${groundedRetry.source || "NONE"} question="${question}"`);
          result = groundedRetry;
        }
        // A reworded docs question never reaches its passage when the model-written queries miss
        // it: "what's the deal with ore?" ranked the ore page below prose on every run. Look the
        // subject up in the corpus index directly and answer from the chunks that contain it.
        if (!result || result.unclear || looksRefusal(String(result.answer || ""))) {
          const subject = subjectOf(question);
          if (subject) {
            try {
              const idx = require("./knowledge").getIndex(programId);
              const pattern = new RegExp(`\\b${escapeRegExp(subject)}`, "i");
              const hits = (idx.docs || [])
                .map((doc: any) => doc.chunk)
                .filter((chunk: any) => chunk && pattern.test(`${chunk.text || ""} ${chunk.heading || ""}`))
                .slice(0, 6);
              const found = hits.length ? bodyMatchAnswer(question, hits) || directPassageAnswer(question, hits) : null;
              const groundedSubject = found ? applyGroundingBoundary(found, prog, question, corpus) : null;
              if (groundedSubject) {
                log.info("answer", `refusal_replaced_by_subject_lookup subject=${subject} source=${groundedSubject.source || "NONE"} question="${question}"`);
                result = groundedSubject;
              }
            } catch (error: unknown) {
              log.debug("answer", `subject lookup failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
      } catch {
        log.debug("answer", "plain retrieval retry failed");
      }
    }
  }

  const wantsPointerHere = /\bwhere\b|\blink\b|\bdocs?\b|\bread about\b|\bpage\b/i.test(question);
  const moneyQuestion = /\b(?:usd|dollars?|money|cash|paypal|paid|pay|real currency|exchange rate)\b/i.test(question);
  const badAnswer = (text: string) =>
    timeQuestionUnanswered(question, text) ||
    (!wantsPointerHere && isBarePointer(text)) ||
    isFurniture(text) ||
    (moneyQuestion && missingTheFact(question, text));
  // The unusable-answer tier judges a docs answer: a bare pointer, a fragment, a heading. Chat is
  // none of those, and it was throwing away "heh, glad that landed" as furniture, which left the
  // reply path with nothing and the message silent.
  if (answerMode !== "general" && result?.answer && badAnswer(String(result.answer))) {
    // The model wrote something the tier will not ship, and that used to end in the canned
    // refusal even though the answering passage had already been retrieved. Answer with the
    // passage's own sentence instead, but only when that sentence carries the answer's predicate
    // and survives the same test the written answer just failed; otherwise decline.
    const rescued = passages.length ? answerSentenceFor(question, passages) : null;
    if (rescued && !badAnswer(String(rescued.answer || ""))) {
      log.info(
        "answer",
        `unusable_answer_replaced_by_passage source=${rescued.source || "NONE"} question="${question}"`,
      );
      result = rescued;
    } else {
      log.info("answer", `answer still unusable after the passage tier question="${question}"`);
      result = { source: null, answer: "", unclear: true };
    }
  }

  // A heading, a breadcrumb or a link list is not an answer, however confident it looks.
  // Answer the ask. A question that names a thing ("the pfp", "joining the org") is answered only
  // by an answer that mentions it; the roster answering "like after the loadout pfp?" and "Tell us
  // what you're after" answering the pfp question are both failures, not near misses.
  // No exemption for a direct answer: the roster that answered "like after the loadout pfp?" is a
  // direct FAQ answer, and a direct answer is only right when its passage covers what was asked.
  if (result?.answer && process.env.ORRY_NO_ASK !== "1") {
    const subject = askSubjectTokens(question, prog?.name || null, programId || null);
    if (subject.length) {
      const answerTokens = retrieve.tokenize(String(result.answer).toLowerCase()) as string[];
      const sharesStem = (a: string, b: string) => {
        const width = Math.min(4, a.length, b.length);
        return width >= 3 && a.slice(0, width) === b.slice(0, width);
      };
      const addressed = subject.some((token: string) =>
        answerTokens.some((t: string) => tokensOverlap(t, token) || sharesStem(t, token)),
      );
      // A short answer that shares nothing with what was asked is the non-sequitur case: the
      // roster answering a question about a pfp, "As many as you like." answering "like whole
      // project?". A long answer is not silenced by this test alone, because it can answer in
      // words the question did not use.
      // No escape hatch on shared words: the only word a roster answer shared with "like after the
      // loadout pfp?" was the program's own name, which is exactly what must not count. A short
      // answer that does not address the subject is silenced; a long one is left alone.
      // An answer that does not echo the question's own words can still answer it: "what counts as a
      // project?" is answered by "Something technical you built yourself..." out of the passage that
      // asks that same question, and this test silenced the right answer because it never says
      // "project". So a short answer stands when it is lifted from a passage that covers every word
      // asked about - the passage has to cover the ask, and the answer has to come out of it.
      const answerWords = String(result.answer)
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, " ")
        .split(/\s+/)
        .filter(Boolean);
      const liftedFromCoveringPassage = passages.some((passage: any) => {
        const text = `${passage.heading || ""} ${passage.text || ""}`.toLowerCase();
        const passageTokens = retrieve.tokenize(text) as string[];
        const covers = subject.every((token: string) =>
          passageTokens.some((t: string) => tokensOverlap(t, token) || sharesStem(t, token)),
        );
        if (!covers) return false;
        const padded = ` ${text.replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()} `;
        for (let i = 0; i + 4 <= answerWords.length; i += 1) {
          if (padded.includes(` ${answerWords.slice(i, i + 4).join(" ")} `)) return true;
        }
        return false;
      });
      const answersTimeQuestion =
        TIME_QUESTION_RE.test(question) &&
        (TIME_ANSWER_RE.test(String(result.answer)) || NOT_YET_RE.test(String(result.answer)));
      // The ask-coverage test exists so a docs answer cannot dodge the question with an adjacent
      // fact. Conversation is not a docs answer: "Quiet down here, just the way I like it" does not
      // contain the words "mine" and "today", and the guard dropped it as if it were a wrong fact.
      if (answerMode !== "general" && !addressed && !liftedFromCoveringPassage && result.verbatim !== true && !answersTimeQuestion && answerTokens.length <= 25) {
        log.info(
          "answer",
          `answer_does_not_address_the_ask question="${question}" subject="${subject.join(",")}" answer="${String(result.answer).slice(0, 120)}"`,
        );
        // Silence, not an adjacent answer: the roster is not an answer to a question about a pfp.
        result = { source: null, answer: "", unclear: true, silent: true };
      }
    }
  }

  // A sentence taken from a retrieved passage is never dropped as debris: the passage is the
  // evidence, and dropping it is how "like whole project?" went silent.
  // A sourced answer is not debris. "what is a ysws" was answered correctly from the Hack Club
  // readme and then dropped here because the sentence carried a citation marker and a parenthetical
  // link, which is what this test looks for in fragments.
  const sourcedAnswer = Boolean(result?.source && String(result.source).trim().toUpperCase() !== "NONE");
  // Debris is a docs-answer judgement: a fragment, a heading, a stray citation. A chat line is none
  // of those, and this dropped "hehe, glad that landed" as debris, which left the addressed chat
  // path with nothing and the message silent.
  if (answerMode !== "general" && result?.answer && result.direct !== true && !sourcedAnswer && debrisAnswer(String(result.answer), question)) {
    const entry = faqHeadingAnswer(question, programId);
    if (entry && !debrisAnswer(String(entry.answer))) {
      log.info("answer", `debris_answer_replaced_by_faq_entry question="${question}"`);
      result = entry;
    } else {
      log.info(
        "answer",
        `debris_answer_dropped question="${question}" dropped="${String(result.answer || "").slice(0, 160)}"`,
      );
      result = { source: null, answer: "", unclear: true };
    }
  }
  // Banter that points at another channel is not a program question, and answering it with the
  // help line tells the room the bot thinks it was asked something. Silence instead.
  if (result?.unclear && /<#[A-Z0-9]+>/.test(question)) {
    log.info("answer", `channel_mention_banter_silenced question="${question}"`);
    result = { ...result, silent: true };
  }
  // The suggested source is looked up with the same query the answer retrieved with, so a
  // follow-up keeps the previous question in it.
  if (result?.unclear && !result.silent) result.suggestedSource = suggestedSourceForQuestion(question, prog, query);
  // Never cache an answer the guard above would have replaced. A cached miss is served
  // from the top of answerOrChat on every later run, before the passage tier can look
  // at it, so one bad model answer would otherwise be permanent.
  const cacheable =
    result?.source &&
    !contextPrompt &&
    !previousQuestion &&
    !result.citationEvidence &&
    // A refusal is not an answer worth keeping: once cached it is served before the
    // passage tier ever runs, so one bad retrieval makes the bot wrong for good.
    !result.unclear &&
    !HEDGE_RE.test(String(result.answer || "")) &&
    !(enumeratingQuestion(question) && !enumerationOnly);
  // The passage must cover what the question names, not just the program. "can orgs ship to their
  // own ysws's" is a real program question, and answering it from the about passage (the roster)
  // is wrong even though that passage is real: the passage covers the program, not the thing
  // asked about. A full question gets the refusal; a fragment follow-up is silenced earlier.
  if (result?.answer && !result.silent && process.env.ORRY_NO_ASK !== "1") {
    const subject = askSubjectTokens(question, prog?.name || null, programId || null);
    if (subject.length) {
      const answerTokens = retrieve.tokenize(String(result.answer).toLowerCase()) as string[];
      const sharesStem = (a: string, b: string) => {
        const width = Math.min(4, a.length, b.length);
        return width >= 3 && a.slice(0, width) === b.slice(0, width);
      };
      const addressed = subject.some((token: string) =>
        answerTokens.some((t: string) => tokensOverlap(t, token) || sharesStem(t, token)),
      );
      const fullQuestion = /\?/.test(question) && String(question).trim().split(/\s+/).length >= 4;
      if (!addressed && fullQuestion && result.verbatim !== true) {
        log.info(
          "answer",
          `passage_does_not_cover_the_ask question="${question}" subject="${subject.join(",")}" answer="${String(result.answer).slice(0, 120)}"`,
        );
        result = { source: null, answer: "", unclear: true };
      }
    }
  }

  if (cacheable) cache.put(question, result, cacheScope(prog));
  return result;
}

// The words a question is actually about, with the program's own name and vocabulary taken out.
// "like after the loadout pfp?" is a question about a pfp, not about Loadout, so an answer that
// only mentions Loadout does not address it.
const PROGRAM_ASK_WORDS = new Set(["program", "programs", "ysws", "event", "events"]);

function askSubjectTokens(question: string, programName: string | null, programId: string | null): string[] {
  const programTokens = new Set<string>();
  for (const source of [programName, programId]) {
    if (!source) continue;
    for (const token of retrieve.tokenize(String(source).toLowerCase()) as string[]) programTokens.add(token);
  }
  return questionTokens(question).filter(
    (token: string) =>
      !SUBJECT_FILLER.has(token) &&
      !QUESTION_WORD_SET.has(token) &&
      token.length > 2 &&
      !PROGRAM_ASK_WORDS.has(token) &&
      !programTokens.has(token) &&
      ![...programTokens].some((word) => tokensOverlap(token, word)),
  );
}

async function webFallback({
  question,
  contextPrompt,
  corpus,
  passages,
  prog,
  channel,
  isPing,
  inHelpChannel,
  allowWebSearch,
}: {
  question: string;
  contextPrompt: string;
  corpus: string;
  passages: Array<{
    id: string;
    source: string;
    heading?: string;
    text: string;
    programId?: string | null;
    kind?: string;
  }>;
  prog: ProgramLike | string | null;
  channel: string | null;
  isPing: boolean;
  inHelpChannel: boolean;
  allowWebSearch: boolean;
}) {
  if (!allowWebSearch) return null;
  const webResults = await firecrawl.searchWeb(question).catch(() => null);
  if (!webResults || webResults.length === 0) return null;
  const webSnippet = webResults.map((r: WebResult) => `Title: ${r.title}\nURL: ${r.url}\n${r.markdown}`).join("\n\n");
  const webContextPrompt = `${contextPrompt}\n\n=== WEB RESEARCH ===\n${webSnippet}`;
  const result = await answer
    .getGroundedAnswer(question, corpus, webContextPrompt, prog, channel, { isPing, inHelpChannel })
    .catch(() => null);
  return await applyPassageCitations(result, passages, prog, question);
}

interface KnownAnswerOptions {
  question: string;
  contextPrompt: string;
  mode: AnswerMode;
  program?: ProgramLike | string | null;
  skipCache?: boolean;
}

function knownAnswer({ question, contextPrompt, mode, program: prog = null, skipCache = false }: KnownAnswerOptions) {
  if (contextPrompt) return null;
  if (link.extractUrl(question)) return null;
  if (mode === DOCS_ONLY) return null;
  return cacheHit(question, contextPrompt, idOf(prog), skipCache);
}

export = {
  idOf,
  bestSentenceFor,
  bodyMatchAnswer,
  answerSentenceFor,
  cacheHit,
  dateFallback,
  retrievalQuery,
  canonicalFaqQuestion,
  isFaqAlias,
  lookupAnswer,
  answerOrChat,
  namesProgram,
  asksAboutOtherPrograms,
  faqHeadingAnswer,
  debrisAnswer,
  answerAboutQuestion,
  knownAnswer,
  exactClaimAllowed,
  applyGroundingBoundary,
  suggestedSourceForQuestion,
  applyPassageCitations,
  isAuthoritativeOnlyTopic,
  numericClaimsGrounded,
  exactFaqAnswer,
  askSubjectTokens,
};
