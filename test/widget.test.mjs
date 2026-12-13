import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const script = await readFile(new URL("../iphone/AgentQuota.js", import.meta.url), "utf8");

function render({
  fresh,
  cached,
  widgetParameter,
  widgetAction,
  queryParameters,
  keychain = {},
  localFiles = new Map(),
  cloudResponse,
  supportsSetAction = true,
} = {}) {
  const lines = [];
  const actions = [];
  const urls = [];
  if (cached && !localFiles.has("local/agent-quota-last.json")) {
    localFiles.set("local/agent-quota-last.json", JSON.stringify(cached));
  }

  class Stack {
    addStack() { return new Stack(); }
    addSpacer() {}
    centerAlignContent() {}
    layoutVertically() {}
    addImage() { return { centerAlignImage() {} }; }
    addText(text) { lines.push(text); return { centerAlignText() {} }; }
    set url(value) { urls.push(value); }
  }
  if (supportsSetAction) {
    Stack.prototype.setAction = function setAction(title, options) {
      actions.push({ title, id: options?.id });
    };
  }
  class Widget extends Stack { setPadding() {} }
  class Draw {
    setStrokeColor() {}
    setLineWidth() {}
    strokeEllipse() {}
    addPath() {}
    strokePath() {}
    setFillColor() {}
    fillEllipse() {}
    drawImageInRect() {}
    getImage() { return {}; }
  }

  const requests = [];
  class MockRequest {
    constructor(url) { this.url = url; this.headers = {}; }
    async loadString() {
      requests.push({ url: this.url, method: this.method, headers: this.headers });
      if (cloudResponse instanceof Error) throw cloudResponse;
      this.response = { statusCode: cloudResponse?.status ?? 200 };
      return typeof cloudResponse?.body === "string"
        ? cloudResponse.body
        : JSON.stringify(cloudResponse?.body ?? fresh);
    }
  }

  const joinPath = (a, b) => a + "/" + b;
  const environment = {
    args: { widgetParameter, widgetAction, queryParameters },
    config: { runsInWidget: true },
    ListWidget: Widget,
    DrawContext: Draw,
    Path: class { addLines() {} },
    Rect: class {},
    Size: class {},
    Color: class {},
    Point: class { constructor(x, y) { this.x = x; this.y = y; } },
    Font: { systemFont() {}, semiboldSystemFont() {} },
    Data: { fromBase64String: value => Buffer.from(value, "base64") },
    Image: { fromData(data) {
      assert.equal(data.toString("hex", 0, 8), "89504e470d0a1a0a");
      return {};
    } },
    Keychain: {
      contains: key => Object.hasOwn(keychain, key),
      get: key => keychain[key],
      set: (key, value) => { keychain[key] = value; },
      remove: key => { delete keychain[key]; },
    },
    Request: MockRequest,
    FileManager: {
      local: () => ({
        joinPath,
        documentsDirectory: () => "local",
        readString: path => {
          if (!localFiles.has(path)) throw new Error("ENOENT");
          return localFiles.get(path);
        },
        writeString: (path, value) => { localFiles.set(path, value); },
      }),
      iCloud: () => ({
        joinPath,
        bookmarkedPath: () => "cloud",
        fileExists: () => Boolean(fresh),
        isFileDownloaded: () => true,
        readString: () => JSON.stringify(fresh),
      }),
    },
    Script: {
      name: () => "AgentQuota",
      setWidget() {},
      complete() {},
    },
  };

  return runInNewContext("(async () => {\n" + script + "\n})()", environment)
    .then(() => ({ lines, actions, urls, requests, localFiles }));
}

test("labels each provider with its displayed window and preserves zero balance", async () => {
  const stamp = new Date().toISOString();
  const fresh = { version: 1, generatedAt: stamp, providers: {
    codex: { status: "ok", readAt: stamp, windows: [{ period: "five_hour", remaining: 100 }, { period: "weekly", remaining: 77 }] },
    gemini: { status: "ok", readAt: stamp, windows: [{ period: "weekly", remaining: 50 }] },
    deepseek: { status: "ok", readAt: stamp, balance: "¥0.00" },
    grok: { status: "ok", readAt: stamp, windows: [{ period: "five_hour", remaining: 82 }] },
  } };
  const { lines } = await render({ fresh, widgetParameter: "codex=weekly gemini=five_hour" });
  assert.deepEqual(lines.filter(text => /^(Codex|Gemini|DeepSeek|Grok)\b/u.test(text)),
    ["Codex 7天", "Gemini 7天", "DeepSeek", "Grok 5h"]);
  assert.ok(lines.includes("77%"));
  assert.ok(lines.includes("¥0.00"));
  assert.ok(!lines.includes("100%"));
  assert.ok(!lines.includes("iPhone"));
});

