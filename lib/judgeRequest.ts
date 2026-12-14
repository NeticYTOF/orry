// The judge call both learn and report make: same intent model, same five-token answer,
// same ten second timeout, same disabled thinking. Only the messages and the log scope differ.
const { intentProviderOptions } = require("./config");
const llm = require("./llm");

const JUDGE_MAX_TOKENS = 5;
const JUDGE_TIMEOUT_MS = 10000;

async function completeJudge(
  messages: Array<{ role: "system" | "user"; content: string }>,
  scope: string,
): Promise<string> {
  const { text } = await llm.complete(
    {
      ...intentProviderOptions(),
      maxTokens: JUDGE_MAX_TOKENS,
      temperature: 0,
      thinking: { type: "disabled" },
      timeout: JUDGE_TIMEOUT_MS,
      messages,
    },
    scope,
  );
  return text || "";
}

export = { completeJudge, JUDGE_MAX_TOKENS, JUDGE_TIMEOUT_MS };
