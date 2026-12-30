// Refusals are now one plain line plus where to ask ("I don't have that one. Ask in the help
// channel and a human will pick it up."). The owner asked for that shape on 2026-12-19: the old
// lines hedged about where the answer came from ("from the tunnels I've searched") and offered a
// doc link instead of telling the person what to do next. The assertions below check the new
// shape; the answers themselves are unchanged in meaning.
process.env.ORRY_DB_PATH = ":memory:";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const answer = require("./answer");
const llm = require("./llm");
const respond = require("./respond");
const cache = require("./cache");
const intent = require("./intent");
const link = require("./link");
const lookup = require("./lookup");
const context = require("./context");
const { config } = require("./config");

type SlackElement = { action_id?: string; text?: string };
type SlackBlock = { type?: string; text?: { text?: string }; elements?: SlackElement[] };
type SlackPost = {
  text?: string;
  blocks?: SlackBlock[];
  isUpdate?: boolean;
  username?: string;
  [key: string]: unknown;
};
type StreamOptions = { onText?: (text: string) => void };
type AnswerOptions = StreamOptions & { inHelpChannel?: boolean };

db.open(":memory:");

answer.getGroundedAnswer = async () => null;
answer.getAnswerOrChat = async () => null;
let realComplete: typeof llm.complete;
let realClassify: typeof intent.classifyIntent;
// An unaddressed message is answered only at high confidence, so these fixtures hand the pipeline
// the structured verdict the real classifier returns rather than a bare string.
const confident = (verdict: string) => ({
  verdict,
  confidence: "high",
  addressedToOrry: false,
  directedAtHuman: false,
  recentOrryParticipation: false,
  programRelevance: "relevant",
});

let savedFaq: string[];
before(() => {
  savedFaq = config.slack.faqChannels || [];
  config.slack.faqChannels = [
    ...(savedFaq || []),
    "C1",
    "C-where",
    "C-latest",
    "C-followup",
    "C-ctx",
    "C-scope",
    "C-scoped",
    "C-charhand",
    "C0OTHER",
    "C-help",
  ];
  realComplete = llm.complete;
  llm.complete = async () => ({ text: "NONE", finishReason: "stop" });
  // A working classifier that calls every message a program question. The real
  // one needs a model, and an unreachable classifier is now silence, so tests
  // about the reply path need this healthy default; tests about chatter or an
  // outage override it.

  realClassify = intent.classifyIntent;
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
});
after(() => {
  intent.classifyIntent = realClassify;
  llm.complete = realComplete;
  config.slack.faqChannels = savedFaq;
});

test("isClarifyingQuestion catches a short question handed back to the user", () => {
  assert.equal(respond.isClarifyingQuestion("sorry, what about ridit? could you clarify what you mean?"), true);
  assert.equal(respond.isClarifyingQuestion("hmm what do you mean?"), true);
});

test("isClarifyingQuestion ignores replies that are not questions", () => {
  assert.equal(respond.isClarifyingQuestion("yeah just export it as a PNG at native size"), false);
  assert.equal(respond.isClarifyingQuestion(""), false);
  assert.equal(respond.isClarifyingQuestion(undefined), false);
});

test("isClarifyingQuestion ignores a real answer that ends in a question", () => {
  assert.equal(
    respond.isClarifyingQuestion(
      "check your canvas size is small, 32x32 or 16x16, and that you're exporting as PNG at native size" +
        " without scaling it up. the file extension matters too, so make sure that's right. does that sort it?",
    ),
    false,
  );
});

test("Orry personal lore questions stay on his canon instead of public web search", () => {
  assert.equal(respond.isOrryLoreQuestion("what is your backstory?"), true);
  assert.equal(respond.isOrryLoreQuestion("what does Goose Lee think of me?"), true);
  assert.equal(respond.isOrryLoreQuestion("what happened in the mine accident?"), true);
  assert.equal(respond.isOrryLoreQuestion("how do i install Godot?"), false);
});

test("uncertainty for personal lore does not point people to Loadout docs or helpers", () => {
  const text = respond.uncertaintyText({ id: "loadout", name: "Loadout" }, { personalLore: true });
  assert.match(text, /part of my story/i);
  assert.doesNotMatch(text, /Loadout docs|helper|organizer/i);
});

test("uncertainty fallback promises no person and does not name the documentation searched", () => {
  const text = respond.uncertaintyText({ id: "loadout", name: "Loadout" }, { general: true });
  assert.match(text, /don't know that one well enough/i);
  assert.doesNotMatch(text, /helper|organizer/i);
  assert.doesNotMatch(text, /Loadout docs|program docs|documentation/i);
});

test("the fallback for an unknown addressed question names its topic without the docs wording", () => {
  const text = respond.uncertaintyText(
    { id: "loadout", name: "Loadout" },
    { question: "how do I reset my account password?" },
  );
  // The refusal never interpolates the asker's own words (owner's rule, 2026-12-19): one plain
  // line, plus where to ask, and the topic words are gone by design.
  assert.match(text, /^I don't have that one\./);
  assert.doesNotMatch(text, /reset your account password/);
  assert.doesNotMatch(text, /Loadout docs|couldn't verify|docs|Loadout/i);
  assert.doesNotMatch(text, /helper/i);
});

test("a personal lore question keeps its own lore line, not the topic fallback", () => {
  const text = respond.uncertaintyText(
    { id: "loadout", name: "Loadout" },
    { personalLore: true, question: "what is your backstory?" },
  );
  assert.match(text, /part of my story/i);
  assert.doesNotMatch(text, /can't confirm/);
});

test("uncertainty wording drops an unsupported numeric claim from the model", () => {
  const text = respond.uncertaintyText(
    { id: "loadout", name: "Loadout" },
    { result: { source: null, answer: "", uncertaintyReply: "The grant is $1,000, but I won't guess." } },
  );
  assert.doesNotMatch(text, /1,000/);
  assert.match(text, /I don't have that one/);
});

test("uncertainty wording keeps a model line that only mentions the docs and a time phrase", () => {
  const candidate = "I can't confirm that from the documentation, so I won't guess.";
  assert.equal(
    respond.uncertaintyText(
      { id: "loadout", name: "Loadout" },
      { general: true, result: { source: null, answer: "", uncertaintyReply: candidate } },
    ),
    candidate,
    "mentioning documentation or sources is not a reason to drop the model's own uncertainty line",
  );
  assert.equal(
    respond.uncertaintyText(
      { id: "loadout", name: "Loadout" },
      {
        general: true,
        result: {
          source: null,
          answer: "",
          uncertaintyReply: "I can't confirm it lands within 2 days, so I won't guess.",
        },
      },
    ),
    "I can't confirm it lands within 2 days, so I won't guess.",
    "a digit inside a time phrase is kept",
  );
});

test("uncertainty wording replaces an unsupported model source claim with the searched docs", () => {
  const text = respond.uncertaintyText(
    { id: "loadout", name: "Loadout" },
    {
      result: {
        source: null,
        answer: "",
        uncertaintyReply: "I couldn't verify that from the Loadout docs, so I won't guess.",
      },
    },
  );
  assert.match(text, /couldn't verify that from the Loadout docs/i);
});

test("gap recording is gated on engagement: chatter records nothing, an engaged miss records a gap", async () => {
  let escalateAdded = false;
  let publicPosts = 0;
  const mockClient = {
    chat: {
      postMessage: async () => {
        publicPosts += 1;
        return { ts: "msg-1" };
      },
      update: async () => ({}),
      delete: async () => ({}),
    },
    reactions: {
      add: async ({ name }: { name?: string }) => {
        if (name === "thinking_face") escalateAdded = true;
        return {};
      },
    },
  };

  const initialGaps = db.handle().query("SELECT COUNT(*) AS c FROM doc_gaps").get().c;

  const originalIntent = intent.classifyIntent;
  intent.classifyIntent = async (message: string) =>
    confident(/project wont load/.test(message) ? intent.HELP_NEEDED : intent.CASUAL_CHAT);
  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "hmm not sure on that one" }));
  const restoreCache = stubNoCache();

  try {
    await respond.respond({
      client: mockClient,
      channel: "C-help",
      threadTs: "t-1",
      userId: "U1",
      question: "thanks guys",
      mode: respond.HELP_ONLY,
    });

    assert.equal(db.handle().query("SELECT COUNT(*) AS c FROM doc_gaps").get().c, initialGaps);
    assert.equal(escalateAdded, false);

    const replied = await respond.respond({
      client: mockClient,
      channel: "C-help",
      threadTs: "t-2",
      userId: "U2",
      question: "my project wont load at all, what should i do?",
      mode: respond.HELP_ONLY,
      messageTs: "m-2",
    });

    // Engaged but ungrounded, and nobody asked Orry: the gap is recorded and nothing is posted.
    assert.equal(replied, false);
    assert.equal(publicPosts, 0);
    assert.equal(escalateAdded, false, "no reaction is added any more");
    const after = db.handle().query("SELECT question FROM doc_gaps").all();
    assert.equal(after.length, initialGaps + 1);
    assert.ok(after.some((g: { question: string }) => g.question === "my project wont load at all, what should i do?"));
  } finally {
    intent.classifyIntent = originalIntent;
    restoreAnswers();
    restoreCache();
  }
});

test("respond refuses blocked local URLs with a friendly explanation", async () => {
  let postedText = "";
  const mockClient = {
    chat: {
      postMessage: async ({ text }: { text?: string }) => {
        postedText = text || "";
        return { ts: "msg-blocked" };
      },
    },
  };

  const handled = await respond.respond({
    client: mockClient,
    channel: "C1",
    threadTs: "t-blocked",
    userId: "U1",
    question: "orry how does this website look to u? http://localhost:8000",
    mode: respond.ALWAYS,
  });

  assert.equal(handled, true);
  assert.match(postedText, /localhost on your machine isn't reachable from the bot/);
});

function fakeClient() {
  const calls: { posts: string[]; updates: string[]; deletes: number; reactions: string[] } = {
    posts: [],
    updates: [],
    deletes: 0,
    reactions: [],
  };
  return {
    calls,
    chat: {
      postMessage: async ({ text }: { text?: string }) => {
        calls.posts.push(text || "");
        return { ts: `msg-${calls.posts.length}` };
      },
      update: async ({ text }: { text?: string }) => {
        calls.updates.push(text || "");
        return {};
      },
      delete: async () => {
        calls.deletes += 1;
        return {};
      },
    },
    reactions: {
      add: async ({ name }: { name?: string }) => {
        calls.reactions.push(name || "");
        return {};
      },
    },
  };
}

function stubAnswers(impl: (...args: never[]) => unknown) {
  const original = lookup.answerOrChat;
  lookup.answerOrChat = async (q: string, ctx: string, opts: Record<string, unknown> = {}) => {
    const result = await (impl as (...args: unknown[]) => unknown)(q, ctx, ctx, opts);
    const program = opts.program as { id?: string } | undefined;
    if (!result || typeof result !== "object" || !(result as { source?: string }).source || !program?.id) return result;
    const record = result as { source: string; answer: string };
    const id = `test-${program.id}`;
    return {
      ...record,
      passageCitations: [id],
      citationEvidence: [{ id, source: record.source, text: record.answer, programId: program.id }],
    };
  };
  return () => {
    lookup.answerOrChat = original;
  };
}

function stubNoCache() {
  const orig = lookup.knownAnswer;
  lookup.knownAnswer = () => null;
  return () => {
    lookup.knownAnswer = orig;
  };
}

test("respond streams the answer into the placeholder instead of waiting for all of it", async () => {
  const client = fakeClient();
  // A general request is only ever a verdict of the JEV classifier; the legacy
  // three-verdict classifier cannot produce one.
  const jevDecision = require("./jevDecision");
  const originalEnabled = jevDecision.isEnabled;
  const originalEvaluate = jevDecision.evaluateSupportDecision;
  jevDecision.isEnabled = () => true;
  jevDecision.evaluateSupportDecision = async () => ({ action: "engage", intent: "addressed_general_request" });

  const original = answer.getAnswerOrChatStream;
  answer.getAnswerOrChatStream = async (_q: string, _corpus: string, _ctx: string, { onText }: StreamOptions = {}) => {
    let seen = "";
    for (const chunk of ["Cream butter", "Cream butter and sugar, add chips, bake at 180C"]) {
      seen = chunk;
      if (onText) onText(seen);
    }
    return { source: null, answer: seen };
  };

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-stream",
      userId: "U-stream",
      question: "orry, give me a hackatime recipe",
      mode: respond.ALWAYS,
    });

    assert.equal(replied, true);
    assert.equal(client.calls.posts.length, 1);
    assert.equal(client.calls.posts[0], "_thinking..._");
    assert.ok(client.calls.updates.length >= 1, "expected at least one streamed update");
    assert.match(client.calls.updates[client.calls.updates.length - 1], /chips/);
  } finally {
    answer.getAnswerOrChatStream = original;
    jevDecision.isEnabled = originalEnabled;
    jevDecision.evaluateSupportDecision = originalEvaluate;
  }
});

test("an uncited cached document answer is bypassed", async () => {
  const client = fakeClient();
  const question = "how do i export a sprite";
  let modelCalls = 0;
  const originalPlain = answer.getAnswerOrChat;
  const originalStream = answer.getAnswerOrChatStream;
  answer.getAnswerOrChat = async () => {
    modelCalls += 1;
    return { source: "Acme FAQ", answer: "export it as a PNG at native size" };
  };
  answer.getAnswerOrChatStream = answer.getAnswerOrChat;
  const progId = require("./programs").forChannel("C1").id;
  cache.put(question, { source: "Acme FAQ", answer: "export it as a PNG at native size" }, progId);

  try {
    await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-cache-a",
      userId: "U-cache",
      question,
      mode: respond.ALWAYS,
    });
    assert.equal(modelCalls, 1, "the old uncited entry must not suppress a fresh lookup");
  } finally {
    answer.getAnswerOrChat = originalPlain;
    answer.getAnswerOrChatStream = originalStream;
  }
});

