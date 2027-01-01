const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const settled = () => new Promise(resolve => setImmediate(resolve));
const settingsScript = fs.readFileSync(`${__dirname}/settings.js`, "utf8");

// held: each sync save waits there until the test calls its resolve() or reject().
function storage({ stored = {}, loadFails = false, saveFails = false, local = {}, held } = {}) {
  const listeners = [], writes = [], localWrites = [];
  return { listeners, writes, localWrites, sync: {
    get: async () => { if (loadFails) throw new Error("Load failed"); return stored; },
    set: async value => {
      if (held) await new Promise((resolve, reject) => held.push({ resolve, reject: () => reject(new Error("Quota exceeded")) }));
      if (saveFails) throw new Error("Quota exceeded");
      writes.push({ ...value });
    }
  }, local: {
    get: async () => local, set: async value => { localWrites.push({ ...value }); }
  }, onChanged: { addListener(listener) { listeners.push(listener); },
    removeListener(listener) { const index = listeners.indexOf(listener); if (index >= 0) listeners.splice(index, 1); } } };
}

// Fake prefers-color-scheme: dark query whose change listeners fire on setNight().
function appearance(nightNow) {
  const listeners = [];
  const query = { matches: nightNow, addEventListener(name, listener, options) {
    listeners.push(listener);
    options?.signal?.addEventListener("abort", () => { listeners.splice(listeners.indexOf(listener), 1); }, { once: true });
  } };
  return { matchMedia: () => query, listenerCount: () => listeners.length,
    setNight(value) { query.matches = value; [...listeners].forEach(listener => listener()); } };
}

const chain = colours => colours.reduceRight((parentElement, backgroundColor) => ({ backgroundColor, parentElement }), null);
const lightPage = ["rgba(0, 0, 0, 0)", "rgb(255, 255, 255)"];
// A canvas that paints the rgb() and rgba() colours the tests use, and two oklch() ones: Tailwind 4's
// gray-50 and gray-900. Like a real canvas it starts black and ignores a colour it can't read.
const srgb = { transparent: "rgba(0, 0, 0, 0)", "oklch(0.985 0.002 247.839)": "rgb(249, 250, 251)", "oklch(0.21 0.034 264.665)": "rgb(16, 24, 40)" };
class OffscreenCanvas {
  getContext() {
    let fill = "rgb(0, 0, 0)", data = [0, 0, 0, 0];
    return { set fillStyle(colour) { colour = srgb[colour] ?? colour; if (/^rgba?\(/.test(colour)) fill = colour; },
      clearRect() { data = [0, 0, 0, 0]; },
      fillRect() { const [r, g, b, a = 1] = fill.match(/[\d.]+/g).map(Number); if (a > 0) data = [r, g, b, Math.round(a * 255)]; },
      getImageData: () => ({ data }) };
  }
}

// backgrounds: colours from the element under every sampled point up to <html>; pageAt(x, y) for
// a page that differs by place. frame: run as a frame inside a page of https://example.com.
// scheme: the page's <meta name="color-scheme">; classes: on <body>. links: the page's stylesheet
// links; fetched: what the extension hands back for a stylesheet light.js can't read; topDark: what
// a frame's top page answers when the frame asks. elements: every element in <body>, each with
// the computed style it reports.
function content({ night = false, backgrounds = lightPage, pageAt, frame = false, contentType = "text/html", scheme,
  classes = [], links = [], elements = [], fetched = "", topDark, invalid = false, ...options } = {}) {
  const attributes = {}, events = {}, messages = [], filteredReads = [], dispatched = [], sent = [];
  const timers = new Map(), frames = new Map(), observers = [], navigation = [];
  let nextId = 0;
  const chromeStorage = storage(options), mac = appearance(night);
  const listen = (name, handler, options) => {
    events[name] = handler;
    options?.signal?.addEventListener("abort", () => { delete events[name]; }, { once: true });
  };
  const sandbox = {
    matchMedia: mac.matchMedia, innerWidth: 1000, innerHeight: 800, devicePixelRatio: 2, URL, OffscreenCanvas, AbortController,
    performance: { now: () => 1234.4, getEntriesByType: type => type === "paint" ? [{ name: "first-paint", startTime: 76.2 }] : [] },
    CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } },
    MutationObserver: class { constructor(callback) { this.callback = callback; this.dropped = 0; this.disconnected = true; observers.push(this); }
      observe() { this.disconnected = false; } disconnect() { this.disconnected = true; } takeRecords() { this.dropped++; return []; } },
    getComputedStyle: el => { filteredReads.push("data-eink" in attributes); return { backgroundColor: el.backgroundColor, backgroundImage: "none", ...el.style }; },
    addEventListener: listen,
    setTimeout(callback) { const id = ++nextId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(callback) { const id = ++nextId; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    navigation: { addEventListener(name, listener, options) {
      if (name === "currententrychange") navigation.push(listener);
      options?.signal?.addEventListener("abort", () => { navigation.splice(navigation.indexOf(listener), 1); }, { once: true });
    } },
    location: frame ? { href: "https://widget.example/", hostname: "widget.example", ancestorOrigins: ["https://example.com"] }
      : { href: "https://example.com/", hostname: "example.com", ancestorOrigins: [] },
    document: { hidden: false, readyState: "complete", contentType, addEventListener: listen,
      dispatchEvent(event) { dispatched.push(event); },
      elementFromPoint: (x, y) => pageAt ? pageAt(x, y) : chain(backgrounds),
      querySelector: selector => selector.startsWith("meta") && scheme ? { content: scheme } : null,
      querySelectorAll: selector => selector === "body *" ? elements : links,
      body: { classList: { contains: name => classes.includes(name) } },
      documentElement: {
        className: "", classList: { contains: () => false }, getAttribute: name => attributes[name] ?? null,
        setAttribute(name, value) { attributes[name] = value; }, removeAttribute(name) { delete attributes[name]; },
        toggleAttribute(name, on) { if (on) attributes[name] = ""; else delete attributes[name]; }
      } },
    chrome: { storage: chromeStorage, runtime: { id: "test-extension",
      onMessage: { addListener(listener) { messages.push(listener); },
        removeListener(listener) { const index = messages.indexOf(listener); if (index >= 0) messages.splice(index, 1); } },
      sendMessage: async message => { sent.push(JSON.parse(JSON.stringify(message))); return message === "eink-top" ? topDark : fetched; } } }
  };
  sandbox.window = sandbox;
  sandbox.window.top = frame ? {} : sandbox;
  if (invalid) { delete sandbox.chrome.runtime; delete sandbox.chrome.storage; }
  vm.runInNewContext(settingsScript + fs.readFileSync(`${__dirname}/content.js`, "utf8"), sandbox);
  return { palette: () => attributes["data-eink"] ?? "off", siteDark: () => "data-site-dark" in attributes,
    flipsBack: () => "data-eink-frame" in attributes, framePalette: () => attributes["data-eink-frame"], filteredReads, sent,
    ping: () => new Promise(resolve => messages[0]("eink-ping", {}, resolve)),
    // What the page reports for a Debug capture.
    debug: () => new Promise(resolve => messages[0]("eink-debug", {}, resolve)),
    answersPing: () => { let answered = false; messages.forEach(listener => listener("eink-ping", {}, () => { answered = true; })); return answered; },
    // bg.js passing on the top page's answer to every frame in the tab.
    told: siteDark => messages.forEach(listener => listener({ siteDark }, {}, () => {})),
    // What light.js gets back when it asks for a copy of url.
    relay: async url => { events["eink-light-fetch"]({ detail: JSON.stringify({ id: 1, url }) }); await settled(); return JSON.parse(dispatched.at(-1).detail).text; },
    localWrites: chromeStorage.localWrites, setNight: mac.setNight, ready: () => events.DOMContentLoaded(), load: () => events.load(),
    change: (changes, area = "sync") => chromeStorage.listeners.forEach(listener => listener(changes, area)),
    // The page navigating in place, changing <html> or <body>, or stripping one of our attributes.
    navigate: () => navigation.forEach(listener => listener()), popstate: () => events.popstate(),
    click: (detail = 1) => events.click({ detail }), escape: () => events.keydown({ key: "Escape" }),
    pageChanges: (records = []) => observers[0].callback(records),
    bodyChanges: (records = [{ addedNodes: [{ nodeType: 1 }], removedNodes: [] }]) => { if (!observers[1].disconnected) observers[1].callback(records); },
    strip: name => { delete attributes[name]; observers[0].callback([]); },
    pendingTimers: () => timers.size + frames.size, silenced: () => observers[0].dropped, location: sandbox.location,
    invalidate: () => { delete sandbox.chrome.runtime; delete sandbox.chrome.storage; },
    invalidateId: () => { delete sandbox.chrome.runtime.id; },
    cssAnswers: () => dispatched.length,
    callbacks: () => ({ ...events }),
    resources: () => ({ observers: observers.filter(observer => !observer.disconnected).length,
      listeners: Object.keys(events).length + navigation.length + messages.length + chromeStorage.listeners.length + mac.listenerCount() }),
    tickFrame: () => { const due = [...frames.entries()]; frames.clear(); due.forEach(([, cb]) => cb()); },
    tick: () => {
      const dueFrames = [...frames.entries()]; frames.clear(); dueFrames.forEach(([, cb]) => cb());
      const dueTimers = [...timers.entries()]; timers.clear(); dueTimers.forEach(([, cb]) => cb());
    } };
}

test("orphaned content scripts stop every observer, listener and timer without changing the page", async () => {
  assert.deepEqual(content({ invalid: true }).resources(), { observers: 0, listeners: 0 });
  for (const trigger of ["appearance", "mutation", "timer", "message", "route", "load", "visibilitychange", "eink-light-fetch"]) {
    const s = content({ night: true }); await settled();
    s.ready(); s.load(); s.load(); s.navigate(); await settled();
    assert.equal(s.pendingTimers(), 3, "repeated load events retain only one delayed load check plus one route frame and transition window");
    const callbacks = s.callbacks(), reads = s.filteredReads.length;
    s.invalidate();
    if (trigger === "appearance") s.setNight(false);
    else if (trigger === "mutation") s.pageChanges();
    else if (trigger === "timer") s.tick();
    else if (trigger === "message") assert.equal(s.answersPing(), false);
    else if (trigger === "route") s.navigate();
    else callbacks[trigger]({ detail: "{}" });
    assert.deepEqual(s.resources(), { observers: 0, listeners: 0 }, trigger);
    assert.equal(s.pendingTimers(), 0, trigger);
    assert.equal(s.palette(), "dark", "cleanup leaves the last appearance in place");
    assert.equal(s.filteredReads.length, reads, "no page scanning after invalidation");
    for (const callback of Object.values(callbacks)) callback({ detail: "{}" });
    s.tick();
    assert.deepEqual(s.resources(), { observers: 0, listeners: 0 }, "queued callbacks cannot restart an orphan");
  }
  const s = content({ night: true }); await settled();
  s.invalidateId(); s.pageChanges();
  assert.deepEqual(s.resources(), { observers: 0, listeners: 0 }, "a missing runtime ID suffices even if API objects remain");
});

test("pending extension replies do nothing after context invalidation", async () => {
  let finishRead, finishFrame;
  const s = content({ night: true, local: new Promise(resolve => { finishRead = resolve; }) });
  s.ready(); await settled();
  s.invalidate();
  finishRead({ "dark:example.com:dark": true }); await settled();
  assert.deepEqual(s.localWrites, [], "a pending theme-cache read never writes through an invalid API");
  assert.deepEqual(s.resources(), { observers: 0, listeners: 0 });
  const frame = content({ night: true, frame: true, topDark: new Promise(resolve => { finishFrame = resolve; }) });
  await settled();
  frame.invalidate();
  finishFrame(true); await settled();
  assert.equal(frame.siteDark(), false, "a pending message does not change state");
  assert.deepEqual(frame.resources(), { observers: 0, listeners: 0 });
  let finishSettings, finishCSS, rejectFrame;
  const loading = content({ night: true, stored: new Promise(resolve => { finishSettings = resolve; }) });
  loading.invalidate(); finishSettings({ mode: "on" }); await settled();
  assert.equal(loading.palette(), "off", "late settings cannot apply after invalidation");
  assert.deepEqual(loading.resources(), { observers: 0, listeners: 0 });
  const css = content({ fetched: new Promise(resolve => { finishCSS = resolve; }),
    links: [{ href: "https://cdn.example/site.css", sheet: { get cssRules() { throw new Error("SecurityError"); } } }] });
  await settled();
  css.callbacks()["eink-light-fetch"]({ detail: JSON.stringify({ id: 1, url: "https://cdn.example/site.css" }) });
  css.invalidate(); finishCSS("@media (prefers-color-scheme: dark) {}"); await settled();
  assert.equal(css.cssAnswers(), 0, "late fetched CSS cannot mutate the orphaned page");
  assert.deepEqual(css.resources(), { observers: 0, listeners: 0 });
  const rejected = content({ night: true, frame: true, topDark: new Promise((resolve, reject) => { rejectFrame = reject; }) });
  await settled();
  rejected.invalidate(); rejectFrame(new Error("Extension context invalidated")); await settled();
  assert.deepEqual(rejected.resources(), { observers: 0, listeners: 0 }, "a rejected pending request also cleans up");
});

// Runs light.js against fake page APIs. sheets: document.styleSheets.
function light({ sheets = [] } = {}) {
  const queries = [], events = [], listeners = {}, observers = [], inserted = [];
  class CSSStyleSheet { insertRule(text) { return text; } replace(text) { return text; } replaceSync(text) { return text; } }
  class CSSGroupingRule { insertRule(text) { return text; } }
  class HTMLLinkElement { constructor(href) { this.href = href; this.sheet = { disabled: false }; } after(el) { inserted.push(el); } }
  const sandbox = {
    window: { matchMedia: query => { queries.push(query); return { media: query }; } },
    CSSStyleSheet, CSSGroupingRule, HTMLLinkElement, URL, Element: class { attachShadow() { return {}; } },
    MutationObserver: class { constructor(callback) { this.callback = callback; this.observed = []; observers.push(this); } observe(target) { this.observed.push(target); } },
    CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } },
    document: { styleSheets: sheets, addEventListener(name, listener) { listeners[name] = listener; }, dispatchEvent(event) { events.push(event); },
      createElement: () => ({}) },
    addEventListener(name, listener) { listeners[name] = listener; }
  };
  vm.runInNewContext(fs.readFileSync(`${__dirname}/light.js`, "utf8"), sandbox);
  return { sandbox, queries, events, listeners, inserted, matchMedia: query => sandbox.window.matchMedia(query),
    added: node => observers.find(observer => observer.observed.includes(sandbox.document)).callback([{ type: "childList", addedNodes: [node] }]) };
}

