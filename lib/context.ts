const db = require("./db");
const log = require("./log");
const { config } = require("./config");
import type { SlackClient } from "./types";

interface ThreadMessage {
  // "assistant" is Orry; "bot" is any other app in the channel, whose words are not Orry's.
  role: "user" | "assistant" | "bot";
  content: string;
  user_id: string | null;
  channel: string | null;
  workspace_id: string | null;
}
interface SlackMessage {
  ts?: string;
  text?: string;
  user?: string;
  bot_id?: string;
}
interface TopicRow {
  topic: string;
  was_helpful: boolean;
}
interface RecentMessage {
  text: string;
  speaker: "orry" | "bot" | "human";
  userId: string | null;
}

// No more than addToThread retains, or the question would be trimmed off again.
const SEED_LIMIT = 24;
const SEED_FETCH_LIMIT = 200;
const INTENT_CONTEXT_LIMIT = 8;
const MAX_CONTEXT_MESSAGES = 8;
const MAX_CONTEXT_CHARS = 4000;
// The same hour the database keeps the thread row (THREAD_TTL_MS). Outliving it would make
// the next seed append a second copy of the thread.
const THREAD_IDLE_MS = 60 * 60 * 1000;
const transientThreads = new Map<string, { rows: ThreadMessage[]; touchedAt: number }>();
const seedingThreads = new Map<string, Promise<void>>();

function threadRows(threadTs: string): ThreadMessage[] {
  const thread = transientThreads.get(threadTs);
  if (thread && Date.now() - thread.touchedAt <= THREAD_IDLE_MS) return thread.rows;
  transientThreads.delete(threadTs);
  return [];
}

function addToThread(
  threadTs: string,
  role: ThreadMessage["role"],
  content: string,
  userId: string | null = null,
  channel: string | null = null,
  workspaceId: string | null = null,
) {
  if (!threadTs) return;
  const rows = threadRows(threadTs);
  rows.push({ role, content, user_id: userId, channel, workspace_id: workspaceId });
  if (rows.length > MAX_CONTEXT_MESSAGES * 3) rows.splice(0, rows.length - MAX_CONTEXT_MESSAGES * 3);
  // Re-inserting keeps the map ordered by last use, so idle threads are all at the front.
  transientThreads.delete(threadTs);
  transientThreads.set(threadTs, { rows, touchedAt: Date.now() });
  for (const [key, thread] of transientThreads) {
    if (Date.now() - thread.touchedAt <= THREAD_IDLE_MS) break;
    transientThreads.delete(key);
  }
  db.touchThread(threadTs, channel, { orrySpoke: role === "assistant" });
}

function contextTokens(text: string): Set<string> {
  return new Set(
    (text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((word: string) => word.length > 2 && !STOPWORDS.has(word)),
  );
}

function overlap(left: Set<string>, right: Set<string>) {
  let count = 0;
  for (const token of left) if (right.has(token)) count += 1;
  return count;
}

function selectContextMessages(messages: ThreadMessage[], currentQuestion: string | null = null): ThreadMessage[] {
  const lastMessage = messages.at(-1);
  const questionAlreadyStored =
    currentQuestion && lastMessage?.role === "user" && lastMessage.content === currentQuestion;
  const candidates =
    currentQuestion && !questionAlreadyStored
      ? [
          ...messages,
          { role: "user" as const, content: currentQuestion, user_id: null, channel: null, workspace_id: null },
        ]
      : messages;
  if (candidates.length <= MAX_CONTEXT_MESSAGES) return candidates;

  const latestQuestionIndex = [...candidates]
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => message.role === "user")
    .at(-1)?.index;
  const question =
    currentQuestion || (latestQuestionIndex === undefined ? "" : candidates[latestQuestionIndex]?.content || "");
  const questionTokens = contextTokens(question);
  const selected = new Set<number>();
  // What opened the thread says what it is about, however long ago that was.
  selected.add(0);
  if (candidates[1]?.role === "assistant") selected.add(1);

  if (latestQuestionIndex !== undefined) {
    selected.add(latestQuestionIndex);
    if (latestQuestionIndex > 0 && messages[latestQuestionIndex - 1]?.role === "assistant") {
      selected.add(latestQuestionIndex - 1);
    }
  }

  const ranked = candidates
    .map((message, index) => ({
      index,
      score: overlap(contextTokens(message.content), questionTokens) * 10 + index / messages.length,
    }))
    .filter(({ index }) => !selected.has(index))
    .sort((left, right) => right.score - left.score || right.index - left.index)
    .slice(0, MAX_CONTEXT_MESSAGES);

  for (const { index } of ranked) {
    if (selected.size >= MAX_CONTEXT_MESSAGES) break;
    const adjacentAssistant =
      candidates[index].role === "user"
        ? [index - 1, index + 1].find((neighbor) => candidates[neighbor]?.role === "assistant")
        : undefined;
    if (
      selected.size + (adjacentAssistant !== undefined && !selected.has(adjacentAssistant) ? 2 : 1) >
      MAX_CONTEXT_MESSAGES
    )
      continue;
    selected.add(index);
    if (adjacentAssistant !== undefined) {
      selected.add(adjacentAssistant);
    }
  }

  return [...selected]
    .sort((left, right) => left - right)
    .reduce<{ message: ThreadMessage; rendered: string }[]>((result, index) => {
      const message = candidates[index];
      const rendered = contextLine(message);
      const currentLength = result.reduce((length, item) => length + item.rendered.length + 1, 0);
      if (currentLength + rendered.length <= MAX_CONTEXT_CHARS || result.length === 0) {
        result.push({ message, rendered });
      }
      return result;
    }, [])
    .map(({ message }) => message);
}

