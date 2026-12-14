// What a caught value says. Three different questions get asked about these values and the
// difference matters at the call site, so they are three names rather than one:
//
//   messageIfAny  - "what did it say". Undefined when the value carries no string message, so a
//                   log line shows nothing rather than "[object Object]".
//   describeError - "give me text, and trust any object that carries a message property". Falls
//                   back to String(value). A plain { message: "x" } reads as "x".
//   messageOrValue - "give me text, but only trust a real Error". Falls back to String(value), so
//                   a plain { message: "x" } reads as "[object Object]" - it is not an Error.
//
// Sixteen private copies of these lived in sixteen files as one name, which is how three
// behaviours came to look interchangeable. They are not.
function messageIfAny(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("message" in error)) return undefined;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : undefined;
}

function describeError(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) return String((error as { message?: unknown }).message);
  return String(error);
}

function messageOrValue(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export = { messageIfAny, describeError, messageOrValue };
