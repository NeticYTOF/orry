export function stripChannelMentions(text: string) {
  if (!text) return "";
  return text
    .replace(/<#[A-Z0-9]+(?:\|[^>]+)?>/gi, "")
    .replace(/#[-a-zA-Z0-9_]+/gi, (m: string) => (/^#+$/.test(m) ? m : ""))
    .replace(/\s{2,}/g, " ")
    .trim();
}
