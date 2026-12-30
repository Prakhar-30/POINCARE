/** One short line about an error that is safe to log or return: viem puts the full RPC URL, API key
 *  included, in its error text, and an RPC's own error body can say anything. */
export function safeErrorText(e: unknown): string {
  if (!(e instanceof Error)) return "unknown error";
  const text = "shortMessage" in e && typeof e.shortMessage === "string" ? e.shortMessage : e.message;
  return text.split("\n")[0]
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, "[url]")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/gi, "[url]") // host/path without a scheme
    .replace(/\b(Bearer|Basic|apikey|api[_-]?key|token|secret)\b[\s:=]+\S+/gi, "$1 [redacted]")
    .slice(0, 200);
}
