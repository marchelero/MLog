# Changelog

## 0.3.0
- Settings migrated to `mlog.*` with automatic legacy `mlog.*` migration and read fallback; `extension.ts` split (`config.ts`, `envConfig.ts`).
- Observability: Redis/ioredis, Mongoose/MongoDB, Knex capture; GraphQL and gRPC capture; OTLP HTTP log export (`MLOG_OTLP_ENDPOINT`); outgoing `traceparent` propagation on `fetch`; `.mlog.json` profiles (`profiles.<env>`), `redactPaths` (JSONPath-like), per-project retention.
- Browser: CDP `Page.captureScreenshot` saved to `~/.mlog/screenshots/` on uncaught browser exceptions and shown in the Log Viewer; snapshot DOM rendered in a sandboxed iframe; React/Vue `componentStack` captured by browser hook; browser test names (`window.__mlog_testName`) for Cypress/Playwright.
- Testing/CI: Jest + Vitest custom reporters (`packages/runtime/jest-reporter.cjs`, `vitest-reporter.mjs`), Playwright `tagPage`, Cypress support helper, official GitHub Action `.github/actions/mlog-check`, `mlog watch`, `mlog doctor`, `mlog explain` (optional LLM via `MLOG_AI_ENDPOINT/KEY/MODEL`), `mlog install|update|uninstall`.
- AI: `/investigate` chat participant optionally augments analysis with an OpenAI-compatible LLM.
- Security/perf/docs: lazy hook activation for external CLIs, buffered log writes, permissions 700/600, restricted CORS/`browserUrlToLocal`, header/URL redaction, CI typecheck, docs (`docs/MANUAL.md`, `docs/PUBLISHING.md`, `docs/DENO_BUN_WSL.md`).

## 0.2.0
- Network endpoint 📡 details (request/response headers+body), DB/OTel/route capture, CLI check/tail/install, snapshot DOM, security hardening, viewer pagination/debounce, unit tests, CI.

## 0.1.0
- Initial MLog: runtime hook, VS Code extension, MCP server, browser plugins, logpoints, coverage, tests.
