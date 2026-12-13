// Agent Quota • Scriptable medium widget (Cloudflare Workers + iCloud fallback)
const providers = [
  ["codex", "Codex", "#5BD7B1"],
  ["gemini", "Gemini", "#7BA9FA"],
  ["deepseek", "DeepSeek", "#B6A5FA"],
  ["grok", "Grok", "#F6B777"],
];
const periods = { five_hour: "5h", daily: "1天", weekly: "7天", monthly: "月" };
const selection = Object.fromEntries(String(args.widgetParameter ?? "").split(/\s+/u)
  .map(term => term.split("=")).filter(([key, value]) => (key === "codex" || key === "gemini" || key === "grok") && periods[value]));

const KEY_CLOUD_URL = "AgentQuota.cloudUrl";
const KEY_READ_TOKEN = "AgentQuota.readToken";
const file = "agent-quota.json";
const local = FileManager.local();
const cloud = FileManager.iCloud();
const cache = local.joinPath(local.documentsDirectory(), "agent-quota-last.json");
const statePath = local.joinPath(local.documentsDirectory(), "agent-quota-state.json");
const now = Date.now();

function readKeychain(key) {
  try {
    if (typeof Keychain !== "undefined" && Keychain.contains(key)) {
      return String(Keychain.get(key) ?? "").trim();
    }
  } catch {}
  return "";
}

function normalizeEndpoint(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  const match = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?/i.exec(trimmed);
  if (!match) return "";
  const proto = match[1].toLowerCase();
  const host = match[2];
  const isLocal = /^127\.0\.0\.1(?::\d+)?$/i.test(host) || /^localhost(?::\d+)?$/i.test(host);
  if (proto !== "https" && !(proto === "http" && isLocal)) return "";
  const rawPath = (match[3] || "").replace(/\/+$/u, "");
  const path = rawPath === "" || rawPath === "/agent-quota.json"
    ? "/quota"
    : (rawPath.endsWith("/quota") ? rawPath : rawPath + "/quota");
  return proto + "://" + host + path;
}

function parse(raw) {
  const value = JSON.parse(raw);
  if (value?.version === 1 && Number.isFinite(Date.parse(value.generatedAt)) && value.providers) return value;
  throw new Error("Invalid snapshot");
}

function loadState() {
  try {
    const value = JSON.parse(local.readString(statePath));
    if (value?.kind === "agent-quota-state") {
      return {
        kind: "agent-quota-state",
        periods: value.periods && typeof value.periods === "object" ? { ...value.periods } : {},
        deepseekMasked: Boolean(value.deepseekMasked),
      };
    }
  } catch {}
  return { kind: "agent-quota-state", periods: {}, deepseekMasked: false };
}

function saveState(state) {
  try {
    local.writeString(statePath, JSON.stringify({
      kind: "agent-quota-state",
      periods: state.periods ?? {},
      deepseekMasked: Boolean(state.deepseekMasked),
    }));
  } catch {}
}

function readCachedSnapshot() {
  try { return parse(local.readString(cache)); } catch { return undefined; }
}

async function fetchFromCloud(endpoint, readToken, saved) {
  try {
    const req = new Request(endpoint);
    req.method = "GET";
    req.headers = { Authorization: "Bearer " + readToken, Accept: "application/json" };
    req.timeoutInterval = 10;
    const raw = await req.loadString();
    const status = req.response?.statusCode;
    if (typeof status === "number" && (status < 200 || status >= 300)) {
      return { snapshot: saved, offline: true, source: "cloud" };
    }
    const fresh = parse(raw);
    if (saved && Date.parse(saved.generatedAt) > Date.parse(fresh.generatedAt)) {
      return { snapshot: saved, offline: true, source: "cloud" };
    }
    try { local.writeString(cache, JSON.stringify(fresh)); } catch {}
    return { snapshot: fresh, offline: false, source: "cloud" };
  } catch {
    return { snapshot: saved, offline: true, source: "cloud" };
  }
}

