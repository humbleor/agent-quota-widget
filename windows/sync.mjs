import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const filename = "agent-quota.json";
const providers = ["codex", "gemini", "deepseek", "grok"];
const periods = {
  "5h": "five_hour", "5 hours": "five_hour", "5 hour": "five_hour",
  "7 days": "weekly", "7 day": "weekly", weekly: "weekly",
  "1 day": "daily", daily: "daily", monthly: "monthly", "30 days": "monthly",
};
const periodRank = ["five_hour", "daily", "weekly", "monthly"];
const DEFAULT_HEARTBEAT_MS = 30 * 60_000;

function date(value) {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function windowEntry(name, remaining, reset) {
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100) return undefined;
  const key = typeof name === "string" ? name.trim().toLowerCase() : "";
  const period = Object.hasOwn(periods, key) ? periods[key] : undefined;
  if (!period) return undefined;
  const resetsAt = date(reset);
  return { period, remaining: Math.round(remaining * 100) / 100, ...(resetsAt && { resetsAt }) };
}

function ordered(windows) {
  return [...new Map(windows.filter(Boolean).map(window => [window.period, window])).values()]
    .sort((a, b) => periodRank.indexOf(a.period) - periodRank.indexOf(b.period));
}

function magpieSource(body, provider) {
  if (!Array.isArray(body?.data)) return undefined;
  for (const card of body.data) {
    if (card?.provider !== provider) continue;
    const readAt = date(card.readAt);
    if (!readAt) continue;
    const status = card.error ? "stale" : "ok";
    if (provider === "deepseek") {
      const balance = typeof card.balance === "string" ? card.balance.trim() : "";
      if (/^(?:[¥￥$]\s*-?\d+(?:,\d{3})*(?:\.\d{1,8})?|-?\d+(?:,\d{3})*(?:\.\d{1,8})?\s*(?:CNY|USD))$/u.test(balance)) {
        return { status, readAt, balance };
      }
    } else if (Array.isArray(card.windows)) {
      const windows = ordered(card.windows.map(w => windowEntry(w?.name,
        typeof w?.used === "number" ? 100 - w.used : NaN, w?.resetsAt)));
      if (windows.length) return { status, readAt, windows };
    }
  }
}

function geminiSource(stdout, readAt) {
  for (const line of stdout.split(/\r?\n/u)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const groups = event?.command?.data?.groups;
    if (event?.event !== "command_result" || event?.command?.name !== "usage" || !Array.isArray(groups)) continue;
    const windows = ordered(groups.filter(group =>
      typeof group?.name === "string" && /\bgemini\b/i.test(group.name) && Array.isArray(group.buckets))
      .flatMap(group => group.buckets.map(b => windowEntry(b?.window,
        typeof b?.remaining_fraction === "number" ? b.remaining_fraction * 100 : NaN, b?.reset_time))));
    if (windows.length) return { status: "ok", readAt, windows };
  }
}

function kept(provider, saved) {
  const readAt = date(saved?.readAt);
  if (readAt && provider === "deepseek" && typeof saved.balance === "string") {
    return magpieSource({ data: [{ provider, readAt, balance: saved.balance, error: true }] }, provider);
  }
  if (readAt && Array.isArray(saved.windows)) {
    const windows = saved.windows.filter(w => periodRank.includes(w?.period) && Number.isFinite(w.remaining) &&
      w.remaining >= 0 && w.remaining <= 100).map(w => {
        const resetsAt = date(w.resetsAt);
        return { period: w.period, remaining: w.remaining, ...(resetsAt && { resetsAt }) };
      });
    if (windows.length) return { status: "stale", readAt, windows };
  }
  return { status: "unavailable" };
}