function getThreadContext(threadTs: string, currentQuestion: string | null = null) {
  const messages = threadRows(threadTs);
  if (messages.length === 0) return null;
  return selectContextMessages(messages, currentQuestion).map(contextLine).join("\n");
}

function getThreadMessages(threadTs: string, limit = 8) {
  if (!threadTs) return [];
  return threadRows(threadTs)
    .slice(-limit)
    .map((message) => ({
      text: message.content,
      speaker: speakerFor(message.role),
      userId: message.user_id,
      channel: message.channel,
      workspaceId: message.workspace_id,
    }));
}

// Posted under the program's support name, Orry's message carries its bot id and no user id.
function isOwnMessage(message: SlackMessage, botUserId: string) {
  return message.user === botUserId || Boolean(message.bot_id && message.bot_id === config.slack.botId);
}

function roleForMessage(message: SlackMessage, botUserId: string) {
  if (isOwnMessage(message, botUserId)) return "assistant";
  return message.bot_id ? "bot" : "user";
}

function speakerFor(role: ThreadMessage["role"]): RecentMessage["speaker"] {
  if (role === "assistant") return "orry";
  return role === "bot" ? "bot" : "human";
}

function contextLine(message: ThreadMessage) {
  return `${message.role === "bot" ? "another bot" : message.role}: ${message.content}`;
}

function hasSpokenInThread(threadTs: string) {
  return !!db.getThread(threadTs)?.rivet_spoke;
}

function noteBotReply(threadTs: string, text: string, userId: string | null, channel: string) {
  if (db.getThread(threadTs)?.seeded && threadRows(threadTs).length) {
    addToThread(threadTs, "bot", text, userId, channel);
  }
}

function shouldSeedFromSlack(threadTs: string | null, currentTs: string | null) {
  // A brand-new root message is itself the whole thread. Recent channel history
  // is fetched separately when needed, so conversations.replies would only
  // return this same live message.
  return Boolean(threadTs && (!currentTs || threadTs !== currentTs));
}

