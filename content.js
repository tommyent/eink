// eink.css is always injected but only applies while <html> carries data-eink="warm|dark" (the top
// page) or data-eink-frame (a frame inside an inverted page).
(() => {
if (!chrome.runtime?.id || window.__eink) return;
window.__eink = true;
const controller = new AbortController();
const { signal } = controller;
const storageChanges = chrome.storage.onChanged, messages = chrome.runtime.onMessage;
let stopped = false, observer = null, transition = null, frame = 0, paintFrame = 0, pending = 0, loadedCheck = 0, transitionTimer = 0, layerTimer = 0;
let burst = 0, queued = "", checkedFrame = false, dirty = "", routed = false, sawTransition = false, darkView = false, transitionUntil = 0;
function alive() {
  if (stopped) return false;
  if (chrome.runtime?.id) return true;
  stopped = true;
  observer?.disconnect();
  transition?.disconnect();
  controller.abort();
  cancelAnimationFrame(frame);
  cancelAnimationFrame(paintFrame);
  clearTimeout(pending);
  clearTimeout(loadedCheck);
  clearTimeout(transitionTimer);
  clearTimeout(layerTimer);
  // Chrome can reject listener removal after reload, even through the saved event objects.
  for (const [event, listener] of [[storageChanges, onStorage], [messages, onMessage]]) {
    try { event.removeListener(listener); } catch {}
  }
  return false;
}

// What E-ink did here and when, for the popup's Debug captures: in milliseconds since the
// navigation started, as paint timings are. It keeps the first 20 events, where flashes happen, and the last 40.
const timeline = [];
const note = text => { timeline.push(`${Math.round(performance.now())} ms: ${text}`); if (timeline.length > 60) timeline.splice(20, 1); };

const settings = { ...defaults };
const night = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
// The filter goes on the top page only: it already covers every frame drawn inside it.
const isTop = window === window.top;
const hostOf = origin => { try { return new URL(origin).hostname; } catch { return ""; } };
// A frame belongs to the top page's site, which a cross-origin frame can only learn from ancestorOrigins.
const ancestors = location.ancestorOrigins ?? [];
const site = isTop ? location.hostname : hostOf(ancestors[ancestors.length - 1]);

// Whether the site is dark anyway. The answer a top page gets when it loads is remembered per site
// and appearance, so the next visit starts right. Frames follow their own top page live, through
// bg.js, not the remembered answer, which another tab of the site may have written.
const alreadyLoaded = document.readyState === "complete" && performance.getEntriesByType("navigation")?.[0]?.loadEventEnd > 0;
let siteDark = false, shown = "off", active = false, missed = alreadyLoaded ? "load" : null, asked = false;
const darkKey = () => `dark:${site}:${night.matches ? "dark" : "light"}`;
const cache = {}, reads = {}, checked = new Set();
const readCache = key => reads[key] ??= chrome.storage.local.get(key).then(values => { if (alive()) cache[key] = values[key]; }, () => {});

// The page's own changes to <html> and <body> make us check again (below). Our own writes go
// through here, which drops the records they leave, so they can't set that off.
const quietly = write => { write(); observer?.takeRecords(); };

function apply(values = {}, initial = false) {
  if (!alive()) return;
  for (const key in defaults) if (key in values) settings[key] = values[key] ?? defaults[key];
  const wasActive = active;
  active = isActive(settings.mode, siteMode(settings, site), night.matches);
  const hadStale = initial && !active && (isTop ? root.getAttribute("data-eink") !== null : root.getAttribute("data-eink-frame") !== null);
  const palette = settings.palette === "warm" ? "warm" : "dark";
  quietly(() => {
    if (!isTop) {
      // Dark inverts a light page, Warm inverts a dark one.
      if (active && (palette === "dark") !== siteDark) root.setAttribute("data-eink-frame", palette);
      else root.removeAttribute("data-eink-frame");
      return;
    }
    if (!active) { root.removeAttribute("data-eink"); root.removeAttribute("data-site-dark"); }
    else {
      if (root.getAttribute("data-eink") !== palette) root.setAttribute("data-eink", palette);
      root.toggleAttribute("data-site-dark", siteDark);
    }
  });
  const look = active ? palette + (siteDark ? " (site dark)" : "") : "off";
  if (isTop && look !== shown) note(`e-ink ${shown = look}`);
  if (active && !wasActive) {
    watch();
    askTop();
    if (missed || (!initial && document.readyState !== "loading")) {
      const why = initial ? missed : "enabled", wasLoad = initial && missed === "load" && !alreadyLoaded;
      missed = null;
      detectSiteTheme(why, initial);
      markLayers();
      if (wasLoad) {
        clearTimeout(loadedCheck);
        loadedCheck = setTimeout(() => { detectSiteTheme("2.5 s after load"); markLayers(); }, 2500);
      }
    } else recall();
  } else if (!active && (wasActive || hadStale)) {
    observer?.disconnect();
    stopTransition();
    cancelAnimationFrame(frame); frame = 0;
    clearTimeout(pending); pending = 0;
    clearTimeout(loadedCheck); loadedCheck = 0;
    burst = 0; queued = "";
    clearMarks(hadStale);
  }
}

// A top page tells its frames whenever its answer changes; bg.js passes it to every frame in the tab.
function decide(dark) {
  if (!alive()) return;
  const changed = dark !== siteDark;
  siteDark = dark;
  if (active) apply();
  if (changed && isTop && active) chrome.runtime.sendMessage({ siteDark }).catch(alive);
}

// A top page starts from the remembered answer, unless it has already checked for itself.
function recall() {
  if (!alive() || !active || !isTop) return;
  const key = darkKey();
  readCache(key).then(() => {
    if (!alive() || !active || key !== darkKey() || checked.has(key) || typeof cache[key] !== "boolean") return;
    note(`remembered: a ${cache[key] ? "dark" : "light"} site`);
    decide(cache[key]);
  });
}

// Computed colours come as rgb(), oklch(), oklab(), color() and more: a 1 x 1 canvas turns any of
// them into sRGB and alpha (0 to 255). One it can't read stays transparent.
let paint;
function rgba(colour) {
  paint ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = "transparent";
  paint.fillStyle = colour;
  paint.fillRect(0, 0, 1, 1);
  return paint.getImageData(0, 0, 1, 1).data;
}

// light.js gives most sites their light design; a dark theme saved on the site itself stays dark
// and needs other filters (eink.css). Computed styles ignore our filter. points gets each grid
// point's lightness and the element whose background decided it.
function pageIsDark(points = []) {
  const scheme = document.querySelector('meta[name="color-scheme"]')?.content.trim().toLowerCase();
  if (scheme === "dark" || scheme === "only dark") return true;
  if (root.classList.contains("dark") || document.body?.classList.contains("dark")) return true;
  // Vote on a 4 x 3 grid with the first opaque background behind each point, or Chrome's white
  // canvas if there is none, so one dark player or banner can't decide for the whole page.
  let dark = 0;
  for (let row = 1; row <= 3; row++) for (let col = 1; col <= 4; col++) {
    let lightness = 255, found = null;
    for (let el = document.elementFromPoint(innerWidth * col / 5, innerHeight * row / 4); el; el = el.parentElement) {
      const [r, g, b, a] = rgba(getComputedStyle(el).backgroundColor);
      if (a > 128) { lightness = 0.2126 * r + 0.7152 * g + 0.0722 * b; found = el; break; }
    }
    points.push([Math.round(lightness), found]);
    if (lightness < 100) dark++;
  }
  return dark > 6;
}
const verdict = (dark, points) => `${dark ? "dark" : "light"}, ${points.length
  ? `${points.filter(([lightness]) => lightness < 100).length} of 12 points dark` : "from the page's color-scheme or dark class"}`;

// A backdrop with a CSS transition on its colour would fade between the page's own colour and our
// white each time we take the mark off or put it on: skip to the end of that fade.
function skipFades(layers) {
  for (const el of layers) for (const fade of el.getAnimations()) if (fade.transitionProperty === "background-color") fade.finish();
}

// Reads the page's own colours: our white canvas and filters all key off data-eink.
function measure(points) {
  const palette = root.getAttribute("data-eink");
  let dark;
  quietly(() => {
    root.removeAttribute("data-eink");
    skipFades(marked["data-eink-scrim"].keys());
    try { dark = pageIsDark(points); } finally { if (palette) root.setAttribute("data-eink", palette); }
    skipFades(marked["data-eink-scrim"].keys());
  });
  return dark;
}

// The part of an element's box inside the window, as [width, height].
const inWindow = box => [Math.min(box.right, innerWidth) - Math.max(box.left, 0), Math.min(box.bottom, innerHeight) - Math.max(box.top, 0)];

// Photos drawn as background images from a stylesheet, and dimming backdrops: eink.css can't select
// either by computed style, so each check marks them. A photo (data-eink-photo) is an element with
// no text in it, flipped back like an <img>, so its text would flip with it: a link or a list item
// with an icon behind it (Wikipedia's PDF links) stays with the page, and so does a form field, an
// icon under 48 px, and anything taller than two windows, more likely a texture behind the page. A
// dark translucent layer fixed over a quarter of the window or more, a menu's or dialog's backdrop,
// inverts into a light haze: data-eink-scrim holds its alpha, and where the page is inverted it turns
// white at that alpha, which dims what is under it once inverted. One that is hidden at a check is
// marked at the next.
let marked = { "data-eink-photo": new Map(), "data-eink-scrim": new Map() }, counted = "0 0";
const fields = new Set(["input", "textarea", "select", "button"]);
function clearMarks(stale = false) {
  for (const name in marked) {
    for (const el of marked[name].keys()) el.removeAttribute(name);
    marked[name].clear();
    if (stale) for (const el of document.querySelectorAll(`[${name}]`)) el.removeAttribute(name);
  }
  counted = "0 0";
}
function markLayers() {
  if (!alive() || !active) return;
  const found = { "data-eink-photo": new Map(), "data-eink-scrim": new Map() };
  // A marked backdrop shows our white: take the mark off to read the page's own colour.
  for (const el of marked["data-eink-scrim"].keys()) el.removeAttribute("data-eink-scrim");
  skipFades(marked["data-eink-scrim"].keys());
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (style.backgroundImage.includes("url(")) {
      if (fields.has(el.localName) || el.textContent.trim()) continue;
      const { left, top, right, bottom } = el.getBoundingClientRect();
      if (right - left >= 48 && bottom - top >= 48 && bottom - top <= 2 * innerHeight) found["data-eink-photo"].set(el, "");
    } else if (style.position === "fixed") {
      const [r, g, b, a] = rgba(style.backgroundColor);
      if (a < 13 || a === 255 || 0.2126 * r + 0.7152 * g + 0.0722 * b >= 100) continue;
      const [width, height] = inWindow(el.getBoundingClientRect());
      if (width > 0 && height > 0 && width * height >= innerWidth * innerHeight / 4) found["data-eink-scrim"].set(el, (a / 255).toFixed(2));
    }
  }
  for (const name in found) {
    for (const el of marked[name].keys()) if (!found[name].has(el)) el.removeAttribute(name);
    for (const [el, value] of found[name]) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  marked = found;
  skipFades(found["data-eink-scrim"].keys());
  const photos = found["data-eink-photo"].size, scrims = found["data-eink-scrim"].size;
  if (isTop && `${photos} ${scrims}` !== counted) note(`marked: ${photos} background photos to flip back, ${scrims} backdrops to lighten`);
  counted = `${photos} ${scrims}`;
}

// remember: this is how the site looks as a page loads, worth keeping for the next visit. A check
// after an in-page route change or a theme switch only decides the page as it is now: a dark
// photo viewer over a light feed mustn't make the site start dark next time. The check 2.5 s
// after load counts only if the page is still on the address it loaded with. why: what set it off.
const loadedAt = location.href;
function detectSiteTheme(why, remember = true) {
  // Chrome's PDF viewer is dark around a white page: invert it like any light page.
  if (!alive() || !active || !isTop || document.contentType === "application/pdf") return;
  const points = [];
  const dark = measure(points);
  note(`check (${why}): ${verdict(dark, points)}`);
  const key = darkKey();
  checked.add(key);
  darkView = dark;
  decide(dark);
  if (!remember || location.href !== loadedAt) return;
  readCache(key).then(() => {
    if (!alive() || cache[key] === dark) return;
    cache[key] = dark;
    chrome.storage.local.set({ [key]: dark }).catch(alive);
  });
}

// Single-page apps such as X change routes and mount full-view modals asynchronously inside <body>,
// or rewrite <html>'s attributes. Check before paint so overlays and route changes don't flash:
// during a brief transition window after navigation/click/Escape, watch <body> for added/removed
// elements and check in the microtask (at most once per frame) before Chrome paints.
function stopTransition() {
  transition?.disconnect();
  cancelAnimationFrame(paintFrame); paintFrame = 0;
  clearTimeout(transitionTimer); transitionTimer = 0;
  clearTimeout(layerTimer); layerTimer = 0;
  checkedFrame = false; dirty = ""; routed = false; sawTransition = false; transitionUntil = 0;
}
// A click or Escape alone can't make a light view dark: a small white dialog over a dark backdrop
// would turn bright. It can end a dark view, and go back to it when what covered it closes.
function checkTransition(why) {
  if (!routed && !siteDark && !darkView) return;
  const before = darkView;
  detectSiteTheme(why, false);
  if (!routed) darkView = before;
}
function checkBeforePaint(why) {
  if (!alive() || !active || !isTop || document.readyState === "loading") return;
  sawTransition = true;
  if (!checkedFrame) {
    checkedFrame = true;
    checkTransition(`page changed: ${why}`);
    if (!paintFrame) paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      checkedFrame = false;
      const late = dirty;
      dirty = "";
      if (late && alive() && active) checkTransition(`page changed: ${late}`);
    });
  } else dirty = why;
  clearTimeout(layerTimer);
  layerTimer = setTimeout(() => { layerTimer = 0; if (alive() && active) markLayers(); }, 150);
}
const hasElementChange = records => records.some(r => {
  for (const node of r.addedNodes ?? []) if (node.nodeType === 1) return true;
  for (const node of r.removedNodes ?? []) if (node.nodeType === 1) return true;
  return false;
});
function watchTransition(ms, route = false) {
  if (!alive() || !active || !isTop || !document.body) return;
  routed = route;
  transition.observe(document.body, { childList: true, subtree: true });
  const until = performance.now() + ms;
  if (transitionTimer && until <= transitionUntil) return;
  transitionUntil = until;
  clearTimeout(transitionTimer);
  transitionTimer = setTimeout(() => {
    transitionTimer = 0;
    transitionUntil = 0;
    transition.disconnect();
    // A layer can be added before its backdrop has faded in or its stylesheet has loaded.
    if (sawTransition && alive() && active && document.readyState !== "loading") {
      checkTransition("page settled");
      markLayers();
    }
    routed = sawTransition = false;
  }, ms);
}
function runRecheck(why) {
  if (!alive() || !active) return;
  if (document.readyState !== "loading") { detectSiteTheme(`page changed: ${why}`, false); markLayers(); }
  apply();
}
function recheck(why, urgent = false) {
  if (!alive() || !active) return;
  queued = why;
  if (!urgent && burst >= 2) return;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const reason = queued;
    queued = "";
    burst++;
    if (!pending) pending = setTimeout(() => {
      pending = 0;
      burst = 0;
      const late = queued;
      queued = "";
      if (late) runRecheck(late);
    }, 500);
    runRecheck(reason);
  });
}

