// What the two thread summarisers share: fetching a thread with the same limit and
// the same call shape, and one llm.complete call built the same way. What they do
// NOT share is the transcript rendering and the prompt, which stay in their own
// modules because they deliberately differ.
const { answerProviderOptions } = require("./config");
import llm = require("./llm");
import type { ThreadClient, ThreadMessage } from "./types";

const THREAD_FETCH_LIMIT = 50;

async function fetchThread({
  client,
  channel,
  threadTs,
}: {
  client: ThreadClient;
  channel: string;
  threadTs: string;
}): Promise<ThreadMessage[]> {
  const { messages } = await client.conversations.replies({
    channel,
    ts: threadTs,
    limit: THREAD_FETCH_LIMIT,
  });
  return messages || [];
}

// The options object both modules used to spell out, minus the parts that differ.
async function completeThreadPrompt({
  label,
  maxTokens,
  systemPrompt,
  userContent,
}: {
  label: string;
  maxTokens: number;
  systemPrompt: string;
  userContent: string;
}): Promise<string | undefined> {
  const { text } = await llm.complete(
    {
      ...answerProviderOptions(),
      maxTokens,
      temperature: 0,
      thinking: { type: "disabled" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    },
    label,
  );
  return text;
}

export = { fetchThread, completeThreadPrompt, THREAD_FETCH_LIMIT };
