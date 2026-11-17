// Local parity harness: serves the built frontend and answers the Sites Function
// routes with the in-memory database, so the real browser tests can run against the
// ported backend before anything is deployed to the cloud.
// Run: node sites/functions/app/local-server.mjs [port] [backend=python|sites]
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakeDatabase } from "./fake-db.mjs";
import { application } from "./routes.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../../..");
const dist = join(root, "dist");
const port = Number(process.argv[2] || process.env.PORT || 8787);
const catalogPath = resolve(
  root,
  process.env.CATALOG_PATH || "data/restaurants.json",
);
const campusPath = resolve(
  root,
  process.env.CAMPUS_PATH || "data/campus.json",
);
const campusesPath = resolve(
  root,
  process.env.CAMPUSES_PATH || "data/campuses.json",
);
const campaignsPath = resolve(
  root,
  process.env.CAMPAIGNS_PATH || "data/campaigns.json",
);
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const campus = await readFile(campusPath, "utf8").then(JSON.parse).catch(() => null);
const campuses = await readFile(campusesPath, "utf8").then(JSON.parse).catch(() => []);
const campaigns = await readFile(campaignsPath, "utf8").then(JSON.parse).catch(() => []);
const handler = application({ db: createFakeDatabase(), catalog, campuses, campaigns });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function sendFile(res, path) {
  try {
    const body = await readFile(path);
    res.writeHead(200, { "content-type": MIME[extname(path)] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  // Accept both the Sites function path and the bare /api path (the latter is how
  // the Python-reference browser tests address the backend directly).
  const pathname =
    url.pathname === "/api" || url.pathname.startsWith("/api/")
      ? `/functions/v1/app${url.pathname}`
      : url.pathname;
  if (pathname.startsWith("/functions/v1/app/")) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const request = new Request(`http://localhost${pathname}${url.search}`, {
      method: req.method,
      headers,
      body: req.method === "POST" ? body : undefined,
    });
    const response = await handler(request, req.socket.remoteAddress ?? "unknown");
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  if (url.pathname === "/catalog.json") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(catalog));
    return;
  }
  if (url.pathname === "/campus.json") {
    if (!campus) {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "校区配置不存在", code: "NOT_FOUND" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(campus));
    return;
  }
  const safe = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  if (await sendFile(res, join(dist, safe))) return;
  if (await sendFile(res, join(dist, "index.html"))) return;
  res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
  res.end("请先运行 npm run build 生成界面");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Sites parity server on http://127.0.0.1:${port} (catalog ${catalog.length})`);
});