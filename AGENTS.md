# AGENTS.md

Project knowledge for AI agents working on this repo. Written 2026-12-16 after the initial build-out and deployment. Facts below are verified unless tagged `[assumed]`.

## What this is

Unofficial TikTok scraper + downloader: a Fastify HTTP server (`src/server.ts`) wrapping a scraping library (`src/`), built with TypeScript, deployed as a Docker image via GitHub Actions to GHCR, running on Render (and optionally InstaBox). No official TikTok API key required — everything is scraped from TikTok's public web pages.

- Origin: forked from https://github.com/8dazo/tiktok_scrapper (MIT, author 8dazo). Original had two packages (Python `tiktok-api/` + TS `tiktok-api-ts/`). The Python version was **deleted** (user decision, 2026-12-16) and the TS version moved to the repo root.
- Repo history: first pushed as `Abdull247/TikTokDownloader`, later renamed/repurposed to **`Abdull247/MediaDownloader`** (current remote, branch `main`).

## Commands

- `npm install` — deps (`fastify`, `cheerio`, `better-sqlite3`; dev: `typescript`)
- `npm run build` — `tsc` → `dist/` (zero errors expected)
- `npm start` — `node dist/server.js`; listens on `HOST` (default `0.0.0.0`) : `PORT` (default `3000`)
- `node test-run.mjs` — live scrape test (1 video + 1 user; hits TikTok for real)

## Architecture

- `src/server.ts` — Fastify app. Routes: `GET /health`, `/api/video?id=<video_id>|url=<full URL>` (metadata JSON), `/api/download?id=...` (mp4 attachment), `/api/user?user=<name>` (profile JSON). Uses `BaseScraper` directly; **no** SQLite/queue on the request path. Errors: 400 invalid input, 404 not found, 502 upstream/WAF failures, always JSON.
- `src/base-scraper.ts` — HTTP layer. Fetch with modern Chrome UA (Chrome 131 — stale UAs get TLS timeouts), 30s `AbortSignal` timeout, up to 5 retries on network errors, cookie retention, retries around page parsing.
- `src/filter.ts` — raw TikTok `itemStruct` → typed metadata. **TikTok IDs must stay strings** (see D-002).
- `src/types.ts` — all shared types; ID fields are `string | null`.
- `src/content-scraper.ts`, `src/object-tracker.ts` — batch-queue + SQLite progress DB (`TTContentScraper`). Library-only; the server does not use them. Kept for CLI/batch use.
- Data flow: request → `server.ts` → `BaseScraper.scrapeMetadata(videoId)` → fetch `https://www.tiktok.com/@tiktok/video/<id>` → parse `#__UNIVERSAL_DATA_FOR_REHYDRATION__` script JSON → `filterTiktokData` → response. Downloads go to TikTok CDN URLs taken from that metadata.

## Decisions (why things are the way they are)