async function loadFromICloud(saved) {
  try {
    const path = cloud.joinPath(cloud.bookmarkedPath("AgentQuota"), file);
    if (!cloud.fileExists(path)) return { snapshot: saved, offline: true, source: "icloud" };
    if (!cloud.isFileDownloaded(path)) await cloud.downloadFileFromiCloud(path);
    const fresh = parse(cloud.readString(path));
    if (saved && Date.parse(saved.generatedAt) > Date.parse(fresh.generatedAt)) {
      return { snapshot: saved, offline: true, source: "icloud" };
    }
    try { local.writeString(cache, JSON.stringify(fresh)); } catch {}
    return { snapshot: fresh, offline: false, source: "icloud" };
  } catch {
    return { snapshot: saved, offline: true, source: "icloud" };
  }
}

async function load({ preferCache = false } = {}) {
  const saved = readCachedSnapshot();
  const endpoint = normalizeEndpoint(readKeychain(KEY_CLOUD_URL));
  const readToken = readKeychain(KEY_READ_TOKEN);
  const useCloud = Boolean(endpoint && readToken);
  if (preferCache && saved && Number.isFinite(Date.parse(saved.generatedAt)) && now - Date.parse(saved.generatedAt) < 5 * 60_000) {
    return { snapshot: saved, offline: false, source: useCloud ? "cloud" : "icloud" };
  }
  return useCloud ? fetchFromCloud(endpoint, readToken, saved) : loadFromICloud(saved);
}

async function configureInApp() {
  if (typeof Alert === "undefined" || typeof Keychain === "undefined") return;
  const currentUrl = readKeychain(KEY_CLOUD_URL);
  const currentToken = readKeychain(KEY_READ_TOKEN);
  const menu = new Alert();
  menu.title = "Agent Quota";
  menu.message = currentUrl
    ? "当前模式：云端同步\n" + currentUrl
    : "当前模式：iCloud Drive（未配置云端）";
  menu.addAction("预览小组件");
  menu.addAction("配置云端网址与读取密码");
  if (currentUrl || currentToken) menu.addDestructiveAction("清除云端配置（改回 iCloud）");
  menu.addCancelAction("取消");
  const choice = await menu.presentSheet();
  if (choice === -1) return false;
  if (choice === 1) {
    const form = new Alert();
    form.title = "配置云端同步";
    form.message = "填入你的 Cloudflare Worker 网址和只读密码（READ_TOKEN），保存在 iOS 钥匙串中。";
    form.addTextField("https://agent-quota-relay.xxx.workers.dev", currentUrl);
    form.addSecureTextField("读取密码 READ_TOKEN", currentToken);
    form.addAction("保存并预览");
    form.addCancelAction("取消");
    if (await form.presentAlert() === 0) {
      const nextUrl = form.textFieldValue(0).trim();
      const nextToken = form.textFieldValue(1).trim();
      if (!normalizeEndpoint(nextUrl) || !nextToken) {
        const warn = new Alert();
        warn.title = "配置无效";
        warn.message = "网址必须以 https:// 开头，且读取密码不能为空。";
        warn.addAction("知道了");
        await warn.presentAlert();
        return false;
      }
      Keychain.set(KEY_CLOUD_URL, nextUrl);
      Keychain.set(KEY_READ_TOKEN, nextToken);
    } else {
      return false;
    }
  } else if (choice === 2 && (currentUrl || currentToken)) {
    if (Keychain.contains(KEY_CLOUD_URL)) Keychain.remove(KEY_CLOUD_URL);
    if (Keychain.contains(KEY_READ_TOKEN)) Keychain.remove(KEY_READ_TOKEN);
  }
  return true;
}

function maskBalance(balance) {
  if (typeof balance !== "string") return "••••";
  const trimmed = balance.trim();
  const prefix = /^([¥￥$])/u.exec(trimmed);
  if (prefix) return prefix[1] + "••••";
  const suffix = /\s*(CNY|USD)$/iu.exec(trimmed);
  if (suffix) return "•••• " + suffix[1].toUpperCase();
  return "••••";
}

