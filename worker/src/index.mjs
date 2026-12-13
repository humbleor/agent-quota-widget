const PROVIDERS = ["codex", "gemini", "deepseek", "grok"];
const PERIOD_RANK = ["five_hour", "daily", "weekly", "monthly"];
const VALID_STATUSES = new Set(["ok", "stale", "unavailable"]);
const BALANCE_RE = /^(?:[¥￥$]\s*-?\d+(?:,\d{3})*(?:\.\d{1,8})?|-?\d+(?:,\d{3})*(?:\.\d{1,8})?\s*(?:CNY|USD))$/u;
const MAX_BODY_BYTES = 16 * 1024;
const KV_KEY = "latest";
const OWNER_USER_ID = "owner";
const DEFAULT_MAX_USERS = 500;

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

export async function sha256Hex(text) {
  const bytes = await sha256Bytes(text);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export async function constantTimeEqual(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string") return false;
  if (candidate.length === 0 || expected.length === 0) return false;
  const [a, b] = await Promise.all([sha256Bytes(candidate), sha256Bytes(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function extractBearer(request) {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

export async function verifyBearer(request, expectedToken) {
  const token = extractBearer(request);
  if (!token) return false;
  return constantTimeEqual(token, expectedToken);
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

async function ensureOwnerRow(db, writeToken, readToken, nowIso) {
  const [writeHash, readHash] = await Promise.all([
    sha256Hex(writeToken || "owner-write-placeholder"),
    sha256Hex(readToken || "owner-read-placeholder"),
  ]);
  await db.prepare(
    "INSERT OR IGNORE INTO users (user_id, write_token_hash, read_token_hash, created_at) VALUES (?, ?, ?, ?)"
  ).bind(OWNER_USER_ID, writeHash, readHash, nowIso).run();
}

async function handleRegister(request, env) {
  if (!env?.QUOTA_DB) {
    return jsonResponse({ error: "d1_not_configured" }, 503);
  }
  if (!env.INVITE_CODE) {
    return jsonResponse({ error: "registration_disabled" }, 503);
  }

  let candidate = request.headers.get("X-Invite-Code")?.trim() ?? "";
  if (!candidate) {
    const text = await readBodyLimited(request, 2048);
    if (text === null) return jsonResponse({ error: "payload_too_large" }, 413);
    if (text.trim()) {
      try {
        const body = JSON.parse(text);
        if (typeof body?.inviteCode === "string") candidate = body.inviteCode.trim();
      } catch {
        return jsonResponse({ error: "invalid_json" }, 400);
      }
    }
  }

  if (!(await constantTimeEqual(candidate, env.INVITE_CODE))) {
    return jsonResponse({ error: "invalid_invite_code" }, 403);
  }

  const maxUsers = Number(env.MAX_USERS ?? DEFAULT_MAX_USERS);
  const limit = Number.isInteger(maxUsers) && maxUsers > 0 ? maxUsers : DEFAULT_MAX_USERS;
  const countRow = await env.QUOTA_DB.prepare(
    "SELECT COUNT(*) AS count FROM users WHERE user_id != ?"
  ).bind(OWNER_USER_ID).first();
  if (Number(countRow?.count ?? 0) >= limit) {
    return jsonResponse({ error: "user_limit_reached" }, 429);
  }

  const userId = crypto.randomUUID();
  const writeToken = "aqw_" + randomHex(24);
  const readToken = "aqr_" + randomHex(24);
  const [writeHash, readHash] = await Promise.all([sha256Hex(writeToken), sha256Hex(readToken)]);
  const nowIso = new Date().toISOString();

  await env.QUOTA_DB.prepare(
    "INSERT INTO users (user_id, write_token_hash, read_token_hash, created_at) VALUES (?, ?, ?, ?)"
  ).bind(userId, writeHash, readHash, nowIso).run();

  return jsonResponse({ ok: true, writeToken, readToken }, 201);
}

async function handleGetQuota(request, env) {
  const token = extractBearer(request);
  if (!token) {
    return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  }

  const isOwner = env.READ_TOKEN ? await constantTimeEqual(token, env.READ_TOKEN) : false;

  if (env.QUOTA_DB) {
    let row = null;
    if (isOwner) {
      row = await env.QUOTA_DB.prepare(
        "SELECT snapshot_json FROM users WHERE user_id = ?"
      ).bind(OWNER_USER_ID).first();
      if (!row?.snapshot_json && env.QUOTA_KV) {
        const legacy = await env.QUOTA_KV.get(KV_KEY);
        if (legacy) return jsonResponse(legacy, 200);
      }
      if (!row?.snapshot_json) return jsonResponse({ error: "no_snapshot" }, 404);
      return jsonResponse(row.snapshot_json, 200);
    }

    const tokenHash = await sha256Hex(token);
    row = await env.QUOTA_DB.prepare(
      "SELECT user_id, snapshot_json FROM users WHERE read_token_hash = ?"
    ).bind(tokenHash).first();
    if (!row) {
      return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    if (!row.snapshot_json) {
      return jsonResponse({ error: "no_snapshot" }, 404);
    }
    return jsonResponse(row.snapshot_json, 200);
  }

  // Legacy single-user KV fallback
  if (!env.QUOTA_KV) {
    return jsonResponse({ error: "storage_not_configured" }, 503);
  }
  if (!env.READ_TOKEN) {
    return jsonResponse({ error: "read_token_not_configured" }, 503);
  }
  if (!isOwner) {
    return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  }
  const stored = await env.QUOTA_KV.get(KV_KEY);
  if (!stored) {
    return jsonResponse({ error: "no_snapshot" }, 404);
  }
  return jsonResponse(stored, 200);
}

async function handlePutQuota(request, env) {
  const token = extractBearer(request);
  if (!token) {
    return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  }

  const isOwner = env.WRITE_TOKEN ? await constantTimeEqual(token, env.WRITE_TOKEN) : false;

  let targetUserId = null;
  if (env.QUOTA_DB) {
    if (isOwner) {
      targetUserId = OWNER_USER_ID;
    } else {
      const tokenHash = await sha256Hex(token);
      const row = await env.QUOTA_DB.prepare(
        "SELECT user_id FROM users WHERE write_token_hash = ?"
      ).bind(tokenHash).first();
      if (row?.user_id) targetUserId = row.user_id;
    }
    if (!targetUserId) {
      return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
  } else {
    if (!env.QUOTA_KV) return jsonResponse({ error: "storage_not_configured" }, 503);
    if (!env.WRITE_TOKEN) return jsonResponse({ error: "write_token_not_configured" }, 503);
    if (!isOwner) return jsonResponse({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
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
  const serialized = JSON.stringify(sanitized);

  if (env.QUOTA_DB) {
    if (targetUserId === OWNER_USER_ID) {
      await ensureOwnerRow(env.QUOTA_DB, env.WRITE_TOKEN, env.READ_TOKEN, sanitized.generatedAt);
    }
    await env.QUOTA_DB.prepare(
      "UPDATE users SET snapshot_json = ?, updated_at = ? WHERE user_id = ?"
    ).bind(serialized, sanitized.generatedAt, targetUserId).run();
    return jsonResponse({ ok: true, generatedAt: sanitized.generatedAt }, 200);
  }

  await env.QUOTA_KV.put(KV_KEY, serialized);
  return jsonResponse({ ok: true, generatedAt: sanitized.generatedAt }, 200);
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/u, "") || "/";

  if (path === "/health" && request.method === "GET") {
    const mode = env?.QUOTA_DB ? "d1" : (env?.QUOTA_KV ? "kv" : "unconfigured");
    return jsonResponse({ ok: true, mode }, 200);
  }

  if (path === "/register") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { Allow: "POST" });
    }
    return handleRegister(request, env);
  }

  const isQuotaRoute = path === "/quota" || path === "/agent-quota.json";
  if (!isQuotaRoute) {
    return jsonResponse({ error: "not_found" }, 404);
  }

  if (request.method === "GET") {
    return handleGetQuota(request, env);
  }

  if (request.method === "PUT" || request.method === "POST") {
    return handlePutQuota(request, env);
  }

  return jsonResponse({ error: "method_not_allowed" }, 405, { Allow: "GET, PUT, POST" });
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