async function readLocalCards(portOverride) {
  const port = Number(portOverride ?? process.env.AGENT_QUOTA_MAGPIE_PORT ?? "3425");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Magpie loopback port");
  const response = await fetch("http://127.0.0.1:" + port + "/v1/magpie/quotas/cards", {
    redirect: "error", signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("Magpie unavailable");
  return response.json();
}

async function runAgy(binOverride) {
  // When launched under run-hidden.vbs (SW_HIDE), node.exe already owns a hidden conhost.exe.
  // Passing windowsHide:true (CREATE_NO_WINDOW) detaches agy.exe from that hidden console, causing
  // any console grandchild spawned by agy.exe to flash a brand-new visible black window every 5 min.
  // Inheriting node.exe's existing hidden console suppresses flashes for the entire subprocess tree.
  const inheritHiddenConsole = process.platform === "win32" && process.env.AGENT_QUOTA_HIDDEN_CONSOLE === "1";
  const { stdout } = await exec(binOverride || process.env.AGENT_QUOTA_AGY_BIN || "agy", ["usage", "--output-format", "stream-json"], {
    windowsHide: !inheritHiddenConsole, timeout: 18_000, maxBuffer: 1_048_576,
  });
  return stdout;
}

function parseBaseCloudUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) throw new Error("Missing cloud URL");
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid cloud URL");
  }
  const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("Cloud URL must use https://");
  }
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

export function normalizeCloudUrl(rawUrl) {
  const parsed = parseBaseCloudUrl(rawUrl);
  const path = parsed.pathname.replace(/\/+$/u, "");
  parsed.pathname = path === "" || path === "/agent-quota.json" || path === "/register"
    ? "/quota"
    : (path.endsWith("/quota") ? path : path + "/quota");
  return parsed.toString();
}

export function normalizeRegisterUrl(rawUrl) {
  const parsed = parseBaseCloudUrl(rawUrl);
  const path = parsed.pathname.replace(/\/+$/u, "").replace(/\/(?:quota|agent-quota\.json|register)$/u, "");
  parsed.pathname = path + "/register";
  return parsed.toString();
}

export async function registerAccount({ cloudUrl, inviteCode, fetchImpl = fetch } = {}) {
  const endpoint = normalizeRegisterUrl(cloudUrl);
  if (typeof inviteCode !== "string" || !inviteCode.trim()) {
    throw new Error("Missing invite code");
  }
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "X-Invite-Code": inviteCode.trim(),
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (cause) {
    const code = cause?.cause?.code ?? cause?.code;
    const error = new Error(code ? "Register network error (" + code + ")" : "Register network error");
    error.code = code ?? "NETWORK_ERROR";
    throw error;
  }
  if (!response.ok) {
    const error = new Error("Register failed with HTTP " + response.status);
    error.code = "HTTP_" + response.status;
    throw error;
  }
  const data = await response.json();
  if (typeof data?.writeToken !== "string" || typeof data?.readToken !== "string") {
    throw new Error("Invalid registration response");
  }
  return { writeToken: data.writeToken, readToken: data.readToken };
}

