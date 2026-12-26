import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = fs.realpathSync(path.join(__dirname, "public"));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://data-seed-prebsc-1-s1.bnbchain.org:8545 https://relayer.testnet.zama.org",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join("; ");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function send(res, status, contentType, body) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Security-Policy": CSP_POLICY,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    "X-DNS-Prefetch-Control": "off",
    "Cache-Control": contentType.includes("text/html") ? "no-cache" : "public, max-age=300",
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD") {
    send(res, 405, "application/json; charset=utf-8", JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  const rawUrl = req.url || "/";
  if (rawUrl.length > 2048) {
    send(res, 414, "application/json; charset=utf-8", JSON.stringify({ error: "URI too long" }));
    return;
  }

  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(rawUrl, "http://localhost").pathname);
  } catch {
    send(res, 400, "application/json; charset=utf-8", JSON.stringify({ error: "Bad request" }));
    return;
  }

  if (pathname.includes("\0") || /(^|[\\/])\./.test(pathname)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }));
    return;
  }

  if (pathname === "/health") {
    send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, service: "silentwill" }));
    return;
  }

  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^[\\/]+/, "");
  let targetPath = path.resolve(PUBLIC_DIR, relPath);

  if (targetPath !== PUBLIC_DIR && !targetPath.startsWith(PUBLIC_DIR + path.sep)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }));
    return;
  }

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    const ext = path.extname(pathname);
    if (ext && ext !== ".html") {
      send(res, 404, "application/json; charset=utf-8", JSON.stringify({ error: "Not found" }));
      return;
    }
    targetPath = path.join(PUBLIC_DIR, "index.html");
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(targetPath);
  } catch {
    send(res, 404, "application/json; charset=utf-8", JSON.stringify({ error: "Not found" }));
    return;
  }

  if (!realTarget.startsWith(PUBLIC_DIR + path.sep)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }));
    return;
  }

  const ext = path.extname(realTarget).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";

  fs.readFile(realTarget, (err, data) => {
    if (err) {
      send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: "Internal server error" }));
      return;
    }
    send(res, 200, contentType, method === "HEAD" ? "" : data);
  });
});

// Defense-in-depth DoS timeouts
server.requestTimeout = 10_000;
server.headersTimeout = 5_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 64;

server.listen(PORT, HOST, () => {
  console.log(`SilentWill running at http://localhost:${PORT}`);
});
