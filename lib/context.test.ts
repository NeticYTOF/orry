process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const context = require("./context");

db.open(":memory:");

test("deriveTopic reduces a question to keywords", () => {
  assert.equal(context.deriveTopic("how do i unlock the next region?"), "unlock next region");
  assert.equal(context.deriveTopic("Where can I find the docs"), "find docs");
});

test("deriveTopic drops code blocks and mentions", () => {
  assert.equal(context.deriveTopic("<@U1> why does ```const x = 1``` break hackatime"), "break hackatime");
});

test("deriveTopic falls back to a truncated question when everything is a stopword", () => {
  assert.equal(context.deriveTopic("how do i do it"), "how do i do it");
});

test("deriveTopic handles empty input", () => {
  assert.equal(context.deriveTopic(""), "");
  assert.equal(context.deriveTopic(undefined), "");
});

test("thread context renders as a role-prefixed transcript", () => {
  context.addToThread("ctx-1", "user", "how do i join", "U1", "C1");
  context.addToThread("ctx-1", "assistant", "just sign up", null, "C1");

  assert.equal(context.getThreadContext("ctx-1"), "user: how do i join\nassistant: just sign up");
});

test("getThreadContext returns null for an unknown thread", () => {
  assert.equal(context.getThreadContext("ctx-unknown"), null);
});

test("thread context stays bounded after a 100-message thread", () => {
  for (let index = 0; index < 100; index += 1) {
    context.addToThread("ctx-100", index % 2 ? "assistant" : "user", `message ${index}`);
  }

  const rendered = context.getThreadContext("ctx-100");
  assert.ok(rendered.length <= 4000);
  assert.ok(rendered.split("\n").length <= 8);
  assert.match(rendered, /message 99/);
  assert.doesNotMatch(rendered, /message 0/);
});

test("latest question is always retained during compaction", () => {
  for (let index = 0; index < 20; index += 1) {
    context.addToThread("ctx-latest", "user", `unrelated archive ${index}`);
  }
  context.addToThread("ctx-latest", "user", "how do I configure the webhook timeout?");

  const rendered = context.getThreadContext("ctx-latest");
  assert.match(rendered, /configure the webhook timeout/);
});

test("follow-up context preserves the entity from the preceding exchange", () => {
  context.addToThread("ctx-follow-up", "user", "How do I configure the webhook timeout?");
  context.addToThread("ctx-follow-up", "assistant", "Set the webhook timeout in the delivery settings.");
  context.addToThread("ctx-follow-up", "user", "What about retries?");

  const rendered = context.getThreadContext("ctx-follow-up");
  assert.match(rendered, /webhook timeout/);
  assert.match(rendered, /What about retries/);
});

test("relevant older turns outrank unrelated recent chatter", () => {
  context.addToThread("ctx-relevance", "user", "How do I rotate the API key for production?");
  context.addToThread("ctx-relevance", "assistant", "Rotate it from the production credentials page.");
  for (let index = 0; index < 10; index += 1) {
    context.addToThread("ctx-relevance", "user", `unrelated chatter about lunch ${index}`);
  }
  context.addToThread("ctx-relevance", "user", "Where is the API key setting?");

  const rendered = context.getThreadContext("ctx-relevance");
  assert.match(rendered, /production credentials/);
  assert.doesNotMatch(rendered, /unrelated chatter about lunch 0/);
});

test("hasSpokenInThread flips only once orry replies", () => {
  context.addToThread("ctx-2", "user", "anyone here", "U1", "C1");
  assert.equal(context.hasSpokenInThread("ctx-2"), false);

  context.addToThread("ctx-2", "assistant", "yep", null, "C1");
  assert.equal(context.hasSpokenInThread("ctx-2"), true);
});

test("user context exposes derived topics, not raw questions", () => {
  context.updateUserHistory("U7", "how do i unlock the next region?", true);
  const userContext = context.getUserContext("U7");

  assert.deepEqual(userContext.recentTopics, ["unlock next region"]);
  assert.deepEqual(userContext.helpfulAnswers, ["unlock next region"]);
});

test("unhelpful answers are tracked as topics but not as helpful ones", () => {
  context.updateUserHistory("U8", "what is the airspeed of a swallow", false);
  const userContext = context.getUserContext("U8");

  assert.equal(userContext.recentTopics.length, 1);
  assert.deepEqual(userContext.helpfulAnswers, []);
});

test("getUserContext returns null for an unseen user", () => {
  assert.equal(context.getUserContext("U-nobody"), null);
});

