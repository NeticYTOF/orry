const { intentProviderOptions } = require("./config");
import llm = require("./llm");
import answer = require("./answer");
import db = require("./db");
import programs = require("./programs");
import log = require("./log");
import type { Program } from "./types";

const { looksLikeCode } = answer;
const recordMetric = db.recordMetric as (...args: unknown[]) => unknown;
const recentUserMessages = db.recentUserMessages as (
  userId: string,
  options: { channel?: string; limit: number },
) => Array<{ text?: string }>;

interface ContextMessageInput {
  text: string;
  isOrry?: boolean;
  userId?: string;
  speaker?: string;
}
interface ContextItem {
  text: string;
  speaker: "human" | "orry" | "other bot";
}
interface ContextResult {
  verdict: string;
  addressedToOrry: boolean;
  directedAtHuman: boolean;
  recentOrryParticipation: boolean;
  programRelevance: string;
  // How sure the gate is that this message really is a program question for Orry. Only "high" can
  // answer a message nobody addressed to him; anything else is silence.
  confidence: string;
  [key: string]: unknown;
}
interface IntentOptions {
  userId?: string | null;
  channel?: string | null;
  history?: string[] | null;
  addressed?: boolean;
  threadMessages?: unknown[];
  recentMessages?: unknown[] | null;
  returnContext?: boolean;
}

// Budget for the visible reply, which is a five-key JSON object (see
// parseContextResult) costing well over 100 tokens. A 20-token cap truncated
// every response mid-object, so parsing always failed and every message came
// back null — which the pipeline reads as "not a program question", i.e. a
// silent bot.
//
// This is NOT a ceiling on thinking. Reasoning runs in a separate budget
// (REASONING_EFFORT) and is not charged against these tokens, so a reasoning
// model can deliberate as long as it wants while the emitted object stays
// small. Verified: include_reasoning:false does not suppress deliberation on
// DeepSeek V4 Flash, so the budget separation is the only lever that works.
const MAX_TOKENS = Math.max(200, Number(process.env.INTENT_MAX_TOKENS) || 2000);
const REASONING_EFFORT = (process.env.INTENT_REASONING_EFFORT || "low") as "max" | "high" | "low";
const MIN_LENGTH = 5;
// Bounded so a slow classifier can never stall a Slack reply. Overridable
// because a self-hosted or cold provider can legitimately exceed 10s — and
// timing out is not a soft failure here: a null intent means the bot stays
// silent on unprompted questions, which looks exactly like "broken".
const TIMEOUT_MS = Math.max(1000, Number(process.env.INTENT_TIMEOUT_MS) || 10000);

// The classifier is ours, and its failing is not the channel deciding to be quiet. One retry with
// a shorter budget recovers a stalled call without doubling the wait; if that also fails the
// caller falls back to the deterministic signals it already has.
const RETRY_TIMEOUT_MS = Math.max(1000, Number(process.env.INTENT_RETRY_TIMEOUT_MS) || 4000);

function isTimeoutError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /timed?\s*out|timeout|etimedout|aborted/i.test(text);
}

async function completeWithRetry(request: Record<string, unknown>): Promise<{ text: string }> {
  try {
    return await llm.complete({ ...request, timeout: TIMEOUT_MS } as Parameters<typeof llm.complete>[0], "intent");
  } catch (error) {
    if (!isTimeoutError(error)) throw error;
    log.warn("intent", `classifier timed out at ${TIMEOUT_MS}ms; retrying once at ${RETRY_TIMEOUT_MS}ms`);
    const out = await llm.complete(
      { ...request, timeout: RETRY_TIMEOUT_MS } as Parameters<typeof llm.complete>[0],
      "intent",
    );
    try {
      recordMetric("intent_timeout_recovered", null, "retry_ok", null);
    } catch (failure) {
      log.debug("intent", "could not record classifier retry recovery");
    }
    return out;
  }
}
const HELP_NEEDED = "HELP_NEEDED";
const CASUAL_CHAT = "CASUAL_CHAT";
const OFF_TOPIC = "OFF_TOPIC";
const BANTER = "BANTER";
const CONTEXT_LIMIT = 8;
const CONTEXT_TEXT_LIMIT = 600;
const PROGRAM_RELEVANCE = new Set(["relevant", "unrelated", "unclear"]);