function seedFromSlack(
  client: SlackClient,
  channel: string,
  threadTs: string,
  botUserId: string,
  currentTs: string | null = null,
  workspaceId: string | null = null,
): Promise<void> {
  const inFlight = seedingThreads.get(threadTs);
  if (inFlight) return inFlight;
  const existing = db.getThread(threadTs);
  if (existing?.seeded && threadRows(threadTs).length) return Promise.resolve();

  const seeding = (async () => {
    try {
      // Slack returns a thread oldest first, so ask for more than is kept and take the end.
      const res = await client.conversations.replies({ channel, ts: threadTs, limit: SEED_FETCH_LIMIT });
      const all = res.messages || [];
      // The first message is the question, so it is kept along with the latest replies.
      const messages = all.length > SEED_LIMIT ? [all[0], ...all.slice(-(SEED_LIMIT - 1))] : all;
      for (const m of messages) {
        if (currentTs && m.ts === currentTs) continue;
        const text = (m.text || "").trim();
        if (!text) continue;
        addToThread(threadTs, roleForMessage(m, botUserId), text, m.user || null, channel, workspaceId);
      }
      db.touchThread(threadTs, channel, { seeded: true });
      log.debug("context", `seeded thread ${threadTs} with ${messages.length} messages`);
    } catch (error: unknown) {
      log.debug(
        "context",
        `could not seed thread ${threadTs}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      seedingThreads.delete(threadTs);
    }
  })();
  seedingThreads.set(threadTs, seeding);
  return seeding;
}

const CROWD_RECENT_SECONDS = 10 * 60;

// A different human only counts as "talking" if they replied in the last 10 minutes before the current question.
function threadCrowd(messages: SlackMessage[], userId: string, botUserId: string, nowSeconds?: number) {
  let orryIn = false;
  let othersPresent = false;
  const now = nowSeconds ?? Math.max(0, ...messages.map((m) => Number(m.ts) || 0));
  for (const m of messages) {
    const role = roleForMessage(m, botUserId);
    if (role === "assistant") orryIn = true;
    else if (role === "user" && m.user && m.user !== userId && now - (Number(m.ts) || 0) <= CROWD_RECENT_SECONDS)
      othersPresent = true;
  }
  return { orryIn, othersPresent };
}

const CROWD_CHECK_LIMIT = 200;

async function fetchThreadCrowd(
  client: SlackClient,
  {
    channel,
    threadTs,
    messageTs,
    userId,
    botUserId,
    parentUserId = null,
  }: {
    channel: string;
    threadTs: string;
    messageTs: string;
    userId: string;
    botUserId: string;
    parentUserId?: string | null;
  },
) {
  const fallback = {
    orryIn: false,
    othersPresent: Boolean(parentUserId && parentUserId !== userId && parentUserId !== botUserId),
  };
  if (!client?.conversations?.replies || !threadTs || !messageTs) return fallback;
  try {
    const res = await client.conversations.replies({ channel, ts: threadTs, limit: CROWD_CHECK_LIMIT });
    const before = (res.messages || []).filter((m) => Number(m.ts) < Number(messageTs));
    return threadCrowd(before, userId, botUserId, Number(messageTs));
  } catch (error: unknown) {
    log.debug("context", `thread crowd check failed: ${error instanceof Error ? error.message : String(error)}`);
    return fallback;
  }
}

async function recentChannelMessages(
  client: SlackClient,
  channel: string,
  latestTs: string,
  botUserId: string,
  limit = INTENT_CONTEXT_LIMIT,
): Promise<RecentMessage[]> {
  if (!client?.conversations?.history || !channel) return [];
  try {
    const result = await client.conversations.history({
      channel,
      latest: latestTs,
      inclusive: false,
      limit,
    });
    return (result.messages || [])
      .reverse()
      .map((message) => ({
        text: (message.text || "").trim(),
        speaker: speakerFor(roleForMessage(message, botUserId)),
        userId: message.user || null,
      }))
      .filter((message) => message.text);
  } catch (error: unknown) {
    log.debug(
      "context",
      `could not fetch recent channel context: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

const STOPWORDS = new Set(
  (
    "a an the is are was were do does did how what when where why who which can could should would will i you my me" +
    " to of in on for with and or but if it its this that these those get got have has had am be been im ive dont" +
    " cant whats hows pls plz help there here about from any some so just like need want know"
  ).split(" "),
);

const MAX_TOPIC_WORDS = 5;

function deriveTopic(question: string) {
  const words = (question || "")
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w: string) => w.length > 2 && !STOPWORDS.has(w));

  const topic = [...new Set(words)].slice(0, MAX_TOPIC_WORDS).join(" ");
  return topic || (question || "").slice(0, 40).trim();
}

function updateUserHistory(userId: string, question: string, wasHelpful = true) {
  const topic = deriveTopic(question);
  if (topic) db.recordTopic(userId, topic, wasHelpful);
}

function getUserContext(userId: string) {
  const rows = db.getTopics(userId);
  if (rows.length === 0) return null;
  return {
    recentTopics: rows.map((r: TopicRow) => r.topic),
    helpfulAnswers: rows.filter((r: TopicRow) => r.was_helpful).map((r: TopicRow) => r.topic),
  };
}

export = {
  addToThread,
  getThreadContext,
  getThreadMessages,
  hasSpokenInThread,
  noteBotReply,
  seedFromSlack,
  shouldSeedFromSlack,
  recentChannelMessages,
  threadCrowd,
  fetchThreadCrowd,
  updateUserHistory,
  getUserContext,
  deriveTopic,
};