export async function pushCloud(snapshot, { cloudUrl, writeToken, fetchImpl = fetch } = {}) {
  const endpoint = normalizeCloudUrl(cloudUrl);
  if (typeof writeToken !== "string" || !writeToken.trim()) {
    throw new Error("Missing cloud write token");
  }
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "PUT",
      headers: {
        Authorization: "Bearer " + writeToken.trim(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(snapshot),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (cause) {
    const code = cause?.cause?.code ?? cause?.code;
    const error = new Error(code ? "Cloud sync network error (" + code + ")" : "Cloud sync network error");
    error.code = code ?? "NETWORK_ERROR";
    throw error;
  }
  if (!response.ok) {
    const error = new Error("Cloud sync failed with HTTP " + response.status);
    error.code = "HTTP_" + response.status;
    throw error;
  }
}

export function providersFingerprint(snapshot) {
  const normalized = {};
  for (const id of providers) {
    const entry = snapshot?.providers?.[id];
    if (!entry) continue;
    normalized[id] = {
      status: entry.status,
      ...(entry.balance !== undefined && { balance: entry.balance }),
      ...(entry.windows !== undefined && { windows: entry.windows }),
    };
  }
  return JSON.stringify(normalized);
}

export async function collect({
  previous, readCards, readGemini, magpiePort, agyBin, now = () => new Date(),
} = {}) {
  const readCardsFn = readCards ?? (() => readLocalCards(magpiePort));
  const readGeminiFn = readGemini ?? (() => runAgy(agyBin));
  const cards = Promise.resolve().then(readCardsFn);
  const gemini = Promise.resolve().then(readGeminiFn).then(stdout => geminiSource(stdout, now().toISOString()));
  const [magpieResult, geminiResult] = await Promise.allSettled([cards, gemini]);
  const result = {};
  for (const provider of providers) {
    const saved = kept(provider, previous?.providers?.[provider]);
    const fresh = provider === "gemini"
      ? (geminiResult.status === "fulfilled" ? geminiResult.value : undefined)
      : (magpieResult.status === "fulfilled" ? magpieSource(magpieResult.value, provider) : undefined);
    result[provider] = fresh && (!saved.readAt || fresh.readAt >= saved.readAt) ? fresh : saved;
  }
  return { version: 1, generatedAt: now().toISOString(), providers: result };
}

async function readStoredSnapshot(filePath) {
  if (!filePath) return undefined;
  try {
    const stored = JSON.parse(await readFile(filePath, "utf8"));
    if (stored?.version === 1) return stored;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  return undefined;
}

async function atomicWriteJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  const pending = join(dirname(filePath), "." + filename + "." + randomUUID() + ".tmp");
  try {
    await writeFile(pending, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    await rename(pending, filePath);
  } finally {
    await rm(pending, { force: true });
  }
}

export async function sync(dir, options) {
  const path = join(dir, filename);
  const previous = await readStoredSnapshot(path);
  const snapshot = await collect({ ...options, previous });
  await atomicWriteJson(path, snapshot);
  return snapshot;
}

export async function syncAll({
  dir,
  cloudUrl,
  writeToken,
  stateFile,
  fetchImpl,
  lastPushedFingerprint,
  lastPushedAtMs,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  forcePush = false,
  ...options
} = {}) {
  if (!dir && !cloudUrl) {
    throw new Error("At least one target (local folder or cloudUrl) must be configured.");
  }
  const primaryPath = dir ? join(dir, filename) : undefined;
  const previous = (await readStoredSnapshot(primaryPath)) ?? (await readStoredSnapshot(stateFile));
  const snapshot = await collect({ ...options, previous });

  if (primaryPath) {
    await atomicWriteJson(primaryPath, snapshot);
  }
  if (stateFile && resolve(stateFile) !== (primaryPath ? resolve(primaryPath) : "")) {
    await atomicWriteJson(stateFile, snapshot);
  }

  const fingerprint = providersFingerprint(snapshot);
  const nowMs = Date.parse(snapshot.generatedAt);
  let cloudStatus = null;
  let pushedAtMs = lastPushedAtMs;

  if (cloudUrl) {
    const unchanged = !forcePush
      && typeof lastPushedFingerprint === "string"
      && fingerprint === lastPushedFingerprint
      && Number.isFinite(lastPushedAtMs)
      && Number.isFinite(nowMs)
      && (nowMs - lastPushedAtMs) < heartbeatMs;

    if (unchanged) {
      cloudStatus = "unchanged";
    } else {
      await pushCloud(snapshot, { cloudUrl, writeToken, fetchImpl });
      cloudStatus = "ok";
      pushedAtMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    }
  }
  return { snapshot, cloudStatus, fingerprint, pushedAtMs };
}

function defaultAppDataDir() {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "AgentQuota");
  }
  return join(homedir(), ".config", "agent-quota");
}

function parseArgs(args) {
  let watch = false;
  let configPath;
  let cloudUrl;
  let registerUrl;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--watch") {
      watch = true;
    } else if (arg === "--config") {
      configPath = args[++i];
      if (!configPath) throw new Error("Missing path after --config");
    } else if (arg === "--cloud-url") {
      cloudUrl = args[++i];
      if (!cloudUrl) throw new Error("Missing URL after --cloud-url");
    } else if (arg === "--register") {
      registerUrl = args[++i];
      if (!registerUrl) throw new Error("Missing URL after --register");
    } else if (arg.startsWith("--")) {
      throw new Error("Unknown option: " + arg);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) {
    throw new Error("Usage: node windows/sync.mjs [--watch] [--config <file>] [--cloud-url <url>] [iCloud folder]");
  }
  return { watch, configPath, cloudUrl, registerUrl, folder: positional[0] };
}

