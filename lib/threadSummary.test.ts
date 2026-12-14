// The two thread summarisers now share their fetch and their llm.complete call, so
// the proof is differential: the arguments that reach Slack and the model must be
// the ones the old inline code passed, field for field.
export {};

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const llm = require("./llm");
const answer = require("./answer");
const { answerProviderOptions } = require("./config");
const threadSummary = require("./threadSummary");
const sumThread = require("./sumThread");
const teachThread = require("./teachThread");

const realComplete = llm.complete;
after(() => {
  llm.complete = realComplete;
});

type Captured = { options: any; label: string };

function stubComplete(reply: string | undefined, captured: Captured[]) {
  llm.complete = async (options: any, label: string) => {
    captured.push({ options, label });
    return { text: reply };
  };
}

// The options literal both modules wrote inline before the merge. This is a frozen
// copy on purpose: the assertion is that the shared helper still builds this exact
// object, so it must not be derived from the helper itself.
function legacyOptions({
  maxTokens,
  systemPrompt,
  userContent,
}: {
  maxTokens: number;
  systemPrompt: string;
  userContent: string;
}) {
  return {
    ...answerProviderOptions(),
    maxTokens,
    temperature: 0,
    thinking: { type: "disabled" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ],
  };
}

function clientReturning(messages: unknown, seen: any[] = []) {
  return {
    conversations: {
      replies: async (args: any) => {
        seen.push(args);
        return { messages };
      },
    },
  };
}

const THREAD = [
  { user: "U1", text: "my build fails" },
  { bot_id: "B1", text: "run make flash" },
];

test("fetchThread asks Slack for the same thread, with the same limit", async () => {
  const seen: any[] = [];
  const messages = await threadSummary.fetchThread({
    client: clientReturning(THREAD, seen),
    channel: "C1",
    threadTs: "100.1",
  });
  assert.deepEqual(seen, [{ channel: "C1", ts: "100.1", limit: 50 }]);
  assert.deepEqual(messages, THREAD);
  assert.equal(threadSummary.THREAD_FETCH_LIMIT, 50);
});

test("fetchThread turns a missing messages field into an empty list", async () => {
  const messages = await threadSummary.fetchThread({
    client: clientReturning(undefined),
    channel: "C1",
    threadTs: "1.1",
  });
  assert.deepEqual(messages, []);
});

test("completeThreadPrompt builds the options object both modules used to inline", async () => {
  const captured: Captured[] = [];
  stubComplete("hello", captured);
  const text = await threadSummary.completeThreadPrompt({
    label: "some-label",
    maxTokens: 123,
    systemPrompt: "sys",
    userContent: "user content",
  });
  assert.equal(text, "hello");
  assert.equal(captured.length, 1);
  assert.equal(captured[0].label, "some-label");
  assert.deepEqual(
    captured[0].options,
    legacyOptions({ maxTokens: 123, systemPrompt: "sys", userContent: "user content" }),
  );
});

test("completeThreadPrompt passes undefined text straight through", async () => {
  const captured: Captured[] = [];
  stubComplete(undefined, captured);
  const text = await threadSummary.completeThreadPrompt({
    label: "x",
    maxTokens: 1,
    systemPrompt: "s",
    userContent: "u",
  });
  assert.equal(text, undefined);
});

test("sumThread sends the model exactly what it sent before: its own transcript, its own prompt, 1000 tokens", async () => {
  const captured: Captured[] = [];
  stubComplete("  summary text  ", captured);
  const seen: any[] = [];
  const out = await sumThread.summarizeThreadForHelper({
    client: clientReturning(THREAD, seen),
    channel: "C1",
    threadTs: "100.1",
  });

  assert.equal(out, "summary text");
  assert.deepEqual(seen, [{ channel: "C1", ts: "100.1", limit: 50 }]);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].label, "sum-thread");
  const transcript = "<@U1>: my build fails\nassistant (bot): run make flash";
  assert.deepEqual(
    captured[0].options,
    legacyOptions({
      maxTokens: 1000,
      systemPrompt: sumThread.HELPER_SUMMARY_SYSTEM_PROMPT,
      userContent: `Here is the Slack thread transcript:\n\n${transcript}`,
    }),
  );
});

test("teachThread sends the model exactly what it sent before: its own transcript, its own prompt, MAX_TOKENS", async () => {
  const captured: Captured[] = [];
  stubComplete("q :: a", captured);
  const seen: any[] = [];
  const out = await teachThread.summarizeThread({
    client: clientReturning(THREAD, seen),
    channel: "C1",
    threadTs: "100.1",
  });

  assert.deepEqual(out, { question: "q", answer: "a" });
  assert.deepEqual(seen, [{ channel: "C1", ts: "100.1", limit: 50 }]);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].label, "teach-thread");
  const transcript = "user: my build fails\nassistant: run make flash";
  const options = captured[0].options;
  assert.equal(options.messages[1].content, transcript);
  assert.equal(options.maxTokens, answer.MAX_TOKENS);
  assert.equal(options.temperature, 0);
  assert.deepEqual(options.thinking, { type: "disabled" });
  assert.equal(typeof options.messages[0].content, "string");
  assert.match(options.messages[0].content, /question :: answer/);
  assert.match(options.messages[0].content, /"NONE"/);
});

test("an empty thread costs no model call, in either module", async () => {
  const captured: Captured[] = [];
  stubComplete("never used", captured);
  assert.equal(
    await sumThread.summarizeThreadForHelper({ client: clientReturning([]), channel: "C1", threadTs: "1.1" }),
    null,
  );
  assert.equal(
    await teachThread.summarizeThread({ client: clientReturning([]), channel: "C1", threadTs: "1.1" }),
    null,
  );
  assert.equal(captured.length, 0);
});

test("both modules still export the one thread limit", () => {
  assert.equal(sumThread.THREAD_FETCH_LIMIT, threadSummary.THREAD_FETCH_LIMIT);
  assert.equal(teachThread.THREAD_FETCH_LIMIT, threadSummary.THREAD_FETCH_LIMIT);
});
