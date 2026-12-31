/** One short line about an error that is safe to log or return: viem puts the full RPC URL, API key
 *  included, in its error text, and an RPC's own error body can say anything. */
export function safeErrorText(e: unknown): string {
  if (!(e instanceof Error)) return "unknown error";
  const text = "shortMessage" in e && typeof e.shortMessage === "string" ? e.shortMessage : e.message;
  // what follows "reverted" is the RPC's text, not ours: it could carry a key or instructions to an agent
  if (/\bexecution reverted\b/i.test(text)) return "execution reverted";
  return text.split("\n")[0]
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, "[url]")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?\/v\d+\/\S*/gi, "[url]") // localhost:8545/v2/KEY
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?\/\S*/gi, "[url]") // host/path without a scheme
    .replace(/\b(Bearer|Basic|apikey|api[_-]?key|key|token|secret)\b["'\s:=]+\S+/gi, "$1 [redacted]")
    .slice(0, 200);
}
