import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Generated text is only ever rendered as React text (Phase 4, decision 13).
  { rules: { "react/no-danger": "error" } },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Copied third-party PDF.js worker, generated before dev/build.
    "public/pdfjs/**",
    // Agent worktrees and Trigger.dev build output are other checkouts, not this one.
    ".claude/**",
    ".trigger/**",
  ]),
]);

export default eslintConfig;