test("uses the most recent cached snapshot when iCloud is missing or behind", async () => {
  const generatedAt = new Date().toISOString();
  const cached = { version: 1, generatedAt, providers: { deepseek: { status: "ok", readAt: generatedAt, balance: "¥12.15" } } };
  const fresh = { version: 1, generatedAt: "2000-01-01T00:00:00.000Z", providers: {} };
  const { lines } = await render({ fresh, cached });
  assert.ok(lines.includes("¥12.15"));
  assert.ok(lines.some(text => text.startsWith("缓存快照")));
});

test("fetches from Cloudflare Worker when Keychain is configured and supports Plan A taps", async () => {
  const stamp = new Date().toISOString();
  const snapshot = { version: 1, generatedAt: stamp, providers: {
    codex: { status: "ok", readAt: stamp, windows: [{ period: "five_hour", remaining: 52 }, { period: "weekly", remaining: 88 }] },
    gemini: { status: "ok", readAt: stamp, windows: [{ period: "five_hour", remaining: 98 }, { period: "weekly", remaining: 60 }] },
    deepseek: { status: "ok", readAt: stamp, balance: "¥12.15" },
    grok: { status: "ok", readAt: stamp, windows: [{ period: "weekly", remaining: 100 }] },
  } };
  const keychain = {
    "AgentQuota.cloudUrl": "https://quota.example.workers.dev",
    "AgentQuota.readToken": "read-token-xyz",
  };
  const localFiles = new Map();

  // Initial load from cloud
  const first = await render({ keychain, localFiles, cloudResponse: { status: 200, body: snapshot } });
  assert.equal(first.requests.length, 1);
  assert.equal(first.requests[0].url, "https://quota.example.workers.dev/quota");
  assert.equal(first.requests[0].headers.Authorization, "Bearer read-token-xyz");
  assert.ok(first.lines.includes("Codex 5h"));
  assert.ok(first.lines.includes("52%"));
  assert.ok(first.lines.includes("¥12.15"));
  assert.ok(first.lines.some(text => text.startsWith("云端同步")));
  assert.deepEqual(first.actions.map(a => a.id), ["cycle:codex", "cycle:gemini", "toggle:deepseek", "cycle:grok", "refresh"]);

  // Tap Codex -> switches 5h to 7天 immediately using fresh cache
  const cycled = await render({
    keychain,
    localFiles,
    widgetAction: { id: "cycle:codex" },
    cloudResponse: { status: 200, body: snapshot },
  });
  assert.equal(cycled.requests.length, 0);
  assert.ok(cycled.lines.includes("Codex 7天"));
  assert.ok(cycled.lines.includes("88%"));

  // Tap Codex again -> switches back 7天 to 5h
  const cycledBack = await render({
    keychain,
    localFiles,
    widgetAction: { id: "cycle:codex" },
    cloudResponse: { status: 200, body: snapshot },
  });
  assert.ok(cycledBack.lines.includes("Codex 5h"));
  assert.ok(cycledBack.lines.includes("52%"));

  // Tap DeepSeek -> masks balance
  const masked = await render({
    keychain,
    localFiles,
    widgetAction: { id: "toggle:deepseek" },
    cloudResponse: { status: 200, body: snapshot },
  });
  assert.ok(masked.lines.includes("¥••••"));
  assert.ok(masked.lines.includes("已隐藏"));
  assert.ok(!masked.lines.includes("¥12.15"));

  // Tap DeepSeek again -> reveals balance
  const unmasked = await render({
    keychain,
    localFiles,
    widgetAction: { id: "toggle:deepseek" },
    cloudResponse: { status: 200, body: snapshot },
  });
  assert.ok(unmasked.lines.includes("¥12.15"));
  assert.ok(unmasked.lines.includes("API 余额"));

  // Tap footer -> forces a fresh cloud request even with warm cache
  const refreshed = await render({
    keychain,
    localFiles,
    widgetAction: { id: "refresh" },
    cloudResponse: { status: 200, body: snapshot },
  });
  assert.equal(refreshed.requests.length, 1);
});

test("falls back to scriptable:// URL actions when setAction is unavailable", async () => {
  const stamp = new Date().toISOString();
  const fresh = { version: 1, generatedAt: stamp, providers: {
    codex: { status: "ok", readAt: stamp, windows: [{ period: "five_hour", remaining: 52 }] },
    deepseek: { status: "ok", readAt: stamp, balance: "¥12.15" },
  } };
  const result = await render({ fresh, supportsSetAction: false });
  assert.ok(result.urls.includes("scriptable:///run/AgentQuota?action=cycle%3Acodex"));
  assert.ok(result.urls.includes("scriptable:///run/AgentQuota?action=toggle%3Adeepseek"));
  assert.ok(result.urls.includes("scriptable:///run/AgentQuota?action=refresh"));
});
