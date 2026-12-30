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
  // The bot's handle is "rivet": "who build rivet?" is the same question as "who made you?" and
  // used to fall through to the generic refusal while the other answered.
  if (/\bwho\s*(made|created|built|build|builds)\s*(rivet|orry)\b/.test(t)) return true;
  return false;
}

// Words that carry no subject, so a heading cannot be said to name a question on them alone.
const STOPWORDS = new Set(
  "a an the is are was were be been being do does did doing have has had having i me my we our you your u ur it its this that these those of in on at to for with about as by from what whats which who whom whose when where why how can could should would will shall may might must and or but if then than so not no yes just also btw hey hi hello ok okay please pls there here they them he she his her get got going go want wanna need know tell show give us".split(
    " ",
  ),
);
// The program's own name never distinguishes one of its questions from another.
const PROGRAM_ALIASES = new Set(["loadout", "orry", "load", "out", "netic"]);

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
const CONTRACTED_QUESTIONS: Record<string, string> = {
  whats: "what",
  whos: "who",
  wheres: "where",
  whens: "when",
  hows: "how",
  whys: "why",
  whichs: "which",
};

// A question that names the assistant is a question about the assistant, not about the
// program: "is nectic broken?" was answered with a docs sentence about commits, because the
// word "broken" made it a trouble statement and the program's docs answered something else
// entirely. The docs cannot describe the bot, so this stays out of the program's mouth.
const BOT_NAMES = ["orry", "nectic", "rivet", "instinct"];
function namesTheBot(text: string) {
  const t = String(text || "").toLowerCase();
  return BOT_NAMES.some((name) => new RegExp("\\b" + name + "\\b").test(t));
}

