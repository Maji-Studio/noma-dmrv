import type { NextConfig } from "next";

const usesTurbopackBuildCache =
  process.env.NOMA_TURBOPACK_BUILD_CACHE === "true";

// Screenshot mode for PR evidence: hides the dev indicator here and the
// sidebar account text in sidebar-content.tsx. Never set it in a deployment.
const shotMode = process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_SHOT_MODE === "true";

const nextConfig: NextConfig = {
  ...(shotMode ? { devIndicators: false as const } : {}),
  reactCompiler: true,
  // `next dev` otherwise writes a managed block into AGENTS.md and creates a
  // root CLAUDE.md whenever it detects a coding agent. Agent instructions live
  // in .claude/CLAUDE.md and the docs it indexes.
  agentRules: false,
  // Next 16's Turbopack production cache is experimental, so enable it only
  // for PR builds that explicitly persist the compiler cache.
  experimental: {
    turbopackFileSystemCacheForBuild: usesTurbopackBuildCache,
  },
  typescript: {
    tsconfigPath: "./tsconfig.build.json",
  },
  // Next's development logger serializes Server Function arguments by default.
  // Some actions accept write-only credentials, so argument logging must remain
  // disabled even in local development.
  logging: { serverFunctions: false },
  // The transport evidence-ledger renderer reads bundled DM Sans/Mono TTFs at
  // runtime via a dynamic process.cwd() path (src/lib/certification/evidence-
  // ledger/fonts.ts), which Next's static tracer cannot follow. The render runs
  // inside the Removal submit server action, which can bundle under several app
  // routes, so include the fonts broadly. They are tiny (~170KB total) — over-
  // inclusion is far cheaper than a silent missing-font failure in production.
  // VERIFY on first staging deploy that a submit produces a ledger Source — see
  // docs/open-questions.md (isometric/evidence-ledger-font-tracing).
  outputFileTracingIncludes: {
    "/**": ["./src/lib/certification/evidence-ledger/fonts/*.ttf"],
  },
};

export default nextConfig;