const HISTORY_LIMIT = 3;

function intentSystemPrompt(
  program: Program | string | null = null,
  { scoped = false, topics = "", addressed = false }: { scoped?: boolean; topics?: string; addressed?: boolean } = {},
): string {
  const name = typeof program === "string" ? program : program?.name || "Hack Club YSWS";

  const scopeRule = scoped
    ? `

There is a third verdict here, because this channel only wants ${name} answers from Orry.

Answer OFF_TOPIC when someone genuinely needs help, but with something completely unrelated to ${name} or building projects for it — school homework, unrelated maths, relationship or life advice, or an unrelated company. Real question, wrong bot. A human in the channel will take it.

OFF_TOPIC covers anything not about this program or Hack Club: general knowledge, news, recipes, homework, life advice, and detailed questions about OTHER YSWSs or other Hack Club programmes - their grants, prizes, deadlines, rules, eligibility, how to apply to them. "Which YSWS gives a sponsor grant?" is OFF_TOPIC: it asks about another programme's details, not about this one.

A question about this programme - building or shipping a project, the docs, Ore, tracks, the shop, shipping, Hackatime, payouts, events, the Hack Club Slack or its tooling - is HELP_NEEDED even when the documentation does not cover it. The bot not knowing the answer is fine; it still replies with a short "not in the docs, ask in the help channel" line, and silence is wrong for it.

A general Hack Club question (the club itself, its Slack, Hackatime in general, its events) is HELP_NEEDED too, answered at a general level - never a detailed account of another programme.

Use HELP_NEEDED when the question is about ${name} itself, hardware/firmware development, testing, simulation, PCB design, code, tooling, or when general program or shop questions are asked inside the ${name} channel (e.g. "where are the docs?", "how do i test my firmware if i don't have hardware yet?", "how do i go to the shop?", "how do i submit?", "when is the deadline?", "where is the site?", "what are the rules?").

Short factual questions about the program's terms and systems are still HELP_NEEDED, even without an explicit request for help (e.g. "what are the tracks?", "what is Ore?", "what's a YSWS?").

Nobody has to address the bot for a question to count: a question about this programme in the channel is HELP_NEEDED whether or not it mentions the bot by name, and whether or not it is aimed at anyone.

Being about this programme is not enough: it has to be a QUESTION. A request to a human, a statement, an announcement or a plan stays CASUAL_CHAT even when it names the programme or the bot's world. "add me to the org", "can someone review my pr", "i need to ship 20 hours this week", "we got 200 people already", "someone should make a trailer" are all CASUAL_CHAT. "what are ores", "when is loadout starting", "where is the docs page" are questions and are HELP_NEEDED.

A question about when this programme starts, opens, closes or its deadline is HELP_NEEDED even though it is phrased as a plain "when is X" line: "when is loadout starting", "when does loadout open", "when is the deadline" are all about this programme.

A question about another programme's own details is OFF_TOPIC: "which ysws gives a sponsor grant", "what does pixl pay", "when does shipship end", "how do i apply to another ysws". They ask about another programme, not this one.

If the message is about building, shipping or the program's own systems but you cannot tell how to answer it, answer HELP_NEEDED. Answer OFF_TOPIC only when it is clearly about something else.`
    : "";

  const topicRule = topics
    ? `

These are the headings of ${name}'s own documentation:
${topics}

A question about something these headings cover, or about a person, character, bot or feature they name, is about ${name}: HELP_NEEDED, however short it is ("who is X?", "whats a Y") and whatever the room was chatting about before it. Sharing an everyday word with a heading is not enough; the question has to be about that thing.${
        addressed
          ? ""
          : ' Nobody addressed Orry here, so a heading is not enough on its own: a question about a person, character or bot counts only when the message itself names which one it means ("who is goose lee", "what does orry do", "who is jerry"). A bare "what is your name" or "where did you come from" aimed at the room is CASUAL_CHAT, however well the docs would answer it.'
      }`
    : "";

  // Orry's own world is in the docs, so a joke about him or Goose Lee looks like a program question.
  // What separates them is what the person wants back.
  const banterRule = `

Answer BANTER when the person is playing around and wants a funny reply, not information. ${
    addressed
      ? 'This message was sent to Orry directly, so any teasing, joking, compliment, insult, dare, small talk, silly request or idle off-topic question with nothing at stake ("what should i eat for dinner") is BANTER, even when it mentions ore, prizes or the program ("gimme ur ore lol", "ur dumb", "i made you", "goose is better than you", "are you rich").'
      : "Nobody tagged Orry, so this is never BANTER: a joke between people, or a joke about Orry or Goose Lee, is CASUAL_CHAT. Banter is only for a message somebody sent to Orry."
  }
What decides it is what the person wants back, not the words they use. If a true answer would help them, it is HELP_NEEDED: "who is goose lee", "why does goose hate orry", "do goose points count as ore", "can i use ai lol". A message that jokes AND asks something real is HELP_NEEDED. Someone who is upset, stuck, rejected, worried or complaining that something is broken is never BANTER. If you cannot tell HELP_NEEDED from BANTER, answer HELP_NEEDED.`;

  const confidenceRule = `

confidence is about the message, not about how well the docs answer it. Answer "high" only when the message itself is unmistakably about ${name} or unmistakably aimed at Orry: it names ${name}, one of its systems, a person or bot that belongs to it, or it is a question only this program's docs could answer. Answer "medium" or "low" for anything you had to infer from the room, the thread or what people were chatting about before, and for anything that would make sense to a stranger who had never heard of ${name}. A message nobody addressed to Orry is "high" only when that one line on its own says it is about ${name}.`;

  return `Reason as long as you need to. Your final JSON object is the only thing that counts, and it must be the shortest correct answer.

Output contract: emit ONLY the JSON object, with no prose, no markdown fence, and no field omitted. Use the shortest true value for every field — booleans rather than explanations, single words rather than phrases. Never restate the question or justify a choice.

You are the gate for orry, a Slack bot in the ${name} channels at Hack Club. Orry replies only when someone is actually asking a question or genuinely waiting for help with their project/code/setup, and stays completely silent otherwise.

You are shown the last few messages from one person, then the ONE message you have to judge. The earlier messages are context only — never judge them. Judge the final message.

The single question you are answering is: **is this person genuinely asking a question or asking the room for help/guidance right now?**

Answer HELP_NEEDED when:
- they are asking an actionable question about ${name}, project rules, guidelines, eligibility, submissions, code debugging, tooling (git, github, hackatime), build setup, or how something works (e.g. "can ii make any kind of project?", "how do i connect hackatime", "why is my build failing with TypeError")
- they are asking about hardware, firmware, testing, simulators/emulators (e.g. Wokwi, QEMU), microcontrollers, PCB design, pinouts, flashing, components, or building their project (e.g. "how do i test my firmware if i don't have hardware yet", "can i simulate this in wokwi", "how do i flash rp2040", "which microcontroller should i use")
- they are asking about the shop, catalogue, items, costs, hours, orders, shipping, or rewards (e.g. "how do i go to the shop", "where is the shop", "can i buy a raspberry pi", "when is the shop open")
- they are reporting their own project/code broken or stuck and asking for troubleshooting
- they are asking for input choosing between project technologies or options ("should i use godot or kaboom for this", "should i use rp2040 or esp32")
- their earlier messages show them actively debugging their project and this continues it ("still getting error 403", "ok that fixed the first bug but now it crashes")
- they were just given help and are asking a follow-up ("where do i put that API key")

Answer CASUAL_CHAT when:
- asking a person to DO something for them - "add me to the org", "invite me", "approve my project", "merge this", "give me access", "send me the link" - is CASUAL_CHAT even when the thing is part of this programme: the bot cannot do it, and it is a request to a human, not a question. A question about how to do it themselves ("how do i join the org?") is HELP_NEEDED
- speaking to or addressing someone else by name or mention (e.g. "ricky i see another bug", "orpheus check this out", "hey @bob") — a request aimed at one person stays CASUAL_CHAT even when it mentions code, a PR or a review ("hey @sam can you review my pr")
- asking about a different program, or a general how-to that is not about ${name} (e.g. "how do i submit my pixl project", "how do i reset my github password")
- venting, complaining, expressing frustration, or cursing about external apps, third-party download timeouts, OS quirks, or internet speed without asking for help with their project (e.g. "went to download taut but the linux download is timing out", "slack is lagging so bad", "my wifi is dead", "arch is driving me crazy")
- thinking out loud, riffing, banter, jokes, hypotheticals ("what if i just used 60 api keys", "imagine if...")
- narrating daily life or what they're doing without asking for help ("gonna go eat dinner", "finally finished my homework")
- opinions, rants, memes, reactions, greetings, thanks, "gg", "lets go", "fr", "w"
- rhetorical complaints with no question or request in them
- side conversations aimed at other specific people in the room
- they already got their answer and are just acknowledging ("ohhh got it thanks")

When someone is merely venting or complaining about something failing (like a random download or third-party tool) without asking how to fix it or asking for help, classify as CASUAL_CHAT.${scopeRule}${topicRule}${banterRule}${confidenceRule}

Return exactly one JSON object with exactly these keys and no markdown:
{"verdict":"${scoped ? "HELP_NEEDED|CASUAL_CHAT|OFF_TOPIC" : "HELP_NEEDED|CASUAL_CHAT"}|BANTER","addressedToOrry":true,"directedAtHuman":false,"recentOrryParticipation":false,"programRelevance":"relevant|unrelated|unclear","confidence":"high|medium|low"}

Context may contain several speakers. Never attribute a human's words to Orry, and never use a human-to-human request as evidence that Orry was asked. Set directedAtHuman true only when the current message is semantically asking another person for their personal experience or response. A factual program question that mentions a person as evidence is not directedAtHuman. Direct Orry targeting is strong evidence for HELP_NEEDED; recent Orry participation is context, not a request by itself. If context is ambiguous or malformed, choose CASUAL_CHAT and programRelevance "unclear".

If the message does not call on Orry by name or mention, answer HELP_NEEDED only when you are sure it is about ${name}. Whatever the lists above say, a general Hack Club question (shipping or reshipping, hour deflation, Hackatime, AI use, eligibility) that could be about any program is CASUAL_CHAT, and so is one that is only probably about ${name}.

When you genuinely cannot tell, choose CASUAL_CHAT. A missed question costs nothing — a human answers it. A reply nobody asked for is noise in the channel.`;
}

