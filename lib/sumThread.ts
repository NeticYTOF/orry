import llm = require("./llm");
import threadSummary = require("./threadSummary");
import type { ThreadClient, ThreadMessage } from "./types";
require("./log");

const { fetchThread, completeThreadPrompt, THREAD_FETCH_LIMIT } = threadSummary;

const SUMMARY_MAX_TOKENS = 1000;

const HELPER_SUMMARY_SYSTEM_PROMPT = [
  "You are an assistant for helpers and mentors in a technical support channel.",
  "Your task is to summarize a Slack discussion/support thread so a helper can jump in and understand the situation immediately without reading through every message.",
  "Output your summary cleanly in Slack mrkdwn format using the following structure:",
  "• *Asker:* <@user_id>",
  "• *Goal / Problem:* 1-2 sentences summarizing what the user is trying to accomplish or the error/blocker they encountered.",
  "• *What Was Tried:* Bulleted list of key troubleshooting steps, code changes, logs, or suggestions that took place.",
  "• *Current Status:* Where things left off, what is currently blocking the user, or if it appears resolved.",
  "Keep it concise, high-signal, and factual. Do NOT include filler, conversational fluff, or introductory greetings.",
].join("\n");

function buildTranscript(messages: ThreadMessage[]): string {
  return messages
    .filter((m) => m && m.text)
    .map((m) => `${m.bot_id ? "assistant (bot)" : m.user ? `<@${m.user}>` : "user"}: ${m.text}`)
    .join("\n");
}

async function summarizeThreadForHelper({
  client,
  channel,
  threadTs,
}: {
  client: ThreadClient;
  channel: string;
  threadTs: string;
}): Promise<string | null> {
  const transcript = buildTranscript(await fetchThread({ client, channel, threadTs }));
  if (!transcript) return null;
  const text = await completeThreadPrompt({
    label: "sum-thread",
    maxTokens: SUMMARY_MAX_TOKENS,
    systemPrompt: HELPER_SUMMARY_SYSTEM_PROMPT,
    userContent: `Here is the Slack thread transcript:\n\n${transcript}`,
  });
  const reply = llm.stripThinking((text || "").trim());
  return reply || null;
}

export = {
  summarizeThreadForHelper,
  buildTranscript,
  THREAD_FETCH_LIMIT,
  HELPER_SUMMARY_SYSTEM_PROMPT,
};
