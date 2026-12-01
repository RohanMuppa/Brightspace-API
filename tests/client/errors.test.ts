import { describe, it, expect } from "vitest";
import { z } from "zod";
import { toPublicError, BrightspaceError } from "../../src/errors.js";
import { ApiError, RateLimitError, NetworkError, TokenRefreshError } from "../../src/api/errors.js";
import { AuthProcessError } from "../../src/auth/auth-runner.js";
import { NativeCredentialStoreError } from "../../src/auth/credential-store.js";
import { DownloadError } from "../../src/utils/download-errors.js";
import { NoTranscriptError, TranscriptFetchError } from "../../src/utils/transcript/errors.js";

/**
 * One case per branch of toPublicError. Each internal error below carries a
 * sensitive marker in its own message; every assertion checks both the
 * mapped code and that the marker never reaches the public message, since
 * that is the one property every branch shares.
 */
const SECRET = "cookie=d2lSessionVal=super-secret-token";

describe("toPublicError", () => {
  it("passes a BrightspaceError through unchanged", () => {
    const original = new BrightspaceError("BRIGHTSPACE_UNEXPECTED", "already public");
    expect(toPublicError(original)).toBe(original);
  });

  it("maps an mfaPending AuthProcessError to BrightspaceMfaPendingError", () => {
    const error = toPublicError(new AuthProcessError("mfaPending", SECRET, "47"));
    expect(error.code).toBe("BRIGHTSPACE_MFA_PENDING");
    expect(error.name).toBe("BrightspaceMfaPendingError");
    expect((error as { numberMatch?: string }).numberMatch).toBe("47");
    expect(error.message).not.toContain(SECRET);
  });

  // A retry joins the background sign-in and waits for the approval itself,
  // so the caller should retry at once rather than sleep or ask the user to
  // confirm by hand.
  it.each([undefined, "47"])("tells the caller to retry right away while MFA is pending (number: %s)", (numberMatch) => {
    const error = toPublicError(new AuthProcessError("mfaPending", SECRET, numberMatch));
    expect(error.message).toContain("Retry right away");
    expect(error.message).toContain("45 seconds");
    if (numberMatch) expect(error.message).toContain(`enter ${numberMatch}`);
  });

  // brightspace-mcp-server#201: a caller that runs calls in a parallel batch
  // can hold the error carrying the number until the whole batch finishes, so
  // the user never sees it in time.
  it.each([undefined, "47"])("tells the caller not to batch Brightspace calls while MFA is pending (number: %s)", (numberMatch) => {
    const error = toPublicError(new AuthProcessError("mfaPending", SECRET, numberMatch));
    expect(error.message).toContain("Don't run other Brightspace calls in parallel");
  });

  it("maps an automaticPending AuthProcessError to BrightspaceAutomaticPendingError", () => {
    const error = toPublicError(new AuthProcessError("automaticPending", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTOMATIC_PENDING");
    expect(error.name).toBe("BrightspaceAutomaticPendingError");
    expect(error.message).toContain("No phone approval is being requested");
    expect(error.message).not.toContain(SECRET);
  });

  it("shortens a duplicate automaticPending report instead of repeating it in every call", () => {
    const error = toPublicError(new AuthProcessError("automaticPending", SECRET, undefined, true));
    expect(error.code).toBe("BRIGHTSPACE_AUTOMATIC_PENDING");
    expect(error.message).toMatch(/already in progress/i);
    expect(error.message).not.toContain(SECRET);
  });

  // brightspace-mcp-server#511, ported here: the short report for the other
  // calls in a batch used to drop the number entirely, leaving a caller that
  // only saw a duplicate answer with nothing to act on until the owner's
  // answer arrived (if it ever did). Every answer now leads with the number.
  it("still leads a duplicate mfaPending report with the number instead of dropping it", () => {
    const error = toPublicError(new AuthProcessError("mfaPending", SECRET, "47", true)) as { numberMatch?: string; message: string };
    expect(error.message).toContain("enter 47");
    expect(error.message).toMatch(/another call/i);
    expect(error.numberMatch).toBe("47");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a non-mfaPending AuthProcessError to BrightspaceAuthFailedError", () => {
    const error = toPublicError(new AuthProcessError("busy", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect(error.name).toBe("BrightspaceAuthFailedError");
    expect((error as { kind?: string }).kind).toBe("busy");
    expect(error.message).not.toContain(SECRET);
  });

  // The call budget ran out before the sign-in reached MFA; the sign-in keeps
  // running, so the caller should retry (and join it) rather than give up.
  it("maps an inProgress AuthProcessError to a retryable BrightspaceAuthFailedError", () => {
    const error = toPublicError(new AuthProcessError("inProgress", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect((error as { kind?: string }).kind).toBe("inProgress");
    expect(error.message).toContain("Retry now");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a browserInstall AuthProcessError to its own actionable guidance", () => {
    const error = toPublicError(new AuthProcessError("browserInstall", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect((error as { kind?: string }).kind).toBe("browserInstall");
    expect(error.message).toContain("npx playwright install chromium");
    expect(error.message).not.toContain(SECRET);
  });

  // A model once told a user that a call timing out would make the server
  // send a new push. A retry joins the background sign-in, so the guidance
  // has to say what a retry does to the prompt. Live on Purdue's tenant
  // (2026-10-25), Microsoft also asks itself for a new number-match number
  // when one expires or is denied, so the guidance must say to use the latest.
  it.each([undefined, "47"])("says a retry sends no new prompt and a new number can arrive on its own (number: %s)", (numberMatch) => {
    const error = toPublicError(new AuthProcessError("mfaPending", SECRET, numberMatch));
    expect(error.message).toContain("Calling again doesn't send a new prompt, and neither does a call timing out");
    expect(error.message).toContain("asks Microsoft for a new one by itself");
    expect(error.message).not.toContain(SECRET);
  });

  // Found in live testing on Purdue's tenant (2026-10-25): while an earlier
  // Authenticator prompt for the account is still open (missed, or its
  // sign-in cancelled), Microsoft refuses a new one
  // (UserAuthFailedDuplicateRequest) and shows a "Verify your identity" list
  // instead. mfaHeld reports that real wait, not "still starting".
  it("maps an mfaHeld AuthProcessError to a retryable BrightspaceAuthFailedError", () => {
    const error = toPublicError(new AuthProcessError("mfaHeld", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect((error as { kind?: string }).kind).toBe("mfaHeld");
    expect(error.message).toContain("holding");
    expect(error.message).toContain("up to 5 minutes");
    expect(error.message).not.toContain(SECRET);
  });

  // The school's sign-in page never settled on anything the sign-in could act
  // on (BrowserAuthStuckError): Brightspace was reachable, so this is not a
  // network failure, and AuthRunner already retried it once by itself.
  it("maps a stuck AuthProcessError to its own guidance, not the transport one", () => {
    const error = toPublicError(new AuthProcessError("stuck", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect((error as { kind?: string }).kind).toBe("stuck");
    expect(error.message).toContain("stuck");
    expect(error.message).not.toContain("network");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a dependencyMissing AuthProcessError distinctly from a missing browser download", () => {
    const error = toPublicError(new AuthProcessError("dependencyMissing", SECRET));
    expect((error as { kind?: string }).kind).toBe("dependencyMissing");
    expect(error.message).toContain("npm install -g");
    expect(error.message).not.toContain("npx playwright install");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps TokenRefreshError to BrightspaceNetworkError before the ApiError/NetworkError branches see it", () => {
    const error = toPublicError(new TokenRefreshError(SECRET));
    expect(error.code).toBe("BRIGHTSPACE_NETWORK");
    expect(error.name).toBe("BrightspaceNetworkError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps DownloadError to BrightspaceDownloadError", () => {
    const error = toPublicError(new DownloadError("unsupportedType", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_DOWNLOAD_FAILED");
    expect(error.name).toBe("BrightspaceDownloadError");
    expect((error as { kind?: string }).kind).toBe("unsupportedType");
    expect(error.message).not.toContain(SECRET);
  });

  it("includes a detected MIME type detail when it is a safe token", () => {
    const error = toPublicError(new DownloadError("undetectableType", SECRET, "application/pdf"));
    expect(error.message).toContain("application/pdf");
    expect(error.message).not.toContain(SECRET);
  });

  it("drops an unsafe download detail rather than surfacing it", () => {
    const error = toPublicError(new DownloadError("undetectableType", SECRET, SECRET));
    expect(error.message).not.toContain(SECRET);
  });

  it("maps RateLimitError to BrightspaceRateLimitedError, checked before plain ApiError", () => {
    const error = toPublicError(new RateLimitError("/some/path", 30));
    expect(error.code).toBe("BRIGHTSPACE_RATE_LIMITED");
    expect(error.name).toBe("BrightspaceRateLimitedError");
    expect(error.message).toBe("Rate limited by Brightspace. Retry after 30s.");
  });

  it("keeps the generic rate-limit message when no Retry-After was given", () => {
    expect(toPublicError(new RateLimitError("/some/path")).message).toBe(
      "Rate limited by Brightspace. Wait a moment and retry.",
    );
  });

  it("maps a 401 ApiError to BrightspaceAuthExpiredError", () => {
    const error = toPublicError(new ApiError(401, "/some/path", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_AUTH_EXPIRED");
    expect(error.name).toBe("BrightspaceAuthExpiredError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a 403 ApiError to BrightspaceForbiddenError", () => {
    const error = toPublicError(new ApiError(403, "/some/path", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_FORBIDDEN");
    expect(error.name).toBe("BrightspaceForbiddenError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a 404 ApiError to BrightspaceNotFoundError", () => {
    const error = toPublicError(new ApiError(404, "/some/path", SECRET));
    expect(error.code).toBe("BRIGHTSPACE_NOT_FOUND");
    expect(error.name).toBe("BrightspaceNotFoundError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps any other ApiError status to BrightspaceApiError, carrying only the status", () => {
    const error = toPublicError(new ApiError(500, "/some/path", SECRET, SECRET));
    expect(error.code).toBe("BRIGHTSPACE_API_ERROR");
    expect(error.name).toBe("BrightspaceApiError");
    expect((error as { status?: number }).status).toBe(500);
    expect(error.message).not.toContain(SECRET);
  });

  it("maps NetworkError to BrightspaceNetworkError", () => {
    const error = toPublicError(new NetworkError(SECRET));
    expect(error.code).toBe("BRIGHTSPACE_NETWORK");
    expect(error.name).toBe("BrightspaceNetworkError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps a ZodError to BrightspaceInvalidArgumentError with path:message issues", () => {
    const schema = z.object({ activeOnly: z.boolean() });
    const zodError = schema.safeParse({ activeOnly: "not-a-boolean" }).error!;
    const error = toPublicError(zodError);
    expect(error.code).toBe("BRIGHTSPACE_INVALID_ARGUMENT");
    expect(error.name).toBe("BrightspaceInvalidArgumentError");
    expect((error as { issues?: readonly string[] }).issues?.[0]).toContain("activeOnly");
  });

  it("maps NoTranscriptError to BrightspaceNotFoundError", () => {
    const error = toPublicError(new NoTranscriptError(SECRET));
    expect(error.code).toBe("BRIGHTSPACE_NOT_FOUND");
    expect(error.name).toBe("BrightspaceNotFoundError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps TranscriptFetchError to BrightspaceNetworkError", () => {
    const error = toPublicError(new TranscriptFetchError(SECRET));
    expect(error.code).toBe("BRIGHTSPACE_NETWORK");
    expect(error.name).toBe("BrightspaceNetworkError");
    expect(error.message).not.toContain(SECRET);
  });

  it("maps NativeCredentialStoreError to a secureStorage BrightspaceAuthFailedError", () => {
    const mapped = toPublicError(new NativeCredentialStoreError("secret-tool missing on this host"));
    expect(mapped.code).toBe("BRIGHTSPACE_AUTH_FAILED");
    expect((mapped as { kind?: string }).kind).toBe("secureStorage");
    expect(mapped.message).not.toContain("secret-tool missing");
  });

  it("maps anything unrecognized to BrightspaceError BRIGHTSPACE_UNEXPECTED", () => {
    const error = toPublicError(new Error(SECRET));
    expect(error.code).toBe("BRIGHTSPACE_UNEXPECTED");
    expect(error.name).toBe("BrightspaceError");
    expect(error.message).not.toContain(SECRET);
  });
});