// Another tab's answer never reaches this one: each tab of a site may be on a different view.
function onStorage(changes, area) {
  if (!alive()) return;
  if (area === "sync") apply(Object.fromEntries(Object.entries(changes).map(([key, { newValue }]) => [key, newValue])));
}
storageChanges.addListener(onStorage);
night.addEventListener("change", () => { apply(); recall(); }, { signal });
// The popup asks the top page which site it is and whether it is dark anyway; so does bg.js for a
// frame. Chrome's own pages don't answer, because extensions can't run there. A frame starts from
// its top page's answer and then follows what the top page tells it; an answer to its question
// that comes after a newer one from the top page is dropped.
let told = false;
function onMessage(message, sender, reply) {
  if (!alive()) return;
  if (isTop && message === "eink-ping") reply({ site, siteDark });
  if (isTop && message === "eink-debug") { try { reply(snapshot()); } catch (error) { reply({ error: String(error) }); } }
  if (!isTop && typeof message?.siteDark === "boolean") { told = true; decide(message.siteDark); }
}
messages.addListener(onMessage);
function askTop() {
  if (isTop || asked || told) return;
  asked = true;
  chrome.runtime.sendMessage("eink-top").then(dark => { if (alive() && !told && typeof dark === "boolean") decide(dark); }, alive);
}
// Pages paint over time; check once the DOM is in, at load, once more after that, and when the tab comes back.
document.addEventListener("DOMContentLoaded", () => {
  if (!alive()) return;
  if (!active) { missed ??= "page parsed"; return; }
  detectSiteTheme("page parsed");
  markLayers();
}, { signal });
addEventListener("load", () => {
  if (!alive()) return;
  if (!active) { missed = "load"; return; }
  detectSiteTheme("load");
  markLayers();
  clearTimeout(loadedCheck);
  loadedCheck = setTimeout(() => { detectSiteTheme("2.5 s after load"); markLayers(); }, 2500);
}, { signal });
document.addEventListener("visibilitychange", () => { if (!alive() || !active || document.hidden) return; detectSiteTheme("tab shown", false); }, { signal });
// And whenever the page changes itself: in-page navigation (pushState, replaceState, back and
// forward), any attribute on <html> or <body>, where sites switch their theme (class, style,
// data-bs-theme, data-color-mode and others), a new <body> (Turbo swaps one in), and our own
// attributes, if the page strips them.
const watchBody = () => { if (document.body) observer.observe(document.body, { attributes: true }); };
const watch = () => { observer.observe(root, { attributes: true, childList: true }); watchBody(); };
const changed = records => [...new Set(records.map(({ type, attributeName, target }) =>
  type === "childList" ? "children of <html>" : `${attributeName} on <${target.localName}>`))].join(", ") || "<html> or <body>";
