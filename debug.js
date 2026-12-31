// The popup's Debug section: captures of what E-ink saw on a page, and a note on what went wrong, to
// copy or download for whoever debugs it. bg.js takes each capture (Capture here, or the shortcut)
// into chrome.storage.local as capture:<time> and shot:<time>; the note is "debug-note", Debug itself "debug".
(() => {
const row = document.querySelector("#debug-row");
const state = document.querySelector("#debug-state");
const panel = document.querySelector("#debug");
const list = document.querySelector("#captures");
const template = document.querySelector("#capture-item");
const note = document.querySelector("#note");
const shortcut = document.querySelector("#shortcut");
const status = document.querySelector("#status");
const buttons = { capture: "#capture", copy: "#copy", copyShot: "#copy-shot", clear: "#clear", download: "#download" };
for (const name in buttons) buttons[name] = document.querySelector(buttons[name]);
let debug = "off", captures = [], tab, armed = 0;
const say = text => { status.textContent = text; };
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const time = id => new Date(id).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const yesNo = value => value ? "yes" : "no";

// Versions for the report's first line: Chrome reports its full version and the real macOS
// version only when asked.
const version = chrome.runtime.getManifest().version;
let header = `E-ink ${version} · ${navigator.userAgent}`;
navigator.userAgentData?.getHighEntropyValues(["fullVersionList", "platformVersion"]).then(({ fullVersionList, platform, platformVersion }) => {
  const browser = fullVersionList.find(({ brand }) => brand === "Google Chrome") ?? fullVersionList.find(({ brand }) => brand === "Chromium");
  header = `E-ink ${version} · ${browser ? `${browser.brand} ${browser.version}` : navigator.userAgent} · ${platform} ${platformVersion}`;
}, () => {});

// One capture as Markdown, numbered in capture order, for a person or an agent to read. Only the
// downloaded report names each screenshot's file: a copied one has no files beside it.
function section(capture, number, files) {
  const { page } = capture;
  const lines = [`## Capture ${number} · ${time(capture.id)} · ${capture.url || "(no address)"}`, ""];
  if (!page) lines.push("- E-ink isn't running on this page: a Chrome page, the Web Store, or a tab opened before E-ink loaded (reload it).");
  else if (page.error) lines.push(`- The page couldn't report: ${page.error}`);
  else lines.push(
    `- Settings: default ${page.mode} · palette ${page.palette} · this site ${page.siteMode ?? (page.siteOff ? "off" : "default")} · Mac appearance ${page.appearance}`,
    `- Now: e-ink ${page.look} · site dark ${yesNo(page.siteDark)} · remembered for ${page.site || "this page"} in ${page.appearance}: `
      + `${page.remembered === undefined ? "nothing" : page.remembered ? "dark" : "light"} · checked since load ${yesNo(page.checked)}`,
    `- The page's own signs: color-scheme ${page.scheme ?? "(none)"} · <html class="${page.htmlClass}"> · <body class="${page.bodyClass}">`,
    `- Dark-site check now: ${page.vote} (more than 6 makes the site dark)`,
    ...page.points.map(([lightness, element], i) => `  - row ${Math.floor(i / 4) + 1}, column ${i % 4 + 1}: lightness ${lightness} of 255, ${element}`),
    `- Layers fixed over a quarter of the window or more: ${page.layers.length ? "" : "none"}`, ...page.layers.map(layer => `  - ${layer}`),
    // Captures taken before E-ink marked background photos don't have these.
    ...page.backgrounds ? [`- Background images in view: ${page.backgrounds.length ? "" : "none"}`, ...page.backgrounds.map(image => `  - ${image}`)] : [],
    `- Paint: ${page.paint.join(" · ") || "(no entries)"}`,
    "- Timeline (ms since the navigation started):", ...page.timeline.map(event => `  - ${event}`),
    `- Viewport ${page.viewport} · redirects ${page.redirects} · stylesheet copies asked for ${page.stylesheetCopies}`);
  if (files) lines.push(`- Screenshot: ${capture.shot ? `capture-${number}.jpg` : "none"}`);
  return lines.join("\n");
}
const report = files => [`# E-ink debug report`, header, `What went wrong: ${note.value.trim() || "(not filled in)"}`,
  ...captures.map((capture, i) => section(capture, i + 1, files))].join("\n\n") + "\n";

function summary({ page }) {
  if (!page) return "E-ink isn't running on this page.";
  if (page.error) return `The page couldn't report: ${page.error}`;
  return `e-ink ${page.look} · check: ${page.vote} · ${plural(page.layers.length, "large fixed layer")}`;
}

function render() {
  for (const radio of row.querySelectorAll("input")) radio.checked = radio.value === debug;
  panel.hidden = debug !== "on";
  state.textContent = panel.hidden ? "Off" : "On";
  for (const name of ["copy", "clear", "download"]) buttons[name].disabled = !captures.length;
  buttons.copyShot.disabled = !captures.at(-1)?.shot;
  buttons.capture.disabled = !tab;
  clearTimeout(armed); armed = 0; buttons.clear.textContent = "Clear all";
  // Newest first, numbered as in the report.
  list.replaceChildren(...captures.map((capture, index) => {
    const item = template.content.firstElementChild.cloneNode(true);
    item.querySelector(".title").textContent = `${index + 1} · ${time(capture.id)} · ${capture.url.replace(/^https?:\/\//, "") || "(no address)"}`;
    item.querySelector(".summary").textContent = summary(capture);
    item.querySelector("pre").textContent = section(capture, index + 1);
    return item;
  }).reverse());
}

async function load() {
  const keys = (await chrome.storage.local.getKeys()).filter(key => key.startsWith("capture:"));
  const values = await chrome.storage.local.get(["debug", "debug-note", ...keys]);
  debug = values.debug === "on" ? "on" : "off";
  captures = keys.map(key => values[key]).sort((a, b) => a.id - b.id);
  // What is being typed is newer than what is saved.
  if (document.activeElement !== note) note.value = values["debug-note"] ?? "";
  render();
}
load().catch(() => say("Could not load the debug captures."));
chrome.tabs.query({ active: true, currentWindow: true }).then(([active]) => { tab = active; render(); }, () => {});
chrome.commands.getAll().then(commands => {
  const keys = commands.find(command => command.name === "capture")?.shortcut;
  shortcut.textContent = keys ? `Shortcut: ${keys} captures without opening this popup.` : "Set a shortcut at chrome://extensions/shortcuts.";
}, () => {});
// A capture added or removed, here or by the shortcut, or Debug switched.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.keys(changes).some(key => key === "debug" || key.startsWith("capture:"))) load().catch(() => {});
});

