/**
 * Same-origin validation for state-changing request handlers. Auth endpoints
 * accept JSON only and require an Origin header matching the request's public
 * host/protocol (direct or via trusted proxy headers); cross-site fetch
 * metadata is rejected. Combined with SameSite cookies this prevents CSRF on
 * the invite-only application.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return false;
  }
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const hostHeader = request.headers.get("host")?.trim();
  const expectedHost = (forwardedHost || hostHeader || requestUrl.host).toLowerCase();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const expectedProto = (
    forwardedProto || requestUrl.protocol.replace(":", "")
  ).toLowerCase();

  if (parsed.host.toLowerCase() !== expectedHost) return false;
  if (parsed.protocol.replace(":", "").toLowerCase() !== expectedProto) return false;

  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}
