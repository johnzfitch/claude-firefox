import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PAGES = fileURLToPath(new URL("./pages/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".txt": "text/plain" };

// A product feed modelled on a Shopify store's /products.json read on 2026-12-09: 20 products, each with a long HTML
// description, tags, variants and images. One id is larger than a JavaScript number holds exactly.
export const BIG_ID = "90071992547409931";
function feed(count = 20) {
  const sizes = ["S", "M", "L", "XL"];
  const products = [];
  for (let i = 1; i <= count; i++) {
    const id = 7000000000000 + i * 1111;
    products.push({
      id,
      title: `Mesh Short ${i}`,
      handle: `mesh-short-${i}`,
      body_html: `<p>${"Lightweight mesh short with an elastic waistband, side pockets and an embroidered logo. ".repeat(12)}</p><ul><li>Style ${i}</li><li>100% polyester</li></ul>`,
      published_at: `2026-11-${String(i).padStart(2, "0")}T10:00:00-05:00`,
      vendor: "Example Store",
      product_type: i % 3 ? "Shorts" : "Tops",
      tags: [`color-${i % 5}`, i % 2 ? "new" : "restock", "mesh", `drop-${Math.ceil(i / 5)}`],
      variants: sizes.map((size, v) => ({
        id: 41000000000000 + i * 100 + v,
        title: size,
        option1: size,
        sku: `MS-${i}-${size}`,
        requires_shipping: true,
        taxable: true,
        featured_image: null,
        available: (i + v) % 3 !== 0,
        price: `${60 + i}.00`,
        grams: 250,
        compare_at_price: null,
        position: v + 1,
        product_id: id,
        created_at: `2026-11-${String(i).padStart(2, "0")}T09:00:00-05:00`,
        updated_at: "2026-12-09T08:00:00-05:00",
      })),
      images: [1, 2, 3].map((n) => ({ id: 30000000000000 + i * 10 + n, position: n, product_id: id, src: `https://cdn.example.test/s/files/1/0001/products/mesh-short-${i}-${n}_1024x1024.jpg?v=17000000${i}${n}`, width: 2000, height: 2000, variant_ids: [] })),
      options: [{ name: "Size", position: 1, values: sizes }],
    });
  }
  products[4].id = "BIG_ID";
  return JSON.stringify({ products }).replace('"BIG_ID"', BIG_ID);
}
const FEED = feed();

// The human-check providers' hosts, resolved to the fixture servers in the test profile (harness.js).
export const CHECK_HOSTS = ["www.google.com", "newassets.hcaptcha.com", "challenges.cloudflare.com"];

// Every request either server received, as "host path?query", so a test can show a request was never sent.
const received = [];

// Imitations of the providers' frames, served under their host names: a box to tick and a field, nothing real.
const CHECK_FRAME = (name) => `<!doctype html><title>${name}</title><body style="margin:0;font:14px sans-serif"><label><input type="checkbox" id="tick"> I'm not a robot</label> <input id="word" placeholder="type here"> <button id="verify">Verify</button><p id="said"></p>
<script>for (const id of ["tick", "verify"]) document.getElementById(id).addEventListener("click", () => { document.getElementById("said").textContent = id + " pressed"; });</script>`;

// Cloudflare's whole-page challenge, imitated: its header, a 403, a Turnstile frame and nothing else to use. With
// ?pass=ms it goes on to the site by itself after that long, as the real one does once it is passed.
function wholeCheck(url, port) {
  const pass = url.searchParams.get("pass");
  return `<!doctype html><title>Just a moment...</title><h1>Performing security verification</h1><p>This website uses a security service to protect against malicious bots.</p>
<input id="name" placeholder="name"> <button id="go">Go</button>
<iframe src="http://challenges.cloudflare.com:${port}/cdn-cgi/challenge-platform/h/b/turnstile/f/av0/rch/x/0x4AAAAAAADnPIDROrmt1Wwj/dark/fbE/new/normal" width="300" height="65" style="border:0"></iframe>
${pass ? `<script>setTimeout(() => location.replace("/basic.html?passed"), ${Number(pass)});</script>` : ""}`;
}

function handler(req, res) {
  const url = new URL(req.url, "http://fixture");
  received.push(`${req.headers.host} ${url.pathname}${url.search}`);
  if (CHECK_HOSTS.includes(String(req.headers.host).split(":")[0])) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(CHECK_FRAME(url.pathname));
    return;
  }
  if (url.pathname === "/checks/whole") {
    res.writeHead(403, { "content-type": "text/html; charset=utf-8", "cf-mitigated": "challenge", server: "cloudflare" });
    res.end(wholeCheck(url, String(req.headers.host).split(":")[1]));
    return;
  }
  if (url.pathname === "/api/redirect") {
    res.writeHead(302, { location: url.searchParams.get("to") ?? "/" });
    res.end();
    return;
  }
  if (url.pathname === "/api/ping") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"pong":true}');
    return;
  }
  if (url.pathname === "/api/feed") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    // ?products=N gives a longer feed, for timing a document near the size limit.
    res.end(url.searchParams.has("products") ? feed(Number(url.searchParams.get("products"))) : FEED);
    return;
  }
  if (url.pathname === "/api/lines") {
    // JSON Lines, under whichever type the test asks for.
    res.writeHead(200, { "content-type": url.searchParams.get("type") ?? "application/jsonl" });
    res.end('{"n":1}\n{"n":2}\n');
    return;
  }
  if (url.pathname === "/api/export") {
    res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="export.csv"' });
    res.end("a,b\n1,2\n");
    return;
  }
  const file = path.join(PAGES, path.normalize(url.pathname).replace(/^\/+/, ""));
  if (!file.startsWith(PAGES) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  const headers = { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" };
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

export async function startFixtures() {
  const a = http.createServer(handler);
  const b = http.createServer(handler);
  await new Promise((resolve) => a.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => b.listen(0, "localhost", resolve));
  const stop = (server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return {
    a: `http://127.0.0.1:${a.address().port}`,
    b: `http://localhost:${b.address().port}`,
    received: () => [...received],
    close: () => Promise.all([stop(a), stop(b)]),
  };
}
