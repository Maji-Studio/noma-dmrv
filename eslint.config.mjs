import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const isometricCredentialRestrictions = [
  "@/lib/isometric",
  "@/lib/isometric/index",
  "@/lib/isometric/client-env",
].map((name) => ({
  name,
  importNames: ["getIsometricClientFromEnv"],
  message:
    "Environment credentials are scripts-only. Use resolveIsometricClient(ctx) from '@/data-access/certifier-credentials'.",
}));

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Keep shared-module mocks partial so added exports remain available.
  // Keep no-restricted-syntax in one block: later blocks replace its selectors.
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'CallExpression[callee.object.name="vi"][callee.property.name="mock"]:matches([arguments.0.value="@/config/env"], [arguments.0.value="@/db/schema"]) > *.arguments:nth-child(2):not([body.body.0.type="ThrowStatement"]):not(:has(CallExpression[callee.name="importOriginal"]))',
          message:
            'Use a partial mock and spread ...(await importOriginal<typeof import("@/config/env")>()) (or the original schema) so new exports do not vanish from the mock. See docs/testing.md#stale-mocks-lint-rule-and-pre-push-hook.',
        },
      ],
    },
  },
  // Stock composition is display-only, including indirect access via components.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/storage-locations/**", "src/lib/output-stock/stock-{replay,parts}.test.ts"],
    rules: {
      "import/no-restricted-paths": ["error", { basePath: import.meta.dirname, zones: [
        {
          target: "./src/**/*.{ts,tsx}",
          from: ["./src/lib/output-stock/stock-replay.ts", "./src/lib/output-stock/stock-parts.ts"],
          message: "Stock replay and parts are display-only; server sorting uses stock-order.",
        },
        {
          target: ["./src/{data-access,fn,app/api}/**/*", "./src/lib/{operations,read-models,mcp,representations}/**/*"],
          from: "./src/components/storage-locations",
          message: "Server paths cannot read display stock figures through storage components.",
        },
      ] }],
    },
  },
  // Enforce the 1000-line file-size cap (CLAUDE.md). Generated Isometric
  // types and the seed script are exempt — they are not hand-maintained code.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/isometric/generated/**", "src/db/seed-data.ts"],
    rules: {
      "max-lines": [
        "error",
        { max: 1000, skipBlankLines: false, skipComments: false },
      ],
    },
  },
  // Phosphor has two entry points that are not interchangeable, and picking
  // the wrong one fails in a way that does not name the import (see
  // docs/design-system.md → Phosphor icons).
  //
  // The root entry's icons are built on `IconBase` (`useContext`) and pull in a
  // module that calls `createContext` at module scope, so the entry is
  // client-only and fails at IMPORT time under the `react-server` condition:
  // "The requested module 'react' does not provide an export named
  // 'createContext'" — an error that names React, not the icon. The `/dist/ssr`
  // icons use the hook-free `SSRBase` and import cleanly in both environments
  // with identical prop defaults. The root entry also re-exports the whole
  // `/dist/ssr` barrel on top of its own.
  //
  // The `Icon` / `IconProps` / `IconWeight` TYPES, however, live only on the
  // root. Hence `allowTypeImports` — a type-only import erases at compile time,
  // so it costs no runtime module and cannot drag `IconBase` into a server
  // bundle. This is why the rule needs the @typescript-eslint variant.
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              // The root loads the whole barrel and dominated unit-test import time; use date-fns/<fn>.
              name: "date-fns",
              message: "use date-fns/<fn> subpaths",
            },
            {
              name: "@phosphor-icons/react",
              message:
                "Import icon components from '@phosphor-icons/react/dist/ssr' (hook-free, works in Server Components). Only the `Icon`/`IconProps`/`IconWeight` types come from this entry, and only via `import type`.",
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/{fn,app,data-access,hooks,components}/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: isometricCredentialRestrictions,
        },
      ],
    },
  },
  {
    files: ["src/hooks/*-query-keys.ts", "src/hooks/*-keys.ts", "src/hooks/*-invalidation.ts", "src/hooks/stale-reads.ts"],
    // Hooks such as use-api-keys.ts are allowed to call server actions.
    ignores: ["src/hooks/use-*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: isometricCredentialRestrictions,
          patterns: [
            {
              group: ["@/fn/*", "../fn/*", "./use-*", "../hooks/use-*", "@/hooks/use-*"],
              message: "Key modules must not load server actions because tests importing them would load the whole server graph.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/db/schema/**/*.{ts,tsx}"],
    ignores: ["src/db/schema/real-column.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{
          name: "drizzle-orm/pg-core",
          importNames: ["real"],
          message: "Use realColumn from './real-column' so float4 underflow is stored as zero.",
        }],
      }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // eslint-config-next only ignores the ROOT .next. A build run from a git
    // worktree under .claude/worktrees/ leaves its own .next inside the repo,
    // which ESLint then walks — turning `pnpm lint` red with hundreds of
    // errors that belong to generated code in a checkout nobody is editing.
    "**/.next/**",
    ".claude/worktrees/**",
    // Untracked QA run tooling (only markdown reports are committed —
    // docs/organization.md); driver scripts are throwaway, not lintable code.
    "docs/qa/artifacts/**",
  ]),
]);

export default eslintConfig;
