/**
 * Escapes plain comment text so it can be rendered safely without ever being
 * interpreted as HTML. Mention references are returned separately as data.
 */
export function escapeCommentText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderCommentText(body: string): string {
  return escapeCommentText(body);
}

/** Extracts unique `@email` tokens that map to active member emails already resolved by the service. */
export function extractMentionedEmails(body: string): string[] {
  const matches = body.match(/@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  return [...new Set(matches.map((token) => token.slice(1).toLowerCase()))];
}
