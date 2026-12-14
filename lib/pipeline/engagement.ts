const jevDecision = require("../jevDecision");
const veyDecision = require("../veyDecision");
const intent = require("../intent");
const log = require("../log");
const lookup = require("../lookup");
import type { ChannelRole } from "../types";

interface RecentMessage {
  text?: string;
  speaker?: string;
  userId?: string | null;
}
interface EngagementContext {
  message: string;
  program: unknown;
  userId?: string | null;
  channel?: string | null;
  addressed?: boolean;
  threadMessages?: unknown[];
  recentMessages?: RecentMessage[];
}
interface JEVResult {
  action?: string;
  errorKind?: string;
  intent?: string;
  decision?: { intent?: string };
}

function isIdentityQuestion(text: string) {
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    .trim()
    .toLowerCase()
    .replace(/[?!.,]+$/g, "")
    .trim();
  if (!t) return false;
  if (/\bwho\s*(are|r)\s*(u|you)\b/.test(t)) return true;
  if (/\bwhat\s*(are|r)\s*(u|you)\b/.test(t)) return true;
  if (/\b(your|ur)\s*name\b/.test(t)) return true;
  if (/\babout\s*(yourself|you|u)\b/.test(t)) return true;
  if (/\bwho\s*(made|created|built)\s*(you|u)\b/.test(t)) return true;
  return false;
}

// Imperative requests ("give me a recipe"). Counted as question-shaped, or the
// recipe case that motivated the shape test has neither a question mark nor a
// question word and stays silent.
const IMPERATIVE_WORDS = [
  "give",
  "tell",
  "show",
  "explain",
  "list",
  "recommend",
  "suggest",
  "describe",
  "find",
  "help",
];

// A question that opens with a lead-in still opens with a question: "also how do i see my hours",
// "btw can we pick the tshirt". Skipped before the first-word test, and never skipped past the
// last word, so a message of nothing but lead-ins stays silent.
const LEAD_IN_WORDS = new Set([
  "also",
  "and",
  "btw",
  "but",
  "cos",
  "cuz",
  "hey",
  "hi",
  "hello",
  "oh",
  "ok",
  "okay",
  "please",
  "pls",
  "plus",
  "so",
  "tho",
  "though",
  "uh",
  "umm",
  "well",
  "yo",
]);

const QUESTION_WORDS = new Set([
  "who",
  "what",
  "when",
  "where",
  "why",
  "how",
  "can",
  "does",
  "is",
  "are",
  "should",
  "could",
  "would",
  "will",
  "do",
  "you",
  "your",
  ...IMPERATIVE_WORDS,
]);

// A message is question-shaped when it ends in a question mark or opens with a
// question word. Deliberately dumb and local: it exists so that spotting a
// question never depends on a classifier being up.
function looksLikeQuestion(text: string) {
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    .trim()
    .toLowerCase();
  if (!t) return false;
  if (t.endsWith("?")) return true;
  const words = t.split(/\s+/).map((word: string) => word.replace(/[^a-z]/g, ""));
  let i = 0;
  while (i < words.length - 1 && LEAD_IN_WORDS.has(words[i])) i += 1;
  return QUESTION_WORDS.has(words[i]);
}

// Words that mark a message as being about Loadout or Hack Club. Matched on word
// boundaries (so "hc" is not in "which", "ore" is not in "before") and with an
// optional plural. Deliberately broad: this gate only has to keep recipes, math
// homework and the like out, and a false "topical" costs one answer where a
// false "off-topic" costs a silenced member.
const TOPIC_TERMS = [
  "loadout",
  "hack club",
  "hackclub",
  "hc",
  "hackatime",
  "ysws",
  "bolt",
  "ore",
  "track",
  "level",
  "xp",
  "shop",
  "requisition",
  "grant",
  "grant code",
  "payout",
  "ship",
  "shipped",
  "shipping",
  "project",
  "hours",
  "submission",
  "submit",
  "submitted",
  "submitting",
  "resubmit",
  "review",
  "researcher",
  "research mode",
  "custom order",
  "quality",
  "ai cap",
  "hardware",
  "deadline",
  "timeline",
  "event",
  "rsvp",
  "slack",
  "channel",
  "account",
  "organizer",
  "jerry",
  "fazin",
  "netic",
  "kernel",
  "goose",
];