// Runs bg.js with fake Chrome APIs. stored: sync storage; local: local storage; response: what fetch
// returns; page: what a tab's top page answers, or nothing where E-ink can't run; report: what it
// answers for a Debug capture. Tabs here are in the background, so captures take no screenshot.
function background({ stored = {}, local = {}, response, page, report } = {}) {
  const calls = [], listeners = {}, fetches = [], tabMessages = [], badges = [];
  const chrome = {
    tabs: { sendMessage: async (...args) => {
      tabMessages.push(JSON.parse(JSON.stringify(args)));
      if (args[1] === "eink-debug" && report) return report;
      if (args[1] !== "eink-ping") return;
      if (!page) throw new Error("Could not establish connection. Receiving end does not exist.");
      return page;
    }, get: async id => ({ id, windowId: 1, active: false, url: "https://example.com/" }) },
    storage: { sync: { get: async () => stored }, onChanged: { addListener(listener) { listeners.changed = listener; } },
      local: { getKeys: async () => Object.keys(local),
        get: async keys => Object.fromEntries([keys].flat().filter(key => key in local).map(key => [key, local[key]])),
        set: async values => { Object.assign(local, JSON.parse(JSON.stringify(values))); },
        remove: async keys => { for (const key of [keys].flat()) delete local[key]; } } },
    commands: { onCommand: { addListener(listener) { listeners.command = listener; } } },
    action: { setBadgeText: async ({ text }) => { badges.push(text); } },
    scripting: {
      unregisterContentScripts: async options => { calls.push(["unregister", JSON.parse(JSON.stringify(options))]); },
      registerContentScripts: async scripts => { calls.push(["register", JSON.parse(JSON.stringify(scripts))]); } },
    runtime: { onInstalled: { addListener(listener) { listeners.installed = listener; } }, onStartup: { addListener(listener) { listeners.startup = listener; } },
      onMessage: { addListener(listener) { listeners.message = listener; } } }
  };
  const fetch = async (url, init) => { fetches.push([url, JSON.parse(JSON.stringify(init))]); return response; };
  vm.runInNewContext(fs.readFileSync(`${__dirname}/bg.js`, "utf8"), { chrome, fetch, console, TextDecoder, URL });
  // A message from a content script: what bg.js answers, or null if it doesn't.
  const send = (message, sender) => new Promise(resolve => { if (listeners.message(message, sender, resolve) !== true) resolve(null); });
  return { calls, listeners, fetches, tabMessages, send, local, badges, ask: (fetchCSS, sender = { tab: { id: 1 } }) => send({ fetchCSS }, sender) };
}
// A response whose body arrives as one chunk.
const css = (body, type = "text/css; charset=utf-8", extra = {}) => ({ ok: true,
  headers: { get: name => ({ "content-type": type, ...extra })[name] ?? null }, body: [new TextEncoder().encode(body)], text: async () => body });

