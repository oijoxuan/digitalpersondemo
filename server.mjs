import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseEnvFile(content) {
  const out = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

async function loadEnvFiles() {
  const candidates = [
    { name: "env.example", override: false },
    { name: "env.local", override: true },
  ];
  for (const { name, override } of candidates) {
    const p = path.join(__dirname, name);
    if (!existsSync(p)) continue;
    const content = await readFile(p, "utf8");
    const parsed = parseEnvFile(content);
    for (const [k, v] of Object.entries(parsed)) {
      if (override || process.env[k] === undefined) process.env[k] = v;
    }
  }
}

function nowMs() {
  return Date.now();
}

function json(res, statusCode, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function text(res, statusCode, body, contentType = "text/plain; charset=utf-8") {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req) {
  return await new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function guessContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".csv":
      return "text/csv; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function safeJoin(baseDir, urlPath) {
  const rel = urlPath.replace(/^\/+/, "");
  const resolved = path.resolve(baseDir, rel);
  if (!resolved.startsWith(baseDir)) return null;
  return resolved;
}

function getEnv(name, { required = false, fallback = undefined } = {}) {
  const v = process.env[name] ?? fallback;
  if (required && (!v || String(v).trim() === "")) throw new Error(`Missing required env: ${name}`);
  return v;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        const next = line[i + 1];
        if (next === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else {
      if (ch === ",") {
        out.push(cur);
        cur = "";
      } else if (ch === '"') {
        inQuotes = true;
      } else {
        cur += ch;
      }
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function parseCsv(content) {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  if (!lines.length) return [];
  const header = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < header.length; j++) {
      obj[header[j]] = cols[j] ?? "";
    }
    rows.push(obj);
  }
  return rows;
}

async function loadMenuData() {
  const menuPath = path.join(__dirname, "ordertest", "bbq_menu.csv");
  const comboPath = path.join(__dirname, "ordertest", "bbq_combos.csv");
  const [menuCsv, comboCsv] = await Promise.all([
    readFile(menuPath, "utf8"),
    readFile(comboPath, "utf8"),
  ]);

  const menuRows = parseCsv(menuCsv);
  const comboRows = parseCsv(comboCsv);

  const items = [];
  const comboDetailsMap = {};

  for (const r of menuRows) {
    const name = String(r["菜品名称"] || "").trim();
    if (!name) continue;
    const price = Number(String(r["单价(元)"] || "").trim());
    items.push({
      type: "item",
      name,
      category: String(r["分类"] || "").trim(),
      unit: String(r["单位"] || "").trim(),
      price: Number.isFinite(price) ? price : null,
    });
  }

  for (const r of comboRows) {
    const name = String(r["菜品名称"] || "").trim();
    if (!name) continue;
    const price = Number(String(r["套餐总价(元)"] || "").trim());
    const includes = String(r["包含内容与优惠说明"] || "").trim();
    const desc = String(r["描述"] || "").trim();
    const original = Number(String(r["原价(元)"] || "").trim());
    comboDetailsMap[name] = {
      includes: includes || null,
      description: desc || null,
      original_price: Number.isFinite(original) ? original : null,
    };
    items.push({
      type: "combo",
      name,
      category: String(r["分类"] || "").trim(),
      unit: "套",
      price: Number.isFinite(price) ? price : null,
    });
  }

  const priceMap = {};
  for (const it of items) {
    if (it.price !== null) priceMap[it.name] = it.price;
  }

  return { items, priceMap, comboDetailsMap };
}

async function collectDifySse(resp) {
  const reader = resp.body?.getReader?.();
  if (!reader) throw new Error("Dify streaming response has no body");
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let answer = "";
  let conversation_id = null;
  let done = false;

  while (!done) {
    const { value, done: rdDone } = await reader.read();
    if (rdDone) break;
    buf += decoder.decode(value, { stream: true });
    while (true) {
      const idx = buf.indexOf("\n\n");
      if (idx === -1) break;
      const rawEvent = buf.slice(0, idx);
      buf = buf.slice(idx + 2);

      const lines = rawEvent
        .split("\n")
        .map((l) => l.trimEnd())
        .filter(Boolean);

      const dataLines = [];
      for (const line of lines) {
        if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      const dataStr = dataLines.join("\n");
      if (dataStr === "[DONE]") {
        done = true;
        break;
      }
      try {
        const obj = JSON.parse(dataStr);
        if (typeof obj?.answer === "string") answer += obj.answer;
        if (obj?.conversation_id) conversation_id = obj.conversation_id;
        if (obj?.event === "message_end") {
          done = true;
          break;
        }
      } catch {
        // ignore keepalive / non-json
      }
    }
  }

  return { answer: answer.trim(), conversation_id };
}

async function callDifyChat({ query, user, conversation_id }) {
  const base = getEnv("DIFY_API_BASE", { required: true }).replace(/\/$/, "");
  const apiKey = getEnv("DIFY_API_KEY", { required: true });
  const responseMode = String(getEnv("DIFY_RESPONSE_MODE", { fallback: "streaming" })).toLowerCase();

  const payload = {
    inputs: {},
    query,
    response_mode: responseMode,
    user: user || getEnv("DIFY_DEFAULT_USER", { fallback: "demo-user" }),
  };
  if (conversation_id) payload.conversation_id = conversation_id;

  const url = `${base}/v1/chat-messages`;
  let resp;
  try {
    resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(responseMode === "streaming" ? { Accept: "text/event-stream" } : {}),
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw new Error(`Dify fetch failed: ${e?.message || String(e)}; url=${url}`);
  }

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new Error(`Dify error: HTTP ${resp.status} ${resp.statusText} - ${errBody}`);
  }

  if (responseMode === "streaming") {
    const { answer, conversation_id: cid } = await collectDifySse(resp);
    return { answer, conversation_id: cid, response_mode: "streaming" };
  }

  const data = await resp.json().catch(() => ({}));
  return data;
}

await loadEnvFiles();

const PORT = Number(getEnv("PORT", { fallback: "8787" })) || 8787;
const HOST = getEnv("HOST", { fallback: "127.0.0.1" });
const LIVETALKING_BASE = getEnv("LIVETALKING_BASE", { fallback: "http://127.0.0.1:8010" });

// Prefer serving the built React app if it exists; otherwise fall back to ./public.
// IMPORTANT: choose at request time so you can run `npm run build` without restarting the server.
const builtUiDir = path.join(__dirname, "DigitalOrderingTool", "build");
const fallbackPublicDir = path.join(__dirname, "public");
function getUiDir() {
  return existsSync(path.join(builtUiDir, "index.html")) ? builtUiDir : fallbackPublicDir;
}
const ordertestDir = path.join(__dirname, "ordertest");

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host}`);

    if (u.pathname === "/api/health") {
      return json(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (u.pathname === "/api/menu" && req.method === "GET") {
      const t0 = nowMs();
      const data = await loadMenuData();
      return json(res, 200, { ok: true, ...data, timing_ms: { total: nowMs() - t0 } });
    }

    // Dify run (returns JSON {answer, conversation_id})
    if (u.pathname === "/api/dify/run" && req.method === "POST") {
      const body = await readJsonBody(req);
      const query = String(body?.query ?? "").trim();
      if (!query) return json(res, 400, { ok: false, error: "query is required" });
      const user = body?.user ? String(body.user) : undefined;
      const conversation_id = body?.conversation_id ? String(body.conversation_id) : undefined;

      const t0 = nowMs();
      const data = await callDifyChat({ query, user, conversation_id });
      return json(res, 200, {
        ok: true,
        answer: data?.answer ?? "",
        conversation_id: data?.conversation_id ?? null,
        timing_ms: { dify: nowMs() - t0 },
      });
    }

    // Dify stream passthrough (SSE) - responds immediately with SSE headers and keepalive.
    if (u.pathname === "/api/dify/stream" && req.method === "POST") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });

      const encoder = new TextEncoder();
      const streamStart = nowMs();
      const sendEvent = (event, dataObj) => {
        res.write(encoder.encode(`event: ${event}\n`));
        res.write(encoder.encode(`data: ${JSON.stringify(dataObj)}\n\n`));
      };

      sendEvent("hello", { ok: true, t_ms: 0 });

      const keepalive = setInterval(() => {
        sendEvent("ping", { t_ms: nowMs() - streamStart });
      }, 10_000);

      try {
        const body = await readJsonBody(req);
        const query = String(body?.query ?? "").trim();
        if (!query) {
          sendEvent("error", { error: "query is required" });
          clearInterval(keepalive);
          return res.end();
        }

        const base = getEnv("DIFY_API_BASE", { required: true }).replace(/\/$/, "");
        const apiKey = getEnv("DIFY_API_KEY", { required: true });
        const user = body?.user
          ? String(body.user)
          : getEnv("DIFY_DEFAULT_USER", { fallback: "demo-user" });
        const conversation_id = body?.conversation_id ? String(body.conversation_id) : undefined;

        const payload = {
          inputs: {},
          query,
          response_mode: "streaming",
          user,
        };
        if (conversation_id) payload.conversation_id = conversation_id;

        const upstreamStart = nowMs();
        const upstream = await fetch(`${base}/v1/chat-messages`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify(payload),
        });

        if (!upstream.ok) {
          const errBody = await upstream.text().catch(() => "");
          sendEvent("error", {
            error: `Dify error: HTTP ${upstream.status} ${upstream.statusText} - ${errBody}`,
            upstream_ms: nowMs() - upstreamStart,
          });
          clearInterval(keepalive);
          return res.end();
        }
        sendEvent("upstream_ok", { upstream_ms: nowMs() - upstreamStart });

        const reader = upstream.body?.getReader?.();
        if (!reader) {
          sendEvent("error", { error: "Dify upstream has no body" });
          clearInterval(keepalive);
          return res.end();
        }

        // Normalize upstream SSE into our own stable events:
        // - event: answer  data: {answer, conversation_id, raw_event}
        // - event: done    data: {t_ms}
        // - event: debug_raw (first 2 upstream data payloads, truncated)
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let debugCount = 0;

        const nextBoundary = (s) => {
          const n1 = s.indexOf("\n\n");
          const n2 = s.indexOf("\r\n\r\n");
          if (n1 === -1) return n2 === -1 ? null : { idx: n2, sepLen: 4 };
          if (n2 === -1) return { idx: n1, sepLen: 2 };
          return n1 < n2 ? { idx: n1, sepLen: 2 } : { idx: n2, sepLen: 4 };
        };

        const pickTextChunk = (obj) => {
          const candidates = [
            obj?.answer,
            obj?.data?.answer,
            obj?.delta,
            obj?.data?.delta,
            obj?.text,
            obj?.data?.text,
            obj?.content,
            obj?.data?.content,
            obj?.message,
            obj?.data?.message,
          ];
          for (const c of candidates) {
            if (typeof c === "string" && c.length > 0) return c;
          }
          return null;
        };

        const pickConversationId = (obj) => {
          return (
            (typeof obj?.conversation_id === "string" && obj.conversation_id) ||
            (typeof obj?.data?.conversation_id === "string" && obj.data.conversation_id) ||
            null
          );
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          buf += decoder.decode(value, { stream: true });

          while (true) {
            const b = nextBoundary(buf);
            if (!b) break;
            const rawEvent = buf.slice(0, b.idx);
            buf = buf.slice(b.idx + b.sepLen);

            const lines = rawEvent
              .split(/\r?\n/)
              .map((l) => l.replace(/\r$/, "").trimEnd())
              .filter(Boolean);

            let rawEventName = null;
            const dataLines = [];
            for (const line of lines) {
              if (line.startsWith(":")) continue;
              if (line.startsWith("event:")) rawEventName = line.slice(6).trim();
              if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            }
            if (!dataLines.length) continue;
            const dataStr = dataLines.join("\n");

            if (dataStr === "[DONE]") {
              sendEvent("done", { t_ms: nowMs() - streamStart });
              clearInterval(keepalive);
              return res.end();
            }

            if (debugCount < 2) {
              debugCount += 1;
              sendEvent("debug_raw", {
                raw_event: rawEventName,
                data: dataStr.slice(0, 400),
                t_ms: nowMs() - streamStart,
              });
            }

            let obj;
            try {
              obj = JSON.parse(dataStr);
            } catch {
              continue;
            }

            const conversation_id2 = pickConversationId(obj);
            const textChunk = pickTextChunk(obj);

            if (textChunk) {
              sendEvent("answer", {
                answer: textChunk,
                conversation_id: conversation_id2,
                raw_event: obj?.event || rawEventName || null,
              });
            }

            if (obj?.event === "message_end") {
              sendEvent("done", { t_ms: nowMs() - streamStart, conversation_id: conversation_id2 });
              clearInterval(keepalive);
              return res.end();
            }
          }
        }

        sendEvent("done", { t_ms: nowMs() - streamStart });
        clearInterval(keepalive);
        return res.end();
      } catch (e) {
        sendEvent("error", { error: String(e?.message || e), t_ms: nowMs() - streamStart });
        clearInterval(keepalive);
        return res.end();
      }
    }

    // LiveTalking proxy
    if (u.pathname === "/api/livetalking/offer" && req.method === "POST") {
      const body = await readJsonBody(req);
      const upstream = await fetch(`${LIVETALKING_BASE}/offer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return json(res, 502, { ok: false, error: JSON.stringify(data) });
      }
      return json(res, 200, { ok: true, ...data });
    }

    if (u.pathname === "/api/livetalking/human" && req.method === "POST") {
      const body = await readJsonBody(req);
      const upstream = await fetch(`${LIVETALKING_BASE}/human`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return json(res, 502, { ok: false, error: JSON.stringify(data) });
      }
      return json(res, 200, { ok: true, ...data });
    }

    // Static
    let filePath = u.pathname === "/" ? "/index.html" : u.pathname;

    // Serve /ordertest/* as static data files (menu/price lookup)
    const baseDir = filePath.startsWith("/ordertest/") ? ordertestDir : getUiDir();
    if (baseDir === ordertestDir) filePath = filePath.replace(/^\/ordertest/, "/");

    const resolved = safeJoin(baseDir, filePath);
    if (!resolved) return json(res, 400, { ok: false, error: "bad path" });
    const s = await stat(resolved).catch(() => null);
    if (!s || !s.isFile()) return text(res, 404, "Not Found");

    const content = await readFile(resolved);
    res.writeHead(200, {
      "Content-Type": guessContentType(resolved),
      "Content-Length": content.length,
      "Cache-Control": "no-store",
    });
    res.end(content);
  } catch (e) {
    return json(res, 500, { ok: false, error: String(e?.message || e) });
  }
});

server.on("error", (err) => {
  // eslint-disable-next-line no-console
  console.error("Server listen error:", err?.message || err);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`Demo server running: http://${HOST}:${PORT}`);
});


