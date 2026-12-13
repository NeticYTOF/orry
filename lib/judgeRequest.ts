// The judge call both learn and report make: same intent model, same five-token answer,
// same ten second timeout, same disabled thinking. Only the messages and the log scope differ.
const { config } = require("./config");
const llm = require("./llm");

const JUDGE_MAX_TOKENS = 5;
const JUDGE_TIMEOUT_MS = 10000;

async function completeJudge(
  messages: Array<{ role: "system" | "user"; content: string }>,
  scope: string,
): Promise<string> {
  const { text } = await llm.complete(
    {
      baseUrl: config.intent.baseUrl,
      apiKey: config.intent.apiKey,
      model: config.intent.model,
      fallback: config.intent.fallback,
      onRateLimited: config.intent.onRateLimited,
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
