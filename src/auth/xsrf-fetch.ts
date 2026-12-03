/**
 * Brightspace API
 * Copyright (c) 2026 Rohan Muppa. All rights reserved.
 * Licensed under MIT — see LICENSE file for details.
 *
 * A same-origin check of whether a saved Brightspace session cookie still
 * works. Used only by `auth --logout --everywhere` (sign-out-everywhere.ts)
 * to confirm that ending the session on the school's server actually took
 * effect. It never signs in and never mints a token: it asks `/d2l/home`
 * with the saved cookies, unfollowed, and reads whether Brightspace sent it
 * to a login page marked `sessionExpired=1` or answered as a signed-in page.
 */

/** Same identity the API client sends, see buildAuthHeaders in api/client.ts. */
export const USER_AGENT =
  "BrightspaceMCP/1.0 (Rohan Muppa; github.com/rohanmuppa/brightspace-mcp-server)";

const DEFAULT_TIMEOUT_MS = 15000;

export interface FetchXsrfTokenOptions {
  baseUrl: string;
  cookieHeader: string;
  fetchImpl: typeof fetch;
}

export type XsrfCheck =
  | { ok: true; token: string }
  | { ok: false; reason: "sessionExpired" }
  | { ok: false; reason: "transport"; detail: string }
  | { ok: false; reason: "unknown" };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * `ok: true` only when the response still carries a live XSRF token, never
 * from the absence of a sessionExpired redirect alone, so an answer this
 * function cannot read is "unknown", not mistaken for either outcome.
 */
export async function fetchXsrfToken({ baseUrl, cookieHeader, fetchImpl }: FetchXsrfTokenOptions): Promise<XsrfCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/d2l/home`, {
      method: "GET",
      headers: { cookie: cookieHeader, "User-Agent": USER_AGENT, accept: "text/html" },
      redirect: "manual",
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: false, reason: "transport", detail: message(error) };
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get("location");
    if (!location) return { ok: false, reason: "unknown" };
    let target: URL;
    try {
      target = new URL(location, baseUrl);
    } catch {
      return { ok: false, reason: "unknown" };
    }
    const expectedOrigin = new URL(baseUrl).origin;
    if (target.origin === expectedOrigin && target.pathname === "/d2l/login" && target.searchParams.get("sessionExpired") === "1") {
      return { ok: false, reason: "sessionExpired" };
    }
    return { ok: false, reason: "unknown" };
  }

  const body = await response.text();
  const match = body.match(/XSRF\.Token['"]\s*,\s*['"]([^'"]+)['"]/);
  return match ? { ok: true, token: match[1] } : { ok: false, reason: "unknown" };
}
