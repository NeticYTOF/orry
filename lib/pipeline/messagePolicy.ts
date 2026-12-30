import type { ChannelRole } from "../types";

const PROGRAM_INTENTS = new Set(["support_question", "direct_program_question", "ambiguous_followup"]);
const GENERAL_INTENTS = new Set(["addressed_general_request", "addressed_smalltalk"]);
const CHAT_INTENTS = new Set([...GENERAL_INTENTS, "human_conversation", "unrelated_chatter"]);
// The acknowledgement class. Kept as whole words, so "nice work on the docs" is not an ack while
// "nice" on its own is. Emoji and Slack emoji names are stripped before the test, so a message
// that is only emoji counts as an ack.
const ACK_WORDS = new Set([
  "done",
  "ok",
  "okay",
  "k",
  "cool",
  "nice",
  "thanks",
  "thank",
  "you",
  "ty",
  "thx",
  "lol",
  "lmao",
  "rofl",
  "got",
  "it",
  "sure",
  "yes",
  "yeah",
  "yep",
  "yea",
  "no",
  "nope",
  "+1",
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
  if (!cleaned)
    return (
      String(text || "")
        .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, "")
        .trim().length > 0
    );
  const words = cleaned.split(" ").filter(Boolean);
  return words.length > 0 && words.every((word) => ACK_WORDS.has(word));
}
interface EngagementSettings {
  enabled?: boolean;
  mentionReplies?: boolean;
  generalMentionChat?: boolean;
  ambientProgramReplies?: boolean;
}
interface EngagementResult {
  intent?: string | null;
  engage?: boolean;
  error?: string | null;
  // The decision model's own certainty that this is a program question. Only "high" can answer a
  // message nobody addressed to Orry.
  confidence?: string | null;
}
interface PlanOptions {
  role: ChannelRole;
  settings?: EngagementSettings | null;
  question?: string;
  // The thread the message belongs to, when there is one: a follow-up can carry its subject
  // there instead of in its own words.
  threadText?: string;
  // True when the message sits in a thread Orry has already spoken in: with the classifier down
  // that is the one deterministic signal that a question there is meant for him.
  botInThread?: boolean;
  // True when a bot other than Orry has spoken in this thread. That thread is somebody else's
  // conversation: an unaddressed message in it is not Orry's to answer.
  otherBotInThread?: boolean;
  programId?: string | null;
  addressed?: boolean;
  addressedHow?: string;
  engagement?: EngagementResult | null;
}
type MessageKind = "program" | "general";
type FinalAction = "reply" | "reply_chat" | "uncertain" | "brief" | "silence_ambient" | "silence";
interface FinalActionOptions {
  // Whether the message asks about the program at all: a refusal only makes sense if it does.
  topical?: boolean;
  // The message itself, for the questions whose wording decides the action (the win class).
  question?: string;
  role: ChannelRole;
  settings?: EngagementSettings | null;
  addressed?: boolean;
  kind?: MessageKind;
  grounded?: boolean;
  hasAnswer?: boolean;
  unclear?: boolean;
  // The answer model's own verdict that an unaddressed message is not for Orry.
  notOurs?: boolean;
  requireGrounded?: boolean;
}