- **D-001: TS-only (2026-12-16)** — Python package deleted because the user prefers/maintains TypeScript. The TS port was tested and fixed before deletion.
- **D-002: IDs as strings (2026-12-16)** — TikTok IDs are 19 digits, exceeding `Number.MAX_SAFE_INTEGER`; `Number()` conversion silently corrupted them (`7716559822199459092` → `...59000`). All IDs (video/author/music/hashtag) are kept as strings in `filter.ts`/`types.ts`. **Never convert them back to numbers.**
- **D-003: UA Chrome 131 (2026-12-16)** — the original Chrome/120-era UA caused TLS handshake timeouts/reads against tiktok.com. A modern UA fixed it.
- **D-004: Fastify server (2026-12-16)** — user chose Fastify over bare `node:http`. Server is a thin wrapper; no new business logic lives there.
- **D-005: Docker + GHCR + Render (2026-12-16)** — deployment follows the playbook in `docs/PushAndDeploy.md` (verified on the user's other repo). Multi-stage Dockerfile because TS needs a dev-deps build stage. `node:22-slim` (glibc, not alpine) so `better-sqlite3`'s prebuilt binary installs without a toolchain.
- **D-006: Render over Vercel/Workers (2026-12-16)** — serverless was rejected: `better-sqlite3` is native (impossible on Workers), filesystem is ephemeral, and the queue design doesn't fit request/response. Render = real Linux, always-on option, persistent disk option.

## Deployment pipeline

```
git push (main)
  -> GitHub Actions (.github/workflows/docker-publish.yml)
       1. buildx build (Dockerfile) + push to ghcr.io/abdull247/mediadownloader
          tags: latest, main, sha-<short>, semver on v* tags
          (auth = auto-minted GITHUB_TOKEN, no PAT)
       2. POST Render deploy hook (secret RENDER_DEPLOY_HOOK_URL in repo)
  -> Render image-backed service pulls and redeploys
```

- Render service: `https://mediadownloader-2dwa.onrender.com` (free tier), image-backed, health path `/health`. If the GHCR package is private, Render needs a registry credential (PAT with `read:packages`) or make the package public.
- The deploy hook only *queues* a Render deploy; a green Actions run ≠ live service. Check Render's Deploys page.
- `render.yaml` is the blueprint equivalent.
- Also running on InstaBox: `https://3000-agrhv7dzet47xt7etik6qdo2ja.instabox.tech/` — auto-resumes (~2s) when its URL is hit after suspension; disk persists. Good for stateful/experimental use.

## Verified state (2026-12-16)

- Endpoints verified live on **both** Render and InstaBox: `/health`, `/api/video` (bare ID + URL form, exact 19-digit ID preserved), `/api/download` (valid 510 KB mp4, 15–23s), `/api/user` (profile JSON), 400/404 error paths.
- Render's and InstaBox's egress IPs are **not** TikTok-WAF-blocked. A development sandbox **was** blocked on user pages — the block is IP-specific, not code-specific.

## Gotchas

- **TikTok WAF (slardar)**: aggressive request volume from one IP gets JS-challenge pages (HTTP 200, ~1.5 KB, no `__UNIVERSAL_DATA_FOR_REHYDRATION__` script). It's transient — wait ~30–60s. User profile pages get challenged sooner than video pages. Symptom: `itemStruct not found` / `__UNIVERSAL_DATA_FOR_REHYDRATION__ not found`. Not fixable in pure HTTP; would need proxies or a headless browser.
- **Flaky egress**: some IPs see intermittent TLS-read timeouts against tiktok.com; the scraper retries internally. A download that takes 100s+ usually means retries were burned; check server logs before assuming code bugs.
- **better-sqlite3** is native — it's why alpine bases and Cloudflare Workers don't work. Use glibc Node images.
- **Serverless won't work as-is**: see D-006.
- Full share URLs with tracking params (the `?_r=1&u_code=...` form) are already handled: the parser regex extracts `/video/<id>` regardless of query params.

## Rules for agents working here

1. **Never convert TikTok IDs to numbers** (D-002). They are strings everywhere.
2. **Keep the User-Agent current** in `src/base-scraper.ts`; stale UAs break connectivity.
3. **Don't reintroduce Python**; this repo is TS-only by decision.
4. **Don't put secrets in the repo.** Registry auth uses `GITHUB_TOKEN`; the only stored secret is `RENDER_DEPLOY_HOOK_URL` (a Render-provided hook URL, still treat as secret).
5. **Match existing style**: double quotes, 2-space indent, named exports, `.js` import specifiers (NodeNext).
6. **Verify against live TikTok** before claiming a fix works: `curl "http://localhost:3000/api/video?id=7716559822199459092"` after `npm run build && npm start`. A video-page success is the baseline; user pages may be WAF-blocked from your IP.
7. **Deploy = push to `main`** (Actions does the rest). Never manually push images; never commit `dist/` (gitignored).
8. If notes here disagree with the code, **trust the code** and fix this file.
