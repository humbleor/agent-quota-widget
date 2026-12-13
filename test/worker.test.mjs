import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { sanitizeSnapshot } from "../worker/src/index.mjs";

function makeKvEnv(overrides = {}) {
  const store = new Map();
  return {
    READ_TOKEN: "read-secret-token-1234567890",
    WRITE_TOKEN: "write-secret-token-0987654321",
    QUOTA_KV: {
      async get(key) { return store.get(key) ?? null; },
      async put(key, value) { store.set(key, value); },
    },
    ...overrides,
  };
}

function makeD1Env(overrides = {}) {
  const users = new Map(); // user_id -> { user_id, write_token_hash, read_token_hash, snapshot_json, updated_at, created_at }
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes("SELECT COUNT(*)")) {
                const excluded = params[0];
                let count = 0;
                for (const row of users.values()) if (row.user_id !== excluded) count++;
                return { count };
              }
              if (sql.includes("WHERE user_id = ?")) {
                return users.get(params[0]) ?? null;
              }
              if (sql.includes("WHERE read_token_hash = ?")) {
                return [...users.values()].find(r => r.read_token_hash === params[0]) ?? null;
              }
              if (sql.includes("WHERE write_token_hash = ?")) {
                return [...users.values()].find(r => r.write_token_hash === params[0]) ?? null;
              }
              throw new Error("Unsupported mock SQL first(): " + sql);
            },
            async run() {
              if (sql.startsWith("INSERT OR IGNORE INTO users")) {
                const [user_id, write_token_hash, read_token_hash, created_at] = params;
                if (!users.has(user_id)) {
                  users.set(user_id, { user_id, write_token_hash, read_token_hash, snapshot_json: null, updated_at: null, created_at });
                }
                return { success: true };
              }
              if (sql.startsWith("INSERT INTO users")) {
                const [user_id, write_token_hash, read_token_hash, created_at] = params;
                users.set(user_id, { user_id, write_token_hash, read_token_hash, snapshot_json: null, updated_at: null, created_at });
                return { success: true };
              }
              if (sql.startsWith("UPDATE users SET snapshot_json = ?")) {
                const [snapshot_json, updated_at, user_id] = params;
                const existing = users.get(user_id);
                if (existing) {
                  existing.snapshot_json = snapshot_json;
                  existing.updated_at = updated_at;
                }
                return { success: true };
              }
              throw new Error("Unsupported mock SQL run(): " + sql);
            },
          };
        },
      };
    },
  };
  return {
    QUOTA_DB: db,
    INVITE_CODE: "friends-2026-secret",
    READ_TOKEN: "owner-read-token-12345",
    WRITE_TOKEN: "owner-write-token-67890",
    ...overrides,
  };
}

const sampleSnapshot = {
  version: 1,
  generatedAt: "2026-12-13T09:20:00.000Z",
  providers: {
    codex: {
      status: "ok",
      readAt: "2026-12-13T09:18:00.000Z",
      user: "private@example.test",
      windows: [
        { period: "weekly", remaining: 77 },
        { period: "five_hour", remaining: 52.345, resetsAt: "2026-12-13T10:00:00.000Z" },
      ],
    },
    gemini: {
      status: "ok",
      readAt: "2026-12-13T09:19:00.000Z",
      windows: [{ period: "five_hour", remaining: 98 }],
    },
    deepseek: {
      status: "ok",
      readAt: "2026-12-13T09:00:00.000Z",
      balance: "¥12.15",
      apiKey: "sk-should-be-stripped",
    },
    grok: {
      status: "ok",
      readAt: "2026-12-13T09:18:00.000Z",
      windows: [{ period: "weekly", remaining: 100 }],
    },
    extraProvider: { secret: "must-be-dropped" },
  },
};

test("legacy KV mode enforces separate write/read tokens and strips private fields", async () => {
  const env = makeKvEnv();

  const unauthRead = await worker.fetch(new Request("https://quota.example/quota"), env);
  assert.equal(unauthRead.status, 401);

  const wrongWrite = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.READ_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(sampleSnapshot),
  }), env);
  assert.equal(wrongWrite.status, 401);

  const wrongRead = await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN },
  }), env);
  assert.equal(wrongRead.status, 401);

  const writeResp = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(sampleSnapshot),
  }), env);
  assert.equal(writeResp.status, 200);
  assert.equal(writeResp.headers.get("Cache-Control"), "no-store");

  const readResp = await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + env.READ_TOKEN },
  }), env);
  assert.equal(readResp.status, 200);
  const text = await readResp.text();
  assert.doesNotMatch(text, /private@example|sk-should-be-stripped|extraProvider/u);
  const body = JSON.parse(text);
  assert.deepEqual(body.providers.codex.windows.map(w => w.period), ["five_hour", "weekly"]);
  assert.equal(body.providers.codex.windows[0].remaining, 52.35);
  assert.equal(body.providers.deepseek.balance, "¥12.15");
});

