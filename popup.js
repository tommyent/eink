const settings = { ...defaults };
const night = matchMedia("(prefers-color-scheme: dark)");
const controls = document.querySelector("#controls");
const siteRow = document.querySelector("#site-row");
const siteName = document.querySelector("#site-name");
const themeNote = document.querySelector("#theme-note");
const radios = document.querySelectorAll("#controls input[type=radio]");
const caption = document.querySelector("#caption");
const status = document.querySelector("#status");
const names = { warm: "Warm paper", dark: "Dark e-ink" };
let loaded = false;
// What the page in this tab says about its site: undefined while asking, null when it can't answer.
let page;

function describe(override, active) {
  if (!loaded || page === undefined) return "";
  if (!page) return "Chrome doesn't let extensions change this page, or it needs a reload.";
  const look = active ? names[settings.palette] : "Off";
  if (!page.site) return `${look} · This page has no site name to switch.`;
  if (override === "off") return "Off for this site";
  if (override === "on") return `${look} · On for this site`;
  if (settings.mode === "auto") return `${look} · Auto (${night.matches ? "dark" : "light"} mode)`;
  return `${look} · Default`;
}

function render() {
  const override = siteMode(settings, page?.site);
  const active = isActive(settings.mode, override, night.matches);
  controls.disabled = !loaded;
  siteRow.disabled = !page?.site;
  for (const radio of radios) {
    radio.checked = radio.name === "site" ? Boolean(page?.site) && radio.value === override : settings[radio.name] === radio.value;
  }
  document.documentElement.dataset.palette = settings.palette;
  siteName.textContent = page?.site || "E-ink";
  caption.textContent = describe(override, active);
  themeNote.hidden = !page?.siteDark || !active;
}

// What sync storage holds, as far as the popup knows: a failed save goes back to it. Saves run one
// at a time, in order, so an older choice can't land after a newer one.
const stored = {};
let saving = Promise.resolve();
function save(changes) {
  Object.assign(settings, changes);
  render();
  return saving = saving.then(() => chrome.storage.sync.set(changes)).then(() => {
    Object.assign(stored, changes);
    status.textContent = "";
  }, () => {
    // A newer choice of the same setting is on screen: its own save decides.
    const keys = Object.keys(changes);
    if (keys.some(key => settings[key] !== changes[key])) return;
    for (const key of keys) settings[key] = stored[key];
    render();
    status.textContent = "Could not save the setting.";
  });
}

chrome.storage.sync.get(Object.keys(defaults)).then(values => {
  for (const key in defaults) if (values[key] !== undefined) settings[key] = values[key];
  Object.assign(stored, settings);
  loaded = true;
  render();
}, () => {
  status.textContent = "Could not load the settings.";
});
// The page in this tab answers for its site. If a web tab was open before E-ink loaded or reloaded,
// inject E-ink into it once so This site works live without reloading the tab. Chrome's own pages
// and the Web Store reject injection and stay disabled.
async function connect(tab) {
  if (!tab?.id) return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, "eink-ping", { frameId: 0 }) ?? null;
  } catch {
    if (!chrome.scripting || !/^https?:|^file:/i.test(tab.url ?? "")) return null;
    const target = { tabId: tab.id, allFrames: true };
    await chrome.scripting.insertCSS({ target, files: ["eink.css"] }).catch(() => {});
    await chrome.scripting.executeScript({ target, files: ["settings.js", "content.js"] });
    return await chrome.tabs.sendMessage(tab.id, "eink-ping", { frameId: 0 }) ?? null;
  }
}
chrome.tabs.query({ active: true, currentWindow: true })
  .then(([tab]) => connect(tab))
  .then(answer => { page = answer ?? null; render(); }, () => { page = null; render(); });

render();
// Native radios give each row arrow-key selection and clickable labels.
controls.addEventListener("change", ({ target: { name, value } }) => {
  if (name !== "site") return save({ [name]: value });
  // Save both lists together so moving a host between them is a single change.
  const others = list => Array.isArray(list) ? list.filter(host => host !== page.site) : [];
  const lists = { on: others(settings.on), off: others(settings.off) };
  if (value !== "default") lists[value].push(page.site);
  return save(lists);
});
night.addEventListener("change", render);