// Deliberately dumb, and the reason it exists is that it must not depend on a provider: a message is
// question shaped when it ends in a question mark or opens with a question word.
function questionShaped(text: string) {
  const t = String(text || "")
    .replace(/<@[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return false;
  if (/\?/.test(t)) return true;
  // A request for an explanation is a question without the mark.
  if (
    /^(?:(?:please|pls|can you|could you)\s+)?(?:explain|describe|tell (?:me|us) (?:about|how|what|why|when|where|who))\b/i.test(
      t,
    )
  )
    return true;
  if (
    /^(?:what|whats|who|whos|when|whens|where|wheres|why|whys|how|hows|which|is|are|was|were|can|could|do|does|did|should|will|would|any)\b/i.test(
      t,
    )
  )
    return true;
  return (
    /\b(?:how|what|where|when|why|who|which)\s+(?:do|does|did|can|could|should|would|will)\s+(?:i|we|you|they)\b/i.test(
      t,
    ) || /\b(?:can|could|should|do|does|did|is|are|will|would)\s+(?:i|we|you)\b/i.test(t)
  );
}

// The nouns this program owns. They decide relevance only when the classifier gave no verdict, and
// whether a question the docs miss is worth an "I don't have that one". They never overrule a
// verdict: no list holds every word people ask with, and "can i use ai" and "when does it start" went
// unanswered because theirs were not in it.
const PROGRAM_SUBJECT =
  /\b(?:loadout|orry|ysws|hack\s*club|ores?|bolts?|points?|requisitions?|custom\s+orders?|xp|toolbelts?|tracks?|levels?|lv\.?\s?\d+|prizes?|gear|shop|catalog|discounts?|ship(?:ping|ped|s)?|submissions?|submit(?:ting)?|projects?|hours?|reviews?|reviewers?|drafts?|deadlines?|eligib\w*|applications?|themes?|research\s+mode|bount(?:y|ies)|orgs?|organi[sz]ers?|jerry|fazin|netic|kernel|hardware|compute|systems|events?|rsvp|hackatime|cad|enclosures?|pcbs?|firmware|wokwi|journal|milestones?|ai\s*cap|researchers?)\b/i;
// The win question has no answer anywhere in the docs, and every wording of it was answered with
// something: the chat line, an improvised Ore explanation, or "Assuming you mean...". Aarav, 23 Dec:
// nothing goes out for it. This is the class, not one phrasing.
const ASKS_HOW_TO_WIN =
  /\bhow (?:do|can|could|would|does) (?:i|you|we|one|someone|u) win\b|\bhow to win\b|\bwhat(?:'s|s| is) the (?:win condition|way to win|point of winning)\b|\bhow (?:do|can) (?:i|you) come first\b/i;
function asksHowToWin(text: string) {
  return ASKS_HOW_TO_WIN.test(String(text || ""));
}

function programSubject(text: string) {
  return PROGRAM_SUBJECT.test(String(text || ""));
}

// PROGRAM_SUBJECT is Loadout's vocabulary. Another program's words are not in it, so for any other
// program an ambient message is left to the classifier's verdict.
// A bare "how do i do this" names nothing under any program.
const BARE_ASK =
  /^\W*(?:how|what|why|where|when)(?:\s+(?:do|can|could|should|would|is|are|i|we|you|about))*\s+(?:this|that|it)\W*$/i;
function inScope(text: string, programId: string | null = null) {
  if (programId && programId !== "loadout" && programId !== "shared")
    return Boolean(String(text || "").trim()) && !BARE_ASK.test(text);
  return programSubject(text);
}

// Another programme's own details, named in a message: not this bot's to answer, even when someone
// mentions it directly.
function namesAnotherProgramme(text: string) {
  return /\b(?:ysws|pixl|necrotic|horizon|masked)\b/i.test(String(text || ""));
}

// Naming Loadout and asking something is the signal, whatever the classifier called it. Someone
// who asks a question about the program by name in the channel gets an honest decline rather than
// nothing; chatter with no question and no program name still gets nothing.
function namedProgramQuestion(text: string) {
  const t = String(text || "");
  return /\?/.test(t) && /\bloadout\b/i.test(t);
}
// Someone is playing with Orry. Spoken to, he plays back. Not spoken to, he only joins in on a question
// about himself or Goose Lee in the main channel: a help channel is for help, and a remark is not an
// invitation.
function planBanter({ role, settings, addressed }: PlanOptions) {
  const joke = { proceed: true, kind: "general", banter: true, reason: "banter" };
  if (role === "dm") return joke;
  if (!settings || settings.enabled === false) return { proceed: false, reason: `${role}_disabled` };
  if (addressed) {
    if (settings.mentionReplies === false) return { proceed: false, reason: "mention_replies_off" };
    if (settings.generalMentionChat === false) return { proceed: true, kind: "brief", reason: "general_chat_off" };
    return joke;
  }
  // Aarav, 31 Dec: banter never decides on its own that a message is worth a reply. Unasked banter
  // is silence here, and banter only runs as a second layer on a message the decision model already
  // decided to answer. Before this, an unaddressed joke in #loadout could get a persona line back
  // on the program's ai-answers setting alone, which is how it ended up joking inside other
  // people's conversations.
  return { proceed: false, reason: "ambient_banter_off" };
}

function planEngagement({
  role,
  settings,
  addressed = false,
  addressedHow = "mention",
  engagement,
  question = "",
  threadText = "",
  botInThread = false,
  otherBotInThread = false,
  programId = null,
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

  // Aarav, 23 Dec: the win question is not answered in any wording, and the class goes silent
  // rather than the phrasing. finalAction enforces it at the end of the pipeline as well, but
  // deciding it here means the classifier is never consulted for a message that will be silenced
  // anyway, and the log records asks_how_to_win instead of a generic silence. This runs in the
  // early gate before classification, so the answer cannot depend on how the classifier read it.
  if (asksHowToWin(question)) return { proceed: false, reason: "asks_how_to_win" };

  if (e.intent === "banter") return planBanter({ role, settings, addressed, question });

  // Orry answers questions and nothing else. Wherever the gate cannot tell
  // (classifier error), or the message is not a question, it says nothing.
  if (role === "dm") {
    return { proceed: true, kind: CHAT_INTENTS.has(e.intent ?? "") ? "general" : "program", reason: "dm" };
  }

  if (!settings || settings.enabled === false) return { proceed: false, reason: `${role}_disabled` };

  if (role === "main" || role === "organizer") {
    if (addressed) {
      if (settings.mentionReplies === false) return { proceed: false, reason: "mention_replies_off" };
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
        if (settings.generalMentionChat !== false && CHAT_INTENTS.has(e.intent ?? "") && !programSubject(question))
          return { proceed: true, kind: "general", reason: "mention_chat" };
        // A mention that does name the program goes down the program path. Left to fall through it
        // was read as general chat and silenced: "@orry which ysws gives sponsor grant" got no reply
        // at all, which is the one thing a mention must never get.
        const asked = String(question || "").replace(
          /^\s*(?:hey|hi|hello|yo)?[,\s]*(?:orry|loadout\s+bot|bot)\b[,\s]*/i,
          "",
        );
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
    if (settings.ambientProgramReplies === false) return { proceed: false, reason: "ambient_off" };
    // Ambient is not silence any more: nobody aimed at the bot and they still wanted the answer.
    // The decision model decides relevance, so its program verdict proceeds and its chatter verdict
    // does not. If it is wrong about "why are we sleeping", the docs do not support an answer and
    // finalAction keeps a question that names nothing of the program's silent.
    if (
      PROGRAM_INTENTS.has(e.intent ?? "") &&
      questionShaped(question) &&
      // Aarav, 31 Dec: nobody addressed this, so it is answered only when it is clearly the
      // program's question. Either the decision model is certain, or the message itself names
      // something the program owns ("what are the tracks", "how do i ship"). Anything else -
      // banter, someone else's conversation, a question that would make sense about any bot - is
      // silence. A verdict with no confidence attached counts as borderline.
      (e.confidence === "high" || programSubject(question)) &&
      // Another bot is already talking in this thread. That is that bot's conversation, not Orry's.
      !otherBotInThread &&
      (!BARE_ASK.test(question) || inScope(threadText, programId))
    )
      return { proceed: true, kind: "program", reason: "ambient_program_question" };
    // No verdict, no reply. A fallback that answered anything naming the program spoke up on
    // "is netic a clanker?" the one time the classifier timed out.
    if (e.error) {
      if (botInThread && !otherBotInThread && questionShaped(question))
        return { proceed: true, kind: "program", reason: "classifier_error_thread_reply" };
      return { proceed: false, reason: "classifier_unavailable" };
    }
    return { proceed: false, reason: "ambient_chatter" };
  }

  if (addressed) {
    if (CHAT_INTENTS.has(e.intent ?? ""))
      return { proceed: true, kind: "general", support: false, reason: "addressed_general" };
    return { proceed: true, kind: "program", support: true, reason: "addressed_support" };
  }
  // A help channel is where people ask without addressing anyone, so an ambient program question
  // there still gets its answer; the silence rule is for channels where people talk to each other.
  if (namedProgramQuestion(question))
    return { proceed: true, kind: "program", support: true, reason: "ambient_named_program_question" };
  if (e.error) {
    if (botInThread && !otherBotInThread && questionShaped(question))
      return { proceed: true, kind: "program", reason: "classifier_error_thread_reply" };
    return { proceed: false, reason: "classifier_error_silent" };
  }
  if (e.engage && PROGRAM_INTENTS.has(e.intent ?? ""))
    return { proceed: true, kind: "program", support: true, reason: "help_support" };
  return { proceed: false, reason: "help_chatter" };
}

function finalAction({
  role,
  settings,
  addressed = false,
  kind = "program",
  grounded = false,
  hasAnswer = false,
  unclear = false,
  requireGrounded = false,
  topical = true,
  notOurs = false,
  question = "",
}: FinalActionOptions): FinalAction {
  // Aarav, 23 Dec: the win question is not answered in any wording. "how do i win", "how do i win
  // loadout" and "how can you win" all went out in some form; the class goes silent, not the phrasing.
  if (asksHowToWin(question)) return "silence";
  // Two yeses are needed to speak unasked: the classifier's, then the answer model's.
  if (notOurs && !addressed) return "silence_ambient";
  if (grounded) return "reply";
  // An addressed chat message always gets a line, whether or not the model produced one: "lol"
  // aimed at the bot is an invitation, and a model that returns nothing is not a reason to stay
  // quiet at someone who spoke to it.
  if (addressed && kind === "general") return "reply_chat";
  if (kind !== "program" && role !== "dm") return "silence_ambient";
  // Nobody asked Orry, and it has nothing to say. In the main channel that is silence: "are orgs not
  // allowed to participate?" got "I don't have that one", which only interrupts people who can
  // answer. A help channel is where people wait for an answer, so a question about the program still
  // gets the line there.
  if (!addressed) return topical && role === "help" ? "uncertain" : "silence_ambient";

  // An improvised answer to a question that names nothing the program owns is not an answer, it is
  // the model guessing at something the docs never covered. "how do i win" has no answer in the
  // corpus, and when the model improvised one it went out as a chat reply and skipped the
  // relevance check below entirely. Relevance comes first, whether or not there is an answer.
  if (hasAnswer && !unclear && !requireGrounded && settings?.generalMentionChat !== false && topical)
    return "reply_chat";
  // A person who pings the bot and gets nothing thinks it is broken, so an ask that is not about
  // the program got a short human non-answer rather than a docs-style refusal. Aarav, 23 Dec:
  // not any more. "how do i win" has no answer in the corpus, and the non-answer it got ("ask me
  // about loadout and i will dig") told someone who had just asked about loadout to ask about
  // loadout. A question that names nothing the program owns gets nothing; the policy says so, so
  // respond() only has one silence path to keep right.
  // A Loadout question the docs do not cover is not a non-Loadout question: it gets the short honest
  // line rather than nothing, because a bot that goes quiet on a real question before someone starts
  // reads broken. Only the win class above is silent.
  return "uncertain";
}

export = { planEngagement, finalAction, programSubject, inScope, asksHowToWin };
