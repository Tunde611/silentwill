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
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' blob: https://data-seed-prebsc-1-s1.bnbchain.org:8545 https://bsc-testnet.bnbchain.org https://*.bnbchain.org https://relayer.testnet.zama.org https://*.zama.org https://*.zama.ai https://*.zama.cloud https://*.s3.eu-west-1.amazonaws.com https://*.s3.amazonaws.com https://*.cloudfront.net https://ethereum-sepolia-rpc.publicnode.com https://raw.githubusercontent.com",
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
  ".wasm": "application/wasm",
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

function send(res, status, contentType, body, cacheControl) {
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
    "Cache-Control": cacheControl,
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD") {
    send(res, 405, "application/json; charset=utf-8", JSON.stringify({ error: "Method not allowed" }), "no-store");
    return;
  }

  const rawUrl = req.url || "/";
  if (rawUrl.length > 2048) {
    send(res, 414, "application/json; charset=utf-8", JSON.stringify({ error: "URI too long" }), "no-store");
    return;
  }

  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(rawUrl, "http://localhost").pathname);
  } catch {
    send(res, 400, "application/json; charset=utf-8", JSON.stringify({ error: "Bad request" }), "no-store");
    return;
  }

  if (pathname.includes("\0") || /(^|[\\/])\./.test(pathname)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }), "no-store");
    return;
  }

  if (pathname === "/health") {
    send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, service: "silentwill" }), "no-store");
    return;
  }

  let targetPath;
  if (pathname === "/" || pathname === "/landing" || pathname === "/landing/") {
    targetPath = path.join(PUBLIC_DIR, "landing.html");
  } else if (pathname === "/app" || pathname === "/app/") {
    targetPath = path.join(PUBLIC_DIR, "index.html");
  } else {
    const relPath = pathname.replace(/^[\\/]+/, "");
    targetPath = path.resolve(PUBLIC_DIR, relPath);
  }

  if (targetPath !== PUBLIC_DIR && !targetPath.startsWith(PUBLIC_DIR + path.sep)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }), "no-store");
    return;
  }

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    const ext = path.extname(pathname);
    if (!ext && pathname.startsWith("/app/")) {
      targetPath = path.join(PUBLIC_DIR, "index.html");
    } else {
      send(res, 404, "application/json; charset=utf-8", JSON.stringify({ error: "Not found" }), "no-store");
      return;
    }
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(targetPath);
  } catch {
    send(res, 404, "application/json; charset=utf-8", JSON.stringify({ error: "Not found" }), "no-store");
    return;
  }

  if (!realTarget.startsWith(PUBLIC_DIR + path.sep)) {
    send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden" }), "no-store");
    return;
  }

  const ext = path.extname(realTarget).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  const isImmutableVendor = pathname.startsWith("/vendor/") || pathname.startsWith("/assets/");
  const cacheControl = contentType.includes("text/html")
    ? "no-cache"
    : isImmutableVendor
      ? "public, max-age=3600"
      : "public, max-age=300";

  fs.readFile(realTarget, (err, data) => {
    if (err) {
      send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: "Internal server error" }), "no-store");
      return;
    }
    send(res, 200, contentType, method === "HEAD" ? "" : data, cacheControl);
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