function looksLikeQuestion(text: string) {
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    .trim()
    .toLowerCase();
  if (!t) return false;
  if (t.endsWith("?")) return true;
  const words = t
    .split(/\s+/)
    .map((word: string) => word.replace(/[^a-z]/g, ""))
    // "whats the toolbelt" is a question even with no apostrophe and no question mark, and
    // treating it as chatter is what made the same message answer or go silent depending on
    // how the classifier happened to label it.
    .map((word: string) => (CONTRACTED_QUESTIONS[word] ? CONTRACTED_QUESTIONS[word] : word));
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
  "toolbelt",
  "journal",
  "lapse",
  "digital loadout",
  "paid",
  "pay",
  "money",
  "cash",
  "physical loadout",
  "custom order",
  "quality",
  "ai cap",
  "hardware",
  "cad",
  "enclosure",
  "pcb",
  "firmware",
  "wokwi",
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
// A message that names a different configured program is not this program's
// question, even when it borrows this program's vocabulary ("what are the
// tracks in horizon"). Only fires when the message does not also name ours.
function namesOtherProgram(text: string, program: unknown) {
  const t = String(text || "").toLowerCase();
  if (!t) return false;
  const own = [program && (program as { id?: string }).id, program && (program as { name?: string }).name]
    .map((l) =>
      String(l || "")
        .trim()
        .toLowerCase(),
    )
    .filter((l) => l.length >= 2);
  const namesOwn = own.some((l) => new RegExp(`\\b${termPattern(l)}\\b`).test(t));
  if (namesOwn) return false;
  let labels: string[] = [];
  try {
    const programs = require("../programs");
    labels = (programs.all() || [])
      .flatMap((p: { id?: string; name?: string }) => [p.id, p.name])
      .map((l) =>
        String(l || "")
          .trim()
          .toLowerCase(),
      )
      .filter((l) => l.length >= 2 && !own.includes(l));
  } catch {
    labels = [];
  }
  return labels.some((l) => new RegExp(`\\b${termPattern(l)}\\b`).test(t));
}

function looksTopical(text: string, program: unknown, context: TopicalContext = {}) {
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    // A broadcast ping is an audience, not a subject: "@channel Important update above!" is not
    // about channels. Stripped before matching so "channel" still counts when it is meant.
    .replace(/@(?:channel|here|everyone)\b/g, " ")
    .trim()
    .toLowerCase();
  if (!t) return false;
  if (namesOtherProgram(t, program)) return false;
  if (TOPIC_RE.test(t)) return true;
  // "is it out yet" is about the program's launch, and names nothing else.
  if (/\b(?:out yet|is (?:it|this|loadout) out|launch(?:es|ing|ed)?|start date|open yet)\b/i.test(t)) return true;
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
  // jev and vey are decision models with no confidence of their own, so their verdict is the
  // decision. Both are off in production, where the intent classifier reports a real confidence and
  // only "high" answers a message nobody addressed to Orry.
  return { engage: res.action === "engage", intent: intentName, error: null, source, confidence: "high" };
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
    return {
      engage: true,
      intent: "support_question",
      error: null,
      source: "intent",
      confidence: result.confidence || "low",
    };
  if (result.directedAtHuman) return { engage: false, intent: "human_conversation", error: null, source: "intent" };
  if (result.verdict === intent.BANTER)
    return { engage: true, intent: "banter", error: null, source: "intent", confidence: result.confidence || "low" };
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
      const who =
        m.speaker === "orry"
          ? "orry"
          : m.speaker === "bot"
            ? "another bot"
            : userId && m.userId === userId
              ? "same sender"
              : "other member";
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
const PROGRAM_INTENT_LOCAL: Record<string, true> = {
  support_question: true,
  direct_program_question: true,
  ambiguous_followup: true,
};

// A pronoun with nothing to resolve to is not a program question. Before a
// program is bound to a channel, "is it out yet" names no subject, and engaging
// on it is a guess. An explicit program mention, a program bound to the channel,
// or a thread that already established the program is required.
const LEAD_IN = new Set([
  "how",
  "what",
  "when",
  "where",
  "why",
  "who",
  "which",
  "whose",
  "do",
  "does",
  "did",
  "is",
  "are",
  "was",
  "were",
  "can",
  "could",
  "will",
  "would",
  "should",
  "shall",
  "may",
  "might",
  "have",
  "has",
  "had",
  "i",
  "we",
  "you",
  "they",
  "he",
  "she",
  "and",
  "but",
  "so",
  "also",
  "then",
  "about",
  "for",
  "to",
  "on",
  "in",
  "of",
  "with",
  "at",
  "from",
  "the",
  "a",
  "an",
  "my",
  "our",
  "your",
  "their",
  "its",
  "his",
  "her",
  "please",
  "hey",
  "orry",
  "there",
  "any",
  "much",
  "many",
  "long",
]);

// Only a bare "it", "that", "this" as the thing being asked about is
// unresolvable. "how do i get my grant code" names its subject even though no
// program is bound yet, so it is answered.
const BARE_REFERENT = new Set(["it", "this", "that", "these", "those", "them", "they", "one"]);

function hasResolvableSubject(text: string, program: unknown, threadContext?: string) {
  if (program) return true;
  if (threadContext && threadContext.trim()) return true;
  const t = String(text || "")
    .replace(/^<@[^>]+>\s*/, "")
    .toLowerCase();
  if (!t) return false;
  const words = t
    .replace(/[^a-z0-9'\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const subject = words.find((w) => !LEAD_IN.has(w));
  if (!subject) return false;
  if (!BARE_REFERENT.has(subject)) return true;
  // A topic word ("deadline", "shop") is not a subject: only a configured
  // program's own id or name names what the message is about.
  let labels: string[] = [];
  try {
    const programs = require("../programs");
    labels = (programs.all() || []).flatMap((p: { id?: string; name?: string }) => [p.id, p.name]);
  } catch {
    labels = [];
  }
  return labels
    .map((l) =>
      String(l || "")
        .trim()
        .toLowerCase(),
    )
    .filter((l) => l.length >= 2)
    .some((l) => new RegExp(`\\b${termPattern(l)}\\b`).test(t));
}

// The hardware and community words that make a slightly longer fragment worth an answer. Kept apart
// from FRAGMENT_SUBJECT because they are allowed two more words, and because a personal ask that
// happens to name the program ("my personal grant code") must stay out.
const EXTENDED_FRAGMENT_SUBJECT =
  /\b(?:cad|enclosures?|pcbs?|firmware|wokwi|events?|rsvp|hackatime|journal|milestones?)\b/i;
const FRAGMENT_SUBJECT =
  /\b(?:loadout|orry|ysws|hack\s*club|ores?|xp|toolbelts?|tracks?|levels?|lv\.?\s?\d+|prizes?|gear|shop|catalog|discounts?|ship(?:ping|ped|s)?|submissions?|submit(?:ting)?|projects?|hours?|reviews?|reviewers?|drafts?|deadlines?|eligib\w*|applications?|themes?|research\s+mode|bount(?:y|ies)|orgs?|organi[sz]ers?|jerry|fazin|netic|kernel|hardware|compute|systems|events?|rsvp|hackatime|cad|enclosures?|pcbs?|firmware|wokwi|journal|milestones?)\b/i;
async function classify(options: ClassifyOptions) {
  // Scope before classification: a message that names another configured
  // program is not this program's question, whatever vocabulary it borrows.
  // This runs ahead of the FAQ path too, which otherwise matches on topic words
  // alone and answered "what are the tracks in horizon" from Loadout's docs.
  if (namesOtherProgram(options.message, options.program)) {
    return { engage: false, intent: "other_program", error: null, source: "program_scope" };
  }
  // The bot's own name is not a program question. An identity question ("who are you") is
  // answered further down; anything else about the bot is not in the docs and stays quiet.
  if (namesTheBot(options.message) && !isIdentityQuestion(options.message)) {
    // "Orry, what is the difference between Ore and Track XP?" is a program question with the
    // bot's name in front of it. Only a message whose subject is the bot itself is out of scope.
    const withoutName = String(options.message)
      .toLowerCase()
      .replace(new RegExp(`\\b(?:${BOT_NAMES.join("|")})\\b`, "g"), " ")
      .replace(/^[\s,]+/, "")
      .trim();
    const stillTopical = looksTopical(withoutName, options.program, { role: options.role, error: null });
    if (!stillTopical) {
      // Nothing for the docs, but it may be a joke he should answer.
      const decision = await classifyWithModels(options);
      if (decision.intent === "banter") return decision;
      return { engage: false, intent: "about_the_bot", error: null, source: "bot_scope" };
    }
  }
  const decision = await classifyWithModels(options);
  const topical = () => looksTopical(options.message, options.program, { role: options.role, error: decision.error });
  if (
    decision.engage &&
    decision.intent &&
    PROGRAM_INTENT_LOCAL[decision.intent] &&
    !hasResolvableSubject(options.message, options.program, options.threadContext)
  ) {
    return { engage: false, intent: "unresolved_referent", error: null, source: decision.source };
  }
  if (
    decision.engage &&
    decision.intent === "addressed_general_request" &&
    ["vey", "jev", "intent"].includes(decision.source) &&
    !topical()
  ) {
    return { engage: false, intent: "off_topic", error: null, source: decision.source };
  }
  // A short fragment that names something the program owns ("and the ore
  // thing?", "what about xp") is a follow-up question, not chatter. The
  // classifier reads it as conversation because there is no sentence around
  // it. Bounded on purpose: at most six words, question-shaped, and it has to
  // name a topic, so "so?" and "thanks for the ore" stay silent.
  const words = String(options.message || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // A rescued fragment has to name something the program owns. The loose topical test called "does
  // anyone actually read this channel" ours because it is six words and a question, and it went out
  // as a support ticket.
  if (
    !decision.engage &&
    !decision.error &&
    // A verdict of "this is about something else" is not rescued by a word list: OFF_TOPIC means
    // the message is somebody else's question, and a shared noun is not evidence otherwise.
    decision.intent !== "unrelated_chatter" &&
    looksLikeQuestion(options.message) &&
    topical() &&
    // Six words on the program's own vocabulary, or eight on the hardware and community words
    // ("what r the typa events you'll do" is seven and is plainly a Loadout question). The term
    // lists, not the length, are what keep chatter and personal asks out.
    ((words.length <= 6 && FRAGMENT_SUBJECT.test(String(options.message || ""))) ||
      (words.length <= 8 && EXTENDED_FRAGMENT_SUBJECT.test(String(options.message || ""))))
  ) {
    return {
      engage: true,
      intent: "support_question",
      error: null,
      source: "fragment_rescue",
      // The rescue only fires on a short question that names something the program owns, so it is
      // as sure as a high-confidence verdict.
      confidence: "high",
    };
  }
  // "how does the toolbelt work?" is a question about the program, but the classifier
  // labelled it addressed_smalltalk and it was dropped here, so the answer path never ran
  // and the message got no reply at all. A question that names something the program owns
  // is not smalltalk. An OFF_TOPIC verdict is still respected, and so is a question that
  // names nothing of the program's.
  // A statement of trouble is not smalltalk either: "my project got rejected" and "my
  // hours were denied" are the messages a worried person sends, and they are not
  // questions, so the question-shaped rescue above never fired for them.
  const trouble =
    /\b(?:reject\w*|denied|declined|failed|cheated|banned|lost|missing|wrong|broke|broken|stuck|late)\b/i.test(
      options.message,
    );
  // A question-shaped message addressed to the bot gets its retrieval attempt. The vocabulary
  // test used to sit here, and it is why "what do i do" and "when are we getting the sponsor"
  // were never looked at: they name none of the program's nouns, so the term list called them
  // chatter before retrieval ran. Silence is decided after retrieval now, and an honest
  // cannot-confirm beats saying nothing to someone who asked.
  if (
    !decision.engage &&
    !decision.error &&
    decision.intent === "addressed_smalltalk" &&
    options.addressed &&
    looksLikeQuestion(options.message) &&
    // The verdict said smalltalk, so only a message that names something the program owns is
    // rescued into a program question. Rescuing every addressed question made the classifier
    // verdict decorative: "why do we sleep?" was answered as if it were about LOADOUT.
    topical()
  ) {
    return { engage: true, intent: "support_question", error: null, source: "addressed_question" };
  }
  // A participation question is how a member asks to take part, and the classifier keeps calling
  // it smalltalk: "what do i do", "how can I win", "can I share a promotion here", "when are we
  // getting the sponsor". The discriminator is the shape of the ask - an interrogative with a
  // first-person subject - not the vocabulary, because "who do i kindap" and "why do we sleep?"
  // name no program noun either and have to stay silent. You-directed ("how do you feel") and
  // rhetorical ("why do we") shapes are left out on purpose. A request for a human ("can someone
  // help me") is in: nobody says it as banter, and the classifier flips on it between runs.
  const PARTICIPATION_ASK =
    /\b(?:how (?:do|can|could|should) (?:i|we)|what (?:do|should) (?:i|we)|when (?:are we|do we|do i|will we|will i)|where (?:do|can) i|can i|am i allowed|do i need to|is there a way|can (?:someone|anyone|somebody|a human) (?:help|explain|tell me|point me))\b/i;
  if (
    !decision.engage &&
    !decision.error &&
    options.addressed &&
    // An OFF_TOPIC verdict still wins: the shape rescue is for the cases the classifier calls
    // smalltalk, not a licence to answer something it has already placed outside the program.
    (decision.intent === "addressed_smalltalk" || decision.intent === "human_conversation") &&
    PARTICIPATION_ASK.test(options.message) &&
    looksLikeQuestion(options.message)
  ) {
    return { engage: true, intent: "support_question", error: null, source: "participation_ask" };
  }
  // "i think i cheated by accident" is not smalltalk and it does not need to name a term:
  // a statement about the program's own process is about the program.
  if (
    !decision.engage &&
    !decision.error &&
    decision.intent === "addressed_smalltalk" &&
    options.addressed &&
    trouble
  ) {
    return { engage: true, intent: "support_question", error: null, source: "trouble_statement" };
  }
  // "can you send the ore to my paypal?" was labelled human_conversation and dropped. A
  // question that names the program's own nouns is about the program, not chatter with it.
  if (
    !decision.engage &&
    !decision.error &&
    decision.intent === "human_conversation" &&
    options.addressed &&
    looksLikeQuestion(options.message) &&
    // Same rule for a verdict of human_conversation: a program-owning noun is the only
    // reason to override what the classifier said.
    topical()
  ) {
    return { engage: true, intent: "support_question", error: null, source: "program_question" };
  }
  // A one or two word message that names the program ("ore", "tracks") is a topic, not
  // chatter. It gets an answer if the docs have one and an honest refusal if not.
  if (!decision.engage && decision.error && options.addressed && words.length <= 2 && topical()) {
    return { engage: true, intent: "support_question", error: null, source: "topic_fragment" };
  }
  if (
    !decision.engage &&
    !decision.error &&
    decision.intent === "addressed_smalltalk" &&
    options.addressed &&
    words.length <= 2 &&
    topical()
  ) {
    return { engage: true, intent: "support_question", error: null, source: "topic_fragment" };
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
  // A verbatim docs heading ("What should I send?", "Where do things stand right now?") is a
  // question the docs answer in a line, and it names none of the program's nouns, so the term
  // list called it chatter and retrieval never ran. Decide silence after retrieval, not before
  // it: a strong passage for this question makes it this program's question. It sits last, so
  // every specific rule above keeps its say, and a strong passage is the bar, so banter stays
  // silent.
  if (!decision.engage && options.addressed && looksLikeQuestion(options.message)) {
    try {
      const knowledge = require("../knowledge");
      const programId =
        options.program && typeof options.program === "object"
          ? (options.program as { id?: string }).id || null
          : (options.program as string | null) || null;
      const probe = knowledge.getEvidenceContext(options.message, programId);
      // The bar is the passage heading, not the retrieval score: a verbatim docs heading
      // scores weakly against the question words left after the stopwords, and that weak
      // score is what kept this case silent. So the heading has to name the question:
      // every content word of the question appears in it. Banter names no heading, so the
      // term list keeps its say on anything the docs do not answer.
      const contentWords = (text: string) => [
        ...new Set(
          String(text || "")
            .toLowerCase()
            .replace(/https?:\/\/\S+/g, " ")
            .replace(/<@[^>]+>/g, " ")
            .replace(/[^a-z0-9\s']/g, " ")
            .split(/\s+/)
            .filter((word) => word.length > 1 && !STOPWORDS.has(word) && !PROGRAM_ALIASES.has(word)),
        ),
      ];
      const asked = contentWords(options.message);
      const headingNames = (heading: string) => {
        const words = new Set(contentWords(heading));
        return asked.length > 0 && asked.every((word) => words.has(word));
      };
      if (probe && probe.passages && probe.passages.length > 0) {
        const named = probe.passages.some((passage: { heading?: string }) => headingNames(passage.heading || ""));
        if (named) {
          log.debug("engagement", "retrieval gate: a passage heading names the question");
          return { engage: true, intent: "support_question", error: null, source: "retrieval_question" };
        }
      }
    } catch (error: unknown) {
      log.debug("engagement", `retrieval gate failed: ${error instanceof Error ? error.message : String(error)}`);
    }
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
  // Both of these are deterministic matches, not guesses: a known FAQ alias and "who leads <program>"
  // name the program by construction, so they count as certain.
  if (lookup.isFaqAlias(message, program)) {
    return { engage: true, intent: "support_question", error: null, source: "faq", confidence: "high" };
  }
  if (isProgramPeopleQuestion(message)) {
    return { engage: true, intent: "support_question", error: null, source: "heuristic", confidence: "high" };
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

export = { conversationContextFor, formatRecent, classify, isIdentityQuestion, looksLikeQuestion, looksTopical };