test("respond tells the model when the channel it's replying in is the help channel", async () => {
  const savedHelpChannel = config.slack.helpChannel;
  config.slack.helpChannel = "C0HELP";

  const seen: boolean[] = [];
  const originalIntent = intent.classifyIntent;
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  const restoreAnswers = stubAnswers(async (_q: unknown, _c: unknown, _ctx: unknown, opts: AnswerOptions = {}) => {
    seen.push(opts.inHelpChannel === true);
    return { source: "Acme Docs", answer: "here is the launch status" };
  });

  try {
    await respond.respond({
      client: fakeClient(),
      channel: "C0HELP",
      threadTs: "t-help-aware",
      userId: "U-help",
      question: "is it launched yet",
      mode: respond.ALWAYS,
    });
    await respond.respond({
      client: fakeClient(),
      channel: "C0OTHER",
      threadTs: "t-help-unaware",
      userId: "U-other",
      question: "is it launched yet also",
      mode: respond.ALWAYS,
    });
  } finally {
    restoreAnswers();
    intent.classifyIntent = originalIntent;
    config.slack.helpChannel = savedHelpChannel;
  }

  assert.deepEqual(seen, [true, false]);
});

test("a follow-up in a live thread still bypasses the cache", async () => {
  const client = fakeClient();
  let modelCalls = 0;
  const restoreAnswers = stubAnswers(async () => {
    modelCalls += 1;
    return { source: "Acme FAQ", answer: "check your canvas size" };
  });

  try {
    const ask = (question: string) =>
      respond.respond({ client, channel: "C1", threadTs: "t-followup", userId: "U-f", question, mode: respond.ALWAYS });

    await ask("why is my tileset blurry");
    await ask("why is my tileset blurry");
    assert.equal(modelCalls, 2, "the second message has thread context, so it is not a cache hit");
  } finally {
    restoreAnswers();
  }
});

test("a message the gate rejects never reaches Slack, even mid-stream", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChat;
  const originalStream = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;

  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("well actually, the thing about rust is");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    return { source: null, answer: "well actually, the thing about rust is" };
  };
  answer.getAnswerOrChat = async () => ({ source: null, answer: "well actually, the thing about rust is" });
  intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);

  try {
    context.addToThread("t-followup-structured", "user", "where do I submit?", "U-followup", "C-followup");
    context.addToThread("t-followup-structured", "assistant", "Submit it through the Acme portal.", null, "C-followup");
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-gate",
      userId: "U-gate",
      question: "does anyone know if this is even worth doing",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, [], "no placeholder should have been posted");
    assert.deepEqual(client.calls.updates, [], "no text should have been written");
    assert.equal(client.calls.deletes, 0, "nothing to delete, because nothing was posted");
  } finally {
    answer.getAnswerOrChat = originalAnswer;
    answer.getAnswerOrChatStream = originalStream;
    intent.classifyIntent = originalIntent;
  }
});

test("off-topic chatter in an implicit addressed thread gets one short line", async () => {
  const client = fakeClient();
  const originalContextIntent = intent.classifyIntentContext;
  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "haha yeah" }));
  intent.classifyIntentContext = async () => ({ directedAtHuman: true, verdict: intent.CASUAL_CHAT });

  try {
    const handled = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-thread-chatter",
      userId: "U-thread-chatter",
      question: "which has realtime data",
      mode: respond.ALWAYS,
      addressedHow: "thread",
    });

    // A reply in Orry's own thread is addressed to it, and addressed never means silence: one
    // short line back, which is what a person who spoke into its thread is owed.
    assert.equal(handled, true);
    assert.equal(client.calls.posts.length, 1, "one short line, not silence");
    assert.deepEqual(client.calls.updates, []);
    assert.equal(client.calls.deletes, 0);
  } finally {
    restoreAnswers();
    intent.classifyIntentContext = originalContextIntent;
  }
});

test("a message the gate accepts is answered normally", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  const restoreAnswers = stubAnswers(
    async (_q: unknown, _c: unknown, _ctx: unknown, { onText }: StreamOptions = {}) => {
      if (onText) onText("check your canvas size");
      return { source: "Acme Docs", answer: "check your canvas size" };
    },
  );
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-gate-ok",
      userId: "U-gate-ok",
      question: "my project export comes out blurry, what do i do?",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, true);
    assert.equal(client.calls.posts.length, 1);
    assert.match(client.calls.posts.join(" "), /canvas size/);
    assert.deepEqual(client.calls.updates, [], "ambient answers are never streamed");
  } finally {
    restoreAnswers();
    intent.classifyIntent = originalIntent;
  }
});

test("a gate that errors stays quiet rather than guessing", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;

  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("check your canvas size");
    return { source: "Acme Docs", answer: "check your canvas size" };
  };
  intent.classifyIntent = async () => null;

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-gate-null",
      userId: "U-gate-null",
      question: "how do i connect hackatime",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, [], "no placeholder should have been posted");
  } finally {
    answer.getAnswerOrChatStream = originalAnswer;
    intent.classifyIntent = originalIntent;
  }
});

test("a gate outage still answers an addressed question, and gives a non-question one short line", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  const restoreAnswers = stubAnswers(async () => ({ source: "Acme Docs", answer: "check your canvas size" }));
  intent.classifyIntent = async () => {
    throw new Error("every provider is rate limited");
  };

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-gate-always",
      userId: "U-gate-always",
      question: "where does the hackatime token go",
      mode: respond.ALWAYS,
    });

    assert.equal(replied, true, "a question-shaped mention does not depend on the classifier");

    const quietClient = fakeClient();
    const quiet = await respond.respond({
      client: quietClient,
      channel: "C1",
      threadTs: "t-gate-always-2",
      userId: "U-gate-always",
      question: "ok thanks",
      mode: respond.ALWAYS,
    });
    // Addressed never means silence, outage or not: "ok thanks" is not a question, so it gets one
    // short line rather than a guessed answer.
    assert.equal(quiet, true);
    assert.equal(quietClient.calls.posts.length, 1, "a non-question gets one short line");
  } finally {
    restoreAnswers();
    intent.classifyIntent = originalIntent;
  }
});

test("the gate is handed the asker and channel so it can read their recent messages", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;

  let seen: { userId?: string; channel?: string } | null = null;
  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("check the log");
    return { source: "Acme Docs", answer: "check the log" };
  };
  intent.classifyIntent = async (_msg: string, _prog: unknown, opts: { userId?: string; channel?: string }) => {
    seen = opts;
    return intent.HELP_NEEDED;
  };

  try {
    await respond.respond({
      client,
      channel: "C-ctx",
      threadTs: "t-gate-ctx",
      userId: "U-ctx",
      question: "still nothing",
      mode: respond.HELP_ONLY,
    });
  } finally {
    answer.getAnswerOrChatStream = originalAnswer;
    intent.classifyIntent = originalIntent;
  }

  const gateSeen = seen as { userId?: string; channel?: string } | null;
  assert.equal(gateSeen?.userId, "U-ctx");
  assert.equal(gateSeen?.channel, "C-ctx");
});

test("respond passes the latest question into context selection", async () => {
  let seen = "";
  const restoreAnswers = stubAnswers(async (_q: unknown, _c: unknown, contextPrompt: string) => {
    seen = contextPrompt;
    return { source: "Acme Docs", answer: "got it" };
  });
  context.addToThread("t-latest-question", "user", "old unrelated question", "U-latest", "C-latest");
  context.addToThread("t-latest-question", "assistant", "old answer", null, "C-latest");
  try {
    await respond.respond({
      client: fakeClient(),
      channel: "C-latest",
      threadTs: "t-latest-question",
      userId: "U-latest",
      question: "how do i submit this project?",
      mode: respond.ALWAYS,
    });
  } finally {
    restoreAnswers();
  }
  assert.match(seen, /how do i submit this project/);
});

test("respond strips Slack connector attribution from the question before context and retrieval", async () => {
  let seenQuestion = "";
  const restoreAnswers = stubAnswers(async (question: unknown) => {
    seenQuestion = String(question);
    return { source: "Acme Docs", answer: "got it" };
  });
  try {
    await respond.respond({
      client: fakeClient(),
      channel: "C-latest",
      threadTs: "t-connector-attribution",
      userId: "U-latest",
      question: "What is the difference between Bolts and Track XP?\n*Sent using* <@U9|ChatGPT>",
      mode: respond.ALWAYS,
    });
  } finally {
    restoreAnswers();
  }
  assert.equal(seenQuestion, "What is the difference between Bolts and Track XP?");
});

test("HELP_ONLY consumes structured intent and preserves Orry follow-up context", async () => {
  const client = fakeClient();
  const originalContextIntent = intent.classifyIntentContext;
  let seen = "";
  const restoreAnswers = stubAnswers(async (_q: unknown, _c: unknown, contextPrompt: string) => {
    seen = contextPrompt;
    return { source: "Acme Docs", answer: "yes, it should be public" };
  });
  intent.classifyIntentContext = async (
    _message: string,
    _program: unknown,
    options: { threadMessages?: unknown[] },
  ) => ({
    verdict: intent.HELP_NEEDED,
    addressedToOrry: false,
    directedAtOrry: false,
    directedAtHuman: false,
    recentOrryParticipation: true,
    programRelevance: "relevant",
    confidence: "high",
    needsHelp: true,
    shouldAttemptAnswer: true,
    threadMessages: options.threadMessages,
  });

  try {
    const replied = await respond.respond({
      client,
      channel: "C-followup",
      threadTs: "t-followup-structured",
      userId: "U-followup",
      question: "does it need to be public?",
      mode: respond.HELP_ONLY,
    });
    assert.equal(replied, true);
    assert.match(seen || "", /Previous conversation/);
  } finally {
    restoreAnswers();
    intent.classifyIntentContext = originalContextIntent;
  }
});

