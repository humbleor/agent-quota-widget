import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collect, normalizeCloudUrl, normalizeRegisterUrl, pushCloud, registerAccount, sync, syncAll } from "../windows/sync.mjs";

const reading = "2026-12-11T12:00:00.000Z";
const reset = "2026-12-11T17:00:00.000Z";
const now = new Date("2026-12-11T12:03:00.000Z");
const cards = { data: [
  { provider: "codex", readAt: reading, user: "private@example.test", windows: [
    { name: "5 hours", used: 100, resetsAt: reset }, { name: "7 days", used: 23 },
  ] },
  { provider: "deepseek", readAt: reading, balance: "¥0.00" },
  { provider: "grok", readAt: reading, windows: [{ name: "7 days", used: 0 }] },
  { provider: "gemini", error: "ignored private data" },
] };
const gemini = "diagnostic\n" + JSON.stringify({ event: "command_result", command: {
  name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [{ id: "gw", window: "Weekly", remaining_fraction: 0.58 },
      { id: "g5", window: "5h", remaining_fraction: 0.641, reset_time: reset }] },
    { name: "Claude and GPT Models", buckets: [{ window: "5h", remaining_fraction: 0.1 }] },
  ] },
} });

test("publishes only requested data, preserving zero, timestamps and actual windows", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-quota-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const snapshot = await sync(dir, { readCards: async () => cards, readGemini: async () => gemini, now: () => now });
  const raw = await readFile(join(dir, "agent-quota.json"), "utf8");
  assert.deepEqual(JSON.parse(raw), snapshot);
  assert.doesNotMatch(raw, /private|Claude/i);
  assert.equal(snapshot.generatedAt, now.toISOString());
  assert.deepEqual(snapshot.providers.codex, { status: "ok", readAt: reading, windows: [
    { period: "five_hour", remaining: 0, resetsAt: reset }, { period: "weekly", remaining: 77 },
  ] });
  assert.deepEqual(snapshot.providers.gemini, { status: "ok", readAt: now.toISOString(), windows: [
    { period: "five_hour", remaining: 64.1, resetsAt: reset }, { period: "weekly", remaining: 58 },
  ] });
  assert.deepEqual(snapshot.providers.deepseek, { status: "ok", readAt: reading, balance: "¥0.00" });
  assert.equal(snapshot.providers.grok.windows[0].remaining, 100);
});

test("keeps last successful timestamp on failure and updates other sources", async () => {
  const previous = await collect({ readCards: async () => cards, readGemini: async () => gemini, now: () => now });
  const next = await collect({
    previous,
    readCards: async () => ({ data: [{ provider: "deepseek", readAt: now.toISOString(), balance: "¥12.15" }] }),
    readGemini: async () => { throw new Error("private process error"); },
    now: () => new Date("2026-12-11T12:08:00.000Z"),
  });
  assert.equal(next.providers.codex.status, "stale");
  assert.equal(next.providers.gemini.readAt, previous.providers.gemini.readAt);
  assert.equal(next.providers.gemini.status, "stale");
  assert.equal(next.providers.deepseek.balance, "¥12.15");
  assert.doesNotMatch(JSON.stringify(next), /private/);
});

test("a new snapshot doesn't turn malformed or missing readings into zero", async () => {
  const result = await collect({
    readCards: async () => ({ data: [
      { provider: "codex", readAt: reading, windows: [{ name: "5 hours", used: null }] },
      { provider: "deepseek", readAt: reading, balance: "token-secret" },
    ] }),
    readGemini: async () => "no usage response",
  });
  assert.ok(Object.values(result.providers).every(p => p.status === "unavailable" && p.readAt === undefined));
});

test("normalizeCloudUrl enforces https and appends /quota", () => {
  assert.equal(normalizeCloudUrl("https://quota.example.workers.dev"), "https://quota.example.workers.dev/quota");
  assert.equal(normalizeCloudUrl("https://quota.example.workers.dev/quota/"), "https://quota.example.workers.dev/quota");
  assert.equal(normalizeCloudUrl("http://127.0.0.1:8787"), "http://127.0.0.1:8787/quota");
  assert.throws(() => normalizeCloudUrl("http://quota.example.workers.dev"), /https/);
});

