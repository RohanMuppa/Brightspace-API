import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

/**
 * `.env.example` is the file a user copies to configure this package, so it
 * must name every D2L_* variable the code reads. It once lacked seven of them
 * (D2L_NOTIFY, D2L_CAMPUS, D2L_DOWNLOAD_ROOTS, D2L_HEADLESS, D2L_PASSWORDLESS,
 * D2L_REMEMBER_MFA, D2L_TOTP_SECRET) and nothing noticed (#136).
 *
 * Every D2L_* name written anywhere under src/ counts, as the grep in #136
 * did. A name ending in "_" is a prefix, not a variable, and is skipped.
 */

const repoRoot = resolve(__dirname, "..", "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Every D2L_* name in src/, sorted. */
function variablesInSrc(): string[] {
  const names = new Set<string>();
  for (const file of walk(resolve(repoRoot, "src"))) {
    for (const [name] of readFileSync(file, "utf-8").matchAll(/\bD2L_[A-Z0-9_]+/g)) {
      if (!name.endsWith("_")) names.add(name);
    }
  }
  return [...names].sort();
}

describe(".env.example lists every D2L_* variable", () => {
  it("finds the variables src/ reads", () => {
    // Guards the check below against a regex or path that matches nothing.
    expect(variablesInSrc()).toEqual(expect.arrayContaining(["D2L_BASE_URL", "D2L_TOTP_SECRET"]));
  });

  it("names every D2L_* variable from src/ in .env.example", () => {
    const example = readFileSync(resolve(repoRoot, ".env.example"), "utf-8");
    const missing = variablesInSrc().filter((name) => !new RegExp(`\\b${name}\\b`).test(example));
    expect(
      missing,
      `Read in src/ but missing from .env.example (add a commented-out line for each):\n${missing.join("\n")}`,
    ).toEqual([]);
  });
});