function applyAction(action, state, snapshot) {
  if (!action) return;
  if (action === "toggle:deepseek") {
    state.deepseekMasked = !state.deepseekMasked;
    saveState(state);
    return;
  }
  if (action.startsWith("cycle:")) {
    const target = action.slice(6);
    if (target !== "codex" && target !== "gemini" && target !== "grok") return;
    const windows = Array.isArray(snapshot?.providers?.[target]?.windows) ? snapshot.providers[target].windows : [];
    if (windows.length <= 1) return;
    const currentPeriod = state.periods[target] ?? selection[target] ?? windows[0].period;
    const idx = windows.findIndex(entry => entry.period === currentPeriod);
    const next = windows[(idx >= 0 ? idx + 1 : 1) % windows.length].period;
    state.periods[target] = next;
    saveState(state);
  }
}

function bindAction(stack, title, id) {
  if (typeof stack.setAction === "function") {
    stack.setAction(title, { id });
  } else if (typeof Script?.name === "function") {
    stack.url = "scriptable:///run/" + encodeURIComponent(Script.name()) + "?action=" + encodeURIComponent(id);
  }
}

function addText(parent, value, size, color, bold = false) {
  const text = parent.addText(value);
  text.font = bold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  text.textColor = new Color(color);
  text.lineLimit = 1;
  text.minimumScaleFactor = 0.65;
  text.centerAlignText();
}

function ring(id, accent, percent) {
  const diameter = 52;
  const center = diameter / 2;
  const radius = 21;
  const lineWidth = 4;
  const bounds = new Rect(center - radius, center - radius, radius * 2, radius * 2);
  const logo = Image.fromData(Data.fromBase64String(providerLogos[id]));
  const draw = new DrawContext();
  draw.size = new Size(diameter, diameter);
  draw.opaque = false;
  draw.respectScreenScale = true;
  draw.setStrokeColor(new Color("#343B4C"));
  draw.setLineWidth(lineWidth);
  draw.strokeEllipse(bounds);
  if (Number.isFinite(percent) && percent > 0) {
    draw.setStrokeColor(new Color(accent));
    if (percent >= 100) {
      draw.strokeEllipse(bounds);
    } else {
      const path = new Path();
      const dots = [];
      const count = Math.max(2, Math.ceil(percent * 0.72));
      for (let n = 0; n <= count; n++) {
        const angle = 2 * Math.PI * (percent / 100) * (n / count) - Math.PI / 2;
        dots.push(new Point(center + radius * Math.cos(angle), center + radius * Math.sin(angle)));
      }
      path.addLines(dots);
      draw.addPath(path);
      draw.strokePath();
      draw.setFillColor(new Color(accent));
      for (const end of [dots[0], dots[dots.length - 1]]) {
        draw.fillEllipse(new Rect(end.x - lineWidth / 2, end.y - lineWidth / 2, lineWidth, lineWidth));
      }
    }
  }
  if (logo) draw.drawImageInRect(logo, new Rect(center - 10, center - 10, 20, 20));
  return draw.getImage();
}

function age(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + "分前";
  if (minutes < 1440) return Math.floor(minutes / 60) + "时前";
  return Math.floor(minutes / 1440) + "天前";
}

function resets(value) {
  const left = Date.parse(value) - now;
  if (!Number.isFinite(left)) return "";
  if (left <= 0) return "待更新";
  const mins = Math.ceil(left / 60_000);
  if (mins >= 1440) return Math.floor(mins / 1440) + "天后";
  if (mins >= 60) return Math.floor(mins / 60) + "时" + (mins % 60) + "分";
  return mins + "分后";
}

