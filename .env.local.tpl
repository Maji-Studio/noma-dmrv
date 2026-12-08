# =============================================================================
# noma-dmrv LOCAL Environment Variables (1Password Template)
# =============================================================================
# Run: pnpm env:local — injects from the `noma-dmrv env local` item into
# .env.local (machine-local values: localhost DATABASE_URL / APP_URL, dev
# admin credentials, test toggles). The staging/production items are synced
# to Vercel from .env.tpl instead; this template never reaches a deployment.
#
# OPTIONAL variables (everything except DATABASE_URL / NEXT_PUBLIC_APP_URL /
# BETTER_AUTH_SECRET — see REQUIRED_LOCAL_VARS in scripts/env-tpl-utils.ts)
# may be absent from the 1Password item: pnpm env:local skips them with a
# warning instead of failing, and the app degrades gracefully without them.
# Drift between this file and the 1Password item: pnpm env:check.

# -----------------------------------------------------------------------------
# Database (local PostgreSQL)
# -----------------------------------------------------------------------------
DATABASE_URL="op://Environment Variables/noma-dmrv env local/DATABASE_URL"
DB_POOL_MAX="op://Environment Variables/noma-dmrv env local/DB_POOL_MAX"
DB_POOL_IDLE_TIMEOUT_MS="op://Environment Variables/noma-dmrv env local/DB_POOL_IDLE_TIMEOUT_MS"
DB_POOL_CONNECTION_TIMEOUT_MS="op://Environment Variables/noma-dmrv env local/DB_POOL_CONNECTION_TIMEOUT_MS"
DB_POOL_LOCK_TIMEOUT_MS="op://Environment Variables/noma-dmrv env local/DB_POOL_LOCK_TIMEOUT_MS"

# -----------------------------------------------------------------------------
# App URL (localhost dev server)
# -----------------------------------------------------------------------------
NEXT_PUBLIC_APP_URL="op://Environment Variables/noma-dmrv env local/NEXT_PUBLIC_APP_URL"

# -----------------------------------------------------------------------------
# Better Auth + admin bootstrap
# -----------------------------------------------------------------------------
BETTER_AUTH_SECRET="op://Environment Variables/noma-dmrv env local/BETTER_AUTH_SECRET"
CRON_SECRET="op://Environment Variables/noma-dmrv env local/CRON_SECRET"
ADMIN_EMAIL="op://Environment Variables/noma-dmrv env local/ADMIN_EMAIL"
ADMIN_PASSWORD="op://Environment Variables/noma-dmrv env local/ADMIN_PASSWORD"
# Required true for e2e auth fixtures (Better Auth rate-limits sign-in)
DISABLE_RATE_LIMIT="op://Environment Variables/noma-dmrv env local/DISABLE_RATE_LIMIT"

# -----------------------------------------------------------------------------
# Unfinished features (src/config/feature-switches.ts)
# -----------------------------------------------------------------------------
# Not ready yet: these still lack testing and concept work. Set "true" in the
# local item; staging and production leave them unset, which means off.
MCP_ENABLED="op://Environment Variables/noma-dmrv env local/MCP_ENABLED"
STOCK_ADJUSTMENTS_ENABLED="op://Environment Variables/noma-dmrv env local/STOCK_ADJUSTMENTS_ENABLED"
MULTI_BIN_RUNS_ENABLED="op://Environment Variables/noma-dmrv env local/MULTI_BIN_RUNS_ENABLED"

# -----------------------------------------------------------------------------
# Resend (Email Service)
# -----------------------------------------------------------------------------
RESEND_API_KEY="op://Environment Variables/noma-dmrv env local/RESEND_API_KEY"
RESEND_FROM_EMAIL="op://Environment Variables/noma-dmrv env local/RESEND_FROM_EMAIL"
RESEND_REPLY_TO="op://Environment Variables/noma-dmrv env local/RESEND_REPLY_TO"
WALKTHROUGH_TO="op://Environment Variables/noma-dmrv env local/WALKTHROUGH_TO"

# -----------------------------------------------------------------------------
# Isometric (sandbox)
# -----------------------------------------------------------------------------
CREDENTIALS_ENCRYPTION_KEY="op://Environment Variables/noma-dmrv env local/CREDENTIALS_ENCRYPTION_KEY"
ISOMETRIC_CLIENT_SECRET="op://Environment Variables/noma-dmrv env local/ISOMETRIC_CLIENT_SECRET"
ISOMETRIC_ACCESS_TOKEN="op://Environment Variables/noma-dmrv env local/ISOMETRIC_ACCESS_TOKEN"
ISOMETRIC_ENVIRONMENT="op://Environment Variables/noma-dmrv env local/ISOMETRIC_ENVIRONMENT"
ISOMETRIC_DEMO_PROJECT_ID="op://Environment Variables/noma-dmrv env local/ISOMETRIC_DEMO_PROJECT_ID"
ISOMETRIC_UPLOAD_HOST_ALLOWLIST="op://Environment Variables/noma-dmrv env local/ISOMETRIC_UPLOAD_HOST_ALLOWLIST"

# -----------------------------------------------------------------------------
# Storage (local-fs in dev; only the signing secret is configured)
# -----------------------------------------------------------------------------
STORAGE_SIGNING_SECRET="op://Environment Variables/noma-dmrv env local/STORAGE_SIGNING_SECRET"

# -----------------------------------------------------------------------------
# Licensed fonts (build only): read-only Spaces key for scripts/fetch-fonts.mjs.
# Optional: without it builds use the fallback system fonts.
# -----------------------------------------------------------------------------
FONTS_S3_ACCESS_KEY_ID="op://Environment Variables/noma-dmrv env local/FONTS_S3_ACCESS_KEY_ID"
FONTS_S3_SECRET_ACCESS_KEY="op://Environment Variables/noma-dmrv env local/FONTS_S3_SECRET_ACCESS_KEY"
FONTS_S3_BUCKET="op://Environment Variables/noma-dmrv env local/FONTS_S3_BUCKET"

# -----------------------------------------------------------------------------
# Geo / Maps (map integration — ADR 0009)
# GEO_PROVIDER=stub serves deterministic fixtures (no keys, no network);
# set it to ors in the 1Password item once the key below holds a real
# value. It may be an empty string until then — it is optional. The basemap
# (OpenFreeMap) needs no key.
# -----------------------------------------------------------------------------
GEO_PROVIDER="op://Environment Variables/noma-dmrv env local/GEO_PROVIDER"
OPENROUTESERVICE_API_KEY="op://Environment Variables/noma-dmrv env local/OPENROUTESERVICE_API_KEY"