async function loadConfig(explicitPath) {
  const path = explicitPath ? resolve(explicitPath) : join(defaultAppDataDir(), "config.json");
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, ""));
    return { path, data: parsed && typeof parsed === "object" ? parsed : {} };
  } catch (error) {
    if (!explicitPath && error.code === "ENOENT") return { path, data: {} };
    throw new Error("Could not read config file (" + (error.code ?? "invalid_json") + ").");
  }
}

async function main(args) {
  const parsed = parseArgs(args);

  if (parsed.registerUrl) {
    const inviteCode = process.env.AGENT_QUOTA_INVITE_CODE;
    const creds = await registerAccount({ cloudUrl: parsed.registerUrl, inviteCode });
    process.stdout.write(JSON.stringify(creds) + "\n");
    return;
  }

  const { path: loadedConfigPath, data: cfg } = await loadConfig(parsed.configPath);

  const folder = parsed.folder ?? process.env.AGENT_QUOTA_DIR ?? (cfg.icloudDir || undefined);
  const cloudUrl = parsed.cloudUrl ?? process.env.AGENT_QUOTA_CLOUD_URL ?? (cfg.cloudUrl || undefined);
  const writeToken = process.env.AGENT_QUOTA_WRITE_TOKEN ?? (cfg.writeToken || undefined);
  const magpiePort = process.env.AGENT_QUOTA_MAGPIE_PORT ?? cfg.magpiePort;
  const agyBin = process.env.AGENT_QUOTA_AGY_BIN ?? cfg.agyBin;
  const intervalMinutes = Number(cfg.intervalMinutes ?? 5);
  const intervalMs = Number.isFinite(intervalMinutes) && intervalMinutes >= 1 ? intervalMinutes * 60_000 : 5 * 60_000;

  let dir;
  if (folder) {
    dir = resolve(folder);
    if (!(await stat(dir)).isDirectory()) throw new Error("The output path must be an existing folder.");
  }

  if (!dir && !cloudUrl) {
    throw new Error("Usage: node windows/sync.mjs [--watch] [--config <file>] [--cloud-url <url>] [existing iCloud Drive folder]");
  }
  if (cloudUrl) {
    normalizeCloudUrl(cloudUrl);
    if (!writeToken) throw new Error("Missing write token (set AGENT_QUOTA_WRITE_TOKEN or writeToken in config.json).");
  }

  const stateFile = !dir ? join(dirname(loadedConfigPath), "last-snapshot.json") : undefined;
  let lastPushedFingerprint;
  let lastPushedAtMs;

  do {
    try {
      const { snapshot, cloudStatus, fingerprint, pushedAtMs } = await syncAll({
        dir,
        cloudUrl,
        writeToken,
        stateFile,
        magpiePort,
        agyBin,
        lastPushedFingerprint,
        lastPushedAtMs,
        forcePush: !parsed.watch,
      });
      if (cloudStatus === "ok") {
        lastPushedFingerprint = fingerprint;
        lastPushedAtMs = pushedAtMs;
      }
      const states = Object.entries(snapshot.providers).map(([id, value]) => id + "=" + value.status);
      if (cloudStatus) states.push("cloud=" + cloudStatus);
      console.log(snapshot.generatedAt + " " + states.join(" "));
    } catch (error) {
      if (!parsed.watch) throw error;
      console.error("Could not sync the quota snapshot (" + (error.code ?? "error") + ").");
    }
    if (parsed.watch) await sleep(intervalMs);
  } while (parsed.watch);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