test("threads are isolated by ts", () => {
  context.addToThread("char-t-a", "user", "alpha question", "U1", "C1");
  context.addToThread("char-t-b", "user", "beta question", "U1", "C1");
  assert.match(context.getThreadContext("char-t-a"), /alpha question/);
  assert.doesNotMatch(context.getThreadContext("char-t-a"), /beta question/);
});

test("addToThread with no ts is a no-op, never throws", () => {
  assert.doesNotThrow(() => context.addToThread(null, "user", "lost message", "U1", "C1"));
  assert.doesNotThrow(() => context.addToThread(undefined, "user", "lost message", "U1", "C1"));
});

test("seedFromSlack skips the live message and empty texts", async () => {
  const client = {
    conversations: {
      replies: async () => ({
        messages: [
          { ts: "10.1", text: "first question", user: "U1" },
          { ts: "10.2", text: "   ", user: "U2" },
          { ts: "10.3", text: "live question", user: "U1" },
        ],
      }),
    },
  };
  await context.seedFromSlack(client, "C1", "char-seed-1", "UBOT", "10.3");
  const ctx = context.getThreadContext("char-seed-1");
  assert.match(ctx, /first question/);
  assert.doesNotMatch(ctx, /live question/);
  await context.seedFromSlack(client, "C1", "char-seed-1", "UBOT", "10.3");
  assert.equal(context.getThreadContext("char-seed-1"), ctx);
});

test("a new top-level message does not need a conversations.replies seed", () => {
  assert.equal(context.shouldSeedFromSlack("10.3", "10.3"), false);
  assert.equal(context.shouldSeedFromSlack("10.3", "11.4"), true);
  assert.equal(context.shouldSeedFromSlack("10.3", null), true);
  assert.equal(context.shouldSeedFromSlack(null, "11.4"), false);
});

test("seedFromSlack failure is non-fatal and retries on the next call", async () => {
  let calls = 0;
  const failing = {
    conversations: {
      replies: async () => {
        calls += 1;
        if (calls > 1) return { messages: [{ ts: "1", text: "retried successfully", user: "U1" }] };
        throw new Error("channel_not_found");
      },
    },
  };
  await assert.doesNotReject(() => context.seedFromSlack(failing, "C1", "char-seed-fail", "UBOT"));
  assert.equal(context.getThreadContext("char-seed-fail"), null);
  await context.seedFromSlack(failing, "C1", "char-seed-fail", "UBOT");
  assert.equal(calls, 2);
  assert.match(context.getThreadContext("char-seed-fail") || "", /retried successfully/);
});

test("seedFromSlack shares an in-flight Slack request for the same thread", async () => {
  let calls = 0;
  let finish!: (value: { messages: { ts: string; text: string; user: string }[] }) => void;
  const client = {
    conversations: {
      replies: () => {
        calls += 1;
        return new Promise<{ messages: { ts: string; text: string; user: string }[] }>((resolve) => {
          finish = resolve;
        });
      },
    },
  };
  const first = context.seedFromSlack(client, "C1", "char-seed-flight", "UBOT");
  const second = context.seedFromSlack(client, "C1", "char-seed-flight", "UBOT");
  assert.equal(calls, 1);
  finish({ messages: [{ ts: "1", text: "shared result", user: "U1" }] });
  await Promise.all([first, second]);
  assert.match(context.getThreadContext("char-seed-flight") || "", /shared result/);
});

test("bot messages seed as assistant role", async () => {
  const client = {
    conversations: {
      replies: async () => ({ messages: [{ ts: "20.1", text: "bot reply", user: "UBOT" }] }),
    },
  };
  await context.seedFromSlack(client, "C1", "char-seed-bot", "UBOT");
  assert.match(context.getThreadContext("char-seed-bot"), /assistant: bot reply/);
});

test("threadCrowd: Orry follows a thread alone only while it is her and one person", () => {
  const BOT = "UBOT";
  const orry = { user: BOT, ts: "1" };
  const me = (ts: string) => ({ user: "UME", ts });
  const other = (ts: string) => ({ user: "UOTHER", ts });
  assert.deepEqual(context.threadCrowd([me("0"), orry], "UME", BOT), { orryIn: true, othersPresent: false });
  assert.deepEqual(context.threadCrowd([me("0"), orry, other("2")], "UME", BOT), {
    orryIn: true,
    othersPresent: true,
  });
  assert.deepEqual(
    context.threadCrowd([other("0"), orry], "UME", BOT),
    { orryIn: true, othersPresent: true },
    "someone else started it",
  );
  assert.deepEqual(context.threadCrowd([me("0")], "UME", BOT), { orryIn: false, othersPresent: false });
});

