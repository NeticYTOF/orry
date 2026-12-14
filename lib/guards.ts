// A plain object: not null, not an array. This is a type guard, so callers have to keep the
// predicate: import the module (`import guards = require("./guards")`) and call
// `guards.isRecord(value)`. Destructuring it out of an untyped require hands back `any`, and the
// narrowing quietly stops working.
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export = { isRecord };
