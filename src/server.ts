import Fastify from "fastify";
import { BaseScraper } from "./base-scraper.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";

const app = Fastify({
  logger: true,
  bodyLimit: 1024 * 1024,
});

const baseScraper = new BaseScraper();

const VIDEO_ID_RE = /^\d{6,25}$/;

function parseVideoId(input: string | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (VIDEO_ID_RE.test(trimmed)) return trimmed;
  const match = trimmed.match(/tiktok\.com\/@[^/]+\/video\/(\d+)/);
  return match ? match[1]! : null;
}

function parseUsername(input: string | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim().replace(/^@/, "");
  return /^[A-Za-z0-9._]{1,32}$/.test(trimmed) ? trimmed : null;
}

app.get("/health", async () => ({ status: "ok" }));

app.get<{ Querystring: { id?: string; url?: string } }>("/api/video", async (request, reply) => {
  const videoId = parseVideoId(request.query.id ?? request.query.url);
  if (!videoId) {
    return reply.code(400).send({
      error: "Invalid video id or URL. Pass ?id=<video_id> or a full tiktok.com video URL.",
    });
  }
  try {
    const [metadata] = await baseScraper.scrapeMetadata(videoId);
    return reply.send(metadata);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    request.log.error({ videoId, message }, "video metadata scrape failed");
    const status = message.includes("not found") || message.includes("itemStruct") ? 404 : 502;
    return reply.code(status).send({ error: message, video_id: videoId });
  }
});

app.get<{ Querystring: { id?: string; url?: string } }>("/api/download", async (request, reply) => {
  const videoId = parseVideoId(request.query.id ?? request.query.url);
  if (!videoId) {
    return reply.code(400).send({
      error: "Invalid video id or URL. Pass ?id=<video_id> or a full tiktok.com video URL.",
    });
  }
  try {
    const [metadata, links] = await baseScraper.scrapeMetadata(videoId);
    if (!links.mp4) {
      return reply.code(404).send({ error: "No downloadable video found", video_id: videoId });
    }
    const binaries = await baseScraper.scrapeBinaries({ mp4: links.mp4, mp3: null, jpegs: null });
    if (!binaries.mp4) {
      return reply.code(502).send({ error: "Video download failed", video_id: videoId });
    }
    const filename = `tiktok_${metadata.author_metadata.username ?? "video"}_${videoId}.mp4`;
    return reply
      .header("Content-Type", "video/mp4")
      .header("Content-Length", binaries.mp4.length)
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .send(binaries.mp4);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    request.log.error({ videoId, message }, "video download failed");
    const status = message.includes("not found") || message.includes("itemStruct") ? 404 : 502;
    return reply.code(status).send({ error: message, video_id: videoId });
  }
});

app.get<{ Querystring: { user?: string; url?: string } }>("/api/user", async (request, reply) => {
  const username = parseUsername(
    request.query.user ??
      (request.query.url ? (request.query.url.match(/tiktok\.com\/@([A-Za-z0-9._]+)/)?.[1] ?? undefined) : undefined)
  );
  if (!username) {
    return reply.code(400).send({
      error: "Invalid username. Pass ?user=<username> (with or without @) or a tiktok.com/@user URL.",
    });
  }
  try {
    const userInfo = await baseScraper.scrapeUser(username);
    return reply.send(userInfo);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    request.log.error({ username, message }, "user scrape failed");
    const status = message.includes("not found") ? 404 : 502;
    return reply.code(status).send({ error: message, username });
  }
});

app.setNotFoundHandler(async (_request, reply) => {
  return reply.code(404).send({
    error: "Not found",
    routes: ["/health", "/api/video?id=<id>", "/api/download?id=<id>", "/api/user?user=<name>"],
  });
});

app.setErrorHandler(async (error: Error & { statusCode?: number }, _request, reply) => {
  const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
  return reply.code(status).send({ error: error.message });
});

app
  .listen({ port: PORT, host: HOST })
  .then((address) => {
    app.log.info(`TikTokDownloader server listening at ${address}`);
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