// page: what the page in the active tab answers, or nothing where E-ink can't run.
function popup({ night = false, page, url = "https://example.com/", injectPage, injectFails = false, ...options } = {}) {
  const element = extra => ({ disabled: true, hidden: true, textContent: "", handlers: {}, ...extra,
    addEventListener(name, handler) { this.handlers[name] = handler; } });
  const ids = Object.fromEntries(["#controls", "#site-row", "#site-name", "#caption", "#status", "#theme-note"]
    .map(id => [id, element()]));
  const radios = [["mode", "on"], ["mode", "off"], ["mode", "auto"], ["palette", "warm"], ["palette", "dark"], ["site", "default"], ["site", "on"], ["site", "off"]]
    .map(([name, value]) => element({ name, value, checked: false }));
  const root = { dataset: {} };
  const chromeStorage = storage(options), mac = appearance(night), injected = [];
  let live = page;
  vm.runInNewContext(settingsScript + fs.readFileSync(`${__dirname}/popup.js`, "utf8"), {
    matchMedia: mac.matchMedia,
    document: { querySelector: selector => ids[selector], querySelectorAll: () => radios, documentElement: root },
    chrome: { storage: chromeStorage,
      scripting: {
        insertCSS: async call => { injected.push({ kind: "css", ...call }); },
        executeScript: async call => {
          injected.push({ kind: "js", ...call });
          if (injectFails || !injectPage) throw new Error("Cannot access contents of url");
          live = injectPage;
        }
      },
      tabs: {
        query: async () => [{ id: 7, url }],
        sendMessage: async (tabId, message, options) => {
          assert.equal(JSON.stringify([tabId, message, options]), JSON.stringify([7, "eink-ping", { frameId: 0 }]));
          if (!live) throw new Error("Could not establish connection. Receiving end does not exist.");
          return live;
        } } }
  });
  return { ids, root, writes: chromeStorage.writes, injected, setNight: mac.setNight,
    caption: () => ids["#caption"].textContent,
    selected: name => radios.find(radio => radio.name === name && radio.checked)?.value,
    choose: (name, value) => ids["#controls"].handlers.change({ target: { name, value } }) };
}

test("content script picks the right palette for every combination", async () => {
  for (const mode of ["on", "off", "auto"]) for (const palette of ["warm", "dark"]) for (const night of [false, true]) {
    const s = content({ night, stored: { mode, palette } }); await settled();
    const expected = mode === "on" || (mode === "auto" && night) ? palette : "off";
    assert.equal(s.palette(), expected, JSON.stringify({ mode, palette, night }));
  }
});

test("content script defaults to Auto with Dark, and survives bad or missing settings", async () => {
  const day = content(); await settled(); assert.equal(day.palette(), "off");
  const night = content({ night: true }); await settled(); assert.equal(night.palette(), "dark");
  const broken = content({ night: true, loadFails: true }); await settled(); assert.equal(broken.palette(), "dark");
  const bogus = content({ stored: { mode: "on", palette: "neon" } }); await settled(); assert.equal(bogus.palette(), "dark");
});

test("content script follows the Mac's appearance live in Auto", async () => {
  const s = content({ stored: { palette: "warm" } }); await settled();
  assert.equal(s.palette(), "off");
  s.setNight(true); assert.equal(s.palette(), "warm");
  s.setNight(false); assert.equal(s.palette(), "off");
});

test("content script applies sync changes live and ignores other changes", async () => {
  const s = content(); await settled();
  s.change({ mode: { oldValue: "auto", newValue: "on" } }); assert.equal(s.palette(), "dark");
  s.change({ palette: { newValue: "warm" } }); assert.equal(s.palette(), "warm");
  s.change({ mode: { newValue: "off" } }, "local"); assert.equal(s.palette(), "warm");
  s.change({ other: { newValue: 1 } }); assert.equal(s.palette(), "warm");
  s.change({ mode: { newValue: "off" } }); assert.equal(s.palette(), "off");
  s.change({ mode: { oldValue: "off" } }); assert.equal(s.palette(), "off", "a removed key falls back to Auto, which is off by day");
});

test("the dark-site check votes on a grid, so one dark element can't decide", async () => {
  const on = { stored: { mode: "on" } };
  // A light page with a black video player across the middle of the screen.
  const player = content({ ...on, pageAt: (x, y) => chain(y === 400 && x >= 400 && x <= 600 ? ["rgb(0, 0, 0)"] : lightPage) });
  player.ready(); await settled(); assert.equal(player.siteDark(), false);
  const dark = content({ ...on, backgrounds: ["rgba(0, 0, 0, 0)", "rgba(255, 255, 255, 0.1)", "rgb(31, 31, 31)", "rgb(255, 255, 255)"] });
  dark.ready(); await settled(); assert.equal(dark.siteDark(), true);
  const canvas = content({ ...on, backgrounds: ["rgba(0, 0, 0, 0)"] }); canvas.ready(); await settled();
  assert.equal(canvas.siteDark(), false, "nothing opaque: Chrome's white canvas shows");
  const meta = content({ ...on, scheme: "dark" }); meta.ready(); await settled(); assert.equal(meta.siteDark(), true);
  const both = content({ ...on, scheme: "light dark" }); both.ready(); await settled(); assert.equal(both.siteDark(), false, "light dark leaves it to the grid");
  const saved = content({ ...on, classes: ["dark"] }); saved.ready(); await settled(); assert.equal(saved.siteDark(), true);
});

test("the dark-site check reads colours in any colour space", async () => {
  const on = { stored: { mode: "on" } };
  // Tailwind 4 writes its colours in oklch(), which Chrome computes as oklch(), not rgb().
  const light = content({ ...on, backgrounds: ["rgba(0, 0, 0, 0)", "oklch(0.985 0.002 247.839)"] }); light.ready(); await settled();
  assert.equal(light.siteDark(), false);
  const dark = content({ ...on, backgrounds: ["oklch(0.21 0.034 264.665)", "rgb(255, 255, 255)"] }); dark.ready(); await settled();
  assert.equal(dark.siteDark(), true);
  const unknown = content({ ...on, backgrounds: ["colour-from-the-future(1)"] }); unknown.ready(); await settled();
  assert.equal(unknown.siteDark(), false, "a colour the canvas can't read counts as transparent, not black");
});

test("the dark-site check reads the page without our filter, and skips PDFs", async () => {
  const s = content({ night: true, stored: { mode: "on" } }); await settled();
  assert.equal(s.palette(), "dark");
  s.ready();
  assert.ok(s.filteredReads.length > 0 && s.filteredReads.every(on => !on), "no data-eink while reading colours");
  assert.equal(s.palette(), "dark", "and it's back afterwards");
  const pdf = content({ night: true, contentType: "application/pdf", backgrounds: ["rgb(40, 40, 40)"] }); pdf.load();
  await settled();
  assert.equal(pdf.siteDark(), false); assert.deepEqual(pdf.localWrites, []);
});

test("the answer is remembered per site and appearance, and written only when it changes", async () => {
  const known = content({ night: true, stored: { mode: "on" }, local: { "dark:example.com:dark": true } }); await settled();
  assert.equal(known.siteDark(), true, "a remembered dark site starts dark, before any check");
  known.setNight(false); await settled();
  assert.equal(known.siteDark(), true, "nothing remembered for day: the night answer stays until a check");
  const same = content({ night: true, backgrounds: ["rgb(20, 20, 20)"], local: { "dark:example.com:dark": true } });
  same.ready(); same.load(); await settled();
  assert.deepEqual(same.localWrites, []);
  const fresh = content({ stored: { mode: "on" } }); fresh.ready(); fresh.load(); await settled();
  assert.deepEqual(fresh.localWrites, [{ "dark:example.com:light": false }], "one write, not one per check");
  const changed = content({ night: true, local: { "dark:example.com:dark": true } }); await settled();
  changed.ready(); await settled();
  assert.equal(changed.siteDark(), false); assert.deepEqual(changed.localWrites, [{ "dark:example.com:dark": false }]);
});