row.addEventListener("change", ({ target: { value } }) => {
  // Only Download all needs to manage downloads: ask for it with Debug on, in this click, and give it back with Debug off.
  if (value === "on") chrome.permissions.request({ permissions: ["downloads"] }).catch(() => {});
  else chrome.permissions.remove({ permissions: ["downloads"] }).catch(() => {});
  debug = value;
  render();
  chrome.storage.local.set({ debug: value }).catch(() => say("Could not save the setting."));
});

// Saved as typed: the popup closes as soon as the page is clicked.
note.addEventListener("input", () => {
  chrome.storage.local.set({ "debug-note": note.value }).catch(() => say("Could not save the note."));
});

buttons.capture.addEventListener("click", () => {
  say("Capturing…");
  chrome.runtime.sendMessage({ capture: tab.id }).then(done => say(done ? "Captured." : "Could not capture this tab."), () => say("Could not capture this tab."));
});

// The text and the screenshot are copied one at a time, each to paste on its own.
buttons.copy.addEventListener("click", () => {
  navigator.clipboard.writeText(report(false))
    .then(() => say(`Copied ${plural(captures.length, "capture")} as text.${captures.at(-1).shot ? " Paste it, then Copy screenshot." : ""}`), () => say("Could not copy."));
});

// The newest capture's screenshot, as PNG, which Chrome's clipboard takes.
buttons.copyShot.addEventListener("click", () => {
  const { id } = captures.at(-1), number = captures.length;
  const png = chrome.storage.local.get(`shot:${id}`).then(values => fetch(values[`shot:${id}`]))
    .then(response => response.blob()).then(createImageBitmap).then(image => {
      const canvas = new OffscreenCanvas(image.width, image.height);
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas.convertToBlob({ type: "image/png" });
    });
  navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
    .then(() => say(number > 1 ? `Copied the screenshot of capture ${number}, the newest.` : "Copied the screenshot."), () => say("Could not copy the screenshot."));
});

// A download's promise resolves as it starts; this waits for it to end, complete or not (a Save
// dialog cancelled, with Chrome set to ask where to save each file).
const finished = id => new Promise(resolve => {
  const check = () => chrome.downloads.search({ id }).then(([item]) => {
    if (!item || item.state === "in_progress") return;
    chrome.downloads.onChanged.removeListener(check);
    resolve(item);
  });
  chrome.downloads.onChanged.addListener(check);
  check();
});

// A folder in Downloads with report.md and each screenshot next to it, so one path hands over everything.
buttons.download.addEventListener("click", () => {
  const now = new Date(), pad = value => String(value).padStart(2, "0");
  const folder = `eink-debug-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const text = report(true), saved = [...captures];
  chrome.permissions.request({ permissions: ["downloads"] }).then(async granted => {
    if (!granted) return say("Download all needs permission to manage downloads. Copy works without it.");
    const shots = await chrome.storage.local.get(saved.map(capture => `shot:${capture.id}`));
    const files = [[`${folder}/report.md`, `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`],
      ...saved.map((capture, i) => [`${folder}/capture-${i + 1}.jpg`, capture.shot && shots[`shot:${capture.id}`]]).filter(([, url]) => url)];
    say("Downloading…");
    const ids = await Promise.all(files.map(([filename, url]) => chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false })));
    const items = await Promise.all(ids.map(finished));
    const failed = items.find(item => item.state !== "complete");
    say(failed ? `Not downloaded: ${failed.error === "USER_CANCELED" ? "the save was cancelled" : failed.error ?? "the download stopped"}.`
      : `Downloaded to ${items[0].filename.replace(/\/[^/]*$/, "")}`);
  }).catch(() => say("Could not download."));
});

// Asks once in the button itself, then clears every capture, screenshot and the note.
buttons.clear.addEventListener("click", () => {
  if (!armed) {
    buttons.clear.textContent = `Clear ${plural(captures.length, "capture")}?`;
    armed = setTimeout(() => { armed = 0; buttons.clear.textContent = "Clear all"; }, 4000);
    return;
  }
  clearTimeout(armed); armed = 0;
  chrome.storage.local.getKeys().then(keys => chrome.storage.local.remove(["debug-note", ...keys.filter(key => /^(capture|shot):/.test(key))]))
    .then(() => say("Cleared."), () => say("Could not clear."));
});
})();