observer = new MutationObserver(records => { if (!alive() || !active) return; watchBody(); recheck(changed(records)); });
transition = new MutationObserver(records => { if (alive() && active && hasElementChange(records)) checkBeforePaint("overlay"); });
chrome.storage.sync.get(Object.keys(defaults)).then(values => apply(values, true), () => apply({}, true));
window.navigation?.addEventListener("currententrychange", () => { recheck("in-page navigation", true); watchTransition(1500, true); }, { signal });
addEventListener("popstate", () => { recheck("back or forward", true); watchTransition(1500, true); }, { signal });
// The second click of a double click on a photo belongs to the route change the first one made.
document.addEventListener("click", event => watchTransition(800, routed && event.detail > 1), { signal, capture: true, passive: true });
document.addEventListener("keydown", event => { if (event.key === "Escape") watchTransition(800); }, { signal, capture: true, passive: true });

// light.js runs in the page's own world and can't reach the extension, so it asks here for the
// cross-origin stylesheets it can't read. Trust boundary: the page can send this event too, so
// relay only a stylesheet this document links to and can't read, and only a few per page.
let relayed = 0;
const unreadable = sheet => { if (!sheet) return false; try { sheet.cssRules; return false; } catch { return true; } };
document.addEventListener("eink-light-fetch", event => {
  if (!alive()) return;
  let id, url;
  try { ({ id, url } = JSON.parse(event.detail)); } catch { return; }
  const answer = text => { if (alive()) document.dispatchEvent(new CustomEvent("eink-light-css", { detail: JSON.stringify({ id, text }) })); };
  const link = [...document.querySelectorAll("link[rel~=stylesheet i]")].find(link => link.href === url);
  if (!link || !unreadable(link.sheet) || relayed++ >= 20) return answer("");
  chrome.runtime.sendMessage({ fetchCSS: url }).then(text => {
    if (!alive()) return;
    answer(typeof text === "string" ? text : "");
    // light.js has just swapped in the copy, which can turn a page that was dark until now light
    // (Brave Search in its Auto theme): check again in the same frame, not after a white flash.
    if (text) detectSiteTheme("stylesheet copy", false);
  }, () => answer(""));
}, { signal });

