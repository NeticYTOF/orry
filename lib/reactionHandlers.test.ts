process.env.ORRY_DB_PATH = ":memory:";

const { test, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const { config } = require("./config");
const reactionHandlers = require("./reactionHandlers");

const BOT = "U-ORRY-BOT";

before(() => {
  db.close();
  db.open(":memory:");
});

beforeEach(() => {
  db.handle().query("DELETE FROM feedback").run();
});

interface Vote {
  message_ts: string;
  user_id: string;
  vote: number;
}

function votes(): Vote[] {
  return db
    .handle()
    .query("SELECT message_ts, user_id, vote FROM feedback ORDER BY message_ts, user_id")
    .all() as Vote[];
}

interface Lookup {
  author: string | null;
  fail: boolean;
}

function fakeClient(lookup: Lookup = { author: null, fail: false }) {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const lookups = { replies: 0, history: 0 };
  const answer = (n: number) => {
    if (lookup.fail) throw new Error("channel_not_found");
    return { messages: lookup.author ? [{ user: lookup.author }] : [] };
  };
  return {
    calls,
    lookups,
    conversations: {
      replies: async () => {
        lookups.replies += 1;
        return answer(lookups.replies);
      },
      history: async () => {
        lookups.history += 1;
        return answer(lookups.history);
      },
    },
    chat: {
      delete: async (payload: Record<string, unknown>) => {
        calls.push({ method: "delete", payload });
      },
    },
  };
}

async function asBot<T>(fn: () => Promise<T>): Promise<T> {
  const saved = config.slack.botUserId;
  config.slack.botUserId = BOT;
  try {
    return await fn();
  } finally {
    config.slack.botUserId = saved;
  }
}

function added(event: Record<string, unknown>, client: ReturnType<typeof fakeClient>) {
  return reactionHandlers.onReactionAdded({
    event: { user: "U-KID", item: { channel: "C-1", ts: "100.1" }, ...event },
    client,
  });
}

test("an up reaction on Orry's own answer records a +1 vote", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "+1", item_user: BOT }, client));

  assert.deepEqual(votes(), [{ message_ts: "100.1", user_id: "U-KID", vote: 1 }]);
  assert.equal(client.lookups.replies, 0, "Slack told us the author, so no lookup was needed");
});

test("a down reaction records -1, and voting again replaces that user's earlier vote", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "thumbsdown", item_user: BOT }, client));
  assert.deepEqual(votes(), [{ message_ts: "100.1", user_id: "U-KID", vote: -1 }]);

  await asBot(() => added({ reaction: "white_check_mark", item_user: BOT }, client));
  assert.deepEqual(votes(), [{ message_ts: "100.1", user_id: "U-KID", vote: 1 }], "one row per person, not two");

  await asBot(() => added({ reaction: "+1", item_user: BOT, user: "U-OTHER-KID" }, client));
  assert.equal(votes().length, 2, "a second person is a second vote");
});

test("a reaction on someone else's message records nothing", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "+1", item_user: "U-KID" }, client));

  assert.deepEqual(votes(), []);
  assert.equal(client.calls.length, 0);
  assert.equal(client.lookups.replies, 0, "we knew it was not Orry's, so we did not look it up");
});

test("when Slack omits the author it looks the message up and votes if it is Orry's", async () => {
  const client = fakeClient({ author: BOT, fail: false });
  await asBot(() => added({ reaction: "heart" }, client));

  assert.deepEqual(votes(), [{ message_ts: "100.1", user_id: "U-KID", vote: 1 }]);
  assert.equal(client.lookups.replies, 1);
});

test("when the author cannot be found it stays quiet instead of guessing", async () => {
  const client = fakeClient({ author: null, fail: true });
  await asBot(() => added({ reaction: "+1" }, client));

  assert.deepEqual(votes(), []);
  assert.equal(client.lookups.replies, 1, "tried replies first");
  assert.equal(client.lookups.history, 1, "then history");
});

test("an x reaction deletes Orry's message", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "x", item_user: BOT }, client));

  assert.deepEqual(
    client.calls.map((c) => c.method),
    ["delete"],
  );
  assert.equal(client.calls[0].payload.channel, "C-1");
  assert.equal(client.calls[0].payload.ts, "100.1");
});

test("an x reaction leaves anyone else's message alone", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "x", item_user: "U-KID" }, client));

  assert.equal(client.calls.length, 0, "only Orry's own messages can be deleted this way");
});

test("a reaction that is not a verdict does nothing", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "eyes", item_user: BOT }, client));

  assert.deepEqual(votes(), []);
  assert.equal(client.calls.length, 0);
  assert.equal(client.lookups.replies, 0);
});

test("a staging-blocked channel is ignored entirely", async () => {
  const saved = config.slack.stagingOnlyChannels;
  config.slack.stagingOnlyChannels = ["C-ALLOWED"];
  try {
    const client = fakeClient();
    await asBot(() => added({ reaction: "x", item_user: BOT }, client));
    assert.equal(client.calls.length, 0, "no delete in a channel we do not serve");
    assert.deepEqual(votes(), []);
  } finally {
    config.slack.stagingOnlyChannels = saved;
  }
});

test("removing a vote deletes it, and removing some other reaction changes nothing", async () => {
  const client = fakeClient();
  await asBot(() => added({ reaction: "+1", item_user: BOT }, client));
  assert.equal(votes().length, 1);

  await reactionHandlers.onReactionRemoved({
    event: { reaction: "thumbsup", user: "U-KID", item: { channel: "C-1", ts: "100.1" } },
  });
  assert.deepEqual(votes(), [], "the vote is gone");

  await reactionHandlers.onReactionRemoved({
    event: { reaction: "eyes", user: "U-KID", item: { channel: "C-1", ts: "100.1" } },
  });
  assert.deepEqual(votes(), []);
});

export {};