function contextMessage(message: unknown): ContextItem | null {
  if (typeof message === "string") return { text: message, speaker: "human" };
  if (!message || typeof message !== "object") return null;
  const value = message as ContextMessageInput;
  if (typeof value.text !== "string" || !value.text.trim()) return null;
  const speaker =
    value.isOrry || value.userId === "orry" || value.speaker === "orry"
      ? "orry"
      : value.speaker === "bot"
        ? "other bot"
        : "human";
  return { text: value.text.trim().slice(0, CONTEXT_TEXT_LIMIT), speaker };
}

function boundedContext(messages: unknown[]): ContextItem[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .slice(-CONTEXT_LIMIT)
    .map(contextMessage)
    .filter((item): item is ContextItem => item !== null);
}

function buildUserPrompt(
  message: string,
  history: unknown[] = [],
  {
    threadMessages = [],
    recentMessages = null,
  }: { threadMessages?: unknown[]; recentMessages?: unknown[] | null } = {},
): string {
  const lines = [];

  const recent = boundedContext(recentMessages || history);
  const thread = boundedContext(threadMessages);
  if (recent.length > 0 || thread.length > 0) {
    if (thread.length > 0) {
      lines.push("Thread context, oldest first (context only):");
      thread.forEach((item, i) => lines.push(`${i + 1}. [${item.speaker}] ${item.text}`));
    }
    if (recent.length > 0) {
      lines.push("Recent channel context, oldest first (context only):");
      recent.forEach((item, i) => lines.push(`${i + 1}. [${item.speaker}] ${item.text}`));
    }
  } else {
    lines.push("They have not said anything recently — no context available.");
  }

  lines.push(
    "",
    "The message to judge (human, not context):",
    `[human] ${String(message).slice(0, CONTEXT_TEXT_LIMIT)}`,
  );
  return lines.join("\n");
}

