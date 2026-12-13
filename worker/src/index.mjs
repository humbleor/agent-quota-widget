const PROVIDERS = ["codex", "gemini", "deepseek", "grok"];
const PERIOD_RANK = ["five_hour", "daily", "weekly", "monthly"];
const VALID_STATUSES = new Set(["ok", "stale", "unavailable"]);
const BALANCE_RE = /^(?:[¥￥$]\s*-?\d+(?:,\d{3})*(?:\.\d{1,8})?|-?\d+(?:,\d{3})*(?:\.\d{1,8})?\s*(?:CNY|USD))$/u;
const MAX_BODY_BYTES = 16 * 1024;
const KV_KEY = "latest";

const SECURITY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, ...extraHeaders },
  });
}

function isoDate(value) {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

export function sanitizeSnapshot(raw) {
  if (!raw || typeof raw !== "object" || raw.version !== 1) return null;
  const generatedAt = isoDate(raw.generatedAt);
  if (!generatedAt || !raw.providers || typeof raw.providers !== "object") return null;

  const providers = {};
  for (const id of PROVIDERS) {
    const entry = raw.providers[id];
    if (!entry || typeof entry !== "object") {
      providers[id] = { status: "unavailable" };
      continue;
    }
    const status = VALID_STATUSES.has(entry.status) ? entry.status : "unavailable";
    const readAt = isoDate(entry.readAt);
    if (status === "unavailable" || !readAt) {
      providers[id] = { status: "unavailable" };
      continue;
    }

    if (id === "deepseek") {
      const balance = typeof entry.balance === "string" ? entry.balance.trim() : "";
      if (!BALANCE_RE.test(balance)) {
        providers[id] = { status: "unavailable" };
        continue;
      }
      providers[id] = { status, readAt, balance };
      continue;
    }

    if (!Array.isArray(entry.windows)) {
      providers[id] = { status: "unavailable" };
      continue;
    }

    const byPeriod = new Map();
    for (const w of entry.windows) {
      if (!w || typeof w !== "object") continue;
      if (!PERIOD_RANK.includes(w.period)) continue;
      if (typeof w.remaining !== "number" || !Number.isFinite(w.remaining) || w.remaining < 0 || w.remaining > 100) {
        continue;
      }
      const resetsAt = isoDate(w.resetsAt);
      byPeriod.set(w.period, {
        period: w.period,
        remaining: Math.round(w.remaining * 100) / 100,
        ...(resetsAt && { resetsAt }),
      });
    }

    const windows = [...byPeriod.values()].sort(
      (a, b) => PERIOD_RANK.indexOf(a.period) - PERIOD_RANK.indexOf(b.period),
    );
    providers[id] = windows.length ? { status, readAt, windows } : { status: "unavailable" };
  }

  return { version: 1, generatedAt, providers };
}

async function sha256Bytes(text) {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

export async function verifyBearer(request, expectedToken) {
  if (typeof expectedToken !== "string" || expectedToken.length === 0) return false;
  const header = request.headers.get("Authorization");
  if (!header) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return false;
  const [a, b] = await Promise.all([sha256Bytes(match[1]), sha256Bytes(expectedToken)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function readBodyLimited(request, limit) {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/u, "") || "/";

  if (path === "/health" && request.method === "GET") {
    return jsonResponse({ ok: true }, 200);
  }

  const isQuotaRoute = path === "/quota" || path === "/agent-quota.json";
  if (!isQuotaRoute) {
    return jsonResponse({ error: "not_found" }, 404);
  }

  if (!env?.QUOTA_KV) {
    return jsonResponse({ error: "kv_not_configured" }, 503);
  }

  if (request.method === "GET") {
    if (!env.READ_TOKEN) {
      return jsonResponse({ error: "read_token_not_configured" }, 503);
    }
    if (!(await verifyBearer(request, env.READ_TOKEN))) {
      return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    const stored = await env.QUOTA_KV.get(KV_KEY);
    if (!stored) {
      return jsonResponse({ error: "no_snapshot" }, 404);
    }
    return jsonResponse(stored, 200);
  }

  if (request.method === "PUT" || request.method === "POST") {
    if (!env.WRITE_TOKEN) {
      return jsonResponse({ error: "write_token_not_configured" }, 503);
    }
    if (!(await verifyBearer(request, env.WRITE_TOKEN))) {
      return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    const text = await readBodyLimited(request, MAX_BODY_BYTES);
    if (text === null) {
      return jsonResponse({ error: "payload_too_large" }, 413);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }
    const sanitized = sanitizeSnapshot(parsed);
    if (!sanitized) {
      return jsonResponse({ error: "invalid_snapshot" }, 400);
    }
    await env.QUOTA_KV.put(KV_KEY, JSON.stringify(sanitized));
    return jsonResponse({ ok: true, generatedAt: sanitized.generatedAt }, 200);
  }

  return jsonResponse({ error: "method_not_allowed" }, 405, { Allow: "GET, PUT, POST" });
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
