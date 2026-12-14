export function stripChannelMentions(text: string) {
  if (!text) return "";
  return text
    .replace(/<#[A-Z0-9]+(?:\|[^>]+)?>/gi, "")
    .replace(/#[-a-zA-Z0-9_]+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function stripThinkBlocks(text: string) {
  if (!text) return "";
  return text
    .replace(/<(?:think|thinking|thought|scratchpad)>[\s\S]*?<\/(?:think|thinking|thought|scratchpad)>/gi, "")
    .replace(/^[\s\S]*?<\/(?:think|thinking|thought|scratchpad)>/gi, "")
    .replace(/<(?:think|thinking|thought|scratchpad)>[\s\S]*$/gi, "")
    .trim();
}

const SAFETY_PREFIX =
  /^(?:User\s+Safety|Safety\s+Assessment|Safety|Content\s+Filter|Safety\s+Category|Safety\s+Verdict):\s*[^\n]+\s*\n*/i;

export function stripSafetyPrefixes(text: string) {
  if (!text) return "";
  let clean = String(text).trim();
  while (true) {
    const next = clean.replace(SAFETY_PREFIX, "").trim();
    if (next === clean) break;
    clean = next;
  }
  return clean;
}