// White monochrome PNGs from @lobehub/icons-static-png@1.97.0.
// https://github.com/lobehub/lobe-icons
const providerLogos = {
  codex: "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAVESURBVHhe5ZxXqCRFFIbXnBOoKEYMGFAUH8QIYsKIsq6YUIxPpgdFMaKo+KAu6osKigFMrBmzoAjmAIYVMypGEAXBuKKf/Jfuy/Wvmttd3T1zu2Z++Obh3OrTdc7OdlVXnZp5wLwRsilwEHAGcBWwELgGOA84CtgBWCFy3ZwRGIbAlsDFwOvAn1TrC+A2YL+Ir5ETGDpka+COmkkZpFeBwyK+R0Zg6IgLgN882hZ6CNgocp+hExhashbwhEfXkb4H9o/cc6gEhhasD7zrUXWsf4GzgBOAG4HHgJeBt4CXgIeB64Bjgc0ifUwmMDRkDeA9j2aO9RfwPHAisHKkz7UIDA152nvXM30KnBzpdyWBoQF6IOeiZ4HNIzEMJDAkojnOEu9Fz/UjcEAkliiBIZH7/e6Z6B9gQSSegMCQwFbFjXKV+r5PJK7/ERgSuNrvmKF+AjaMxDZNYEjgY79bpnomEts0gaGCbYBLgbf9LpnryEisUwSGAWwP3Af87Z7HRB8By0birpWgC1u+keei+ZHYZ02QXjwfdy9jrKciORiYIL14vuMexlxanlnXc+GJEWv28MVzVDrU8+HJEU/6VROkSzwfnpxz/YoJk9bCByZIOw5/+BUTpgdnS9Cd3rqhtOqXqzRqRxOkb0/bZYt7gB2L3QztdeWoRwYl6DJvmag33DFwtzfKQLd7HPpYGljsLRN1pTsGNgB+9YY9V3QU0xJk23WdR91xgW6Yk/byGPRxiLdqICV4V3cOrAR86Y17rOM8Bn2c6a0a6jV3XqCihFykac5unqArvFULBf8CBdrUy0XfAmvPTJBKULrS18AqkQTt7A17Lm1GTCeo6znL5ZEEibu8Yc819cBWx7seaX4HNo4kKLdh/8UyQaf4XzqQZtWeIKFCqpy0kzq9h1s7kvx6gjTsf+4Ne6yF6vTqxf5Q19Kwv1QkSdd7wx5rcdnpB/wvHUiJ8OSIe71hj7Wk7LSWGrvUoOF+29zWnMqOL1fU0HQlzZ49OeI5b9h3zey8ytq60AuRxIgjvGEO8iBe8QaJ0kurdmHdr0rgvvLGOcgD0Wpgm2fEDRGfQutFWcoDEUd7o5r6odhTc39ab1JBZar0bdSWt65NodNtcg+mRPvxqVI1qfsRqdvXKpDQ2Q0VaG1SrJenoGu262q+5cGUaNkiRW9GfIiDvWENxZZvm6IK/Tb6zh2W3OItKxSbFC4PfOINa2iXiK+mtH3PXOQOS1R1lSJVu7uPpi+mp0Z8NUXV+G20wB2WqLQ/VdcC6wCrAse32GfTmYw9I31KYZlistpmRNbbwIruuKTpmYufiwC7kLaiVOrXhC7qJ89WLjwxJU2+QeMkPTunTj56Ykr6fvZi2Jqun/bElNzkV0yQVP89nQtPTMlpftWEaJHnwhNTollszmUsTaTkaPSrlSCh2fGkSFMUj78yQae7lzHUZ8DhkdhrJUhv5prXjKM0CbwIWC0Sd+0EiZxOE1ZJyyeqINMsXzs5HmuUwGDo/MK4PIuCEaoOgSHCFsAvfrcMdWAktkoCwwDkPGdpN1c7Nx5XJYFhFo7JeG6kEdnjqUVgqEArhMPYph6mtN/X+Cd3AkMN9EzKaQOw8uDubASGBE4CPvTe9EyDirlqExgS0VdX20T6xZe+jXT67SLvbzKBoQXrFT+/dT5wczHvUP20DojcWsxc9y5WCtrWZVepk+SIwDAi9gW+8ag6Uuv/VjMJDCNExz51krorfZDymxx1CQxzgIJSRUhTaRJ4TlHe575bExjmkN2L4of3a2wZ6XiDCkX1gwBDSUzJf90vmdrcz2sXAAAAAElFTkSuQmCC",
  gemini: "iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAQ2SURBVHhe7ZxJiFxVFIYT55kERBGHhQMOSCK4cBEVXIhkowsX4kJFEBwR0ai4CKKi4CIoCk64F8GACzeC8wSC4oADiuJsgqBEFEf0k4OvoPv8p6rfq7r33O5O/fBt/rx33zmnu6punXs6a4A1c8YjxpzFiDFnMWI05gzgTuCU4N+aIEZDDgZ+5H99BOwZXJOOGA05tyvOSKcG16QjRkPucwW6KbgmHTEaYS+nz1yBXg2uS0eMRpzlimP6Gzg+uDYVMRrxuK9Op9uDa1MRowGHAj/7ynT6Etg7uCcNMRpws6+K00XBPWmIkcx+wDe+Ik5vB/elIUYy1/lqjNEFwb0piJGI7Zx3+EqM0QfAHsEa1REjkXt9FZbQtcEa1REjCfsy+pevwBL6CTg8WKsqYiTxus++p54K1qqKGAnc5rMeqEuCNashRmU2Af/4jAfqF+CEYO0qiFGRw3rsefrqXWD/4BnFEaMSewGv+SxnVMr7kRiVeNJnV0j3B88qihgVeMxnVVh3Bc8shhiFedRnU0nViiRGIaxF8YTPorIeCOKYGTEKcATwko8+SduBg4KYpkaMGTkb+MJHnaz3gA1BbFMhxgzYDnnWTWAp/QpcGcQ4GDGm4DTgRR/hMtHTwHFBzL0RYwDrgXuAP31Uy0zW77616176HJZEjB4cCFwPfO0jWeb6GLi829X7nMYixgSsF7MF+Nw/eYXJupNXA+uCHAUxHNbmtE+mRxYMFqwWfd8dd9tEic97YoEOAc4DtgEf+lVXqd4B7gbO8V0CX5wzgW/93buZPgVOHlcg267PBTeMK5DtQO3XbXfVv12//JhxBRqxEbgReKGbsljN+gN4tjvElNE/X5iIk4Ct3WtzNel94Bbg2CDnQQUasS9wMfCGf9IK0/PdUXavk1oxenJhN1SwkvRKt33xuUxEjAHYT8COg3/wkSwz2YzRpUH8vRBjCo5q0D3sq4e7L9U+5t6IMQOXAbt8hI30HXB+EONgxJgR24G+5aNN1nPAkUFsUyFGAQ6oeA62lB4C1gYxTY0YBfGD4bVlLV8fw8yIUZg7fBaVVG24SowK2KFeTV0TPLMYYlTiQZ9VIVV5WS1EjIrYCUNJ2Ruyf0ZxxKiINfutH1xC1mXw61dBjMpYO+E3n+1A7cwc5hQjgSt8xgO1OVizGmIk8YzPuqdsnMavVRUxkji6Oz8fIjtMsOl8v1ZVxEjEjoOHyJp1fo3qiJHIPgNOaa2L6e9PQYxkbCi8j+xAz9+bghjJ2B/zfuKr4fRycF8aYjTABp0mKfVj3SNGA2ymcFxf2/4HhqL9naGI0QgbCI9kh5f+2lTEaMTpvjLA7yVbp9MiRiPsZeS/yNpxsL8uHTEaYvOOC3VVcE06YjTEJtkWKu1vwiYhRkNssuurrjhvtv70GiFGY07sBiybvzmPEGPOYsSYs5j/AB1yguDsu3hJAAAAAElFTkSuQmCC",
  deepseek: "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",
  grok: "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",
};

