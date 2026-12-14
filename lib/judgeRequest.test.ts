const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { completeJudge, JUDGE_MAX_TOKENS, JUDGE_TIMEOUT_MS } =
  require("./judgeRequest") as typeof import("./judgeRequest");
const { intentProviderOptions } = require("./config") as typeof import("./config");
const llm = require("./llm");

// completeJudge is the one place learn and report agree on how a judge call is made, so the
// options it builds are worth pinning: a drift here changes what the model is asked, not just
// how it is asked.
const originalComplete = llm.complete;
let captured: { options: Record<string, unknown>; scope: string } | null = null;
let reply: { text?: string } = { text: "YES" };

llm.complete = async (options: Record<string, unknown>, scope: string) => {
  captured = { options, scope };
  return reply;
};

after(() => {
  llm.complete = originalComplete;
});

const messages = [
  { role: "system" as const, content: "judge this" },
  { role: "user" as const, content: "the answer" },
];

test("the judge call carries the intent provider and the pinned judge shape", async () => {
  captured = null;
  reply = { text: "YES" };
  const text = await completeJudge(messages, "learn");

  assert.equal(text, "YES");
  assert.ok(captured);
  const options = captured!.options;
  const provider = intentProviderOptions();
  assert.equal(options.baseUrl, provider.baseUrl);
  assert.equal(options.apiKey, provider.apiKey);
  assert.equal(options.model, provider.model);
  assert.equal(options.fallback, provider.fallback);
  assert.equal(options.onRateLimited, provider.onRateLimited);
  assert.equal(options.maxTokens, 5);
  assert.equal(options.temperature, 0);
  assert.deepEqual(options.thinking, { type: "disabled" });
  assert.equal(options.timeout, 10000);
  assert.deepEqual(options.messages, messages);
});

test("the scope the caller passed is the scope the call is logged under", async () => {
  captured = null;
  await completeJudge(messages, "report");
  assert.equal(captured!.scope, "report");
});

test("an empty reply comes back as an empty string, not undefined", async () => {
  reply = {};
  assert.equal(await completeJudge(messages, "learn"), "");
  reply = { text: "" };
  assert.equal(await completeJudge(messages, "learn"), "");
});

test("the judge budget stays five tokens and ten seconds", () => {
  assert.equal(JUDGE_MAX_TOKENS, 5);
  assert.equal(JUDGE_TIMEOUT_MS, 10000);
});

export {};