test("a frame never gets the page filter, and flips photos back only inside an inverted page", async () => {
  const dark = content({ frame: true, night: true }); await settled();
  assert.equal(dark.palette(), "off"); assert.equal(dark.flipsBack(), true);
  assert.equal(dark.framePalette(), "dark");
  dark.change({ palette: { newValue: "warm" } }); assert.equal(dark.flipsBack(), false, "Warm doesn't invert a light page");
  dark.change({ palette: { newValue: "dark" } }); assert.equal(dark.flipsBack(), true);
  dark.setNight(false); assert.equal(dark.flipsBack(), false, "Auto by day: the page isn't filtered");
  // Inside a site that is dark anyway, Dark only drops colour and Warm inverts.
  const inDark = content({ frame: true, night: true, topDark: true }); await settled();
  assert.equal(inDark.flipsBack(), false);
  inDark.change({ palette: { newValue: "warm" } }); assert.equal(inDark.flipsBack(), true);
  assert.equal(inDark.framePalette(), "warm");
  // The top page's answer reaches its frames live.
  const live = content({ frame: true, night: true }); await settled();
  live.told(true); assert.equal(live.flipsBack(), false);
  live.told(false); assert.equal(live.flipsBack(), true);
  const own = content({ frame: true, night: true, backgrounds: ["rgb(31, 31, 31)"] }); own.ready(); own.load(); await settled();
  assert.deepEqual(own.localWrites, [], "only the top page checks the site's theme");
  assert.equal(own.answersPing(), false, "and only the top page answers the popup");
});

test("a top page tells its frames whenever its answer changes, also after checks it doesn't remember", async () => {
  const known = content({ night: true, local: { "dark:example.com:dark": true } }); await settled();
  assert.deepEqual(known.sent, [{ siteDark: true }], "the remembered answer it starts from");
  let viewerOpen = false;
  const s = content({ night: true, pageAt: () => chain(viewerOpen ? ["rgb(0, 0, 0)"] : lightPage) });
  s.ready(); await settled();
  assert.deepEqual(s.sent, [], "nothing to tell while the answer stays the same");
  viewerOpen = true; s.navigate(); s.tick();
  viewerOpen = false; s.popstate(); s.tick();
  assert.deepEqual(s.sent, [{ siteDark: true }, { siteDark: false }]);
  assert.deepEqual(s.localWrites, [{ "dark:example.com:dark": false }], "while only the answer at load is remembered");
});

test("an in-page route change or theme switch makes the page check again, without remembering it", async () => {
  let viewerOpen = false;
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => chain(viewerOpen ? ["rgba(0, 0, 0, 0.9)"] : lightPage) });
  s.ready(); await settled();
  assert.equal(s.siteDark(), false); assert.deepEqual(s.localWrites, [{ "dark:example.com:dark": false }]);
  // A photo viewer opens over a black backdrop with pushState: checked before the next paint.
  viewerOpen = true;
  s.navigate(); s.navigate();
  assert.equal(s.pendingTimers(), 2, "one frame check and one transition window for a burst of navigations");
  assert.equal(s.siteDark(), false);
  s.tick(); await settled();
  assert.equal(s.siteDark(), true, "the black viewer is dark anyway");
  assert.equal(s.palette(), "dark");
  // Back to the feed with the browser's back button, then an async modal mounted inside <body>
  // after pushState's first frame (as X's React photo viewer does without mutating <html>/<body>).
  viewerOpen = false;
  s.popstate(); s.tick(); await settled();
  assert.equal(s.siteDark(), false);
  s.navigate(); s.tickFrame();
  assert.equal(s.siteDark(), false, "modal not mounted yet on pushState's first frame");
  viewerOpen = true;
  s.bodyChanges();
  assert.equal(s.siteDark(), true, "async modal mount inside <body> flips siteDark immediately before paint");
  s.tick(); await settled();
  assert.equal(s.resources().observers, 1, "transition observer disconnects after its window");
  s.escape();
  viewerOpen = false;
  s.bodyChanges();
  assert.equal(s.siteDark(), false, "modal unmount on Escape clears siteDark immediately before paint");
  s.tick(); await settled();
  // A click opening a small confirm dialog over a dark translucent backdrop without a route change
  // (even right after a previous route change) must NOT flip a light page to siteDark.
  s.popstate(); s.tickFrame();
  s.click();
  viewerOpen = true;
  s.bodyChanges();
  assert.equal(s.siteDark(), false, "click-only overlay without a route change keeps a light page inverted");
  s.tick(); await settled();
  assert.equal(s.siteDark(), false, "settling a click-only overlay still keeps the light page inverted");
  viewerOpen = false;
  viewerOpen = true;
  s.pageChanges(); s.tick(); await settled();
  assert.equal(s.siteDark(), true);
  // Rapid mutations after two immediate frames wait for the cooldown window instead of scanning every frame.
  viewerOpen = false;
  s.pageChanges(); s.tickFrame();
  assert.equal(s.siteDark(), false);
  viewerOpen = true;
  s.pageChanges(); s.tickFrame();
  assert.equal(s.siteDark(), true);
  viewerOpen = false;
  s.pageChanges(); s.pageChanges();
  assert.equal(s.pendingTimers(), 1, "third mutation in window uses only the cooldown timer, no new frame");
  s.tickFrame();
  assert.equal(s.siteDark(), true, "third mutation waits for cooldown");
  s.tick(); await settled();
  assert.equal(s.siteDark(), false, "trailing check picks up the late change");
  assert.deepEqual(s.localWrites, [{ "dark:example.com:dark": false }], "only the answer at load is kept for the next visit");
  // The check 2.5 s after load, made after the route has changed, isn't kept either.
  s.location.href = "https://example.com/status/1/photo/1";
  s.load(); await settled();
  assert.deepEqual(s.localWrites, [{ "dark:example.com:dark": false }]);
});

test("a photo viewer that turns dark after it is added is caught when the page settles", async () => {
  let viewerStyled = false;
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => chain(viewerStyled ? ["rgba(0, 0, 0, 0.9)"] : lightPage) });
  s.ready(); await settled();
  s.navigate(); s.tickFrame();
  s.bodyChanges(); s.tickFrame();
  assert.equal(s.siteDark(), false, "added, but its backdrop is still fading in or its stylesheet still loading");
  viewerStyled = true;
  s.tick(); await settled();
  assert.equal(s.siteDark(), true);
});

test("the second click of a double click on a photo doesn't hide its viewer from the check", async () => {
  let viewerOpen = false;
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => chain(viewerOpen ? ["rgba(0, 0, 0, 0.9)"] : lightPage) });
  s.ready(); await settled();
  s.click(); s.navigate(); s.tickFrame();
  s.click(2);
  viewerOpen = true;
  s.bodyChanges();
  assert.equal(s.siteDark(), true);
});

test("a dark site is dark again once a white panel opened by a click closes", async () => {
  let panelOpen = false;
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => chain(panelOpen ? lightPage : ["rgb(20, 20, 20)"]) });
  s.ready(); await settled();
  s.click(); panelOpen = true; s.bodyChanges();
  assert.equal(s.siteDark(), false, "the white panel is inverted");
  s.tick(); await settled();
  s.click(); panelOpen = false; s.bodyChanges();
  assert.equal(s.siteDark(), true);
});

test("our attributes come back if the page strips them, and our own writes don't set off a check", async () => {
  const s = content({ night: true, stored: { mode: "on" } }); await settled();
  s.ready();
  const silenced = s.silenced();
  assert.ok(silenced > 0, "records from our own writes are dropped");
  s.change({ palette: { newValue: "warm" } });
  assert.ok(s.silenced() > silenced, "a settings change drops its records too");
  assert.equal(s.pendingTimers(), 0);
  s.strip("data-eink"); assert.equal(s.palette(), "off");
  s.tick(); assert.equal(s.palette(), "warm");
});

test("each tab decides for itself: frames follow their own top page, not a stored answer", async () => {
  // Still loading, so it hasn't checked yet: another tab's answer must not leak in.
  const top = content({ night: true }); await settled();
  top.change({ "dark:example.com:dark": { newValue: true } }, "local");
  assert.equal(top.siteDark(), false, "another tab of the site on a dark view doesn't make this one dark");
  top.told(true);
  assert.equal(top.siteDark(), false, "what bg.js passes on to frames doesn't change the top page");
  const frame = content({ frame: true, night: true, local: { "dark:example.com:dark": true } }); await settled();
  frame.change({ "dark:example.com:dark": { newValue: true } }, "local");
  assert.equal(frame.flipsBack(), true, "a frame goes by neither the remembered answer nor another tab's");
  assert.deepEqual(frame.sent, ["eink-top"], "it asks its own top page as it starts");
  // The answer to that question can arrive after something newer the top page has told it.
  const late = content({ frame: true, night: true, topDark: true });
  late.told(false); await settled();
  assert.equal(late.flipsBack(), true, "the older answer is dropped");
});

test("bg.js passes a top page's answer to every frame in its own tab, and asks it for a frame", async () => {
  const s = background({ page: { site: "example.com", siteDark: true } });
  assert.equal(await s.send({ siteDark: true }, { tab: { id: 3 }, frameId: 0 }), null);
  assert.equal(await s.send({ siteDark: false }, { tab: { id: 3 }, frameId: 2 }), null);
  assert.equal(await s.send({ siteDark: false }, { frameId: 0 }), null);
  assert.deepEqual(s.tabMessages, [[3, { siteDark: true }]], "only from a tab's top page, and to that tab");
  assert.equal(await s.send("eink-top", { tab: { id: 4 }, frameId: 2 }), true);
  assert.deepEqual(s.tabMessages.at(-1), [4, "eink-ping", { frameId: 0 }]);
  assert.equal(await background().send("eink-top", { tab: { id: 4 }, frameId: 2 }), undefined, "a top page that can't answer");
});