test("an OFF_TOPIC verdict stays quiet and is not filed as a docs gap", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;
  const before = db.topGaps(50).length;

  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("flexbox has a few ways to do that");
    return { source: null, answer: "flexbox has a few ways to do that" };
  };
  intent.classifyIntent = async () => confident(intent.OFF_TOPIC);

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-offtopic",
      userId: "U-offtopic",
      question: "how do i center a div in css",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, [], "nothing should have been posted");
    assert.equal(db.topGaps(50).length, before, "an off-topic question is not a hole in the docs");
  } finally {
    answer.getAnswerOrChatStream = originalAnswer;
    intent.classifyIntent = originalIntent;
  }
});

test("addressed is passed to the gate so a direct ask escapes the scope", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;

  let seen: Record<string, unknown> | null = null;
  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("use flexbox");
    return { source: "Acme Docs", answer: "use flexbox" };
  };
  intent.classifyIntent = async (_msg: string, _prog: unknown, opts: Record<string, unknown>) => {
    seen = opts;
    return intent.HELP_NEEDED;
  };

  try {
    await respond.respond({
      client,
      channel: "C-scope",
      threadTs: "t-addressed",
      userId: "U-addressed",
      // The message does not name the bot: a bot-name plus an off-topic ask is short-circuited by
      // the bot_scope pre-check in engagement.classify before any classifier runs, so a message
      // that names Orry cannot observe the flag this test is about.
      question: "how do i center a div",
      mode: respond.HELP_ONLY,
      addressed: true,
    });
  } finally {
    answer.getAnswerOrChatStream = originalAnswer;
    intent.classifyIntent = originalIntent;
  }

  const addressedSeen = seen as Record<string, unknown> | null;
  assert.equal(addressedSeen?.addressed, true);
});

test("the answer call is handed the program record and the channel it is in", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  let seen: (AnswerOptions & { channel?: string; program?: { name?: string } }) | null = null;
  const restoreAnswers = stubAnswers(
    async (
      _q: unknown,
      _c: unknown,
      _ctx: unknown,
      opts: AnswerOptions & { channel?: string; program?: { name?: string } } = {},
    ) => {
      seen = opts;
      return { source: "Acme Docs", answer: "check the docs" };
    },
  );
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  try {
    await respond.respond({
      client,
      channel: "C-where",
      threadTs: "t-where",
      userId: "U-where",
      question: "how do i wire up the tileset exporter in my project",
      mode: respond.HELP_ONLY,
    });
  } finally {
    restoreAnswers();
    intent.classifyIntent = originalIntent;
  }

  const answerSeen = seen as (AnswerOptions & { channel?: string; program?: { name?: string } }) | null;
  assert.equal(answerSeen?.channel, "C-where");
  assert.equal(typeof answerSeen?.program, "object", "a program record, not an id string");
  assert.ok(answerSeen?.program?.name, "with a display name the prompt can use");
});

test("a validated answer is one Slack call, with no placeholder", async () => {
  await withHelpProgram(
    { id: "instant-answer", channels: ["C-instant-main"], mainChannel: "C-instant-main" },
    async (_programId: string) => {
      const client = fakeClient();
      let modelCalls = 0;
      const restoreAnswers = stubAnswers(async () => {
        modelCalls += 1;
        return { source: "Acme FAQ", answer: "anyone can join, no team needed" };
      });

      try {
        await respond.respond({
          client,
          channel: "C-instant-main",
          threadTs: "t-instant-a",
          userId: "U-instant",
          question: "who can join acme",
          mode: respond.ALWAYS,
        });
        assert.equal(modelCalls, 1);
        assert.equal(client.calls.posts.length, 1);
        assert.equal(client.calls.updates.length, 0);
        assert.equal(client.calls.posts.at(-1), "anyone can join, no team needed");
      } finally {
        restoreAnswers();
      }
    },
  );
});

test("the instant path still respects the gate", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;
  intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);

  try {
    const progId = require("./programs").forChannel("C1").id;
    cache.put("how do i export a tileset", { source: "Acme Docs", answer: "export at native size" }, progId);

    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-instant-gate",
      userId: "U-ig",
      question: "how do i export a tileset",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, []);
  } finally {
    intent.classifyIntent = originalIntent;
  }
});

test("a message with a link never takes the instant path", async () => {
  const client = fakeClient();
  let modelCalls = 0;
  const restoreAnswers = stubAnswers(async () => {
    modelCalls += 1;
    return { source: "Acme Docs", answer: "looks fine" };
  });

  const originalFetch = link.fetchUrlContent;
  link.fetchUrlContent = async () => ({ text: "a page", blocked: false });

  try {
    cache.put("how does this look", { source: "Acme Docs", answer: "cached opinion" });
    await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-link",
      userId: "U-link",
      question: "how does this look https://acme.rsvp",
      mode: respond.ALWAYS,
    });
    assert.equal(modelCalls, 1, "the link must be read, not answered from cache");
  } finally {
    restoreAnswers();
    link.fetchUrlContent = originalFetch;
  }
});

test("isClarifyingQuestion catches a hand-back that carries on past the question", () => {
  assert.equal(
    respond.isClarifyingQuestion(
      "do what? if you're asking about something acme-specific like submitting, setting up hackatime," +
        " git, or starting a project, just tell me what part you're stuck on and i can walk you through it :oke:",
    ),
    true,
  );
  assert.equal(
    respond.isClarifyingQuestion(
      "not sure what you're referring to there — drop a bit more context and i can help :oke:",
    ),
    true,
  );
  assert.equal(
    respond.isClarifyingQuestion("hey! could you clarify what you mean, then i'll have a proper go at it"),
    true,
  );
});

test("isClarifyingQuestion leaves real answers alone", () => {
  assert.equal(
    respond.isClarifyingQuestion(
      "depends what you're trying to do — if you just want a bigger canvas, set it before you start drawing," +
        " since resizing later rescales everything",
    ),
    false,
  );
  assert.equal(
    respond.isClarifyingQuestion(
      "the export part is under File > Export, and the scale option sits right under it — leave it at 1x",
    ),
    false,
  );
});

test("an unaddressed hand-back is deleted and not recorded as a docs gap", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  const handBack =
    "do what? if you're asking about something acme-specific like submitting, setting up hackatime," +
    " git, or starting a project, just tell me what part you're stuck on and i can walk you through it :oke:";

  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: handBack }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  const gapsBefore = db.topGaps(200).length;

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-handback",
      userId: "U-handback",
      question: "eh how do i do tthis ?",
      mode: respond.HELP_ONLY,
      messageTs: "m-handback",
    });

    // Ambient in a main channel: no public hand-back, only a thinking_face reaction.
    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, [], "an ambient hand-back posts no public text");
    assert.deepEqual(client.calls.reactions, [], "no reaction is added any more");
    assert.equal(db.topGaps(200).length, gapsBefore, "a hand-back is not a docs gap");
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
  }
});

test("an unclear verdict is silence, not the mention fallback", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "", unclear: true }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  const gapsBefore = db.topGaps(200).length;

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-unclear",
      userId: "U-unclear",
      question: "eh how do i do tthis ?",
      mode: respond.HELP_ONLY,
      messageTs: "m-unclear",
    });

    // An unanswerable ambient program question gets a thinking_face reaction
    // and no public text, and is not recorded as a documentation gap.
    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, [], "an ambient unclear verdict posts no public text");
    assert.deepEqual(client.calls.reactions, [], "no reaction is added any more");
    assert.equal(db.topGaps(200).length, gapsBefore, "an unanswerable message is not a docs gap");
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
  }
});

test("an unclear verdict still answers someone who addressed orry directly", async () => {
  const client = fakeClient();

  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "", unclear: true }));
  const restoreCache = stubNoCache();

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-unclear-addressed",
      userId: "U-unclear-addressed",
      question: "orry how do i do this",
      mode: respond.ALWAYS,
    });

    assert.equal(replied, true);
    assert.match(client.calls.posts.concat(client.calls.updates).join(" "), /Ask in the help channel/);
  } finally {
    restoreAnswers();
    restoreCache();
  }
});

test("stfu orry mutes the thread and leaves", async () => {
  const client = fakeClient();
  const threadTs = "t-stfu-test";

  const replied = await respond.respond({
    client,
    channel: "C1",
    threadTs,
    userId: "U1",
    question: "stfu orry",
    mode: respond.ALWAYS,
  });

  assert.equal(replied, true);
  assert.equal(db.isThreadMuted(threadTs), true, "thread is marked as muted");
  assert.match(client.calls.posts.join(" "), /leaving the thread/);
});

test("an unaddressed deterministic answer still requires support intent", async () => {
  const client = fakeClient();
  const originalLookup = lookup.answerOrChat;
  const originalIntent = intent.classifyIntent;

  lookup.answerOrChat = async () => ({
    source: "Docs",
    direct: true,
    answer: "PS5 Digital, 825gb +wireless controller is 11,400 px.",
  });
  intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-shop",
      userId: "U-shop",
      question: "how much hours needed for t4 for ps5",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, []);
  } finally {
    lookup.answerOrChat = originalLookup;
    intent.classifyIntent = originalIntent;
  }
});

test("an ordinary ungrounded answer is still thrown away by the gate", async () => {
  const client = fakeClient();
  const originalLookup = lookup.answerOrChat;
  const originalIntent = intent.classifyIntent;

  lookup.answerOrChat = async () => ({ source: null, answer: "yeah man totally" });
  intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);

  try {
    const replied = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-shop-2",
      userId: "U-shop",
      question: "lol",
      mode: respond.HELP_ONLY,
    });
    assert.equal(replied, false);
  } finally {
    lookup.answerOrChat = originalLookup;
    intent.classifyIntent = originalIntent;
  }
});

function withBrand(vars: Record<string, string | undefined>, fn: () => unknown) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v as string;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v as string;
    }
  }
}

test("a mute request works by the bot's own name", () => {
  withBrand({ ORRY_BOT_NAME: "Sol", ORRY_BOT_SLUG: "sol" }, () => {
    assert.equal(respond.isMuteRequest("stfu sol"), true);
    assert.equal(respond.isMuteRequest("sol shut up"), true);
    assert.equal(respond.isMuteRequest("sol stfu"), true);
    assert.equal(respond.isMuteRequest("quiet sol"), true);
    assert.equal(respond.isMuteRequest("be quiet sol please"), false);
  });
});

test("an unrelated message is still not a mute request", () => {
  withBrand({ ORRY_BOT_NAME: "Sol", ORRY_BOT_SLUG: "sol" }, () => {
    assert.equal(respond.isMuteRequest("how do i submit my project"), false);
    assert.equal(respond.isMuteRequest("sol how do i start"), false);
  });
});

test("with no brand set, the orry forms still match", () => {
  withBrand({ ORRY_BOT_NAME: undefined, ORRY_BOT_SLUG: undefined }, () => {
    assert.equal(respond.isMuteRequest("stfu orry"), true);
    assert.equal(respond.isMuteRequest("orry stfu"), true);
  });
});

test("a slug containing regex metacharacters is escaped, not executed", () => {
  withBrand({ ORRY_BOT_NAME: "c++ bot", ORRY_BOT_SLUG: undefined }, () => {
    assert.doesNotThrow(() => respond.isMuteRequest("stfu c++ bot"));
    assert.equal(respond.isMuteRequest("nonsense"), false);
  });
});

test("every documented stop/leave phrasing is recognized, and 'stop' alone is anchored, not bare", () => {
  assert.equal(respond.isMuteRequest("stop orry"), true);
  assert.equal(respond.isMuteRequest("orrystop"), true);
  assert.equal(respond.isMuteRequest("stoporry"), true);
  assert.equal(respond.isMuteRequest("stop pinging him"), true);
  assert.equal(respond.isMuteRequest("stop pinging"), true);
  assert.equal(respond.isMuteRequest("orry leave"), true);
  assert.equal(respond.isMuteRequest("shut up orry"), true);

  assert.equal(respond.isMuteRequest("please stop, orry already helped"), false);
  assert.equal(respond.isMuteRequest("stop the build please"), false);
  assert.equal(respond.isMuteRequest("can we stop for today"), false);
  assert.equal(respond.isMuteRequest("orry is stopping by later"), false);
});

