// The existing off list stays intact. A host in neither list follows the default.
const defaults = { mode: "auto", palette: "dark", on: [], off: [] };

function siteMode({ on, off }, host) {
  if (host && Array.isArray(off) && off.includes(host)) return "off";
  if (host && Array.isArray(on) && on.includes(host)) return "on";
  return "default";
}

function isActive(mode, override, night) {
  if (override !== "default") return override === "on";
  return mode === "on" || (mode === "auto" && night);
}