test("the dark-site check puts our attribute back even if reading the page fails", async () => {
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => { throw new Error("odd page"); } }); await settled();
  assert.throws(() => s.ready(), /odd page/);
  assert.equal(s.palette(), "dark");
});

test("the page tells the popup its site and whether it is dark anyway", async () => {
  const s = content({ stored: { mode: "on" }, backgrounds: ["rgb(20, 20, 20)"] }); s.ready(); await settled();
  assert.deepEqual({ ...await s.ping() }, { site: "example.com", siteDark: true });
});

// An element in <body> with its box, its computed style, its attributes and the text in it.
const element = (name, [left, top, right, bottom], style = {}, { localName = "div", textContent = "" } = {}) => {
  const attributes = {};
  return { localName, id: "", classList: [name], attributes, textContent, getBoundingClientRect: () => ({ left, top, right, bottom }),
    style: { display: "block", visibility: "visible", opacity: "1", backdropFilter: "none", filter: "none", pointerEvents: "auto", ...style },
    getAnimations: () => [], getAttribute: key => attributes[key] ?? null, hasAttribute: key => key in attributes,
    setAttribute(key, value) { attributes[key] = value; }, removeAttribute(key) { delete attributes[key]; } };
};

test("a Debug capture reports the settings, the grid, large fixed layers and each change with its cause", async () => {
  const feed = { backgroundColor: "rgb(20, 20, 20)", localName: "main", id: "feed", classList: ["dark-ui", "wide", "tall", "extra"], parentElement: null };
  const fixed = (name, box, style = {}) => element(name, box, { position: "fixed", ...style });
  const elements = [feed, fixed("scrim", [0, 100, 1000, 900], { backgroundColor: "rgba(0, 0, 0, 0.5)", pointerEvents: "none" }),
    fixed("toast", [0, 0, 300, 100]), fixed("hidden", [0, 0, 1000, 800], { display: "none" }), fixed("offscreen", [1000, 0, 2000, 800])];
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => feed, elements }); await settled();
  s.ready();
  s.pageChanges([{ type: "attributes", attributeName: "class", target: { localName: "body" } }]); s.tick();
  // A copy out of the sandbox's realm, as the message to bg.js would be.
  const page = JSON.parse(JSON.stringify(await s.debug()));
  assert.deepEqual({ url: page.url, site: page.site, mode: page.mode, palette: page.palette, appearance: page.appearance, siteMode: page.siteMode,
    look: page.look, siteDark: page.siteDark, checked: page.checked, viewport: page.viewport, paint: page.paint },
    { url: "https://example.com/", site: "example.com", mode: "on", palette: "dark", appearance: "dark", siteMode: "default",
      look: "dark (site dark)", siteDark: true, checked: true, viewport: "1000×800 at 2x", paint: ["first-paint 76 ms"] });
  assert.equal(page.vote, "dark, 12 of 12 points dark");
  assert.deepEqual(page.points[0], [20, "main#feed.dark-ui.wide.tall"]);
  // Only layers over a quarter of the window that show: not the toast, the hidden one or the one off screen.
  assert.deepEqual(page.layers, ["div.scrim · 1000×700 · background rgba(0, 0, 0, 0.5) · marked as a backdrop · opacity 1 · click-through"]);
  assert.deepEqual(page.backgrounds, []);
  assert.deepEqual(page.timeline, ["1234 ms: e-ink dark", "1234 ms: check (page parsed): dark, 12 of 12 points dark",
    "1234 ms: e-ink dark (site dark)", "1234 ms: marked: 0 background photos to flip back, 1 backdrops to lighten",
    "1234 ms: check (page changed: class on <body>): dark, 12 of 12 points dark"]);
  // Reading the grid for a capture puts our attribute back, as every check does.
  assert.equal(s.palette(), "dark");
  // A frame doesn't answer: only the top page is captured.
  const frame = content({ frame: true }); await settled();
  assert.equal(await Promise.race([frame.debug(), settled().then(() => "no answer")]), "no answer");
});

test("a backdrop with a transition on its colour keeps its mark at every check", async () => {
  const scrim = element("scrim", [0, 100, 1000, 900], { position: "fixed" });
  // Chrome fades it between the page's own colour and eink.css's white, until the fade is finished.
  const target = () => "data-eink-scrim" in scrim.attributes ? "rgba(255, 255, 255, 0.5)" : "rgba(0, 0, 0, 0.5)";
  let shown = target(), others = 0;
  Object.defineProperty(scrim.style, "backgroundColor", { enumerable: true, get: () => shown });
  scrim.getAnimations = () => [{ transitionProperty: "opacity", finish: () => { others++; } },
    ...(shown === target() ? [] : [{ transitionProperty: "background-color", finish: () => { shown = target(); } }])];
  const s = content({ night: true, stored: { mode: "on" }, elements: [scrim] }); await settled();
  s.ready();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(scrim.attributes, { "data-eink-scrim": "0.50" });
    assert.equal(shown, "rgba(255, 255, 255, 0.5)", "white at once, not after a fade from the haze");
    s.pageChanges(); s.tick(); await settled();
  }
  assert.equal(others, 0, "the site's own fades are left alone");
});

test("each check marks photos drawn as stylesheet backgrounds and dark translucent backdrops, and unmarks what changed", async () => {
  const photo = element("photo", [0, 0, 400, 300], { backgroundImage: 'url("hero.jpg")' });
  const icon = element("icon", [0, 0, 24, 24], { backgroundImage: 'url("sprite.png")' });
  const texture = element("texture", [0, 0, 1000, 2000], { backgroundImage: 'url("paper.png")' });
  const gradient = element("gradient", [0, 0, 400, 300], { backgroundImage: "linear-gradient(red, blue)" });
  // A link wrapped over lines with a PDF icon behind it, as on Wikipedia, and a search field with a magnifier.
  const link = element("link", [0, 0, 660, 55], { backgroundImage: 'url("pdf.png")' }, { localName: "a", textContent: "Annual report (PDF)" });
  const search = element("search", [0, 0, 300, 50], { backgroundImage: 'url("magnifier.svg")' }, { localName: "input" });
  const scrim = element("scrim", [0, 100, 1000, 900], { position: "fixed" });
  // Marked, it shows eink.css's white instead of the page's own colour.
  let scrimColour = "rgba(0, 0, 0, 0.5)";
  Object.defineProperty(scrim.style, "backgroundColor", { enumerable: true,
    get: () => "data-eink-scrim" in scrim.attributes ? "rgba(255, 255, 255, 0.5)" : scrimColour });
  const veil = element("veil", [0, 0, 1000, 800], { position: "fixed", backgroundColor: "rgba(255, 255, 255, 0.7)" });
  const opaque = element("opaque", [0, 0, 1000, 800], { position: "fixed", backgroundColor: "rgb(0, 0, 0)" });
  const toast = element("toast", [0, 0, 300, 100], { position: "fixed", backgroundColor: "rgba(0, 0, 0, 0.8)" });
  const all = [photo, icon, texture, gradient, link, search, scrim, veil, opaque, toast];
  const marks = () => Object.fromEntries(all.map(el => [el.classList[0], { ...el.attributes }]));
  const body = { backgroundColor: "rgb(255, 255, 255)", localName: "body", id: "", classList: [], parentElement: null };
  const s = content({ night: true, stored: { mode: "on" }, pageAt: () => body, elements: all }); await settled();
  s.ready();
  // Icons stay with the page like text, and so do text and form fields with an image behind them and a
  // texture taller than two windows; light veils, opaque layers and small fixed panels aren't backdrops.
  const expected = { photo: { "data-eink-photo": "" }, icon: {}, texture: {}, gradient: {}, link: {}, search: {},
    scrim: { "data-eink-scrim": "0.50" }, veil: {}, opaque: {}, toast: {} };
  assert.deepEqual(marks(), expected);
  // The next check still sees the page's own backdrop under the mark.
  s.load();
  assert.deepEqual(marks(), expected);
  const page = JSON.parse(JSON.stringify(await s.debug()));
  assert.deepEqual(page.backgrounds, ["div.photo · 400×300 · marked as a photo · filter none", "div.icon · 24×24 · filter none",
    "div.texture · 1000×2000 · filter none", "a.link · 660×55 · filter none", "input.search · 300×50 · filter none"]);
  // The page changes them: the next check takes the marks off.
  photo.style.backgroundImage = "none";
  scrimColour = "rgba(0, 0, 0, 0)";
  s.pageChanges([{ type: "attributes", attributeName: "class", target: { localName: "body" } }]); s.tick();
  assert.deepEqual(marks().photo, {});
  assert.deepEqual(marks().scrim, {});
  // Frames mark their own, for a page that inverts them.
  const inFrame = element("photo", [0, 0, 400, 300], { backgroundImage: 'url("hero.jpg")' });
  const frame = content({ frame: true, night: true, stored: { mode: "on" }, elements: [inFrame] }); await settled();
  frame.ready();
  assert.deepEqual(inFrame.attributes, { "data-eink-photo": "" });
});

