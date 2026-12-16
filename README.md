# TikTokDownloader

Unofficial TikTok downloader library (TypeScript/Node): scrape video and user profile metadata, and optionally download videos, slides, and audio. No official API key required.

## Install

```bash
git clone https://github.com/Abdull247/TikTokDownloader.git
cd TikTokDownloader
npm install
npm run build
```

**Requirements:** Node.js 18+ (for native `fetch`). If you see `Could not locate the bindings file` for `better-sqlite3`, run:

```bash
npm rebuild better-sqlite3
```

## Usage

```ts
import { TTContentScraper } from "./dist/index.js";

const scraper = new TTContentScraper({
  waitTime: 0.35,
  outputDir: "data/",
  progressDbPath: "progress_tracking/scraping_progress.db",
  clearConsole: false,
});

// Add video IDs (the numeric part of a TikTok video URL) and/or usernames
scraper.addObjects(["7716559822199459092"], "batch1", "content");
scraper.addObjects(["sam_the_vamp"], "users", "user");

// Scrape: metadata only, or with media (mp4/jpeg/mp3)
await scraper.scrapePending({ scrapeFiles: false });   // metadata only
// await scraper.scrapePending({ scrapeFiles: true }); // also download videos/slides/audio
```

- **Content:** use `type: "content"` and the video ID from the URL, e.g. `https://www.tiktok.com/@user/video/<ID>` -> `<ID>`.
- **Users:** use `type: "user"` and usernames (with or without `@`).

Output is written under `outputDir`:

- `content_metadata/<video_id>.json` – video/post metadata
- `user_metadata/<username>.json` – user profile metadata
- `content_files/` – mp4, jpeg, mp3 when `scrapeFiles: true`

Progress is stored in the SQLite database at `progressDbPath` (pending/completed/error per ID).

## Test

```bash
npm run build
node test-run.mjs
```

Runs a metadata-only scrape of 1 video + 1 user and checks output files.

## API (TypeScript)

- **`TTContentScraper`** – Main scraper (extends `ObjectTracker`). Options: `waitTime`, `outputDir`, `progressDbPath`, `clearConsole`.
- **`ObjectTracker`** – SQLite progress DB: `addObject`, `addObjects`, `markCompleted`, `markError`, `getPendingObjects`, `getStats`, `getObjectStatus`, `getErrorObjects`, `resetErrorsToPending`, `resetAllToPending`, `clearAllData`, `close`.
- **`BaseScraper`** – Low-level: `scrapeMetadata(videoId)`, `scrapeUser(username)`, `scrapeBinaries(links)`.
- **`filterTiktokData(raw)`** – Normalize raw TikTok `itemStruct` into typed metadata.
- **`ObjectStatus`** – Enum: `PENDING`, `COMPLETED`, `ERROR`, `RETRY`.

## Notes / limitations

- Requests use a modern browser User-Agent with automatic retries and a 30s timeout (see `src/base-scraper.ts`).
- IDs (video, author, music, hashtag) are kept as **strings** to avoid JavaScript number precision loss — TikTok IDs are 19 digits and exceed `Number.MAX_SAFE_INTEGER`.
- Heavy request volume from one IP can trigger TikTok's anti-bot (WAF) challenge pages. The library retries automatically, but if you scrape aggressively you may need proxies or rate limiting. In particular, **user profile pages are more aggressively protected than video pages** and may fail with `__UNIVERSAL_DATA_FOR_REHYDRATION__ not found on user page` when the WAF is active; video metadata and downloads are generally unaffected.

## License

MIT.