test("help channel answers an unclear question with the uncertainty text and files no ticket", async () => {
  const originalIntent = intent.classifyIntent;

  const restoreAnswers = stubAnswers(async () => ({
    source: null,
    answer: "",
    unclear: true,
    uncertaintyReply: "I can't verify the prize amount yet, so I won't dig up a guess.",
    suggestedSource: { name: "Loadout — rewards", url: "https://docs.example.org/rewards" },
  }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  await withHelpProgram({ id: "help-unclear" }, async (_programId: string, channel: string) => {
    const client = richClient();
    try {
      const replied = await respond.respond({
        client,
        channel,
        threadTs: "t-help-unclear",
        userId: "U-user-help-1",
        question: "something totally unknown that model cannot answer",
        mode: respond.ALWAYS,
      });

      assert.equal(replied, true);
      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      assert.match(said, /can't verify the prize amount yet/);
      // In a help channel the person is already where they would be sent, so the where-to-ask
      // line is not appended and the model's own uncertainty line is the whole refusal
      // (owner's rule, 2026-12-19: one line, never a second where-to-ask).
      assert.doesNotMatch(said, /Ask in the help channel/);
      assert.doesNotMatch(said, /flagged it for a helper/);
      assert.equal(
        db.getTicketByThreadTs("t-help-unclear"),
        null,
        "no ticket is filed and nobody is handed the thread",
      );
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("a ping in the help channel gets the answer and files no ticket", async () => {
  const originalIntent = intent.classifyIntent;

  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "you can use wokwi simulator" }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  await withHelpProgram({ id: "help-firmware" }, async (_programId: string, channel: string) => {
    const client = richClient();
    try {
      const replied = await respond.respond({
        client,
        channel,
        threadTs: "t-help-firmware",
        userId: "U-user-help-2",
        question: "how do i test my firmware if i don't have hardware yet",
        mode: respond.ALWAYS,
      });

      assert.equal(replied, true);
      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      assert.match(said, /wokwi simulator/);
      assert.doesNotMatch(said, /couldn't verify|can't confirm/);
      assert.equal(db.getTicketByThreadTs("t-help-firmware"), null, "answered in place, no ticket, no helper");
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("help channel stays quiet when gate returns OFF_TOPIC in thread", async () => {
  const client = fakeClient();
  const originalAnswer = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;

  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("here is some advice");
    return { source: null, answer: "here is some advice" };
  };
  intent.classifyIntent = async () => confident(intent.OFF_TOPIC);

  try {
    const replied = await respond.respond({
      client,
      channel: "C0MAIN00001",
      threadTs: "t-help-offtopic",
      userId: "U-user-help-3",
      question: "how do i test my custom python script",
      mode: respond.HELP_ONLY,
    });

    assert.equal(replied, false);
    assert.deepEqual(client.calls.posts, []);
  } finally {
    answer.getAnswerOrChatStream = originalAnswer;
    intent.classifyIntent = originalIntent;
  }
});

test("an ungrounded answer in help declines with uncertainty even when ORRY_REQUIRE_GROUNDED_ANSWER is set", async () => {
  const originalIntent = intent.classifyIntent;
  const origEnv = process.env.ORRY_REQUIRE_GROUNDED_ANSWER ?? process.env.RIVET_REQUIRE_GROUNDED_ANSWER;

  const restoreAnswers = stubAnswers(async () => ({
    source: null,
    answer: "i am not sure about grant amounts",
  }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  process.env.ORRY_REQUIRE_GROUNDED_ANSWER = "1";

  await withHelpProgram({ id: "help-grounded-req" }, async (_programId: string, channel: string) => {
    const client = richClient();
    try {
      const replied = await respond.respond({
        client,
        channel,
        threadTs: "t-help-ungrounded",
        userId: "U-user-help-4",
        question: "how much grant for laptop",
        mode: respond.ALWAYS,
      });

      assert.equal(replied, true);
      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      assert.doesNotMatch(said, /grant amounts/);
      assert.doesNotMatch(said, /Ask in the help channel/, "already in the help channel");
      assert.equal(db.getTicketByThreadTs("t-help-ungrounded"), null, "declining files no ticket");
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
      if (origEnv === undefined) delete process.env.ORRY_REQUIRE_GROUNDED_ANSWER;
      else process.env.ORRY_REQUIRE_GROUNDED_ANSWER = origEnv;
    }
  });
});

test("isGroundedAnswer correctly identifies grounded vs ungrounded answers", () => {
  const { isGroundedAnswer } = respond;
  assert.equal(isGroundedAnswer(null), false);
  assert.equal(isGroundedAnswer({ source: "NONE", answer: "UNCLEAR" }), false);
  assert.equal(
    isGroundedAnswer({
      source: "Questions the bot should NOT invent answers for",
      answer: "there is no confirmed answer",
    }),
    false,
  );
  assert.equal(isGroundedAnswer({ source: "Bot behavior rule", answer: "ask in the help channel" }), false);
  assert.equal(isGroundedAnswer({ source: "Program FAQ", answer: "i'm not sure about that item" }), false);
  assert.equal(isGroundedAnswer({ source: "Program catalog", answer: "you should check the site" }), false);
  assert.equal(isGroundedAnswer({ source: "Program FAQ", answer: "suggest asking in the help channel" }), false);
  assert.equal(
    isGroundedAnswer(
      {
        source: "Live FAQ",
        answer: "Every hour of work submitted adds 20 minutes to the livestream timer.",
        passageCitations: ["p1"],
        citationEvidence: [
          {
            id: "p1",
            source: "Live FAQ",
            text: "Every hour of work submitted adds 20 minutes to the livestream timer.",
            programId: "live",
          },
        ],
      },
      { id: "live" },
    ),
    true,
  );
  assert.equal(
    isGroundedAnswer(
      {
        source: "Live FAQ",
        answer: "Projects started or recorded before Live began are allowed.",
        passageCitations: ["p1"],
        citationEvidence: [
          {
            id: "p1",
            source: "Live FAQ",
            text: "Projects started or recorded before Live began are allowed.",
            programId: "live",
          },
        ],
      },
      { id: "live" },
    ),
    true,
  );
  assert.equal(isGroundedAnswer({ source: "Live FAQ", answer: "uncited source answer" }, { id: "live" }), false);
});

test("isGroundedAnswer judges a cited answer by its citations and channel links, not its wording", () => {
  const { isGroundedAnswer } = respond;
  const cited = (text: string, source = "Program FAQ") => ({
    source,
    answer: text,
    passageCitations: ["p1"],
    citationEvidence: [{ id: "p1", source, text: "Source text.", programId: "live" }],
  });
  const live = { id: "live", helpChannel: "C_HELP" };

  assert.equal(isGroundedAnswer(cited("There is no official deadline [E1]."), live), true);
  assert.equal(isGroundedAnswer(cited("check in on the FAQ [E1]."), live), true);
  assert.equal(isGroundedAnswer(cited("Step #2 is the upload [E1]."), live), true);
  assert.equal(isGroundedAnswer(cited("I'm not sure about the rest [E1]. Track XP is permanent [E1]."), live), true);
  assert.equal(
    isGroundedAnswer(
      cited("Kept fact [E1]. I couldn't confirm this part: “Dogs” in the docs, so I can't answer those parts."),
      live,
    ),
    true,
    "a partial answer with its UNRESOLVED note is still grounded",
  );
  assert.equal(isGroundedAnswer(cited("Ask in <#C_HELP> for that [E1].", "Program FAQ"), live), true);

  assert.equal(
    isGroundedAnswer(cited("Ask in <#C_OTHER> for that [E1]."), live),
    false,
    "other channels are never linked",
  );
  assert.equal(
    isGroundedAnswer(cited("Ask in <#C_HELP> for that [E1]."), {
      id: "live",
      helpChannel: "C_HELP",
      requireGroundedAnswer: true,
    }),
    false,
    "grounded-only programs carry no channel links",
  );
  assert.equal(isGroundedAnswer(cited("Ask in #loadout-help [E1]."), live), false);

  assert.equal(isGroundedAnswer(cited("**UNCLEAR**"), live), false);
  assert.equal(isGroundedAnswer(cited("NONE"), live), false);
  assert.equal(isGroundedAnswer({ ...cited("Fact [E1]."), source: "NONE" }, live), false);
  assert.equal(
    isGroundedAnswer({ source: "Program FAQ", answer: "There is no official deadline." }, live),
    false,
    "uncited",
  );
});

test("stripChannelMentions keeps a named channel and names an unnamed one", () => {
  const { stripChannelMentions } = respond;
  assert.equal(stripChannelMentions("ask in <#C0CHAN00002|orry>"), "ask in #orry");
  assert.equal(stripChannelMentions("check #loadout-help for updates"), "check #loadout-help for updates");
  assert.equal(stripChannelMentions("regular text without channels"), "regular text without channels");
});

test("a meta source or channel redirect stays unposted in a DM, with uncertainty instead", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;
  const origEnv = process.env.ORRY_REQUIRE_GROUNDED_ANSWER ?? process.env.RIVET_REQUIRE_GROUNDED_ANSWER;

  const restoreAnswers = stubAnswers(async () => ({
    source: "Questions the bot should NOT invent answers for",
    answer: "there is no confirmed answer, ask in #help-channel",
  }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  process.env.ORRY_REQUIRE_GROUNDED_ANSWER = "1";

  try {
    const replied = await respond.respond({
      client,
      channel: "C0CHAN00006",
      threadTs: "t-help-ai-limit",
      userId: "U-user-ai",
      question: "What is the exact percentage limit of AI code allowed?",
      mode: respond.ALWAYS,
      isDm: true,
    });

    assert.equal(replied, true);
    const said = [...client.calls.posts, ...client.calls.updates].join(" ");
    assert.doesNotMatch(said, /help-channel/);
    assert.match(said, /Ask in the help channel/);
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
    if (origEnv === undefined) delete process.env.ORRY_REQUIRE_GROUNDED_ANSWER;
    else process.env.ORRY_REQUIRE_GROUNDED_ANSWER = origEnv;
  }
});

test("sensitive-category questions get no model call, no ticket and no public post", async () => {
  const programs = require("./programs");
  const db = require("./db");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "sens", name: "Sens", helpChannel: "C-SENS", channels: ["C-SENS"], sensitiveCategories: ["reimbursement"] },
  ]);
  programs.invalidate();
  const client = fakeClient();
  let modelCalls = 0;
  const original = answer.getAnswerOrChatStream;
  answer.getAnswerOrChatStream = async () => {
    modelCalls += 1;
    return { source: "x", answer: "never" };
  };
  try {
    const handled = await respond.respond({
      client,
      channel: "C-SENS",
      threadTs: "t-sens-1",
      userId: "U-sens",
      question: "can I get a reimbursement exception for my flight",
      mode: respond.ALWAYS,
    });
    assert.equal(handled, true);
    assert.equal(modelCalls, 0);
    assert.equal(db.getTicketByThreadTs("t-sens-1"), null);
    assert.deepEqual(client.calls.posts, []);
  } finally {
    answer.getAnswerOrChatStream = original;
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("a classifier outage in a help channel is silence: no reply, no ticket, no helper", async () => {
  const db = require("./db");
  const savedHelp = config.slack.helpChannel;
  config.slack.helpChannel = "C0OUTAGE";
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;
  intent.classifyIntent = async () => null;
  try {
    const replied = await respond.respond({
      client,
      channel: "C0OUTAGE",
      threadTs: "t-outage-1",
      userId: "U-out",
      question: "my pcb never arrived",
      mode: respond.HELP_ONLY,
    });
    assert.equal(replied, false);
    assert.equal(db.getTicketByThreadTs("t-outage-1"), null);
    assert.deepEqual(client.calls.posts, []);
  } finally {
    intent.classifyIntent = originalIntent;
    config.slack.helpChannel = savedHelp;
  }
});

test("shadow mode evaluates but sends nothing publicly", async () => {
  const db = require("./db");
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "shdw", name: "Shadow", helpChannel: "C-SHDW", channels: ["C-SHDW"], shadowMode: true },
  ]);
  programs.invalidate();
  const client = fakeClient();
  const posted: SlackPost[] = [];
  client.chat.postMessage = async (p: SlackPost) => {
    posted.push(p);
    return { ts: "x" };
  };
  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "hmm not sure" }));
  const restoreCache = stubNoCache();
  try {
    const handled = await respond.respond({
      client,
      channel: "C-SHDW",
      threadTs: "t-shdw-1",
      userId: "U-shdw",
      question: "when is the deadline",
      mode: respond.ALWAYS,
    });
    assert.equal(handled, true);
    assert.equal(posted.length, 0, "shadow must not post");
    assert.equal(db.getTicketByThreadTs("t-shdw-1"), null, "shadow no longer files a ticket");
  } finally {
    restoreAnswers();
    restoreCache();
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("a support question in an active help channel gets the answer and files no ticket", async () => {
  const db = require("./db");
  const originalIntent = intent.classifyIntent;
  const restoreAnswers = stubAnswers(async () => ({
    source: "Docs",
    answer: "here is how to get started with your project",
  }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  await withHelpProgram({ id: "one-terminal" }, async (_programId: string, channel: string) => {
    const client = richClient();
    try {
      const threadTs = "t-help-open";
      const replied = await respond.respond({
        client,
        channel,
        threadTs,
        userId: "U-open",
        question: "how do I get started?",
        mode: respond.ALWAYS,
      });
      assert.equal(replied, true);

      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      assert.match(said, /here is how to get started/);
      assert.doesNotMatch(said, /Someone will be here to help you soon/);
      assert.equal(db.getTicketByThreadTs(threadTs), null, "answering a support question files no ticket");
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("rate limiting posts no notice, creates no tickets and leaves no stuck placeholders because a stall is not a message", async () => {
  const db = require("./db");
  const rateLimit = require("./rateLimit");
  const client = fakeClient();

  const userId = "U-rate-limit-test";
  for (let i = 0; i < 20; i++) {
    rateLimit.check(userId);
  }

  const threadTs = "t-rate-limit-thread";
  const replied = await respond.respond({
    client,
    channel: "C1",
    threadTs,
    userId,
    question: "orry are you there?",
    mode: respond.ALWAYS,
  });

  assert.equal(replied, false);
  const ticket = db.getTicketByThreadTs(threadTs);
  assert.equal(ticket, null, "rate limiting must not open tickets");
  // A rate limit is a stall, not a message: the slow-down notice was deleted, so the room hears
  // nothing at all rather than "slow down a sec" (2026-12-20).
  assert.doesNotMatch(client.calls.posts.join(" "), /slow down/);
  assert.deepEqual(client.calls.posts, [], "no notice posted");
  assert.deepEqual(
    client.calls.posts.filter((t: string) => t === "_thinking..._"),
    [],
    "no placeholder posted",
  );
});

test("answer generation throwing gives an addressed question an honest decline and files no ticket", async () => {
  const db = require("./db");
  const originalStream = answer.getAnswerOrChatStream;
  const originalIntent = intent.classifyIntent;
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  answer.getAnswerOrChatStream = async (_q: string, _c: string, _ctx: string, { onText }: StreamOptions = {}) => {
    if (onText) onText("something partial");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    throw new Error("provider error");
  };

  await withHelpProgram({ id: "esc-throw" }, async (_programId: string, channel: string) => {
    const client = richClient();
    try {
      const threadTs = "t-esc-throw";
      await respond.respond({
        client,
        channel,
        threadTs,
        userId: "U-esc-throw",
        question: "my pcb won't power on",
        mode: respond.ALWAYS,
      });

      assert.equal(db.getTicketByThreadTs(threadTs), null, "a failed answer files no ticket");
      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      // The honest decline is the plain line, without the asker's words quoted back (2026-12-19).
      assert.match(said, /I don't have that one/, "an addressed question still gets an honest decline");
      assert.doesNotMatch(said, /pcb won't power on/);
      assert.doesNotMatch(said, /Someone will be here to help you soon/);
    } finally {
      answer.getAnswerOrChatStream = originalStream;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("provider outage answers an addressed message with the error line, not a dangling thinking line", async () => {
  const client = richClient();
  const originalLookup = lookup.answerOrChat;
  lookup.answerOrChat = async () => {
    throw Object.assign(new Error("all providers unavailable"), { providerFailure: true });
  };
  try {
    const handled = await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-provider-outage",
      userId: "U-provider-outage",
      question: "orry what is this ysws?",
      mode: respond.ALWAYS,
    });
    // Addressed never means silence: a person who pinged a bot that cannot think gets the error
    // line in the placeholder rather than a "_thinking..._" left hanging or nothing at all.
    assert.equal(handled, true);
    assert.ok(
      client.posts.some((post: { text?: string }) => /having trouble thinking/.test(post.text || "")),
      "the error line replaces the placeholder",
    );
  } finally {
    lookup.answerOrChat = originalLookup;
  }
});

test("prevent public reasoning and instruction leak in respond()", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;

  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  const restoreAnswers = stubAnswers(async () => ({
    source: null,
    answer:
      "<think>internal hidden reasoning</think>Safety Assessment: Safe.\n**Thinking Process:**\nHere is the real answer.",
  }));
  const restoreCache = stubNoCache();

  try {
    await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-reasoning-leak",
      userId: "U-reasoning",
      question: "orry explain this",
      mode: respond.ALWAYS,
    });

    const said = [...client.calls.posts, ...client.calls.updates].join(" ");
    assert.match(said, /Here is the real answer\./);
    assert.doesNotMatch(said, /internal hidden reasoning/);
    assert.doesNotMatch(said, /Safety Assessment/);
    assert.doesNotMatch(said, /Thinking Process/);
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
  }
});

test("the mute acknowledgement is branded with the resolved program's support identity", async () => {
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    {
      id: "branded-prog",
      name: "Branded",
      supportName: "Branded Help",
      helpChannel: "C-BRANDED",
      channels: ["C-BRANDED"],
    },
  ]);
  programs.invalidate();

  const posted: SlackPost[] = [];
  const client = {
    chat: {
      postMessage: async (payload: SlackPost) => {
        posted.push(payload);
        return { ts: "b-1" };
      },
    },
  };

  try {
    const handled = await respond.respond({
      client,
      channel: "C-BRANDED",
      threadTs: "t-brand-mute",
      userId: "U-brand",
      question: "stfu orry",
      mode: respond.ALWAYS,
    });
    assert.equal(handled, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].username, "Branded Help", "the mute ack must carry this program's own support identity");
  } finally {
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

function withHelpProgram(
  overrides: Record<string, unknown> & { id?: string },
  fn: (programId: string, channel: string) => Promise<unknown>,
) {
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  const id = overrides.id || "ticket-prog";
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id, name: id, helpChannel: `C-${id}`, channels: [`C-${id}`], ...overrides },
  ]);
  programs.invalidate();
  return Promise.resolve()
    .then(() => fn(id, `C-${id}`))
    .finally(() => {
      if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
      else process.env.ORRY_PROGRAMS_JSON = saved;
      programs.invalidate();
    });
}

function richClient() {
  const posts: SlackPost[] = [];
  const reacted: string[] = [];
  return {
    posts,
    reacted,
    chat: {
      postMessage: async (payload: SlackPost) => {
        posts.push(payload);
        return { ts: `msg-${posts.length}` };
      },
      update: async (payload: SlackPost) => {
        posts.push({ ...payload, isUpdate: true });
        return {};
      },
    },
    reactions: {
      add: async ({ name }: { name?: string }) => {
        reacted.push(name || "");
        return {};
      },
    },
  };
}

test("HELP_ONLY rejects intent before answer generation and ticket creation", async () => {
  const lookup = require("./lookup");
  await withHelpProgram({ id: "intent-first" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalLookup = lookup.answerOrChat;
    const originalIntent = intent.classifyIntent;
    let answerCalls = 0;
    lookup.answerOrChat = async () => {
      answerCalls += 1;
      return { source: "Docs", answer: "must not be used" };
    };
    intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-intent-first",
        userId: "U-intent-first",
        question: "just chatting about the project",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false);
      assert.equal(answerCalls, 0, "rejected support intent must not call answer generation");
      assert.equal(db.getTicketByThreadTs("t-intent-first"), null, "rejected support intent must not create a ticket");
      assert.deepEqual(client.posts, []);
    } finally {
      lookup.answerOrChat = originalLookup;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("chatter that clears the noise filter still selects no helper and opens no ticket", async () => {
  const lookup = require("./lookup");
  await withHelpProgram({ id: "chatter-no-select", helperPing: true }, async (_programId: string, channel: string) => {
    for (const chatter of ["lol what do u think", "wtf is happening", "hii everyone"]) {
      const client = richClient();
      const originalLookup = lookup.answerOrChat;
      const originalIntent = intent.classifyIntent;
      lookup.answerOrChat = async () => ({ source: "Docs", answer: "must not be used" });
      intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
      try {
        const handled = await respond.respond({
          client,
          channel,
          threadTs: `t-chatter-${chatter.length}`,
          userId: "U-chatter",
          question: chatter,
          mode: respond.HELP_ONLY,
        });
        assert.equal(handled, false, chatter);
        assert.equal(db.getTicketByThreadTs(`t-chatter-${chatter.length}`), null, chatter);
        assert.deepEqual(client.posts, [], chatter);
      } finally {
        lookup.answerOrChat = originalLookup;
        intent.classifyIntent = originalIntent;
      }
    }
  });
});

test("grounded HELP_ONLY support still answers when tickets are disabled", async () => {
  const lookup = require("./lookup");
  await withHelpProgram(
    { id: "answers-no-tickets", ticketsEnabled: false },
    async (programId: string, channel: string) => {
      const client = richClient();
      const originalLookup = lookup.answerOrChat;
      const originalIntent = intent.classifyIntent;
      lookup.answerOrChat = async () => ({
        source: "Docs",
        answer: "export as PNG at native size <https://docs.example/export|Docs — Exporting>",
        passageCitations: ["p1"],
        citationEvidence: [
          {
            id: "p1",
            programId,
            source: "Docs",
            text: "Export as PNG at native size.",
          },
        ],
      });
      intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
      try {
        const handled = await respond.respond({
          client,
          channel,
          threadTs: "t-no-tickets-grounded",
          userId: "U-no-tickets",
          question: "how do I export my sprite?",
          mode: respond.HELP_ONLY,
        });
        assert.equal(handled, true);
        assert.match(client.posts.map((p: SlackPost) => p.text || "").join(" "), /export as PNG/);
        assert.equal(db.getTicketByThreadTs("t-no-tickets-grounded"), null);
      } finally {
        lookup.answerOrChat = originalLookup;
        intent.classifyIntent = originalIntent;
      }
    },
  );
});

test("an accepted support question with no grounded answer stays quiet and files no ticket", async () => {
  const lookup = require("./lookup");
  await withHelpProgram({ id: "no-grounding" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalLookup = lookup.answerOrChat;
    const originalIntent = intent.classifyIntent;
    lookup.answerOrChat = async () => ({ source: null, answer: "I am not sure" });
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-no-grounding",
        userId: "U-no-grounding",
        question: "my board will not power on, what should I check?",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false);
      assert.equal(client.posts.length, 0, "nothing is posted");
      assert.equal(db.getTicketByThreadTs("t-no-grounding"), null, "no ticket is filed");
    } finally {
      lookup.answerOrChat = originalLookup;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("persisted aiAnswers=false skips answer generation and stays silent with no ticket", async () => {
  const lookup = require("./lookup");
  await withHelpProgram({ id: "answers-off", aiAnswers: false }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalLookup = lookup.answerOrChat;
    const originalIntent = intent.classifyIntent;
    let answerCalls = 0;
    lookup.answerOrChat = async () => {
      answerCalls += 1;
      return { source: "Docs", answer: "must not be used" };
    };
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-answers-off",
        userId: "U-answers-off",
        question: "how do I fix my board?",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false);
      assert.equal(answerCalls, 0);
      assert.equal(client.posts.length, 0, "nothing is posted");
      assert.equal(db.getTicketByThreadTs("t-answers-off"), null, "no ticket is filed either");
    } finally {
      lookup.answerOrChat = originalLookup;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("a grounded answer in help files no ticket and carries no ticket buttons", async () => {
  const db = require("./db");
  await withHelpProgram({ id: "grounded" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "export as PNG at native size" }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-grounded-1",
        userId: "U-grounded",
        question: "how do I export my sprite?",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, true);
      assert.match(answerText(client), /export as PNG/);

      assert.equal(db.getTicketByThreadTs("t-grounded-1"), null, "a grounded answer files no ticket");
      const everyBlock = client.posts.flatMap((p: SlackPost) => p.blocks || []);
      assert.ok(
        !everyBlock.some((b: SlackBlock) =>
          (b.elements || []).some((e: SlackElement) => ["st_resolve", "st_reopen"].includes(e.action_id || "")),
        ),
        "the answer carries no ticket buttons",
      );
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("resolving twice records one transition and posts one confirmation; an unauthorized user cannot resolve", async () => {
  const db = require("./db");
  const tickets = require("./tickets");
  await withHelpProgram({ id: "dblresolve" }, async (programId: string, channel: string) => {
    const client = richClient();
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "ok" }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      // respond no longer files tickets; seed one the way history or the dashboard would.
      const ticketId = db.createTicket({
        programId,
        channel,
        threadTs: "t-dbl-1",
        requesterId: "U-owner",
        question: "how do rewards work?",
      });
      const ticket = db.getTicket(ticketId);

      const stranger = await tickets.publicResolveTicket({ ticketId: ticket.id, actorId: "U-random-nobody", client });
      assert.equal(stranger.error, "not_authorized");

      const first = await tickets.publicResolveTicket({ ticketId: ticket.id, actorId: "U-owner", client });
      const second = await tickets.publicResolveTicket({ ticketId: ticket.id, actorId: "U-owner", client });
      assert.equal(first.ok, true);
      assert.equal(second.deduped, true);
      const resolvedEvents = db
        .listTicketEvents(ticket.id)
        .filter((e: { event_type: string }) => e.event_type === "resolved");
      assert.equal(resolvedEvents.length, 1, "exactly one persisted resolved transition");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("an unanswerable help question stays silent and files no ticket: no specialist routing", async () => {
  const db = require("./db");
  await withHelpProgram(
    { id: "escreuse", autoAssign: true, organizerChannel: "C-escreuse-org" },
    async (programId: string, channel: string) => {
      const client = richClient();
      const originalIntent = intent.classifyIntent;
      const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "", unclear: true }));
      const restoreCache = stubNoCache();
      intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
      require("./db").syncHelper({ programId, userId: "U-SPECIALIST", source: "manual" });
      try {
        const handled = await respond.respond({
          client,
          channel,
          threadTs: "t-escreuse-1",
          userId: "U-escreuse",
          question: "my board never powers on",
          mode: respond.HELP_ONLY,
        });
        assert.equal(handled, false);

        const allTickets = db.handle().query("SELECT * FROM tickets WHERE channel = ?").all(channel);
        assert.equal(allTickets.length, 0, "no ticket is filed, so nothing can be routed to a specialist");
        assert.equal(client.posts.length, 0, "nothing is posted");
      } finally {
        restoreAnswers();
        restoreCache();
        intent.classifyIntent = originalIntent;
      }
    },
  );
});

function answerText(client: { posts: SlackPost[] }) {
  const isTicketUI = (p: SlackPost) =>
    /Someone will be here to help you soon|Resolved by|Ticket reopened/i.test(p.text || "") ||
    (p.blocks || []).some((b: SlackBlock) =>
      (b.elements || []).some((e: SlackElement) => /^st_/.test(e.action_id || "")),
    );
  const real = client.posts.filter((p: SlackPost) => p.text !== "_thinking..._" && !isTicketUI(p));
  const post =
    real.find((p: SlackPost) => (p.blocks || []).some((b: SlackBlock) => b.type === "section")) || real[0] || {};
  const section = (post.blocks || []).find((b: SlackBlock) => b.type === "section");
  return (section && section.text && section.text.text) || post.text || "";
}

test("a program's reply signature ends its genuine answers (grounded and conversational)", async () => {
  const SIG = "stay helpful :signal:";

  await withHelpProgram({ id: "hw-sig-grounded", replySignature: SIG }, async (_programId: string, channel: string) => {
    const client = richClient();
    const oi = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "Tier 2 needs a testbench." }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      await respond.respond({
        client,
        channel,
        threadTs: "t-hwsig-1",
        userId: "U1",
        question: "does tier 2 need a testbench?",
        mode: respond.HELP_ONLY,
      });
      assert.ok(
        answerText(client).trimEnd().endsWith(SIG),
        `grounded answer must end with the signature: ${answerText(client)}`,
      );
    } finally {
      restoreAnswers();
      intent.classifyIntent = oi;
    }
  });

  await withHelpProgram({ id: "hw-sig-chat", replySignature: SIG }, async (_programId: string, channel: string) => {
    const client = richClient();
    const oi = intent.classifyIntent;
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    const restoreAnswers = stubAnswers(async () => ({
      source: null,
      answer: "yeah the iCE40 board handles that fine",
    }));
    try {
      await respond.respond({
        client,
        channel,
        threadTs: "t-hwsig-2",
        userId: "U2",
        question: "mr.wire can i use the ice40 board for this",
        mode: respond.ALWAYS,
      });
      assert.ok(
        answerText(client).trimEnd().endsWith(SIG),
        `conversational answer must end with the signature: ${answerText(client)}`,
      );
    } finally {
      restoreAnswers();
      intent.classifyIntent = oi;
    }
  });
});

test("the reply signature is never stapled to a fallback or an escalation acknowledgement", async () => {
  const SIG = "stay helpful :signal:";

  await withHelpProgram({ id: "hw-sig-fb", replySignature: SIG }, async (_programId: string, channel: string) => {
    const client = richClient();
    const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "", unclear: true }));
    const restoreCache = stubNoCache();
    try {
      await respond.respond({
        client,
        channel,
        threadTs: "t-hwsig-3",
        userId: "U3",
        question: "mr.wire???",
        mode: respond.ALWAYS,
      });
      assert.ok(
        !answerText(client).includes("stay helpful"),
        "the human-defer fallback must not carry the catchphrase",
      );
    } finally {
      restoreAnswers();
      restoreCache();
    }
  });

  await withHelpProgram(
    { id: "hw-sig-esc", replySignature: SIG, organizerChannel: "C-hw-sig-esc-org" },
    async (_programId: string, channel: string) => {
      const client = richClient();
      const oi = intent.classifyIntent;
      const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "", unclear: true }));
      const restoreCache = stubNoCache();
      intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
      try {
        await respond.respond({
          client,
          channel,
          threadTs: "t-hwsig-4",
          userId: "U4",
          question: "my board is bricked and my deadline is tonight",
          mode: respond.HELP_ONLY,
        });
        const everything = client.posts
          .map(
            (p: SlackPost) =>
              (p.text || "") +
              " " +
              (p.blocks || [])
                .map(
                  (b: SlackBlock) =>
                    (b.text && b.text.text) || (b.elements || []).map((e: SlackElement) => e.text || "").join(" "),
                )
                .join(" "),
          )
          .join("\n");
        assert.ok(!everything.includes("stay helpful"), `escalation must stay serious, no catchphrase:\n${everything}`);
      } finally {
        restoreAnswers();
        restoreCache();
        intent.classifyIntent = oi;
      }
    },
  );
});

test("reply signature stays scoped to its program — an unsigned program never inherits it", async () => {
  await withHelpProgram({ id: "acme-unsigned" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const oi = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "export as PNG at native size" }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      await respond.respond({
        client,
        channel,
        threadTs: "t-acme-u1",
        userId: "U5",
        question: "how do I export my sprite?",
        mode: respond.HELP_ONLY,
      });
      const body = answerText(client);
      assert.ok(
        !body.includes("stay helpful") && !body.includes(":signal:"),
        `unsigned program must not inherit another program's catchphrase: ${body}`,
      );
    } finally {
      restoreAnswers();
      intent.classifyIntent = oi;
    }
  });
});

test("chatter addressed in a help channel gets one short line and opens no ticket", async () => {
  const db = require("./db");
  await withHelpProgram({ id: "chatter" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "haha yeah" }));
    intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-chatter-1",
        userId: "U-chatter",
        question: "sam see you at the call",
        mode: respond.ALWAYS,
      });
      // Addressed means it gets a line, not silence; it is still not a support request, so no
      // ticket is opened on it.
      assert.equal(handled, true);
      const ticket = db.getTicketByThreadTs("t-chatter-1");
      assert.equal(ticket, null, "chatter is not a support request, so no ticket");
      assert.equal(client.posts.length, 1, "one short line, no silence");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("an off-topic question in a program scoped to itself stays silent and creates no ticket", async () => {
  const db = require("./db");
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "scoped", name: "Scoped", scope: "program", channels: ["C-scoped"] },
  ]);
  programs.invalidate();
  const client = richClient();
  const originalIntent = intent.classifyIntent;
  const originalAnswer = answer.getAnswerOrChatStream;
  intent.classifyIntent = async () => confident(intent.OFF_TOPIC);
  answer.getAnswerOrChatStream = async () => ({ source: null, answer: "" });
  try {
    const handled = await respond.respond({
      client,
      channel: "C-scoped",
      threadTs: "t-offtopic-1",
      userId: "U-offtopic",
      question: "what's the capital of France",
      mode: respond.HELP_ONLY,
    });
    assert.equal(handled, false);
    assert.equal(db.getTicketByThreadTs("t-offtopic-1"), null);
  } finally {
    intent.classifyIntent = originalIntent;
    answer.getAnswerOrChatStream = originalAnswer;
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("two tenants asking the identical question in their own help channels are each answered in their own channel with no ticket", async () => {
  const db = require("./db");
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "tenant-a", name: "TenantA", helpChannel: "C-tenant-a", channels: ["C-tenant-a"] },
    { id: "tenant-b", name: "TenantB", helpChannel: "C-tenant-b", channels: ["C-tenant-b"] },
  ]);
  programs.invalidate();
  const client = richClient();
  const originalIntent = intent.classifyIntent;
  const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "same answer for everyone" }));
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  try {
    await respond.respond({
      client,
      channel: "C-tenant-a",
      threadTs: "t-tenant-a-1",
      userId: "U-a",
      question: "how do reimbursements work?",
      mode: respond.HELP_ONLY,
    });
    await respond.respond({
      client,
      channel: "C-tenant-b",
      threadTs: "t-tenant-b-1",
      userId: "U-b",
      question: "how do reimbursements work?",
      mode: respond.HELP_ONLY,
    });

    const postedChannels = client.posts.map((p: SlackPost) => p.channel);
    assert.ok(postedChannels.includes("C-tenant-a"), "tenant A is answered in its own help channel");
    assert.ok(postedChannels.includes("C-tenant-b"), "tenant B is answered in its own help channel");
    assert.equal(db.getTicketByThreadTs("t-tenant-a-1"), null, "tenant A files no ticket");
    assert.equal(db.getTicketByThreadTs("t-tenant-b-1"), null, "tenant B files no ticket");
  } finally {
    restoreAnswers();
    intent.classifyIntent = originalIntent;
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("public_tickets_enabled=false: Orry still answers, but no ticket is created", async () => {
  const db = require("./db");
  await withHelpProgram({ id: "notix", publicTicketsEnabled: false }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "still answering" }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-notix-1",
        userId: "U-notix",
        question: "how do I get started",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, true);
      assert.equal(client.posts.length, 1, "orry still replies");
      assert.equal(db.getTicketByThreadTs("t-notix-1"), null, "no ticket when public tickets are off");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("public_tickets_enabled=true (default): a same-thread follow-up is answered and still files no ticket", async () => {
  const db = require("./db");
  await withHelpProgram({ id: "dedupe" }, async (_programId: string, channel: string) => {
    const client = richClient();
    const originalIntent = intent.classifyIntent;
    let answerText = "first answer";
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: answerText }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      await respond.respond({
        client,
        channel,
        threadTs: "t-dedupe-1",
        userId: "U-dedupe",
        question: "my board won't boot up at all",
        mode: respond.HELP_ONLY,
      });
      assert.equal(db.getTicketByThreadTs("t-dedupe-1"), null, "the first message files no ticket");

      answerText = "a follow-up clarifying answer";
      await respond.respond({
        client,
        channel,
        threadTs: "t-dedupe-1",
        userId: "U-dedupe",
        question: "what if I'm on a team?",
        mode: respond.HELP_ONLY,
      });

      const rows = db.handle().query("SELECT id FROM tickets WHERE thread_ts = ?").all("t-dedupe-1");
      assert.equal(rows.length, 0, "a follow-up in the same thread files no ticket either");
      const said = client.posts.map((p: SlackPost) => p.text || "").join(" ");
      assert.match(said, /first answer/);
      assert.match(said, /a follow-up clarifying answer/, "the follow-up is still answered");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("HELP_ONLY answers HELP_NEEDED, drops on CASUAL_CHAT", async () => {
  await withHelpProgram({ id: "chargate" }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    try {
      let restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "held answer text" }));
      intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
      const clientOk = richClient();
      const handledOk = await respond.respond({
        client: clientOk,
        channel,
        threadTs: "t-char-hold-1",
        userId: "U-char-hold",
        question: "how do i submit my project",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handledOk, true);
      assert.ok(clientOk.posts.length >= 1);
      assert.ok(clientOk.posts.some((p: SlackPost) => /held answer text/.test(p.text || "")));
      assert.equal(db.getTicketByThreadTs("t-char-hold-1"), null, "an engaged help question files no ticket");
      restoreAnswers();

      restoreAnswers = stubAnswers(async () => ({ source: null, answer: "should never surface" }));
      intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
      const clientDrop = richClient();
      const handledDrop = await respond.respond({
        client: clientDrop,
        channel,
        threadTs: "t-char-drop-1",
        userId: "U-char-drop",
        question: "lol that game was wild",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handledDrop, false, "CASUAL_CHAT still suppresses Orry's reply");
      assert.equal(db.getTicketByThreadTs("t-char-drop-1"), null, "casual chatter must not become a ticket");
      assert.ok(
        !clientDrop.posts.some((p: SlackPost) => /should never surface/.test(p.text || "")),
        "the dropped answer never surfaces",
      );
      restoreAnswers();
    } finally {
      intent.classifyIntent = originalIntent;
    }
  });
});

test("HELP_ONLY classifier failure is silence: no reply and no ticket", async () => {
  await withHelpProgram({ id: "charnull" }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "a docs answer" }));
    const restoreCache = stubNoCache();
    intent.classifyIntent = async () => null;
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-char-null-1",
        userId: "U-char-null",
        question: "how do i submit",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false, "when the gate cannot decide, nothing is said");
      assert.equal(db.getTicketByThreadTs("t-char-null-1"), null);
      assert.deepEqual(client.posts, []);
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("a program help channel still attempts its owned answer when intent classification fails", async () => {
  await withHelpProgram(
    {
      id: "owned-program",
      name: "Owned Program",
      sources: [{ name: "Owned Program Docs", type: "text", content: "Owned program answer" }],
    },
    async (_programId: string, channel: string) => {
      const originalAnswer = answer.getAnswerOrChat;
      const originalIntent = intent.classifyIntent;
      let answerCalled = false;
      answer.getAnswerOrChat = async () => {
        answerCalled = true;
        return { source: "Owned Program Docs", answer: "Owned program answer" };
      };
      intent.classifyIntent = async () => null;
      try {
        const client = richClient();
        const handled = await respond.respond({
          client,
          channel,
          threadTs: "t-owned-null-1",
          userId: "U-owned-null",
          question: "what is this program",
          mode: respond.HELP_ONLY,
        });
        assert.equal(handled, true);
        assert.equal(answerCalled, true);
      } finally {
        answer.getAnswerOrChat = originalAnswer;
        intent.classifyIntent = originalIntent;
      }
    },
  );
});

test("OFF_TOPIC in a help channel stays silent", async () => {
  await withHelpProgram({ id: "charoff", scope: "program" }, async (_programId: string, channel: string) => {
    const original = answer.getAnswerOrChatStream;
    const originalIntent = intent.classifyIntent;
    answer.getAnswerOrChatStream = async () => ({
      source: null,
      answer: "that one belongs to another program, try their channel",
    });
    intent.classifyIntent = async () => confident(intent.OFF_TOPIC);
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-char-off-1",
        userId: "U-char-off",
        question: "what is the deadline for some other program",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false, "OFF_TOPIC must not become an unsolicited answer");
    } finally {
      answer.getAnswerOrChatStream = original;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("ALWAYS mode answers addressed chatter with one short line, and opens no ticket", async () => {
  await withHelpProgram({ id: "charworthy" }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "haha yeah" }));
    intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-char-worthy-1",
        userId: "U-char-worthy",
        question: "sam see you at the call",
        mode: respond.ALWAYS,
      });
      // Chatter is not a question, but it was addressed to Orry, and addressed gets one short line
      // rather than silence; it is not a support request, so no ticket.
      assert.equal(handled, true, "addressed chatter gets one short line");
      assert.equal(db.getTicketByThreadTs("t-char-worthy-1"), null, "chatter is not a support request");
      assert.equal(client.posts.length, 1);
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("neither chatter addressed at orry nor a real support question files a ticket", async () => {
  await withHelpProgram({ id: "charground" }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "export as PNG at native size" }));
    intent.classifyIntent = async () => confident(intent.CASUAL_CHAT);
    try {
      const client = richClient();
      await respond.respond({
        client,
        channel,
        threadTs: "t-char-ground-2",
        userId: "U-char-g2",
        question: "png export lol",
        mode: respond.ALWAYS,
      });
      assert.equal(db.getTicketByThreadTs("t-char-ground-2"), null, "addressed chatter is general chat, not a ticket");

      intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
      const client2 = richClient();
      await respond.respond({
        client: client2,
        channel,
        threadTs: "t-char-ground-3",
        userId: "U-char-g3",
        question: "how do i export my sprite",
        mode: respond.ALWAYS,
      });
      assert.match(answerText(client2), /export as PNG/, "the real support question is answered");
      assert.equal(db.getTicketByThreadTs("t-char-ground-3"), null, "and files no ticket");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("shadow program evaluates but posts nothing publicly", async () => {
  await withHelpProgram({ id: "charshadow", shadowMode: true }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "a grounded answer" }));
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const client = richClient();
      await respond.respond({
        client,
        channel,
        threadTs: "t-char-shadow-1",
        userId: "U-char-shadow",
        question: "how do i submit",
        mode: respond.HELP_ONLY,
      });
      assert.equal(client.posts.length, 0, "shadow mode sends nothing publicly");
      assert.equal(db.getTicketByThreadTs("t-char-shadow-1"), null, "shadow mode files no ticket");
    } finally {
      restoreAnswers();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("sensitive match makes zero model calls and files no ticket", async () => {
  const elig = require("./eligibility");
  const originalSensitive = elig.sensitiveHit;
  const originalStream = answer.getAnswerOrChatStream;
  let modelCalls = 0;
  elig.sensitiveHit = () => true;
  answer.getAnswerOrChatStream = async () => {
    modelCalls += 1;
    return { source: "Docs", answer: "must not happen" };
  };
  try {
    const client = richClient();
    await respond.respond({
      client,
      channel: "C-char-sens",
      threadTs: "t-char-sens-1",
      userId: "U-char-sens",
      question: "anything at all",
      mode: respond.ALWAYS,
    });
    assert.equal(modelCalls, 0, "defense-in-depth: no model call on sensitive");
    assert.equal(db.getTicketByThreadTs("t-char-sens-1"), null, "a sensitive message files no ticket");
  } finally {
    elig.sensitiveHit = originalSensitive;
    answer.getAnswerOrChatStream = originalStream;
  }
});

test("accepted support with model outage files no ticket, stays quiet and claims no helper", async () => {
  await withHelpProgram({ id: "charoutage" }, async (_programId: string, channel: string) => {
    const original = answer.getAnswerOrChatStream;
    const originalLookup = lookup.answerOrChat;
    const originalSuggestion = lookup.suggestedSourceForQuestion;
    const originalIntent = intent.classifyIntent;
    answer.getAnswerOrChatStream = async () => {
      throw new Error("every provider is down");
    };
    lookup.answerOrChat = async () => {
      throw new Error("every provider is down");
    };
    lookup.suggestedSourceForQuestion = () => ({
      name: "Setup docs",
      url: "https://docs.example.org/setup",
    });
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-char-outage-1",
        userId: "U-char-outage",
        question: "how do i submit my project",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false, "an unaddressed outage in help is quiet, like main");
      assert.equal(db.getTicketByThreadTs("t-char-outage-1"), null, "an outage files no ticket either");
      const said = client.posts.map((post: SlackPost) => post.text || "").join(" ");
      assert.doesNotMatch(said, /answer gears slipped|flagged it for a helper|pinged a helper/i);
    } finally {
      answer.getAnswerOrChatStream = original;
      lookup.answerOrChat = originalLookup;
      lookup.suggestedSourceForQuestion = originalSuggestion;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("HELP_ONLY suppresses hand-back clarification questions outside help", async () => {
  const originalIntent = intent.classifyIntent;
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([{ id: "charhand", name: "charhand", channels: ["C-charhand"] }]);
  programs.invalidate();
  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "sorry, what do you mean?" }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  try {
    const client = richClient();
    const handled = await respond.respond({
      client,
      channel: "C-charhand",
      threadTs: "t-char-hand-1",
      userId: "U-char-hand",
      question: "eh how do i do this",
      mode: respond.HELP_ONLY,
      messageTs: "m-char-hand-1",
    });
    // An ambient clarifying question in a main channel is not asked publicly: the bot
    // reacts with thinking_face and posts nothing.
    assert.equal(handled, false);
    assert.deepEqual(client.posts, [], "an ambient clarifying question posts no public text");
    assert.deepEqual(client.reacted, [], "no reaction is added any more");
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("a help-channel 'X or Y' clarification is asked in the help channel", async () => {
  await withHelpProgram({ id: "help-clarify" }, async (_programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const restoreAnswers = stubAnswers(async () => ({ source: "Docs", answer: "Do you mean Bolts or Track XP?" }));
    const restoreCache = stubNoCache();
    intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-help-clarify-1",
        userId: "U-help-clarify",
        question: "how do i get more?",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, true);
      const said = client.posts.map((post: SlackPost) => String(post.text || "")).join(" ");
      assert.match(said, /Quick clarification: Do you mean Bolts or Track XP\?/);
    } finally {
      restoreAnswers();
      restoreCache();
      intent.classifyIntent = originalIntent;
    }
  });
});

test("a pinned CLARIFY rule asks in a main channel, and is skipped when the message names an option", async () => {
  const programs = require("./programs");
  const saved = process.env.ORRY_PROGRAMS_JSON ?? process.env.RIVET_PROGRAMS_JSON;
  const rule =
    "CLARIFY: \\bpoints?\\b | \\bore\\b|\\bbolts?\\b|\\btrack\\s*xp\\b | Do you mean Ore (spendable currency) or Track XP (permanent progress)?";
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "clarify-main", name: "clarify-main", channels: ["C-clarify-main"], pinnedRules: [rule] },
  ]);
  programs.invalidate();
  const originalIntent = intent.classifyIntent;
  const restoreAnswers = stubAnswers(async () => ({ source: null, answer: "hmm not sure on that one" }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);
  try {
    const asked = richClient();
    await respond.respond({
      client: asked,
      channel: "C-clarify-main",
      threadTs: "t-clarify-rule-1",
      userId: "U-clarify-rule-1",
      question: "how many points do i get for shipping?",
      mode: respond.HELP_ONLY,
    });
    const said = asked.posts.map((post: SlackPost) => String(post.text || "")).join(" ");
    assert.match(said, /Quick clarification: Do you mean Ore \(spendable currency\) or Track XP/);

    const named = richClient();
    await respond.respond({
      client: named,
      channel: "C-clarify-main",
      threadTs: "t-clarify-rule-2",
      userId: "U-clarify-rule-2",
      question: "how many bolts do i get for shipping?",
      mode: respond.HELP_ONLY,
    });
    const answered = named.posts.map((post: SlackPost) => String(post.text || "")).join(" ");
    assert.doesNotMatch(answered, /Quick clarification/, "a message that already names an option is not asked again");
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
  }
});

test("a grounded answer with an ASSUMPTION leads with the answer and keeps the note after it", async () => {
  const client = fakeClient();
  const originalIntent = intent.classifyIntent;
  const restoreAnswers = stubAnswers(async () => ({
    source: "Acme FAQ",
    answer: "Use flexbox to center it.",
    assumption: "Assuming you mean the Acme program.",
  }));
  const restoreCache = stubNoCache();
  intent.classifyIntent = async () => confident(intent.HELP_NEEDED);

  try {
    await respond.respond({
      client,
      channel: "C1",
      threadTs: "t-assumption",
      userId: "U-assumption",
      question: "orry how do i center it",
      mode: respond.ALWAYS,
    });
    const all = client.calls.posts.concat(client.calls.updates).join(" ");
    assert.match(all, /Use flexbox to center it\.\s*Assuming you mean the Acme program\./);
    assert.doesNotMatch(all, /_Assuming you mean/, "the note is not an italic disclaimer in front of the answer");
  } finally {
    restoreAnswers();
    restoreCache();
    intent.classifyIntent = originalIntent;
  }
});

test("ASKS_WHAT_THEY_MEAN regex stays as backstop + MAX_CLARIFY_WORDS bound", () => {
  assert.equal(respond.isClarifyingQuestion("what do you mean?"), true);
  assert.equal(respond.isClarifyingQuestion("could you clarify what you mean"), true);
  const longReal =
    "check your canvas size is small, 32x32 or 16x16, and that you are exporting as PNG at native size without scaling it up because the file extension matters too for the reviewer pipeline. does that sort it for your sprite workflow today?";
  assert.equal(respond.isClarifyingQuestion(longReal), false);
});

test("answerOrChat is the single call shared by the mention path and --ask", () => {
  assert.equal(respond.answerOrChat, lookup.answerOrChat, "--ask must print what Slack would get");
});

test("a cached answer is not served when the classifier failed", async () => {
  await withHelpProgram({ id: "charcache" }, async (programId: string, channel: string) => {
    const originalIntent = intent.classifyIntent;
    const originalKnown = lookup.knownAnswer;
    lookup.knownAnswer = () => ({
      source: "Docs",
      answer: "cached answer here <https://docs.example/page|Docs — Getting started>",
      passageCitations: ["p1"],
      citationEvidence: [
        {
          id: "p1",
          programId,
          source: "Docs",
          text: "cached answer here",
        },
      ],
    });
    intent.classifyIntent = async () => null;
    try {
      const client = richClient();
      const handled = await respond.respond({
        client,
        channel,
        threadTs: "t-char-cache-1",
        userId: "U-char-cache",
        question: "cached question here",
        mode: respond.HELP_ONLY,
      });
      assert.equal(handled, false, "the gate decides before the cache is consulted");
      assert.equal(db.getTicketByThreadTs("t-char-cache-1"), null);
      assert.deepEqual(client.posts, []);
    } finally {
      lookup.knownAnswer = originalKnown;
      intent.classifyIntent = originalIntent;
    }
  });
});

test("active incidents bypass cache and model work, stay tenant-scoped, and stop after resolution", async () => {
  const incidents = require("./incidents");
  const originalKnown = lookup.knownAnswer;
  const originalPlain = answer.getAnswerOrChat;
  const originalStream = answer.getAnswerOrChatStream;
  let cacheCalls = 0;
  let modelCalls = 0;
  lookup.knownAnswer = ({ program }: { program?: { id?: string } }) => {
    cacheCalls += 1;
    const programId = program?.id || "";
    return {
      source: "Docs",
      answer: "cached answer <https://docs.example/cached|Docs — FAQ>",
      passageCitations: ["p1"],
      citationEvidence: [{ id: "p1", source: "Docs", text: "cached answer", programId }],
    };
  };
  answer.getAnswerOrChat = async () => {
    modelCalls += 1;
    return { source: "Docs", answer: "model answer" };
  };
  answer.getAnswerOrChatStream = async () => {
    modelCalls += 1;
    return { source: "Docs", answer: "model answer" };
  };
  try {
    await withHelpProgram({ id: "incident-respond" }, async (programId: string, channel: string) => {
      const created = incidents.createIncident({
        programId,
        title: "Acme site is currently down",
        description: "People cannot access the website",
        publicMessage: "Heads up — the Acme site is currently down; the team is on it.",
        actorId: "U-organizer",
      });
      const client = richClient();
      assert.equal(
        await respond.respond({
          client,
          channel,
          threadTs: "t-incident-1",
          userId: "U-1",
          question: "acme won't load",
          mode: respond.HELP_ONLY,
        }),
        true,
      );
      assert.equal(
        await respond.respond({
          client,
          channel,
          threadTs: "t-incident-2",
          userId: "U-2",
          question: "cant open the website",
          mode: respond.HELP_ONLY,
        }),
        true,
      );
      assert.equal(cacheCalls, 0);
      assert.equal(modelCalls, 0);
      assert.equal(incidents.affectedReports(created.incident.id).length, 2);
      assert.equal(
        client.posts.filter((post: SlackPost) => /Acme site is currently down/.test(post.text || "")).length,
        2,
      );

      await respond.respond({
        client,
        channel,
        threadTs: "t-incident-unrelated",
        userId: "U-3",
        question: "when does review finish?",
        mode: respond.HELP_ONLY,
      });
      const unrelatedPost = client.posts.at(-1);
      if (!unrelatedPost?.text) throw new Error("cached answer post was not created");
      assert.equal(unrelatedPost.text.includes("cached answer"), true);
      assert.equal(incidents.affectedReports(created.incident.id).length, 2);
      assert.equal(cacheCalls, 1);

      incidents.setIncidentStatus({ incidentId: created.incident.id, status: "resolved", actorId: "U-organizer" });
      await respond.respond({
        client,
        channel,
        threadTs: "t-incident-resolved",
        userId: "U-4",
        question: "is the site down?",
        mode: respond.HELP_ONLY,
      });
      const resolvedPost = client.posts.at(-1);
      if (!resolvedPost?.text) throw new Error("cached answer post was not created after resolution");
      assert.equal(resolvedPost.text.includes("cached answer"), true);
      assert.equal(incidents.affectedReports(created.incident.id).length, 2);
      assert.equal(cacheCalls, 2);
      assert.equal(modelCalls, 0);
    });
  } finally {
    lookup.knownAnswer = originalKnown;
    answer.getAnswerOrChat = originalPlain;
    answer.getAnswerOrChatStream = originalStream;
  }
});
export {};

// --- Clarity post-pass (main's requirement 3, 2026-12-19): one fact once, no restating the ask,
// two sentences at most, enforced after generation because the prompt alone did not hold it. ---

test("clarity: a fact already stated is not stated again in a second shape", () => {
  const answer =
    "You get 1 ore per approved hour. Every approved hour adds 1 ore to your total. Ore is awarded per approved hour.";
  const out = respond.clarifyAnswer(answer, "how much ore do i get per approved hour?");
  assert.equal(out.text, "You get 1 ore per approved hour.");
  assert.equal(out.dropped.length, 2);
});

test("clarity: an answer is capped at two sentences", () => {
  const answer =
    "Loadout is a program for teenagers. It runs in the summer. Shipping a project gets you prizes. Helpers review your work.";
  const out = respond.clarifyAnswer(answer, "what is loadout?");
  assert.equal(out.text.split(/(?<=[.!?])\s+/).length, 2);
});

test("clarity: a sentence carrying a link is never dropped", () => {
  const answer =
    "AI use is allowed if you say what it did. <https://loadout.dino.icu/docs/ai-teams|AI & team contributions> covers it.";
  const out = respond.clarifyAnswer(answer, "can i use ai in my project?");
  assert.match(out.text, /docs\/ai-teams/);
});

test("clarity: a restatement of the question is dropped, not the answer", () => {
  const out = respond.clarifyAnswer(
    "Can I use AI in my project? Yes, if you say what the AI did.",
    "can i use ai in my project?",
  );
  assert.equal(out.text, "Yes, if you say what the AI did.");
  assert.deepEqual(out.dropped, ["Can I use AI in my project?"]);
});

test("clarity: a one-sentence answer is returned untouched", () => {
  const answer = "Ship a project and you keep the XP.";
  assert.equal(respond.clarifyAnswer(answer, "do i keep xp?").text, answer);
});

test("clarity: a bare affirmation survives as the answer", () => {
  const out = respond.clarifyAnswer("Yes. You keep the XP for the whole program.", "do i keep xp?");
  assert.match(out.text, /^Yes\./);
});

// A passage line pulled out with its speaker label ("A: ...") is a parse artefact. It shipped once
// as the answer to a lore question and read as a transcript fragment, not as Orry.
test("clarity: a sentence carrying a speaker label is dropped", () => {
  const out = respond.clarifyAnswer(
    "A: He's popular, good-looking, and got good grades.",
    "what do people say about goose lee?",
  );
  assert.equal(out.text, "");
  assert.equal(out.dropped.length, 1);
});

// A greeting is not a program question. "helo?" was answered with a program refusal.
test("greetings are recognised and are not program questions", () => {
  assert.equal(respond.isGreetingOnly("helo?"), true);
  assert.equal(respond.isGreetingOnly("you good?"), true);
  assert.equal(respond.isGreetingOnly("hey"), true);
  assert.equal(respond.isGreetingOnly("hey can i use ai in my project?"), false);
  assert.equal(respond.isGreetingOnly("what gets me ore?"), false);
});

// Small talk is not one bucket: "thanks" was answered "ask me anything about the program", which
// reads like a bot that ignores being thanked, and "you good?" got the same pitch.
test("small talk answers in kind, not with a program pitch", () => {
  const thanks = respond.smalltalkLine("thanks");
  assert.doesNotMatch(thanks, /program/i);
  assert.equal(thanks, respond.smalltalkLine("thanks"));
  assert.doesNotMatch(respond.smalltalkLine("ty"), /program/i);
  assert.doesNotMatch(respond.smalltalkLine("cheers!"), /program/i);
  const checkin = respond.smalltalkLine("you good?");
  assert.doesNotMatch(checkin, /program/i);
  assert.doesNotMatch(respond.smalltalkLine("whats up"), /program/i);
  // A greeting still gets a greeting line, not one of the two new buckets.
  assert.notEqual(respond.smalltalkLine("hey"), respond.smalltalkLine("thanks"));
  assert.notEqual(respond.smalltalkLine("hey"), respond.smalltalkLine("you good?"));
  assert.equal(respond.isGreetingOnly("thanks"), true);
  assert.equal(respond.isGreetingOnly("you good?"), true);
});

// "who made you" was answered "Nobody's ever told me who dug me up", while the identity section
// says plainly that Netic built Orry. The plainest maker question never reached that section.
test("every maker phrasing is normalised to the identity question", () => {
  assert.equal(respond.identityNormalisation("who made you"), "who made you?");
  assert.equal(respond.identityNormalisation("who built you?"), "who made you?");
  assert.equal(respond.identityNormalisation("who created orry"), "who made you?");
  assert.equal(respond.identityNormalisation("who build rivet?"), "who made you?");
  assert.equal(respond.identityNormalisation("who owns you"), "who made you?");
  assert.equal(respond.identityNormalisation("who made this project"), null);
  assert.equal(respond.identityNormalisation("who made the loadout site"), null);
  assert.equal(respond.identityNormalisation("who are you"), null);
});
