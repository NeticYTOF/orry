// What a caught value says. Two different questions get asked about these values and the
// difference matters at the call site, so they are two names rather than one:
//
//   messageIfAny - "what did it say". Undefined when the value carries no string message, so a log
//                  line shows nothing rather than "[object Object]".
//   describeError - "give me text no matter what". Falls back to String(value).
//
// Seven private copies of these lived in seven files as one name, which is how two different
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

export = { messageIfAny, describeError };