function termPattern(term: string) {
  return `${term
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\function isProgramPeopleQuestion")
    .replace(/\s+/g, "\\s+")}(?:s|es)?`;
}

const TOPIC_RE = new RegExp(`\\b(?:${TOPIC_TERMS.map(termPattern).join("|")})\\b`);

interface TopicalContext {
  role?: ChannelRole;
  error?: string | null;
}

// Local and deterministic (no model, no network) so it works during an outage.
// True when the message names a Loadout / Hack Club thing or the configured
// program, or - the outage fallback - when it is a question the classifiers
// could not judge in a channel the bot owns for the program.
function looksTopical(text: string, program: unknown, context: TopicalContext = {}) {
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    // A broadcast ping is an audience, not a subject: "@channel Important update above!" is not
    // about channels. Stripped before matching so "channel" still counts when it is meant.
    .replace(/@(?:channel|here|everyone)\b/g, " ")
    .trim()
    .toLowerCase();
  if (!t) return false;
  if (TOPIC_RE.test(t)) return true;
  const own = program as { id?: string; name?: string } | null;
  for (const label of [own?.id, own?.name]) {
    const name = String(label || "")
      .trim()
      .toLowerCase();
    if (name.length >= 2 && new RegExp(`\\b${termPattern(name)}\\b`).test(t)) return true;
  }
  const ownsChannel = context.role === "main" || context.role === "help" || context.role === "organizer";
  // The outage fallback takes interrogatives only. An imperative ("give me a
  // recipe", "tell me a joke") is the general-assistant shape, and with no
  // classifier there is nothing to say it is about the program.
  const first = t.split(/\s+/)[0].replace(/[^a-z]/g, "");
  return Boolean(context.error) && ownsChannel && looksLikeQuestion(t) && !IMPERATIVE_WORDS.includes(first);
}

function isProgramPeopleQuestion(text: string) {
  return /\bwho\b[^.!?\n]{0,60}\b(?:org(?:anizers?|anisation|anization)?|organis(?:er|ers|e|es|ing)|organizes?|leads?|runs?|behind|made|built|created)\b/i.test(
    String(text || "")
      .replace(/^<@[^>]+>\s*/, "")
      .trim(),
  );
}

function postureFor(role: ChannelRole) {
  if (role === "help") return "help";
  if (role === "dm") return "dm";
  return "main";
}

function fromDecision(res: JEVResult | null, source: "jev" | "vey") {
  if (!res) return { engage: false, intent: null, error: "unknown", source };
  if (res.action === "error" || res.errorKind) {
    return { engage: false, intent: null, error: res.errorKind || "unknown", source };
  }
  const intentName = res.intent || res.decision?.intent || null;
  return { engage: res.action === "engage", intent: intentName, error: null, source };
}

function fromJev(res: JEVResult | null) {
  return fromDecision(res, "jev");
}

async function fromLegacyIntent({
  message,
  program,
  userId,
  channel,
  addressed,
  threadMessages,
  recentMessages,
}: EngagementContext) {
  const result = await intent
    .classifyIntentContext(message, program, { userId, channel, addressed, threadMessages, recentMessages })
    .catch(() => null);
  if (!result) return { engage: false, intent: null, error: "unavailable", source: "intent" };
  // The verdict decides whether this is a program question. directedAtHuman is
  // a secondary signal and must not override it: a message can be a real
  // question aimed at a human *and* something Orry can answer. Checking it
  // first silenced every such message, and the resulting log line reported
  // intent "human_conversation" - which reads as a classifier failure when the
  // classifier had in fact returned HELP_NEEDED.
  if (result.verdict === intent.HELP_NEEDED)
    return { engage: true, intent: "support_question", error: null, source: "intent" };
  if (result.directedAtHuman) return { engage: false, intent: "human_conversation", error: null, source: "intent" };
  if (result.verdict === intent.OFF_TOPIC)
    return { engage: false, intent: "unrelated_chatter", error: null, source: "intent" };
  return {
    engage: false,
    intent: addressed ? "addressed_smalltalk" : "human_conversation",
    error: null,
    source: "intent",
  };
}

const RECENT_LINE_CHARS = 200;

