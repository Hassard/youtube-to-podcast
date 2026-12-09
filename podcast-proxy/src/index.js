// Serves the podcast R2 bucket (feed.xml, audio, images) over a Cloudflare
// Workers address. Spotify cannot read the bucket's r2.dev URL, so the feed and
// its enclosures are published through this instead.

const FEED_KEY = "feed.xml";

function baseHeaders(object, key) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Last-Modified", object.uploaded.toUTCString());
  headers.set("Accept-Ranges", "bytes");
  headers.set(
    "Cache-Control",
    key === FEED_KEY ? "public, max-age=300" : "public, max-age=3600"
  );
  return headers;
}

// R2 reports the served range as offset/length or as a suffix length.
function resolveRange(range, size) {
  if (!range) return { start: 0, end: size - 1 };
  if (range.suffix !== undefined) {
    const length = Math.min(range.suffix, size);
    return { start: size - length, end: size - 1 };
  }
  const start = range.offset ?? 0;
  const length = range.length ?? size - start;
  return { start, end: Math.min(start + length, size) - 1 };
}

async function serve(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" },
    });
  }

  let key;
  try {
    key = decodeURIComponent(new URL(request.url).pathname.slice(1));
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (!key) {
    return new Response("Not Found", { status: 404 });
  }

  if (request.method === "HEAD") {
    const object = await env.BUCKET.head(key);
    if (!object) return new Response(null, { status: 404 });
    const headers = baseHeaders(object, key);
    headers.set("Content-Length", String(object.size));
    return new Response(null, { headers });
  }

  let object;
  try {
    object = await env.BUCKET.get(key, {
      range: request.headers,
      onlyIf: request.headers,
    });
  } catch (error) {
    // R2 throws when the requested range starts beyond the end of the object.
    const meta = request.headers.has("Range")
      ? await env.BUCKET.head(key)
      : null;
    if (!meta) throw error;
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${meta.size}` },
    });
  }
  if (!object) {
    return new Response("Not Found", { status: 404 });
  }

  const headers = baseHeaders(object, key);

  // No body means a conditional header (If-None-Match etc.) did not pass.
  if (!object.body) {
    const notModified =
      request.headers.has("If-None-Match") ||
      request.headers.has("If-Modified-Since");
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }

  const { start, end } = resolveRange(object.range, object.size);
  const partial = start > 0 || end < object.size - 1;
  headers.set("Content-Length", String(end - start + 1));
  if (partial) {
    headers.set("Content-Range", `bytes ${start}-${end}/${object.size}`);
  }
  return new Response(object.body, { status: partial ? 206 : 200, headers });
}

export default {
  async fetch(request, env) {
    const response = await serve(request, env);
    // One line per request so Workers Logs shows which crawler fetched what.
    console.log({
      method: request.method,
      path: new URL(request.url).pathname,
      status: response.status,
      range: request.headers.get("Range"),
      userAgent: request.headers.get("User-Agent"),
    });
    return response;
  },
};
