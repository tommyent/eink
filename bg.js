// Keeps light.js registered while e-ink can be on, fetches the cross-origin stylesheets it can't
// read, passes each top page's dark-site answer to its frames, and takes Debug captures.
const LIGHT = "light";
const MAX_CSS = 2_000_000;
const KEEP_CAPTURES = 20;

// In the page's own world at document_start. With Default Off only pinned sites need it.
// Pages already open keep what they loaded with until they reload.
async function registerLight() {
  const { mode = "auto", on, off } = await chrome.storage.sync.get(["mode", "on", "off"]);
  await chrome.scripting.unregisterContentScripts({ ids: [LIGHT] }).catch(() => {});
  // A host that can't make a valid match pattern would fail the whole registration. Host names may
  // hold underscores, and location.hostname gives an IPv6 address in brackets, as patterns take it.
  const patterns = list => Array.isArray(list) ? list
    .filter(host => typeof host === "string" && /^([a-z0-9_.-]+|\[[0-9a-f:.]+\])$/i.test(host))
    .map(host => `*://${host}/*`) : [];
  const matches = mode === "on" || mode === "auto" ? ["<all_urls>"] : patterns(on);
  if (!matches.length) return;
  await chrome.scripting.registerContentScripts([{ id: LIGHT, matches, excludeMatches: patterns(off),
    js: ["light.js"], css: ["light.css"], runAt: "document_start", allFrames: true, matchOriginAsFallback: true, world: "MAIN" }]);
}
// One registration at a time, in order, so quick changes can't race each other.
let queue = Promise.resolve();
const sync = () => (queue = queue.then(registerLight).catch(error => console.error("E-ink could not register light.js", error)));
// Debug captures live in chrome.storage.local as capture:<time> (what the tab's top page reports)
// and shot:<time> (a JPEG at most 1280 px wide, so the newest 20 fit in its 10 MB). The screenshot
// comes first, before the page is asked anything. Chrome's own pages can't be captured or asked,
// and the capture says so. A capture switches Debug on, so a shortcut capture shows in the popup.
async function shrink(dataUrl) {
  const image = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, 1280 / image.width);
  const canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
async function capture(tab) {
  const id = Date.now();
  const shot = tab.active ? await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 90 }).then(shrink).catch(() => null) : null;
  const page = await chrome.tabs.sendMessage(tab.id, "eink-debug", { frameId: 0 }).catch(() => null);
  await chrome.storage.local.set({ debug: "on", [`capture:${id}`]: { id, url: page?.url ?? tab.url ?? "", page, shot: Boolean(shot) },
    ...(shot && { [`shot:${id}`]: shot }) });
  const ids = (await chrome.storage.local.getKeys()).filter(key => key.startsWith("capture:")).map(key => Number(key.slice(8))).sort((a, b) => a - b);
  await chrome.storage.local.remove(ids.slice(0, -KEEP_CAPTURES).flatMap(old => [`capture:${old}`, `shot:${old}`]));
}
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "capture" && tab) capture(tab).catch(error => console.error("E-ink could not capture the tab", error));
});
// The toolbar badge counts the captures while Debug is on.
async function badge() {
  const { debug } = await chrome.storage.local.get("debug");
  const count = debug === "on" ? (await chrome.storage.local.getKeys()).filter(key => key.startsWith("capture:")).length : 0;
  await chrome.action.setBadgeText({ text: count ? String(count) : "" });
}
const showCount = () => badge().catch(error => console.error("E-ink could not update its badge", error));
const start = () => { showCount(); return sync(); };
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && ("mode" in changes || "on" in changes || "off" in changes)) sync();
  // A capture added or removed, or Debug switched.
  if (area === "local" && Object.keys(changes).some(key => key === "debug" || key.startsWith("capture:"))) showCount();
});

// Hosts on this computer or its network: loopback, private, shared (CGNAT, as Tailscale uses) and
// link-local addresses, and local names. A public name that points at one can't be told apart here.
const LOCAL = /^(localhost|0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[(::1?\]|::ffff:|f[cd]|fe[89ab]))|^[^.[]+$|\.(localhost|local|internal|lan|home\.arpa)$/i;
const isLocal = url => { try { return LOCAL.test(new URL(url).hostname); } catch { return false; } };

// Trust boundary: the page chooses the URL (content.js checks it is a stylesheet the page links
// to and can't read). Fetch it without cookies, a referrer or redirects, and from this computer or
// its network only for a page there itself; accept only CSS up to 2 MB, and hand back only CSS
// that has dark-mode rules to rewrite, so a page can't read other data through the extension.
async function fetchCSS(url, page) {
  if (!/^https?:\/\//i.test(url) || (isLocal(url) && !isLocal(page))) return "";
  const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
  if (!response.ok || !/^text\/css\s*(;|$)/i.test(response.headers.get("content-type") ?? "")
    || Number(response.headers.get("content-length")) > MAX_CSS) return "";
  // Without a Content-Length, stop reading past the cap: leaving the loop cancels the download.
  const decoder = new TextDecoder();
  let text = "", size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > MAX_CSS) return "";
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  return /prefers-color-scheme/i.test(text) ? text : "";
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // The popup's Capture button, for the tab it shows. Pages can't message the extension, only its own scripts.
  if (typeof message?.capture === "number") {
    chrome.tabs.get(message.capture).then(capture).then(() => reply(true), error => { console.error("E-ink could not capture the tab", error); reply(false); });
    return true;
  }
  if (!sender.tab) return;
  // Frames follow the top page of their own tab: a frame asks it as it starts, and only the top
  // page tells all its tab's frames when its answer changes.
  if (message === "eink-top") {
    chrome.tabs.sendMessage(sender.tab.id, "eink-ping", { frameId: 0 }).then(answer => reply(answer?.siteDark), () => reply());
    return true;
  }
  if (typeof message?.siteDark === "boolean" && sender.frameId === 0) {
    chrome.tabs.sendMessage(sender.tab.id, { siteDark: message.siteDark }).catch(() => {});
    return;
  }
  if (typeof message?.fetchCSS !== "string") return;
  fetchCSS(message.fetchCSS, sender.url).then(reply, () => reply(""));
  return true;
});
