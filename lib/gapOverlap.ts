const retrieve = require("./retrieve");

const KEYWORD_MIN_LEN = 6;
const KEYWORD_SIM = 0.5;

function despace(s: unknown): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function longTokens(question: string, cachedSets: ((question: string) => Set<string>) | null): string[] {
  const terms = cachedSets ? [...cachedSets(question)] : retrieve.tokenize(question);
  return terms.filter((t: string) => t.length >= KEYWORD_MIN_LEN);
}

function keywordContained(
  a: string,
  b: string,
  cachedSets: ((question: string) => Set<string>) | null = null,
): boolean {
  const tokensA = longTokens(a, cachedSets);
  const tokensB = longTokens(b, cachedSets);
  const flatA = despace(a);
  const flatB = despace(b);
  for (const t of tokensA) {
    if (flatB.includes(t)) return true;
  }
  for (const t of tokensB) {
    if (flatA.includes(t)) return true;
  }
  return false;
}

function tokenSetCache(_questions: string[]): (q: string) => Set<string> {
  const cache = new Map<string, Set<string>>();
  return (q: string) => {
    if (!cache.has(q)) cache.set(q, new Set<string>(retrieve.tokenize(q)));
    return cache.get(q) as Set<string>;
  };
}

function overlapOf(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  let common = 0;
  for (const t of setA) {
    if (setB.has(t)) common += 1;
  }
  return common / Math.min(setA.size, setB.size);
}

function pairOverlap(a: string, b: string, cachedSets: ((question: string) => Set<string>) | null = null): number {
  const setA = cachedSets ? cachedSets(a) : new Set<string>(retrieve.tokenize(a));
  const setB = cachedSets ? cachedSets(b) : new Set<string>(retrieve.tokenize(b));
  const overlap = overlapOf(setA, setB);
  if (overlap < KEYWORD_SIM && keywordContained(a, b, cachedSets)) return KEYWORD_SIM;
  return overlap;
}

export = { pairOverlap, tokenSetCache, KEYWORD_MIN_LEN, KEYWORD_SIM };
