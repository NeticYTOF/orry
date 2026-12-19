// How a scenario answer is scored. A pass needs an answer with a sentence that addresses the
// question. Navigation debris - "PREVIOUS ... NEXT ...", a bare heading, a link list, a table
// flattened into words, a passage with no predicate - is a fail even when it contains no
// refusal word, which is how a breadcrumb passed held-out for weeks. Refusals and debris are
// separate classes so a build's failure mode is visible instead of one number.
const REFUSAL =
  /can'?t confirm|couldn'?t confirm|not in the docs|don'?t have (?:the|that|any)|don'?t know that one well enough|underground|no information|isn'?t (?:in|on) (?:the )?docs/i;
const HEDGE = /couldn'?t confirm|can'?t confirm this part|from the tunnels|could not confirm/i;

const DEBRIS_PATTERNS = [
  /\bPREVIOUS\b[\s\S]*\bNEXT\b/i,
  /^\s*(?:PREVIOUS|NEXT)\b/i,
  /\((?:https?:\/\/|\/)[^)]*\)/,
  /\b(?:read more|learn more|see also|back to top|jump to)\b/i,
];

const VERB =
  /\b(?:is|are|was|were|be|been|can|could|will|would|does|do|did|has|have|had|get|gets|got|take|takes|give|gives|earn|earns|mean|means|count|counts|need|needs|must|should|keep|keeps|stay|stays|reset|resets|use|uses|build|builds|ship|ships|submit|submits|join|joins|start|starts|open|opens|work|works|require|requires|cover|covers|include|includes|allow|allows|award|awards|track|tracks)\b/i;

function looksLikeDebris(answer: string) {
  const text = String(answer || "").trim();
  if (!text) return true;
  if (DEBRIS_PATTERNS.some((re) => re.test(text))) return true;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 5) return true;
  // A heading or a link list carries no verb and no sentence end.
  if (!VERB.test(text) && !/[.!?]/.test(text)) return true;
  return false;
}

function classify(answer: string) {
  const text = String(answer || "").trim();
  if (!text) return "silent";
  if (HEDGE.test(text) || REFUSAL.test(text)) return "refused";
  if (looksLikeDebris(text)) return "debris";
  return "answered";
}

export = { classify, looksLikeDebris, REFUSAL, HEDGE };
