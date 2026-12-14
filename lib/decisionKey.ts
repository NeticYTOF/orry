const crypto = require("crypto");

// The part of a decision cache key both engines must agree on. jevDecision and veyDecision are the
// same engine pointed at different providers, and a key that drifts between them is a stale verdict
// served from the wrong cache, so the conversation fields are spelled once here. Each caller adds
// its own provider fields first, which keeps the fingerprint order and therefore the keys identical
// to the ones these two functions produced before the extraction.
function stateFingerprint(state: {
  message?: unknown;
  conversationContext?: unknown;
  program?: unknown;
  channelPosture?: unknown;
  addressed?: unknown;
}) {
  return {
    message: state.message,
    conversationContext: state.conversationContext,
    program: state.program,
    channelPosture: state.channelPosture,
    addressed: state.addressed,
  };
}

function decisionKey(parts: Record<string, unknown>): string {
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export = { stateFingerprint, decisionKey };
