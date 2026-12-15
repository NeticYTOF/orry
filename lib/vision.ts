const axios = require("axios");
const { config } = require("./config");
const { complete } = require("./llm");
const { normalizeEmoji, VOICE } = require("./answer");
const brand = require("./brand");
const log = require("./log");

const MAX_TOKENS = 500;
const TIMEOUT_MS = 30000;
const SLACK_FILE_HOST = "https://files.slack.com/";
const SLACK_FETCH_TIMEOUT_MS = 10000;
const DEFAULT_QUESTION = "can you help with this?";

async function fetchImageAsDataUri(imageUrl: string, slackToken: string | null) {
  const headers: Record<string, string> = {};
  if (needsSlackFetch(imageUrl, slackToken) && slackToken) headers.Authorization = `Bearer ${slackToken}`;
  const res = await axios.get(imageUrl, {
    headers,
    responseType: "arraybuffer",
    timeout: SLACK_FETCH_TIMEOUT_MS,
  });
  const base64 = Buffer.from(res.data, "binary").toString("base64");
  const contentType = res.headers["content-type"] || "image/png";
  return `data:${contentType};base64,${base64}`;
}

function needsSlackFetch(imageUrl: string, slackToken: string | null | undefined) {
  return imageUrl.startsWith(SLACK_FILE_HOST) && !!slackToken;
}

const SKIP = "SKIP";

function visionSystemPrompt(context: string, docs = "", requireGrounded = false) {
  return [
    `You are ${brand.name()}, a helper in a support channel. Someone shared an image.`,
    ...VOICE,
    "Answer their question or fix the problem the image shows. Keep Orry's personality lightly present in casual conversation; for troubleshooting, give the clear fix first and don't force a joke.",
    "Never describe or summarize the image. Don't list what you see.",
    "Use plain words, usually one or two short sentences. Include short steps or code when needed to explain the fix clearly, without unrelated detail.",
    "If it's an error, say what's wrong and the fix. If they asked something, answer it.",
    "Program facts (deadlines, rules, prices, how things work) come only from the docs below. Never invent them.",
    `If there's no clear question or problem, or you aren't confident you know the answer, reply with exactly ${SKIP}.`,
    context ? `Conversation so far: ${context}` : "",
    docs ? `Docs:\n${docs}` : "",
    requireGrounded
      ? 'For questions about program facts or rules, include direct proof in this exact format: put DOC_SUPPORT: "exact source sentence" on one line and ANSWER: your brief answer on the next. The quoted sentence must appear verbatim in Docs. If Docs do not directly support the answer, reply exactly SKIP. General code debugging based on the image remains allowed without DOC_SUPPORT.'
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function visionCanSee() {
  return (process.env.ORRY_VISION_CAN_SEE ?? "0") === "1";
}

function visionModelLabel() {
  return typeof config.vision.model === "string" ? config.vision.model : "rotating";
}

async function analyzeImage(
  imageUrl: string,
  question: string,
  context = "",
  slackToken: string | null = null,
  docs = "",
  requireGrounded = false,
  signal: { blind?: boolean } | null = null,
) {
  // A model that cannot see will either return nothing or invent a picture it never
  // looked at, so an image request against one is answered from text alone.
  if (!visionCanSee()) {
    if (signal) signal.blind = true;
    log.warn(
      "vision",
      `vision_blind_model model=${visionModelLabel()} is not a seeing model; answering from text only`,
    );
    return null;
  }

  // Always inline the bytes. Handing the model a bare URL lets a text-only model
  // "read" the words inside the URL and invent an answer about a picture it never saw.
  let finalImageUrl = imageUrl;
  try {
    finalImageUrl = await fetchImageAsDataUri(imageUrl, slackToken);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    if (needsSlackFetch(imageUrl, slackToken)) {
      log.error("vision", "failed to fetch Slack image:", reason);
      throw new Error("couldn't grab that image from Slack");
    }
    log.warn("vision", `image_fetch_failed url=${imageUrl} reason=${reason}; falling back to text only`);
    if (signal) signal.blind = true;
    return null;
  }

  const { text } = await complete(
    {
      baseUrl: config.vision.baseUrl,
      apiKey: config.vision.apiKey,
      model: config.vision.model,
      fallback: config.vision.fallback,
      onRateLimited: config.vision.onRateLimited,
      maxTokens: MAX_TOKENS,
      timeout: TIMEOUT_MS,
      messages: [
        { role: "system", content: visionSystemPrompt(context, docs, requireGrounded) },
        {
          role: "user",
          content: [
            { type: "text", text: question || DEFAULT_QUESTION },
            { type: "image_url", image_url: { url: finalImageUrl } },
          ],
        },
      ],
    },
    "vision",
  );

  const reply = text?.trim();
  if (!reply) {
    if (signal) signal.blind = true;
    log.warn(
      "vision",
      `vision_blind_model model=${visionModelLabel()} returned no text for an image request; falling back to text only`,
    );
    return null;
  }
  if (reply.replace(/[.!\s]/g, "").toUpperCase() === SKIP) return null;
  return normalizeEmoji(reply);
}

function generalCodeDebugQuestion(question: string) {
  if (
    /\b(?:deadline|launch|released?|prize|award|reward|grant|eligib\w*|policy|rule|join|submi(?:t|ssion)|price|cost|how much|program|loadout)\b/i.test(
      question,
    )
  ) {
    return false;
  }
  const hasDebugIntent =
    /\b(?:debug|fix|broken|wrong|why|explain|error|exception|stack trace|build fail(?:ed|ing)?)\b/i.test(question);
  const hasCodeContext =
    /\b(?:typescript|javascript|python|rust|java|compiler|stack trace|exception|code|function|variable|syntax|runtime)\b/i.test(
      question,
    );
  return hasDebugIntent && hasCodeContext;
}

function groundedImageReply(reply: string, question: string, docs: string): string | null {
  if (generalCodeDebugQuestion(question)) return reply.trim();
  const match = reply.match(/^\s*DOC_SUPPORT:\s*["“]([^"”\r\n]{12,})["”]\s*\r?\nANSWER:\s*([\s\S]+?)\s*$/i);
  if (!match || !docs.trim()) return null;
  const quote = match[1].replace(/\s+/g, " ").trim();
  const normalizedDocs = docs.replace(/\s+/g, " ").toLowerCase();
  if (!normalizedDocs.includes(quote.toLowerCase())) return null;
  return quote;
}

function isGroundedImageReply(reply: string, question: string, docs: string) {
  return groundedImageReply(reply, question, docs) !== null;
}

export = { analyzeImage, visionSystemPrompt, isGroundedImageReply, groundedImageReply };