function extractJsonObject(text: unknown): string | null {
  if (typeof text !== "string") return null;
  let t = text.trim();
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) t = fenced[1].trim();
  if (t[0] !== "{" || t[t.length - 1] !== "}") {
    const first = t.indexOf("{");
    const last = t.lastIndexOf("}");
    if (first === -1 || last <= first) return null;
    t = t.slice(first, last + 1);
  }
  return t;
}

function parseContextResult(text: unknown, { scoped = false }: { scoped?: boolean } = {}): ContextResult | null {
  const json = extractJsonObject(text);
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (_) {
    return null;
  }
  const expected = [
    "addressedToOrry",
    "directedAtHuman",
    "programRelevance",
    "recentOrryParticipation",
    "verdict",
  ].sort();
  // confidence is read when it is there and defaults to "low" when it is not, so an older or
  // truncated reply still parses: the cost of a missing confidence is one silent ambient message,
  // never a confident one.
  const CONFIDENCE = new Set(["high", "medium", "low"]);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => key !== "confidence")
    .sort();
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) return null;
  const verdicts = [HELP_NEEDED, CASUAL_CHAT, BANTER, ...(scoped ? [OFF_TOPIC] : [])];
  if (
    typeof record.verdict !== "string" ||
    !verdicts.includes(record.verdict) ||
    typeof record.addressedToOrry !== "boolean" ||
    typeof record.directedAtHuman !== "boolean" ||
    typeof record.recentOrryParticipation !== "boolean" ||
    typeof record.programRelevance !== "string" ||
    !PROGRAM_RELEVANCE.has(record.programRelevance)
  )
    return null;
  const confidence =
    typeof record.confidence === "string" && CONFIDENCE.has(record.confidence) ? record.confidence : "low";
  return { ...record, confidence } as ContextResult;
}

