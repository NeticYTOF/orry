export function stripChannelMentions(text: string) {
  if (!text) return "";
  return text
    .replace(/<#[A-Z0-9]+(?:\|[^>]+)?>/gi, "")
    .replace(/#[-a-zA-Z0-9_]+/gi, (m: string) => (/^#+$/.test(m) ? m : ""))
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
