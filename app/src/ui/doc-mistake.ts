export const mistakes = [
  ["rent", "Wrong rent calculation or units"],
  ["agreement", "Treated an offer as accepted"],
  ["recipient", "Addressed the wrong person"],
  ["privacy", "Included private details in a draft"],
  ["edit", "Changed more than requested"],
  ["date", "Used the wrong due date"],
  ["stale", "Repeated an outdated fact"],
  ["match", "Guessed between similar records"],
  ["action", "Claimed an action was complete"],
  ["writing", "Used filler in an email"],
  ["citation", "Cited the wrong record"],
] as const;

// Hash each category separately so exported reports don't link different mistakes on a turn.
export async function mistakeReport(turn: string, category: string) {
  const match = mistakes.find(([key]) => key === category);
  if (!turn || !match) throw new Error("Choose an issue on an answer.");
  const data = new TextEncoder().encode(JSON.stringify(["doc-report-v1", turn, match[0]]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const event = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { version: 1, category: match[0], event };
}