function enrichContextResult(
  result: ContextResult | null,
  { addressed = false }: { addressed?: boolean } = {},
): (ContextResult & { directedAtOrry: boolean; needsHelp: boolean; shouldAttemptAnswer: boolean }) | null {
  if (!result) return null;
  const directedAtOrry = addressed || result.addressedToOrry === true;
  const directedAtHuman = result.directedAtHuman === true;
  return {
    ...result,
    directedAtOrry,
    directedAtHuman,
    needsHelp: result.verdict === HELP_NEEDED,
    shouldAttemptAnswer: !directedAtHuman && (result.verdict === HELP_NEEDED || directedAtOrry),
  };
}

function normalizeIntentResult(
  result: ContextResult | string | null,
  { addressed = false }: { addressed?: boolean } = {},
) {
  if (!result) return null;
  if (typeof result === "string") {
    return enrichContextResult(
      {
        verdict: result,
        addressedToOrry: addressed,
        directedAtHuman: false,
        recentOrryParticipation: false,
        programRelevance: "unclear",
        confidence: "low",
      },
      { addressed },
    );
  }
  return enrichContextResult(result, { addressed });
}

function historyFor(userId: string | null, channel: string | null, current: string): string[] {
  if (!userId) return [];
  try {
    const rows = recentUserMessages(userId, { channel: channel || undefined, limit: HISTORY_LIMIT + 1 })
      .map((r: { text?: string }) => (r.text || "").trim())
      .filter(Boolean);

    if (rows.length > 0 && current && rows[rows.length - 1] === current.trim()) rows.pop();

    return rows.slice(-HISTORY_LIMIT);
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    log.debug("intent", `history lookup failed: ${error.message}`);
    return [];
  }
}

