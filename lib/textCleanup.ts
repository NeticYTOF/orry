export function stripChannelMentions(text: string) {
  if (!text) return "";
  // A channel reference is not deleted any more: the sentence around it was written for a
  // destination, and deleting it produced "Ask in, share a small example". A labelled link keeps
  // its name, an unlabelled one becomes the help channel the bot already points people at, and a
  // plain "#loadout-help" the model writes is left alone because it is the useful part.
  const KEEP = "\u0000";
  return text
    .replace(/<#[A-Z0-9]+\|([^>]+)>/gi, (_m, label) => `${KEEP}${label}`)
    .replace(/<#[A-Z0-9]+>/gi, "the help channel")
    .replace(/\u0000/g, "#")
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