function formatRecent(recentMessages: RecentMessage[] = [], userId: string | null | undefined) {
  return (recentMessages || [])
    .filter((m) => m && m.text)
    .map((m) => {
      const who = m.speaker === "orry" ? "orry" : userId && m.userId === userId ? "same sender" : "other member";
      return `${who}: ${String(m.text).replace(/\s+/g, " ").slice(0, RECENT_LINE_CHARS)}`;
    })
    .join("\n");
}

function conversationContextFor({
  threadContext,
  recentMessages,
  userId,
}: {
  threadContext?: string;
  recentMessages?: RecentMessage[];
  userId?: string | null;
}) {
  const recent = formatRecent(recentMessages, userId);
  return [recent && `Recent channel messages:\n${recent}`, threadContext && `Thread:\n${threadContext}`]
    .filter(Boolean)
    .join("\n\n");
}

interface ClassifyOptions extends EngagementContext {
  threadContext?: string;
  role: ChannelRole;
}

// The shape test is a floor under the classifiers, not a replacement for them:
// an addressed question the classifiers engage on keeps their intent (a program
// question must stay `support_question` so it is grounded and ticketed), and one
// they decline or fail on is still recognised as a question. A classifier that
// positively says two humans are talking to each other is respected.
//
// Both paths that produce a *general* answer are topical-gated: a classifier's
// addressed_general_request is accepted only if the message is about Loadout or
// Hack Club, and so is the shape rescue. Program intents are trusted as-is.
async function classify(options: ClassifyOptions) {
  const decision = await classifyWithModels(options);
  const topical = () => looksTopical(options.message, options.program, { role: options.role, error: decision.error });
  if (
    decision.engage &&
    decision.intent === "addressed_general_request" &&
    ["vey", "jev", "intent"].includes(decision.source) &&
    !topical()
  ) {
    return { engage: false, intent: "off_topic", error: null, source: decision.source };
  }
  if (
    !decision.engage &&
    decision.error &&
    decision.intent !== "human_conversation" &&
    options.addressed &&
    looksLikeQuestion(options.message) &&
    topical()
  ) {
    return { engage: true, intent: "addressed_general_request", error: null, source: "shape" };
  }
  return decision;
}

async function classifyWithModels({
  message,
  threadContext = "",
  program,
  role,
  addressed = false,
  userId = null,
  channel = null,
  threadMessages = [],
  recentMessages = [],
}: ClassifyOptions) {
  if (addressed && isIdentityQuestion(message)) {
    return { engage: true, intent: "addressed_general_request", error: null, source: "heuristic" };
  }
  if (lookup.isFaqAlias(message, program)) {
    return { engage: true, intent: "support_question", error: null, source: "faq" };
  }
  if (isProgramPeopleQuestion(message)) {
    return { engage: true, intent: "support_question", error: null, source: "heuristic" };
  }
  if (veyDecision.isEnabled()) {
    try {
      const res = await veyDecision.evaluateSupportDecision({
        message,
        conversationContext: conversationContextFor({ threadContext, recentMessages, userId }),
        program,
        channelPosture: postureFor(role),
        addressed,
      });
      if (res && res.action !== "existing") return fromDecision(res, "vey");
    } catch (error: unknown) {
      log.warn(
        "engagement",
        `vey threw (${error instanceof Error ? error.name : "Error"}); falling back to the next classifier`,
      );
    }
  }
  if (jevDecision.isEnabled()) {
    try {
      const res = await jevDecision.evaluateSupportDecision({
        message,
        conversationContext: conversationContextFor({ threadContext, recentMessages, userId }),
        program,
        channelPosture: postureFor(role),
        addressed,
      });
      if (res && res.action !== "existing") {
        const decision = fromJev(res);
        if (!decision.error) return decision;
        log.warn("engagement", `jev classifier failed (${decision.error}); falling back to legacy intent`);
      }
    } catch (error: unknown) {
      log.warn(
        "engagement",
        `jev threw (${error instanceof Error ? error.name : "Error"}); falling back to legacy intent`,
      );
    }
  }
  return fromLegacyIntent({ message, program, userId, channel, addressed, threadMessages, recentMessages });
}

export = { conversationContextFor, classify, isIdentityQuestion, looksLikeQuestion, looksTopical };