function topicsFor(program: Program | null): string {
  if (!program?.id) return "";
  try {
    return require("./knowledge").topics(program.id);
  } catch (e) {
    log.debug("intent", `could not read the docs' headings: ${e instanceof Error ? e.message : String(e)}`);
    return "";
  }
}

function scopedFor(program: Program | null, addressed = false): boolean {
  if (addressed) return false;
  if (!program) return false;
  return programs.isProgramScoped(program);
}

async function classifyIntent(
  rawMessage: string,
  program: Program | null = null,
  {
    userId = null,
    channel = null,
    history = null,
    addressed = false,
    threadMessages = [],
    recentMessages = null,
    returnContext = false,
  }: IntentOptions = {},
): Promise<string | ContextResult | null> {
  // A mention is how someone talks to the bot, not part of what they said. Strip the token before
  // anything reads the text, so "@orry what are ores" is judged as "what are ores".
  const message = String(rawMessage || "")
    .replace(/<@[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim(); // The length check has to read the stripped text: it used to sit above the const, so every
  // classification threw "Cannot access 'message' before initialization" and the caller got a null
  // verdict, which dropped the whole channel onto the shape floor.
  if (!message || message.length < MIN_LENGTH) return null;
  const scoped = scopedFor(program, addressed);
  const recent = history || historyFor(userId, channel, message);

  try {
    const request: Record<string, unknown> = {
      ...intentProviderOptions(),
      maxTokens: MAX_TOKENS,
      // Deterministic. Classification is a judgement call with exactly one
      // right answer per message; sampling at 0.3 turned borderline phrasing
      // ("who is the lead org of loadout") into intermittent OFF_TOPIC
      // verdicts that silenced real questions with no error and no retry.
      temperature: 0,
      thinking: { type: "disabled" },
      reasoningEffort: REASONING_EFFORT,
      timeout: TIMEOUT_MS,
      messages: [
        { role: "system", content: intentSystemPrompt(program, { scoped, topics: topicsFor(program), addressed }) },
        { role: "user", content: buildUserPrompt(message, recent, { threadMessages, recentMessages }) },
      ],
      telemetry: { operation: "intent", programId: program?.id || null, channel },
    };
    const { text } = await completeWithRetry(request);

    const parsed = parseContextResult(text, { scoped });
    if (!parsed && typeof text === "string" && text.trim()) {
      log.warn("intent", `unparseable classifier output: ${text.slice(0, 120).replace(/\s+/g, " ")}`);
      try {
        recordMetric(
          "intent_parse_failure",
          null,
          scoped ? "scoped" : "open",
          program && program.id ? program.id : null,
        );
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        log.debug("intent", `could not record classifier parse failure: ${failure.message}`);
      }
    }
    const result = normalizeIntentResult(parsed, { addressed });
    return returnContext ? result : result?.verdict || null;
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    log.error("intent", "classification failed:", error.message);
    try {
      recordMetric("intent_parse_failure", null, "call_failed", program && program.id ? program.id : null);
    } catch (failure) {
      const detail = failure instanceof Error ? failure : new Error(String(failure));
      log.debug("intent", `could not record classifier failure: ${detail.message}`);
    }
    return null;
  }
}

const REACTION_ONLY = new Set(
  (
    "lol lmao lmfao lmaoo lmaooo rofl haha hahaha hehe ok okay okey k kk yeah yea ye yep yup nah nope no yes" +
    " same fr frfr ngl bruh bro yo hi hey hello sup wsg gm gn ty thx thanks tysm np gg ggs w l true real" +
    " nice cool sick based goated damn oof rip wow yay lets go letsgo bet sheesh finally done exactly this"
  ).split(" "),
);

function stripDecoration(text: string): string {
  return (text || "")
    .replace(/:[a-z0-9_+-]+:/gi, " ")
    .replace(/<[@#!][^>]+>/g, " ")
    .replace(/<https?:\/\/[^>]+>/gi, " ")
    .trim();
}

function normalizeReaction(text: string): string {
  return stripDecoration(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function worthClassifying(text: string): boolean {
  const raw = (text || "").trim();
  if (!raw) return false;
  if (looksLikeCode(raw)) return true;

  const stripped = stripDecoration(raw);
  if (stripped.length < MIN_LENGTH) return false;

  const normalized = normalizeReaction(raw);
  if (!normalized) return false;
  if (REACTION_ONLY.has(normalized)) return false;
  const words = normalized.split(" ");
  if (words.length <= 3 && words.every((w) => REACTION_ONLY.has(w))) return false;

  return true;
}

const PROBLEM_WORD =
  /\b(?:broke|broken|breaks|breaking|error|errors|fail(?:s|ed|ing)?|stuck|bug|bugged|issue|crash(?:ed|ing|es)?|glitch\w*|not working|no idea|confused)\b/i;

const BROKEN_VERB =
  /\b(?:wont|won't|cant|can't|doesnt|doesn't|isnt|isn't|didnt|didn't|not)\s+(?:\w+\s+){0,2}(?:work|works|working|load|loads|loading|run|runs|running|build|building|open|opening|start|starting|render|rendering|show|showing|display|appear|appearing|find|connect|connecting|compile|compiling|save|saving|export|launch|install|update|sync|respond|responding|recognize|detect)\b/i;

const ASK_SHAPE =
  /\?|\b(?:how|what|where|why|which|when|who)\b[^.!?]{0,30}\b(?:do|does|did|can|should|would|is|are|to)\b|\b(?:should|can|could|do) i\b|\banyone know\b|\bdoes anyone\b|\bis there a way\b|\bhow to\b|\bhelp\b/i;

const MIN_REQUEST_WORDS = 3;

function wordCount(text: string): number {
  return text.split(/\s+/).length;
}

function looksLikeHelpRequest(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  if (looksLikeCode(t)) return true;
  if (wordCount(t) < MIN_REQUEST_WORDS) return false;
  return PROBLEM_WORD.test(t) || BROKEN_VERB.test(t) || ASK_SHAPE.test(t);
}

const api = {
  classifyIntent,
  classifyIntentContext: async (message: string, program: Program | null = null, options: IntentOptions = {}) => {
    const result =
      api.classifyIntent !== classifyIntent
        ? await api.classifyIntent(message, program, options)
        : await classifyIntent(message, program, { ...options, returnContext: true });
    return normalizeIntentResult(result, options);
  },
  parseContextResult,
  enrichContextResult,
  normalizeIntentResult,
  intentSystemPrompt,
  buildUserPrompt,
  scopedFor,
  worthClassifying,
  looksLikeHelpRequest,
  HISTORY_LIMIT,
  CONTEXT_LIMIT,
  HELP_NEEDED,
  CASUAL_CHAT,
  OFF_TOPIC,
  BANTER,
};

export = api;