const incomingAction = (typeof args.widgetAction?.id === "string" && args.widgetAction.id)
  || (typeof args.queryParameters?.action === "string" && args.queryParameters.action)
  || "";

let shouldPresent = !config.runsInWidget && !incomingAction;
if (shouldPresent) {
  const cont = await configureInApp();
  if (cont === false) {
    Script.complete();
    return;
  }
}

const isUiToggle = incomingAction === "toggle:deepseek" || incomingAction.startsWith("cycle:");
const { snapshot, offline, source } = await load({ preferCache: isUiToggle });
const state = loadState();
applyAction(incomingAction, state, snapshot);

const widget = new ListWidget();
widget.backgroundColor = new Color("#151B29");
widget.setPadding(11, 12, 11, 12);
widget.refreshAfterDate = new Date(now + 15 * 60_000);
widget.addSpacer();
const row = widget.addStack();
row.centerAlignContent();
row.addSpacer();

for (const [id, name, color] of providers) {
  const data = snapshot?.providers[id];
  const windows = Array.isArray(data?.windows) ? data.windows : [];
  const preferred = state.periods[id] ?? selection[id];
  const window = windows.find(entry => entry.period === preferred) ?? windows[0];
  const period = periods[window?.period];
  const sampled = Date.parse(data?.readAt);
  const stale = data?.status === "stale" || (Number.isFinite(sampled) && now - sampled > 45 * 60_000);
  const percent = window?.remaining;
  const isQuota = Number.isFinite(percent);
  const balance = id === "deepseek" && typeof data?.balance === "string" ? data.balance : null;
  const masked = id === "deepseek" && Boolean(balance) && state.deepseekMasked;
  const column = row.addStack();
  column.layoutVertically();
  column.size = new Size(65, 0);
  column.centerAlignContent();
  column.spacing = 3;
  if (id === "deepseek") {
    bindAction(column, "DeepSeek 显示或隐藏余额", "toggle:deepseek");
  } else {
    bindAction(column, name + " 切换周期", "cycle:" + id);
  }
  const ringImage = ring(id, color, percent);
  const icon = column.addImage(ringImage);
  icon.imageSize = new Size(52, 52);
  icon.centerAlignImage();
  const displayValue = balance
    ? (masked ? maskBalance(balance) : balance)
    : (isQuota ? (percent > 0 && percent < 1 ? "<1%" : Math.round(percent) + "%") : "—");
  addText(column, displayValue, 16, "#F5F7FB", true);
  addText(column, period ? name + " " + period : name, 11, "#D6DEEC", true);
  const reset = resets(window?.resetsAt);
  const note = reset === "待更新" ? reset
    : stale ? (Number.isFinite(sampled) ? "旧 · " + age(now - sampled) : "旧数据")
      : id === "deepseek" && balance ? (masked ? "已隐藏" : "API 余额") : reset || (isQuota ? "—" : "暂无数据");
  addText(column, note, 10, stale ? "#F6B777" : "#A1AEC7");
  row.addSpacer();
}
widget.addSpacer(7);
const footer = widget.addStack();
bindAction(footer, "刷新额度", "refresh");
footer.addSpacer();
const syncPrefix = offline ? "缓存快照 · " : (source === "cloud" ? "云端同步 · " : "电脑同步 · ");
const emptyHint = source === "cloud"
  ? "请检查云端网址与读取密码"
  : "点开脚本配置云端，或添加 AgentQuota 书签";
addText(footer, snapshot ? syncPrefix + age(now - Date.parse(snapshot.generatedAt)) : emptyHint, 10, "#8898B5");
footer.addSpacer();
widget.addSpacer();

Script.setWidget(widget);
if (shouldPresent) await widget.presentMedium();
Script.complete();

/*
MIT License for the embedded Lobe Icons assets

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