test("a long thread keeps the message that opened it", () => {
  context.addToThread("char-opener", "user", "goose how many messages to pass the leader?");
  for (let i = 0; i < 12; i += 1) context.addToThread("char-opener", "user", `chatter ${i}`);
  assert.match(context.getThreadContext("char-opener", "what is quality"), /goose how many messages/);
});

// Orry posts under the program's support name, and Slack then puts no user id on the message.
test("Orry's own post under another name is still Orry's", async () => {
  const slack = require("./config").config.slack;
  const saved = slack.botId;
  slack.botId = "BOWN";
  try {
    const messages = [{ ts: "40.1", text: "ten ore an hour", bot_id: "BOWN" }];
    const client = { conversations: { replies: async () => ({ messages }) } };
    await context.seedFromSlack(client, "C1", "char-own-bot", "UBOT");
    assert.equal(context.getThreadMessages("char-own-bot")[0].speaker, "orry");
    assert.equal(context.threadCrowd(messages, "UME", "UBOT").orryIn, true);
  } finally {
    slack.botId = saved;
  }
});

test("another bot in the thread is neither Orry nor a person", async () => {
  const messages = [{ ts: "30.1", text: "quality counts too", user: "UGOOSE", bot_id: "BGOOSE" }];
  const client = { conversations: { replies: async () => ({ messages }) } };
  await context.seedFromSlack(client, "C1", "char-other-bot", "UBOT");
  assert.equal(context.getThreadMessages("char-other-bot")[0].speaker, "bot");
  assert.equal(context.getThreadContext("char-other-bot"), "another bot: quality counts too");
  assert.deepEqual(context.threadCrowd(messages, "UME", "UBOT"), { orryIn: false, othersPresent: false });
});

test("threadCrowd: the original poster following up after Orry's answer is not humans talking", async () => {
  const BOT = "UBOT";
  const orry = { user: BOT, ts: "1" };
  const op = (ts: string) => ({ user: "UOP", ts });
  assert.deepEqual(context.threadCrowd([op("0"), orry, op("2")], "UOP", BOT), { orryIn: true, othersPresent: false });
  const client = {
    conversations: {
      replies: async () => ({ messages: [op("0"), orry, op("2")] }),
    },
  };
  const crowd = await context.fetchThreadCrowd(client, {
    channel: "C1",
    threadTs: "fc.op",
    messageTs: "3",
    userId: "UOP",
    botUserId: BOT,
    parentUserId: "UOP",
  });
  assert.equal(crowd.othersPresent, false, "the asker's own earlier messages are not another person");
  assert.equal(crowd.orryIn, true);
});

test("threadCrowd: another human counts only if they replied within the last 10 minutes", () => {
  const BOT = "UBOT";
  const orry = { user: BOT, ts: "100" };
  const other = { user: "UOTHER", ts: "100" };
  assert.equal(context.threadCrowd([other, orry], "UME", BOT, 100 + 600).othersPresent, true, "exactly 10 minutes");
  assert.equal(context.threadCrowd([other, orry], "UME", BOT, 100 + 601).othersPresent, false, "older than 10 minutes");
});

test("fetchThreadCrowd falls back to the thread starter when Slack fails", async () => {
  const client = {
    conversations: {
      replies: async () => {
        throw new Error("ratelimited");
      },
    },
  };
  const crowd = await context.fetchThreadCrowd(client, {
    channel: "C1",
    threadTs: "fc.1",
    messageTs: "fc.2",
    userId: "UME",
    botUserId: "UBOT",
    parentUserId: "UOTHER",
  });
  assert.equal(crowd.othersPresent, true);
});

test("seedFromSlack re-seeds a thread whose in-memory transcript was lost", async () => {
  db.touchThread("seed-restart", "C1", { seeded: true });
  let calls = 0;
  const client = {
    conversations: {
      replies: async () => {
        calls += 1;
        return { messages: [{ user: "U1", text: "what is acme", ts: "1" }] };
      },
    },
  };
  await context.seedFromSlack(client, "C1", "seed-restart", "UBOT");
  assert.equal(calls, 1);
  assert.match(context.getThreadContext("seed-restart") || "", /what is acme/);
  await context.seedFromSlack(client, "C1", "seed-restart", "UBOT");
  assert.equal(calls, 1, "a thread with a live transcript is not fetched twice");
});
export {};