test("syncAll pushes to cloud, persists state locally, and never leaks token on error", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-quota-cloud-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateFile = join(dir, "last-snapshot.json");
  const requests = [];

  const { snapshot, cloudStatus } = await syncAll({
    cloudUrl: "https://quota.example.workers.dev",
    writeToken: "super-secret-write-token",
    stateFile,
    readCards: async () => cards,
    readGemini: async () => gemini,
    now: () => now,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  assert.equal(cloudStatus, "ok");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://quota.example.workers.dev/quota");
  assert.equal(requests[0].init.method, "PUT");
  assert.equal(requests[0].init.headers.Authorization, "Bearer super-secret-write-token");
  assert.deepEqual(JSON.parse(requests[0].init.body), snapshot);

  // Second run with failing gemini still keeps previous gemini reading from stateFile
  const second = await syncAll({
    cloudUrl: "https://quota.example.workers.dev",
    writeToken: "super-secret-write-token",
    stateFile,
    readCards: async () => ({ data: [{ provider: "deepseek", readAt: now.toISOString(), balance: "¥9.50" }] }),
    readGemini: async () => { throw new Error("agy failed"); },
    now: () => new Date("2026-12-11T12:10:00.000Z"),
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  assert.equal(second.snapshot.providers.gemini.status, "stale");
  assert.equal(second.snapshot.providers.deepseek.balance, "¥9.50");

  await assert.rejects(
    pushCloud(snapshot, {
      cloudUrl: "https://quota.example.workers.dev",
      writeToken: "super-secret-write-token",
      fetchImpl: async () => new Response("nope", { status: 401 }),
    }),
    err => err.code === "HTTP_401" && !err.message.includes("super-secret-write-token"),
  );
});

test("syncAll skips redundant cloud uploads when providers are unchanged within heartbeat", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-quota-dedup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateFile = join(dir, "last-snapshot.json");
  let pushes = 0;
  const fetchImpl = async () => { pushes++; return new Response(JSON.stringify({ ok: true }), { status: 200 }); };

  const first = await syncAll({
    cloudUrl: "https://quota.example.workers.dev",
    writeToken: "tok",
    stateFile,
    readCards: async () => cards,
    readGemini: async () => gemini,
    now: () => new Date("2026-12-11T12:00:00.000Z"),
    fetchImpl,
  });
  assert.equal(first.cloudStatus, "ok");
  assert.equal(pushes, 1);

  // 5 minutes later, identical readings -> skipped
  const skipped = await syncAll({
    cloudUrl: "https://quota.example.workers.dev",
    writeToken: "tok",
    stateFile,
    readCards: async () => cards,
    readGemini: async () => gemini,
    now: () => new Date("2026-12-11T12:05:00.000Z"),
    lastPushedFingerprint: first.fingerprint,
    lastPushedAtMs: first.pushedAtMs,
    fetchImpl,
  });
  assert.equal(skipped.cloudStatus, "unchanged");
  assert.equal(pushes, 1);

  // 35 minutes later (past 30-min heartbeat) -> pushes heartbeat refresh
  const heartbeat = await syncAll({
    cloudUrl: "https://quota.example.workers.dev",
    writeToken: "tok",
    stateFile,
    readCards: async () => cards,
    readGemini: async () => gemini,
    now: () => new Date("2026-12-11T12:35:00.000Z"),
    lastPushedFingerprint: first.fingerprint,
    lastPushedAtMs: first.pushedAtMs,
    fetchImpl,
  });
  assert.equal(heartbeat.cloudStatus, "ok");
  assert.equal(pushes, 2);
});

test("registerAccount normalizes /register and returns isolated write/read tokens", async () => {
  assert.equal(normalizeRegisterUrl("https://quota.example.workers.dev/quota"), "https://quota.example.workers.dev/register");
  let captured;
  const creds = await registerAccount({
    cloudUrl: "https://quota.example.workers.dev/",
    inviteCode: "invite-123",
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ ok: true, writeToken: "aqw_aaa", readToken: "aqr_bbb" }), { status: 201 });
    },
  });
  assert.equal(captured.url, "https://quota.example.workers.dev/register");
  assert.equal(captured.init.headers["X-Invite-Code"], "invite-123");
  assert.deepEqual(creds, { writeToken: "aqw_aaa", readToken: "aqr_bbb" });
});
