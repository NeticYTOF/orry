import type { ChannelRole } from "../types";

const PROGRAM_INTENTS = new Set(["support_question", "direct_program_question", "ambiguous_followup"]);
const GENERAL_INTENTS = new Set(["addressed_general_request", "addressed_smalltalk"]);
const CHAT_INTENTS = new Set([...GENERAL_INTENTS, "human_conversation", "unrelated_chatter"]);
// The acknowledgement class. Kept as whole words, so "nice work on the docs" is not an ack while
// "nice" on its own is. Emoji and Slack emoji names are stripped before the test, so a message
// that is only emoji counts as an ack.
const ACK_WORDS = new Set([
  "done", "ok", "okay", "k", "cool", "nice", "thanks", "thank", "you", "ty", "thx", "lol",
  "lmao", "rofl", "got", "it", "sure", "yes", "yeah", "yep", "yea", "no", "nope", "+1",
]);
function ackOnly(text: string): boolean {
  const cleaned = String(text || "")
    .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ")
    .replace(/:[a-z0-9_+-]+:/gi, " ")
    .replace(/[^a-z0-9+\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  // An empty question is not an ack: a message that was only a mention is handled by the mention
  // branches, and ackOnly must not decide it here. Emoji-only text does count.
  if (!cleaned) return String(text || "").replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, "").trim().length > 0;
  const words = cleaned.split(" ").filter(Boolean);
  return words.length > 0 && words.every((word) => ACK_WORDS.has(word));
}
// Greetings and thanks to Orry are addressed, but they ask nothing.
const NOT_A_QUESTION = new Set(["human_conversation", "unrelated_chatter", "addressed_smalltalk"]);
interface EngagementSettings {
  enabled?: boolean;
  mentionReplies?: boolean;
  generalMentionChat?: boolean;
  ambientProgramReplies?: boolean;
  // What an unaddressed, ungrounded program question gets in a main channel.
  ambientUncertainReply?: string;
}
const AMBIENT_UNCERTAIN_REPLIES = ["silent", "reply"] as const;
type AmbientUncertainReply = (typeof AMBIENT_UNCERTAIN_REPLIES)[number];
interface EngagementResult {
  intent?: string | null;
  engage?: boolean;
  error?: string | null;
}
interface PlanOptions {
  role: ChannelRole;
  settings?: EngagementSettings | null;
  question?: string;
  // The thread the message belongs to, when there is one: a follow-up can carry its subject
  // there instead of in its own words.
  threadText?: string;
  addressed?: boolean;
  addressedHow?: string;
  engagement?: EngagementResult | null;
}
type MessageKind = "program" | "general";
type FinalAction = "reply" | "reply_chat" | "uncertain" | "brief" | "silence_ambient" | "silence";
interface FinalActionOptions {
  // Whether the message asks about the program at all: a refusal only makes sense if it does.
  topical?: boolean;
  role: ChannelRole;
  settings?: EngagementSettings | null;
  addressed?: boolean;
  kind?: MessageKind;
  grounded?: boolean;
  hasAnswer?: boolean;
  unclear?: boolean;
  noEscalate?: boolean;
  requireGrounded?: boolean;
}

// Why an addressed message (mention, thread reply, DM) gets no reply, or null
// when the classifier called it a question. A classifier error is silence too:
// better an unanswered question than a guess posted at someone.
// Another programme's own details, named in a message: not this bot's to answer, even when someone
// mentions it directly.
// Deliberately dumb, and the reason it exists is that it must not depend on a provider: a message is
// question shaped when it ends in a question mark or opens with a question word.
function questionShaped(text: string) {
  const t = String(text || "").replace(/<@[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (/\?/.test(t)) return true;
  if (/^(?:what|whats|who|whos|when|whens|where|wheres|why|whys|how|hows|which|is|are|was|were|can|could|do|does|did|should|will|would|any)\b/i.test(
    t,
  ))
    return true;
  return (
    /\b(?:how|what|where|when|why|who|which)\s+(?:do|does|did|can|could|should|would|will)\s+(?:i|we|you|they)\b/i.test(t) ||
    /\b(?:can|could|should|do|does|did|is|are|will|would)\s+(?:i|we|you)\b/i.test(t)
  );
}

// The nouns this program owns. A question only reaches the answer path when one of them is in the
// words, because question shape alone is not a Loadout question: "why are we sleeping", "who else
// is up" and "why is it so quiet" are all questions with no subject, and being posted in the
// Loadout channel does not give them one.
const PROGRAM_SUBJECT =
  /\b(?:loadout|orry|ysws|hack\s*club|ores?|xp|toolbelts?|tracks?|levels?|lv\.?\s?\d+|prizes?|gear|shop|catalog|discounts?|ship(?:ping|ped|s)?|submissions?|submit(?:ting)?|projects?|hours?|reviews?|reviewers?|drafts?|deadlines?|eligib\w*|applications?|themes?|research\s+mode|bount(?:y|ies)|orgs?|organi[sz]ers?|jerry|fazin|netic|kernel|hardware|compute|systems)\b/i;
function programSubject(text: string) {
  return PROGRAM_SUBJECT.test(String(text || ""));
}

function namesAnotherProgramme(text: string) {
  return /\b(?:ysws|pixl|necrotic|horizon|masked)\b/i.test(String(text || ""));
}

function addressedSilence(e: EngagementResult, text = ""): string | null {
  // The split is addressed versus ambient, not on-topic versus off-topic. A person who typed at
  // Orry always gets something back: the answer, one short human line, or one short line saying it
  // cannot answer and where to ask. Ambient chatter never reaches this function and stays silent.
  void e;
  void text;
  return null;
}

// Someone checking that the bot is alive ("helo?", "you good?", "you there?") is the one ping
// that silence makes worse: they are testing whether it is broken. A greeting or a thanks is not
// a question and still gets nothing.
function aliveCheck(text: string) {
  const t = String(text || "");
  // A question mark is the signal: the ping is asking something, whether it is "helo?" or "who is
  // the best co org?". A greeting or a thanks without one is not a question and still gets nothing.
  return /\?/.test(t);
}
// A message about a different program is not a Loadout question. Orry speaks for Loadout, so it
// stays out of other programs rather than answering or declining them.
const OTHER_PROGRAMS = /\b(?:pixl|necrotic|horizon)\b/i;
function otherProgramOnly(text: string) {
  const t = String(text || "");
  return OTHER_PROGRAMS.test(t) && !/\b(?:loadout|orry)\b/i.test(t);
}
// Naming Loadout and asking something is the signal, whatever the classifier called it. Someone
// who asks a question about the program by name in the channel gets an honest decline rather than
// nothing; chatter with no question and no program name still gets nothing.
function namedProgramQuestion(text: string) {
  const t = String(text || "");
  return /\?/.test(t) && /\bloadout\b/i.test(t);
}
function planEngagement({
  role,
  settings,
  addressed = false,
  addressedHow = "mention",
  engagement,
  question = "",
  threadText = "",
}: PlanOptions) {
  const e = engagement || {};
  if (role === "none") return { proceed: false, reason: "unclaimed_channel" };
  // An acknowledgement is not a conversation opener. "done", "ok", "lol", a lone emoji: these are
  // someone closing a loop or reacting, and answering them is what makes a bot read as listening
  // for its name instead of reading the room. This sits above every other branch, so an ack is
  // silent even when it is a mention, a thread reply or a DM.
  // An ack is only silence when nobody addressed the bot: "done" or "lol" aimed at it is an
  // invitation to say something short back, and a mention that hears nothing reads as broken.
  if (!addressed && ackOnly(question)) return { proceed: false, reason: "acknowledgement" };

  // Orry answers questions and nothing else. Wherever the gate cannot tell
  // (classifier error), or the message is not a question, it says nothing.
  if (role === "dm") {
    const silent = addressedSilence(e, question);
    if (silent) return { proceed: false, reason: `dm_${silent}` };
    return { proceed: true, kind: CHAT_INTENTS.has(e.intent ?? "") ? "general" : "program", reason: "dm" };
  }

  if (!settings || settings.enabled === false) return { proceed: false, reason: `${role}_disabled` };
  // The other-program scope test used to sit here; the decision model's verdict carries relevance now.

  if (role === "main" || role === "organizer") {
    if (addressed) {
      if (settings.mentionReplies === false) return { proceed: false, reason: "mention_replies_off" };
      const silent = addressedSilence(e, question);
      // Someone typed at the bot on purpose. That is a reply whatever the content was, with one
      // exception: another programme's details are not this bot's business even when it is pinged.
      if (addressedHow === "mention" && !(e.intent === "unrelated_chatter" && namesAnotherProgramme(question))) {
        // A mention that names something the program owns is a program question the classifier
        // misread as chat, not a chat reply: "@orry what are toolbelts" got "no idea on that one,
        // sorry - that is outside what i know" because the brief path answered before the docs
        // were ever consulted.
        // An addressed chat message gets a reply in the bot's own voice, not the old deflect line:
        // a bot people talk to answers "lol" with a line, and the docs path is only for questions
        // the program's own sources answer.
        if (CHAT_INTENTS.has(e.intent ?? "") && !programSubject(question))
          return { proceed: true, kind: "general", reason: "mention_chat" };
        // A mention that does name the program goes down the program path. Left to fall through it
        // was read as general chat and silenced: "@orry which ysws gives sponsor grant" got no reply
        // at all, which is the one thing a mention must never get.
        const asked = String(question || "").replace(/^\s*(?:hey|hi|hello|yo)?[,\s]*(?:orry|loadout\s+bot|bot)\b[,\s]*/i, "");
        if (programSubject(question) && !questionShaped(asked) && !questionShaped(question))
          return { proceed: true, kind: "general", reason: "mention_program_chat" };
        if (programSubject(question)) return { proceed: true, kind: "program", reason: "mention_program_question" };
      }
      // A thread reply that names something the program owns is a program question even when the
      // classifier read the whole thread as banter: inside a bot-banter thread "who is Jerry" got
      // "no idea on that one, sorry" twice and the organizer answer the third time, because the
      // program-subject rescue above only ran for top-level mentions. The message names the
      // program and asks; that is the program path, whatever the thread was about.
      if (addressedHow !== "mention" && programSubject(question) && questionShaped(question))
        return { proceed: true, kind: "program", reason: "thread_program_question" };
      // A message aimed at the bot that is not shaped like a question is conversation, whatever the
      // classifier called it: "lol" and "you're dumb" got the deflect line or silence because the
      // chat branch only fired for a recognised chat intent, and a classifier miss fell through to
      // the docs path. The docs path is for asks; anything else aimed at the bot is chat.
      // The message has to have words in it: an empty question is nothing to answer, and it used to
      // fall through to the older branches where the reason is addressed_general.
      if (
        String(question || "").trim() &&
        !programSubject(question) &&
        !questionShaped(question) &&
        settings.generalMentionChat !== false
      )
        return { proceed: true, kind: "general", reason: `${addressedHow}_chat` };
      if (silent === "chatter" && aliveCheck(question)) return { proceed: true, kind: "general", reason: "addressed_alive_check" };
      if (silent) return { proceed: false, reason: silent === "chatter" ? `${addressedHow}_chatter` : silent };
      if (CHAT_INTENTS.has(e.intent ?? "") && settings.generalMentionChat === false) {
        // General chat off stops the model's chat answer, not the reply to someone who spoke to
        // Orry by name: the short line still goes out.
        return { proceed: true, kind: "brief", reason: "general_chat_off" };
      }
      if (CHAT_INTENTS.has(e.intent ?? "") && settings.generalMentionChat !== false) {
        return { proceed: true, kind: "general", reason: "addressed_general" };
      }
      return { proceed: true, kind: "program", reason: "addressed_program" };
    }
    // Ambient is not silence any more: nobody aimed at the bot and they still wanted the answer.
    // The decision model decides relevance, so its program verdict proceeds and its chatter verdict
    // stays quiet. The hardcoded named-program-question test that used to decide this is gone.
    if (
      PROGRAM_INTENTS.has(e.intent ?? "") &&
      questionShaped(question) &&
      (programSubject(question) || programSubject(threadText))
    )
      return { proceed: true, kind: "program", reason: "ambient_program_question" };
    // The classifier is a provider call and it does go down. When it does, a question in the channel
    // still gets its retrieval attempt instead of silence: the shape test is the floor under the
    // classifier, and the answer path declines honestly when the docs have nothing.
    // The provider being down used to make question shape the whole test, and "why we sleeping??"
    // was answered with the program's status. Shape is the floor, not the decision: the message,
    // or the thread it belongs to, has to name something this program is about.
    if (e.error && questionShaped(question) && (programSubject(question) || programSubject(threadText)))
      return { proceed: true, kind: "program", reason: "classifier_unavailable_subject" };
    if (e.error && questionShaped(question)) return { proceed: false, reason: "ambient_question_no_subject" };
    return { proceed: false, reason: "ambient_chatter" };
  }

  if (addressed) {
    const silent = addressedSilence(e, question);
    if (silent === "chatter" && aliveCheck(question)) return { proceed: true, kind: "general", support: false, reason: "addressed_alive_check" };
    if (silent) return { proceed: false, reason: silent === "chatter" ? `${addressedHow}_chatter` : silent };
    if (CHAT_INTENTS.has(e.intent ?? ""))
      return { proceed: true, kind: "general", support: false, reason: "addressed_general" };
    return { proceed: true, kind: "program", support: true, reason: "addressed_support" };
  }
  // A help channel is where people ask without addressing anyone, so an ambient program question
  // there still gets its answer; the silence rule is for channels where people talk to each other.
  if (namedProgramQuestion(question)) return { proceed: true, kind: "program", support: true, reason: "ambient_named_program_question" };
  if (e.error) return { proceed: false, reason: "classifier_error_silent" };
  if (e.engage && PROGRAM_INTENTS.has(e.intent ?? ""))
    return { proceed: true, kind: "program", support: true, reason: "help_support" };
  return { proceed: false, reason: "help_chatter" };
}

// The program's setting wins; otherwise the deployment default from config
// (ORRY_AMBIENT_UNCERTAIN_REPLY). Anything unrecognised means the quiet default.
function configuredAmbientDefault(): unknown {
  try {
    return require("../config").config?.ambientUncertainReply;
  } catch (_error: unknown) {
    return undefined;
  }
}

function ambientUncertainMode(settings: EngagementSettings | null | undefined): AmbientUncertainReply {
  const raw = settings?.ambientUncertainReply ?? configuredAmbientDefault();
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  // "react" was the old default, from when an ambient miss got a thinking_face
  // reaction. Orry no longer adds reactions, so it means the quiet outcome now.
  if (value === "react") return "silent";
  return (AMBIENT_UNCERTAIN_REPLIES as readonly string[]).includes(value) ? (value as AmbientUncertainReply) : "silent";
}

function finalAction({
  role,
  settings,
  addressed = false,
  kind = "program",
  grounded = false,
  hasAnswer = false,
  unclear = false,
  noEscalate = false,
  requireGrounded = false,
  topical = true,
  namesProgram = true,
}: FinalActionOptions): FinalAction {
  if (grounded) return "reply";
  // A message the decision model called related to the program gets a line even when the docs do
  // not cover it: a short "not in the docs, ask in the help channel" is the floor, and silence is
  // only for chatter that is not about the program at all. "which ysws gives sponsor grant" going
  // silent was this rule being broken by the ambient branch below.
  // Relevance decides, addressed or not: a related question gets a line even when the docs do not
  // cover it, and an unrelated one is silence however it was aimed. The old "addressed is never
  // silence / ambient is silence" pair is gone, because nobody aimed at the bot in the ambient
  // cases either and they still wanted the answer.
  // An addressed chat message that has an answer gets it, before the ambient rules below. The
  // kind !== program line was written to keep unaddressed chat quiet, and it silenced the
  // addressed case too: "@orry how is the mine today" reached the conversational path, produced a
  // reply, and was dropped here.
  // An addressed chat message always gets a line, whether or not the model produced one: "lol"
  // aimed at the bot is an invitation, and a model that returns nothing is not a reason to stay
  // quiet at someone who spoke to it.
  if (addressed && kind === "general") return "reply_chat";
  if (kind !== "program" && role !== "dm") return "silence_ambient";
  // An ambient message that names nothing the program owns is not the program's question, however
  // the classifier read it: "is it overkill to make a torrent engine for a streaming service?" was
  // called a support question because the classifier is scoped to this channel, and the channel is
  // not a subject. Silence is the answer to a general question in a program channel.
  if (!addressed && !topical) return "silence_ambient";
  if (!addressed) return "uncertain";

  if (kind === "general" && hasAnswer && !unclear) return "reply_chat";

  const talk = addressed && hasAnswer && !unclear && !requireGrounded && settings?.generalMentionChat !== false;

  if (role === "dm") return talk ? "reply_chat" : "uncertain";

  const s = settings || {};
  if (talk) return "reply_chat";
  // A refusal is an answer about the program: "I can't confirm that" only makes sense when
  // the message was asking about the program in the first place. An addressed question that
  // names nothing of the program's ("can you write me a python script?") got its retrieval
  // attempt, retrieval came back empty, and then a refusal shipped on it - which is the
  // offtopic rule failing about three runs in five. Silence is the right outcome there.
  // A person who pings the bot and gets nothing thinks it is broken. A non-program ask
  // addressed to Orry gets a short human non-answer, not a docs-style refusal and not silence.
  if (addressed) return topical ? "uncertain" : "brief";
  // Not addressed and naming nothing of the program's: nothing is posted at all, whatever the
  // kind says. real-6 style banter stays quiet in a channel.
  if (!topical || !namesProgram) return "silence_ambient";
  // A program question the corpus cannot answer, asked in a busy main channel
  // nobody addressed the bot in. It stays quiet and Orry adds no reaction; the
  // only choice the setting offers is that quiet, or the public "not confirmed
  // yet" line.
  if (kind === "program") {
    return ambientUncertainMode(s) === "reply" ? "uncertain" : "silence_ambient";
  }
  return "silence";
}

export = { planEngagement, finalAction, programSubject };