test("D1 multi-user mode isolates friends via invite-code registration and preserves owner tokens", async () => {
  const env = makeD1Env();

  // Health reports d1 mode
  const health = await worker.fetch(new Request("https://quota.example/health"), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).mode, "d1");

  // Wrong invite code rejected
  const badReg = await worker.fetch(new Request("https://quota.example/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inviteCode: "wrong-code" }),
  }), env);
  assert.equal(badReg.status, 403);

  // Register Alice & Bob
  const aliceResp = await worker.fetch(new Request("https://quota.example/register", {
    method: "POST",
    headers: { "X-Invite-Code": env.INVITE_CODE },
  }), env);
  assert.equal(aliceResp.status, 201);
  const alice = await aliceResp.json();
  assert.ok(alice.writeToken.startsWith("aqw_"));
  assert.ok(alice.readToken.startsWith("aqr_"));

  const bobResp = await worker.fetch(new Request("https://quota.example/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inviteCode: env.INVITE_CODE }),
  }), env);
  assert.equal(bobResp.status, 201);
  const bob = await bobResp.json();

  // Before upload, Alice gets 404 no_snapshot
  const emptyRead = await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + alice.readToken },
  }), env);
  assert.equal(emptyRead.status, 404);

  // Alice cannot write with readToken
  const aliceWrongWrite = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + alice.readToken },
    body: JSON.stringify(sampleSnapshot),
  }), env);
  assert.equal(aliceWrongWrite.status, 401);

  // Alice uploads ¥12.15, Bob uploads ¥99.00, Owner uploads ¥5.00
  const bobSnap = {
    version: 1,
    generatedAt: "2026-12-13T09:21:00.000Z",
    providers: { deepseek: { status: "ok", readAt: "2026-12-13T09:21:00.000Z", balance: "¥99.00" } },
  };
  const ownerSnap = {
    version: 1,
    generatedAt: "2026-12-13T09:22:00.000Z",
    providers: { deepseek: { status: "ok", readAt: "2026-12-13T09:22:00.000Z", balance: "¥5.00" } },
  };

  assert.equal((await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT", headers: { Authorization: "Bearer " + alice.writeToken }, body: JSON.stringify(sampleSnapshot),
  }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT", headers: { Authorization: "Bearer " + bob.writeToken }, body: JSON.stringify(bobSnap),
  }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT", headers: { Authorization: "Bearer " + env.WRITE_TOKEN }, body: JSON.stringify(ownerSnap),
  }), env)).status, 200);

  // Each token reads ONLY its own isolated data
  const aliceData = await (await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + alice.readToken },
  }), env)).json();
  const bobData = await (await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + bob.readToken },
  }), env)).json();
  const ownerData = await (await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + env.READ_TOKEN },
  }), env)).json();

  assert.equal(aliceData.providers.deepseek.balance, "¥12.15");
  assert.equal(bobData.providers.deepseek.balance, "¥99.00");
  assert.equal(ownerData.providers.deepseek.balance, "¥5.00");
});

test("D1 enforces MAX_USERS cap", async () => {
  const env = makeD1Env({ MAX_USERS: "1" });
  const first = await worker.fetch(new Request("https://quota.example/register", {
    method: "POST", headers: { "X-Invite-Code": env.INVITE_CODE },
  }), env);
  assert.equal(first.status, 201);
  const second = await worker.fetch(new Request("https://quota.example/register", {
    method: "POST", headers: { "X-Invite-Code": env.INVITE_CODE },
  }), env);
  assert.equal(second.status, 429);
});

test("worker rejects oversized payloads and malformed snapshots", async () => {
  const env = makeD1Env();
  const huge = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN },
    body: "x".repeat(20 * 1024),
  }), env);
  assert.equal(huge.status, 413);

  const bad = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN },
    body: JSON.stringify({ version: 2, generatedAt: "invalid" }),
  }), env);
  assert.equal(bad.status, 400);
});

test("sanitizeSnapshot rejects malformed balance and out-of-range remaining", () => {
  const clean = sanitizeSnapshot({
    version: 1,
    generatedAt: "2026-12-13T09:20:00.000Z",
    providers: {
      codex: { status: "ok", readAt: "2026-12-13T09:20:00.000Z", windows: [{ period: "five_hour", remaining: 150 }] },
      deepseek: { status: "ok", readAt: "2026-12-13T09:20:00.000Z", balance: "Bearer secret" },
    },
  });
  assert.equal(clean.providers.codex.status, "unavailable");
  assert.equal(clean.providers.deepseek.status, "unavailable");
  assert.equal(clean.providers.gemini.status, "unavailable");
  assert.equal(clean.providers.grok.status, "unavailable");
});