test("inactive pages skip DOM scans, theme checks, observers and marks, and clean up when switched off", async () => {
  const photo = element("photo", [0, 0, 400, 300], { backgroundImage: 'url("hero.jpg")' });
  const scrim = element("scrim", [0, 100, 1000, 900], { position: "fixed", backgroundColor: "rgba(0, 0, 0, 0.5)" });
  const s = content({ night: true, stored: { mode: "off" }, backgrounds: ["rgb(20, 20, 20)"], elements: [photo, scrim] });
  await settled();
  s.ready(); s.load(); s.navigate(); s.popstate(); s.pageChanges(); s.tick(); await settled();
  assert.equal(s.palette(), "off");
  assert.equal(s.siteDark(), false);
  assert.equal(s.filteredReads.length, 0, "no computed style reads while off");
  assert.deepEqual(s.localWrites, [], "no theme cache writes while off");
  assert.deepEqual(s.sent, [], "no messages to bg.js while off");
  assert.equal(s.pendingTimers(), 0);
  assert.equal(s.resources().observers, 0);
  assert.deepEqual(photo.attributes, {});
  assert.deepEqual(scrim.attributes, {});
  // Switching this site on live scans, detects dark theme, marks layers and attaches the observer.
  s.change({ on: { newValue: ["example.com"] } }); await settled();
  assert.equal(s.palette(), "dark");
  assert.equal(s.siteDark(), true);
  assert.equal(s.resources().observers, 1);
  assert.deepEqual(photo.attributes, { "data-eink-photo": "" });
  assert.deepEqual(scrim.attributes, { "data-eink-scrim": "0.50" });
  // Switching off removes every attribute, mark, timer and observer.
  s.navigate();
  s.change({ on: { newValue: [] } });
  assert.equal(s.palette(), "off");
  assert.equal(s.siteDark(), false);
  assert.equal(s.pendingTimers(), 0);
  assert.equal(s.resources().observers, 0);
  assert.deepEqual(photo.attributes, {});
  assert.deepEqual(scrim.attributes, {});
  // Inactive frames skip asking bg.js and marking photos until turned on.
  const inFrame = element("photo", [0, 0, 400, 300], { backgroundImage: 'url("hero.jpg")' });
  const frame = content({ frame: true, night: true, stored: { mode: "off" }, elements: [inFrame], topDark: false });
  await settled(); frame.ready();
  assert.deepEqual(frame.sent, []);
  assert.deepEqual(inFrame.attributes, {});
  frame.change({ on: { newValue: ["example.com"] } }); await settled();
  assert.deepEqual(frame.sent, ["eink-top"]);
  assert.deepEqual(inFrame.attributes, { "data-eink-photo": "" });
  // A fast page that finishes load before sync storage resolves still records a load check and delayed recheck.
  const fast = content({ night: true, stored: { mode: "on" }, backgrounds: [] });
  fast.ready(); fast.load(); await settled();
  const report = JSON.parse(JSON.stringify(await fast.debug()));
  assert.ok(report.timeline.some(event => /check \(load\):/.test(event)));
  assert.equal(fast.pendingTimers(), 1);
});

test("a site switched off stays as it is, live, and so do its frames", async () => {
  const off = content({ night: true, stored: { mode: "on", off: ["example.com"] } }); await settled();
  assert.equal(off.palette(), "off");
  const other = content({ night: true, stored: { mode: "on", off: ["other.example"] } }); await settled();
  assert.equal(other.palette(), "dark");
  other.change({ off: { newValue: ["other.example", "example.com"] } }); assert.equal(other.palette(), "off");
  other.change({ off: { newValue: ["other.example"] } }); assert.equal(other.palette(), "dark");
  other.change({ off: { oldValue: ["other.example"] } }); assert.equal(other.palette(), "dark", "a removed list switches nothing off");
  const bad = content({ night: true, stored: { off: "example.com" } }); await settled();
  assert.equal(bad.palette(), "dark", "a list that isn't one is ignored");
  // A frame goes by the page it is in, not by its own address.
  const frame = content({ frame: true, night: true, stored: { off: ["example.com"] } }); await settled();
  assert.equal(frame.flipsBack(), false);
  const ownHost = content({ frame: true, night: true, stored: { off: ["widget.example"] } }); await settled();
  assert.equal(ownHost.flipsBack(), true);
});

test("site choices override every default and follow the top page until reset", async () => {
  for (const mode of ["off", "on", "auto"]) {
    const stored = { mode, on: ["example.com"], off: ["widget.example"] };
    const page = content({ stored, backgrounds: [] }), frame = content({ stored, frame: true });
    await settled();
    assert.equal((await page.debug()).siteMode, "on");
    for (const night of [false, true, false]) {
      page.setNight(night); frame.setNight(night);
      assert.equal(page.palette(), "dark");
      assert.equal(frame.flipsBack(), true);
    }
    for (const target of [page, frame]) target.change({ on: { newValue: [] }, off: { newValue: ["example.com"] } });
    page.setNight(true); frame.setNight(true);
    assert.equal(page.palette(), "off");
    assert.equal(frame.flipsBack(), false);
    for (const target of [page, frame]) target.change({ off: { newValue: [] } });
    assert.equal(page.palette(), mode === "off" ? "off" : "dark");
    assert.equal(frame.flipsBack(), mode !== "off");
  }
});

test("popup shows the defaults and the state right now", async () => {
  const s = popup({ page: { site: "example.com" } });
  assert.equal(s.ids["#controls"].disabled, true);
  await settled();
  assert.equal(s.ids["#controls"].disabled, false);
  assert.equal(s.selected("mode"), "auto"); assert.equal(s.selected("palette"), "dark");
  assert.equal(s.caption(), "Off · Auto (light mode)");
  s.setNight(true);
  assert.equal(s.caption(), "Dark e-ink · Auto (dark mode)");
  assert.equal(s.ids["#theme-note"].hidden, true);
});

test("popup saves the palette independently of the default", async () => {
  const s = popup({ page: { site: "example.com" } }); await settled();
  await s.choose("mode", "off");
  await s.choose("palette", "warm");
  assert.equal(s.root.dataset.palette, "warm"); assert.equal(s.caption(), "Off · Default");
  await s.choose("mode", "on");
  assert.equal(s.caption(), "Warm paper · Default");
  assert.deepEqual(s.writes, [{ mode: "off" }, { palette: "warm" }, { mode: "on" }]);
});

test("popup shows a note when this site's own dark theme was detected", async () => {
  const dark = popup({ night: true, page: { site: "example.com", siteDark: true } }); await settled();
  assert.equal(dark.ids["#theme-note"].hidden, false);
  const light = popup({ page: { site: "example.com", siteDark: false } }); await settled();
  assert.equal(light.ids["#theme-note"].hidden, true);
  const blocked = popup(); await settled();
  assert.equal(blocked.ids["#theme-note"].hidden, true);
});

test("popup can turn just this site on, move it between lists and forget it", async () => {
  const stored = { mode: "off", off: ["a.example"], on: ["b.example"] };
  const s = popup({ page: { site: "example.com", siteDark: true }, stored }); await settled();
  assert.equal(s.ids["#site-row"].disabled, false); assert.equal(s.ids["#site-name"].textContent, "example.com");
  assert.equal(s.selected("site"), "default");
  await s.choose("site", "on");
  assert.equal(s.selected("mode"), "off"); assert.equal(s.caption(), "Dark e-ink · On for this site");
  assert.equal(s.ids["#theme-note"].hidden, false);
  await s.choose("site", "off");
  assert.equal(s.caption(), "Off for this site"); assert.equal(s.ids["#theme-note"].hidden, true);
  await s.choose("site", "default");
  assert.equal(s.selected("site"), "default"); assert.equal(s.caption(), "Off · Default");
  assert.deepEqual(JSON.parse(JSON.stringify(s.writes)), [
    { off: ["a.example"], on: ["b.example", "example.com"] },
    { off: ["a.example", "example.com"], on: ["b.example"] },
    { off: ["a.example"], on: ["b.example"] }
  ]);
});