// A Debug capture of this page: its settings and E-ink's decision, the dark-site grid read now,
// layers fixed over a quarter of the window or more (a dimming backdrop inverts to a light haze
// under Dark), background images in view with the filter they end up with, and the timeline. The popup formats it.
const describe = el => el ? el.localName + (el.id ? `#${el.id}` : "") + [...el.classList].slice(0, 3).map(name => `.${name}`).join("") : "Chrome's canvas";
function snapshot() {
  const points = [], layers = [], backgrounds = [];
  const dark = measure(points);
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const fixed = style.position === "fixed", image = style.backgroundImage.includes("url(");
    if (!fixed && !image) continue;
    const box = el.getBoundingClientRect(), [width, height] = inWindow(box);
    if (width <= 0 || height <= 0) continue;
    if (image && backgrounds.length < 10) backgrounds.push([describe(el), `${Math.round(box.right - box.left)}×${Math.round(box.bottom - box.top)}`,
      el.hasAttribute("data-eink-photo") && "marked as a photo", `filter ${style.filter}`].filter(Boolean).join(" · "));
    if (fixed && layers.length < 10 && width * height >= innerWidth * innerHeight / 4) layers.push([describe(el), `${Math.round(width)}×${Math.round(height)}`,
      `background ${style.backgroundColor}`, el.hasAttribute("data-eink-scrim") && "marked as a backdrop", `opacity ${style.opacity}`,
      style.backdropFilter !== "none" && `backdrop-filter ${style.backdropFilter}`, style.filter !== "none" && `filter ${style.filter}`,
      style.pointerEvents === "none" && "click-through"].filter(Boolean).join(" · "));
  }
  const [navigation] = performance.getEntriesByType("navigation");
  return { url: location.href, site, appearance: night.matches ? "dark" : "light", mode: settings.mode, palette: settings.palette,
    siteMode: siteMode(settings, site), look: shown, siteDark, remembered: cache[darkKey()], checked: checked.has(darkKey()),
    scheme: document.querySelector('meta[name="color-scheme"]')?.content ?? null,
    htmlClass: String(root.className).slice(0, 200), bodyClass: String(document.body?.className ?? "").slice(0, 200),
    vote: verdict(dark, points), points: points.map(([lightness, el]) => [lightness, describe(el)]), layers, backgrounds, timeline: [...timeline],
    paint: performance.getEntriesByType("paint").map(entry => `${entry.name} ${Math.round(entry.startTime)} ms`),
    redirects: navigation?.redirectCount ?? 0, viewport: `${innerWidth}×${innerHeight} at ${devicePixelRatio}x`, stylesheetCopies: relayed };
}
})();
