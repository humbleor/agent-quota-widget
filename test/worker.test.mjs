import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { sanitizeSnapshot } from "../worker/src/index.mjs";

function makeEnv(overrides = {}) {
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

test("worker enforces separate write/read tokens and strips private fields", async () => {
  const env = makeEnv();

  // Unauthenticated read fails
  const unauthRead = await worker.fetch(new Request("https://quota.example/quota"), env);
  assert.equal(unauthRead.status, 401);

  // Read token cannot write
  const wrongWrite = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.READ_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(sampleSnapshot),
  }), env);
  assert.equal(wrongWrite.status, 401);

  // Write token cannot read
  const wrongRead = await worker.fetch(new Request("https://quota.example/quota", {
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN },
  }), env);
  assert.equal(wrongRead.status, 401);

  // Write succeeds with WRITE_TOKEN
  const writeResp = await worker.fetch(new Request("https://quota.example/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + env.WRITE_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(sampleSnapshot),
  }), env);
  assert.equal(writeResp.status, 200);
  assert.equal(writeResp.headers.get("Cache-Control"), "no-store");

  // Read succeeds with READ_TOKEN and contains no stripped private fields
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

test("worker rejects oversized payloads and malformed snapshots", async () => {
  const env = makeEnv();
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

  const health = await worker.fetch(new Request("https://quota.example/health"), env);
  assert.equal(health.status, 200);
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