test("a failed site save restores the old exclusion and the effective status", async () => {
  const s = popup({ page: { site: "example.com" }, stored: { mode: "on", off: ["example.com"] }, saveFails: true });
  await settled();
  assert.equal(s.selected("site"), "off");
  await s.choose("site", "on");
  assert.equal(s.selected("site"), "off"); assert.equal(s.caption(), "Off for this site");
  assert.match(s.ids["#status"].textContent, /Could not save/);
});

test("popup re-injects E-ink into already-open web tabs after reload, and stays disabled on restricted pages", async () => {
  const recovered = popup({ url: "https://x.com/home", injectPage: { site: "x.com", siteDark: false }, stored: { mode: "off", on: ["x.com"] } });
  await settled();
  assert.equal(recovered.injected.length, 2, "injects eink.css and settings.js+content.js");
  assert.equal(recovered.ids["#site-row"].disabled, false);
  assert.equal(recovered.ids["#site-name"].textContent, "x.com");
  assert.equal(recovered.selected("site"), "on");
  await recovered.choose("site", "off");
  assert.equal(recovered.caption(), "Off for this site");
  const chromePage = popup({ url: "chrome://extensions/" }); await settled();
  assert.equal(chromePage.injected.length, 0, "does not attempt injection on chrome:// pages");
  assert.equal(chromePage.ids["#site-row"].disabled, true);
  assert.match(chromePage.caption(), /Chrome doesn't let extensions change this page/);
  const blocked = popup({ url: "https://chromewebstore.google.com/", injectFails: true }); await settled();
  assert.equal(blocked.ids["#site-row"].disabled, true); assert.equal(blocked.selected("site"), undefined);
  assert.match(blocked.caption(), /Chrome doesn't let extensions change this page/);
  const local = popup({ page: { site: "", siteDark: false } }); await settled();
  assert.equal(local.ids["#site-row"].disabled, true); assert.match(local.caption(), /no site name/);
});

test("popup reverts the choice and says so when saving fails", async () => {
  const s = popup({ saveFails: true }); await settled();
  await s.choose("palette", "warm");
  assert.equal(s.selected("palette"), "dark");
  assert.match(s.ids["#status"].textContent, /Could not save/);
});

test("popup saves one choice at a time, and a failed older save doesn't undo a newer choice", async () => {
  const held = [];
  const s = popup({ held }); await settled();
  s.choose("mode", "on"); s.choose("mode", "off"); await settled();
  assert.equal(held.length, 1, "the second save waits for the first");
  held[0].reject(); await settled();
  assert.equal(s.selected("mode"), "off", "the newer choice stays on screen");
  assert.equal(s.ids["#status"].textContent, "");
  held[1].reject(); await settled();
  assert.equal(s.selected("mode"), "auto", "when that fails too, the popup shows what is saved");
  assert.match(s.ids["#status"].textContent, /Could not save/);
  s.choose("mode", "on"); await settled(); held[2].resolve(); await settled();
  s.choose("mode", "off"); await settled(); held[3].reject(); await settled();
  assert.equal(s.selected("mode"), "on", "the last save that worked");
  assert.deepEqual(s.writes, [{ mode: "on" }]);
});

test("popup stays disabled when the settings cannot be loaded", async () => {
  const s = popup({ loadFails: true }); await settled();
  assert.equal(s.ids["#controls"].disabled, true);
  assert.match(s.ids["#status"].textContent, /Could not load/);
});

test("light.js makes every form of the colour-scheme query read light, and rewriting twice changes nothing", () => {
  const s = light();
  for (const [query, expected] of [
    ["(prefers-color-scheme: dark)", "(width < 0px)"],
    ["(prefers-color-scheme: light)", "(width >= 0px)"],
    ["( Prefers-Color-Scheme :DARK )", "(width < 0px)"],
    ["screen and (prefers-color-scheme: dark)", "screen and (width < 0px)"],
    ["not screen and (prefers-color-scheme: light)", "not screen and (width >= 0px)"],
    ["not (prefers-color-scheme: dark)", "not (width < 0px)"],
    ["(min-width: 600px) or (prefers-color-scheme: dark)", "(min-width: 600px) or (width < 0px)"],
    ["(prefers-color-scheme: dark), print", "(width < 0px), print"],
    ["(min-width: 600px)", "(min-width: 600px)"]
  ]) {
    s.matchMedia(query); assert.equal(s.queries.at(-1), expected, query);
    s.matchMedia(expected); assert.equal(s.queries.at(-1), expected, `${query} again`);
  }
});

test("light.js rewrites the dark-mode rules of readable stylesheets, nested and imported, once", () => {
  const imported = { cssRules: [{ media: { mediaText: "(prefers-color-scheme: dark)" }, cssRules: [] }] };
  const sheet = { cssRules: [
    { media: { mediaText: "(prefers-color-scheme: dark)" }, cssRules: [] },
    { cssRules: [{ media: { mediaText: "print and (prefers-color-scheme: light)" }, cssRules: [] }] },
    { media: { mediaText: "all" }, styleSheet: imported },
    { selectorText: "body" }
  ] };
  const s = light({ sheets: [sheet] });
  s.listeners.DOMContentLoaded();
  assert.equal(sheet.cssRules[0].media.mediaText, "(width < 0px)");
  assert.equal(sheet.cssRules[1].cssRules[0].media.mediaText, "print and (width >= 0px)");
  assert.equal(imported.cssRules[0].media.mediaText, "(width < 0px)");
  sheet.cssRules[0].media.mediaText = "(prefers-color-scheme: dark)";
  s.listeners.load();
  assert.equal(sheet.cssRules[0].media.mediaText, "(prefers-color-scheme: dark)", "a sheet is walked once; later rules come through the hooks");
});

test("light.js rewrites rules that scripts add later, and media attributes as they arrive", () => {
  const s = light();
  const sheet = new s.sandbox.CSSStyleSheet();
  assert.equal(sheet.insertRule("@media (prefers-color-scheme: dark) { a { color: red } }", 0), "@media (width < 0px) { a { color: red } }");
  assert.equal(sheet.replaceSync("@media (prefers-color-scheme: light) { b {} }"), "@media (width >= 0px) { b {} }");
  assert.equal(new s.sandbox.CSSGroupingRule().insertRule("a { color: red }"), "a { color: red }");
  const attributes = { media: "(prefers-color-scheme: dark)" };
  s.added({ nodeType: 1, localName: "source", matches: () => true, getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; } });
  assert.equal(attributes.media, "(width < 0px)");
});

test("light.js replaces a stylesheet it can't read with a rewritten copy, resolving its URLs", () => {
  const s = light();
  const link = new s.sandbox.HTMLLinkElement("https://cdn.example/css/site.css");
  s.sandbox.document.styleSheets.push({ ownerNode: link, get cssRules() { throw new Error("SecurityError"); } });
  s.listeners.DOMContentLoaded();
  const { id, url } = JSON.parse(s.events[0].detail);
  assert.equal(url, "https://cdn.example/css/site.css");
  s.listeners["eink-light-css"]({ detail: JSON.stringify({ id: 99, text: "@media (prefers-color-scheme: dark) {}" }) });
  assert.equal(s.inserted.length, 0, "an answer to nothing it asked is ignored");
  s.listeners["eink-light-css"]({ detail: JSON.stringify({ id, text:
    '@import "base.css"; @media (prefers-color-scheme: dark) { body { background: url(img/bg.png) } i { background: url("data:image/png;base64,AA") } }' }) });
  assert.equal(s.inserted[0].textContent,
    '@import "https://cdn.example/css/base.css"; @media (width < 0px) { body { background: url("https://cdn.example/css/img/bg.png") } i { background: url("data:image/png;base64,AA") } }');
  assert.equal(link.sheet.disabled, true);
});

test("light.js keeps a copy to the original's media, and leaves alternate and disabled stylesheets alone", () => {
  const s = light();
  const link = (href, extra) => Object.assign(new s.sandbox.HTMLLinkElement(href), { rel: "stylesheet", media: "" }, extra);
  const blocked = (ownerNode, disabled = false) => ({ ownerNode, disabled, get cssRules() { throw new Error("SecurityError"); } });
  const print = link("https://cdn.example/print.css", { media: "print" });
  s.sandbox.document.styleSheets.push(blocked(print), blocked(link("https://cdn.example/alt.css", { rel: "alternate stylesheet" })),
    blocked(link("https://cdn.example/off.css"), true));
  s.listeners.DOMContentLoaded();
  const asked = s.events.map(event => JSON.parse(event.detail));
  assert.deepEqual(asked.map(({ url }) => url), ["https://cdn.example/print.css"]);
  s.listeners["eink-light-css"]({ detail: JSON.stringify({ id: asked[0].id, text: "@media (prefers-color-scheme: dark) {}" }) });
  assert.equal(s.inserted[0].media, "print");
});

test("content.js relays only stylesheets the page links to and can't read, and only a few", async () => {
  const blocked = { get cssRules() { throw new Error("SecurityError"); } };
  const s = content({ fetched: "@media (prefers-color-scheme: dark) {}", links: [
    { href: "https://cdn.example/site.css", sheet: blocked }, { href: "https://example.com/own.css", sheet: { cssRules: [] } }] });
  assert.equal(await s.relay("https://cdn.example/site.css"), "@media (prefers-color-scheme: dark) {}");
  assert.equal(await s.relay("https://example.com/own.css"), "", "a sheet the page can read needs no copy");
  assert.equal(await s.relay("http://192.168.1.1/status.css"), "", "a URL the page doesn't link as a stylesheet");
  assert.deepEqual(s.sent.map(message => message.fetchCSS), ["https://cdn.example/site.css"]);
  for (let i = 0; i < 25; i++) await s.relay("https://cdn.example/site.css");
  assert.equal(s.sent.length, 20, "at most 20 a page");
});

test("bg.js registers light.js except on excluded sites, or only for explicit On sites under Default Off", async () => {
  // location.hostname gives an IPv6 address in brackets; a host can hold an underscore.
  const s = background({ stored: { mode: "auto", off: ["example.com", "[::1]", "my_host.example", "bad host/*", "a*b.example", "[::1]/*", 42] } });
  s.listeners.installed(); await settled();
  assert.deepEqual(s.calls, [["unregister", { ids: ["light"] }], ["register", [{ id: "light", matches: ["<all_urls>"],
    excludeMatches: ["*://example.com/*", "*://[::1]/*", "*://my_host.example/*"], js: ["light.js"], css: ["light.css"], runAt: "document_start", allFrames: true,
    matchOriginAsFallback: true, world: "MAIN" }]]]);
  const off = background({ stored: { mode: "off" } });
  off.listeners.startup(); await settled();
  assert.deepEqual(off.calls, [["unregister", { ids: ["light"] }]]);
  const on = ["example.com", "[::1]", "my_host.example", "bad/*", 42];
  const pinned = background({ stored: { mode: "off", on } });
  pinned.listeners.changed({ on: { newValue: on } }, "sync"); await settled();
  assert.deepEqual(pinned.calls.at(-1)[1][0].matches, ["*://example.com/*", "*://[::1]/*", "*://my_host.example/*"]);
  const live = background();
  live.listeners.changed({ palette: { newValue: "warm" } }, "sync"); await settled();
  assert.equal(live.calls.length, 0, "the palette doesn't change what is registered");
  live.listeners.changed({ off: { newValue: [] } }, "sync"); await settled();
  assert.equal(live.calls.at(-1)[0], "register");
});

test("bg.js fetches stylesheets without cookies and hands back only CSS with dark-mode rules", async () => {
  const dark = "@media (prefers-color-scheme: dark) { body { background: #000 } }";
  const ok = background({ response: css(dark) });
  assert.equal(await ok.ask("https://cdn.example/site.css"), dark);
  assert.deepEqual(ok.fetches, [["https://cdn.example/site.css", { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" }]]);
  assert.equal(await background({ response: css(dark, "application/json") }).ask("https://api.example/me"), "");
  assert.equal(await background({ response: css(dark, "text/html") }).ask("https://mail.example/inbox"), "");
  assert.equal(await background({ response: css("body { color: red }") }).ask("https://cdn.example/plain.css"), "", "nothing to rewrite");
  assert.equal(await background({ response: css(dark, "text/css", { "content-length": "9000000" }) }).ask("https://cdn.example/huge.css"), "");
  assert.equal(await background({ response: { ...css(dark), ok: false } }).ask("https://cdn.example/missing.css"), "");
  const local = background({ response: css(dark) });
  assert.equal(await local.ask("file:///Users/someone/notes.css"), "");
  assert.equal(await local.ask("chrome-extension://abc/x.css"), "");
  assert.equal(local.fetches.length, 0);
  assert.equal(await background({ response: css(dark) }).ask("https://cdn.example/site.css", {}), null, "only pages' content scripts may ask");
});

test("bg.js stops reading a stylesheet past 2 MB, even without a Content-Length", async () => {
  let pulled = 0, cancelled = false;
  const endless = { [Symbol.asyncIterator]: () => ({
    next: async () => { pulled++; return { value: new Uint8Array(1_000_000), done: false }; },
    return: async () => { cancelled = true; return { done: true }; } }) };
  const s = background({ response: { ...css("@media (prefers-color-scheme: dark) {}"), body: endless } });
  assert.equal(await s.ask("https://cdn.example/endless.css"), "");
  assert.equal(pulled, 3, "read up to the first chunk past the cap");
  assert.equal(cancelled, true, "and the download is cancelled");
});

test("bg.js fetches nothing from this computer or its network for a page that isn't there itself", async () => {
  const dark = "@media (prefers-color-scheme: dark) {}";
  const s = background({ response: css(dark) });
  const from = url => ({ tab: { id: 1 }, frameId: 0, url });
  for (const url of ["http://localhost:3000/a.css", "http://127.0.0.1/a.css", "http://0.0.0.0/a.css", "http://10.1.2.3/a.css",
    "http://172.16.0.1/a.css", "http://172.31.255.1/a.css", "http://192.168.1.1/status.css", "http://169.254.169.254/a.css",
    "http://100.64.0.1/a.css", "http://100.127.0.1/a.css", "http://[::1]/a.css", "http://[fd12::1]/a.css", "http://[fe80::1]/a.css",
    "http://[::ffff:127.0.0.1]/a.css", "http://router/a.css", "http://nas.local/a.css", "http://printer.lan/a.css", "http://app.localhost/a.css"]) {
    assert.equal(await s.ask(url, from("https://example.com/")), "", url);
  }
  assert.equal(s.fetches.length, 0);
  for (const url of ["http://172.32.0.1/a.css", "http://100.128.0.1/a.css", "http://11.0.0.1/a.css", "https://cdn.example/a.css", "http://[2001:db8::1]/a.css"]) {
    assert.equal(await s.ask(url, from("https://example.com/")), dark, `${url} is public`);
  }
  assert.equal(await s.ask("http://192.168.1.20/site.css", from("http://192.168.1.20:8080/")), dark, "a page on the network itself can");
  assert.equal(await s.ask("http://localhost:5173/site.css", from("http://localhost:3000/")), dark);
});

test("bg.js keeps the newest 20 Debug captures with their screenshots, and counts them on the badge while Debug is on", async () => {
  const local = { debug: "on" };
  for (let id = 1; id <= 20; id++) Object.assign(local, { [`capture:${id}`]: { id }, [`shot:${id}`]: "data:image/jpeg;base64," });
  const report = { url: "https://example.com/inbox", look: "dark" };
  const s = background({ local, report });
  assert.equal(await s.send({ capture: 5 }, {}), true);
  const ids = () => Object.keys(s.local).filter(key => key.startsWith("capture:")).map(key => Number(key.slice(8))).sort((a, b) => a - b);
  assert.equal(ids().length, 20);
  assert.ok(!("capture:1" in s.local) && !("shot:1" in s.local), "the oldest goes, with its screenshot");
  assert.ok("shot:2" in s.local);
  const newest = ids().at(-1);
  // A tab in the background gets no screenshot; the page's own report is kept as it came.
  assert.deepEqual(s.local[`capture:${newest}`], { id: newest, url: "https://example.com/inbox", page: report, shot: false });
  assert.deepEqual(s.tabMessages.at(-1), [5, "eink-debug", { frameId: 0 }]);
  // The shortcut takes a capture the same way, and turns Debug on.
  s.local.debug = "off";
  s.listeners.command("capture", { id: 6, windowId: 1, active: false, url: "https://example.com/other" }); await settled();
  assert.equal(s.local.debug, "on");
  assert.deepEqual(s.tabMessages.at(-1), [6, "eink-debug", { frameId: 0 }]);
  // The badge counts what is kept, ignores the note, and empties with Debug off.
  s.listeners.changed({ [`capture:${newest}`]: { newValue: {} } }, "local"); await settled();
  assert.deepEqual(s.badges, ["20"]);
  s.listeners.changed({ "debug-note": { newValue: "x" } }, "local"); await settled();
  assert.deepEqual(s.badges, ["20"], "a note changes no count");
  s.local.debug = "off"; s.listeners.changed({ debug: { newValue: "off" } }, "local"); await settled();
  assert.deepEqual(s.badges, ["20", ""]);
  // A page E-ink can't run on is still captured, with only its address.
  const blocked = background({});
  assert.equal(await blocked.send({ capture: 9 }, {}), true);
  const [key] = Object.keys(blocked.local).filter(name => name.startsWith("capture:"));
  assert.equal(blocked.local[key].url, "https://example.com/");
  assert.equal(blocked.local[key].page ?? null, null);
});
