import { describe, expect, it } from "vitest";

// Raw source of every non-test file under src/core.
const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/__tests__/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

/** True when a relative specifier, resolved from `file`, stays inside src/core. */
function staysInCore(file: string, specifier: string): boolean {
  if (specifier.startsWith("@/core/")) return true;
  if (!specifier.startsWith(".")) return false;
  const root = "https://x/core/__tests__/";
  const target = new URL(specifier, new URL(file, root));
  return target.pathname.startsWith("/core/");
}

describe("src/core boundaries", () => {
  it("finds core files to check", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(0);
  });

  it("imports nothing from outside src/core", () => {
    const violations = Object.entries(sources).flatMap(([file, code]) =>
      [...code.matchAll(IMPORT)]
        .map((match) => match[1])
        .filter((specifier) => !staysInCore(file, specifier))
        .map((specifier) => `${file} imports ${specifier}`)
    );
    expect(violations).toEqual([]);
  });
});
