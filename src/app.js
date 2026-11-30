"use strict";

// App shell: access code, switching between the tools, theme, offline.
// The tools themselves are in shift-report.js, citation.js and incident.js.

// In the order they're listed in the header's dropdown.
const TOOLS = {
  "shift-report": { title: "Shift Report", form: "#report", module: ShiftReport },
  citation: { title: "Citation", form: "#citation", module: Citation },
  incident: { title: "Incident Report", form: "#incident", module: Incident },
};
const DEFAULT_TOOL = "shift-report";
const APP_STORE = { theme: "st.theme", tool: "st.tool" };

// ---- Tools -----------------------------------------------------------------
// The header's title is a dropdown for switching between the tools. The open
// tool is in the URL hash (#shift-report, #citation, #incident), so a link or
// bookmark can open any one; otherwise the last one used comes back.

let currentTool = null;
const scrollPos = {}; // each tool keeps its own scroll position

function toolFromHash() {
  const name = location.hash.slice(1);
  return name in TOOLS ? name : null;
}

function showTool(name) {
  if (!(name in TOOLS)) name = DEFAULT_TOOL;
  if (name === currentTool) return;
  if (currentTool) scrollPos[currentTool] = window.scrollY;
  currentTool = name;
  for (const [key, tool] of Object.entries(TOOLS)) $(tool.form).hidden = key !== name;
  $("#tool-select").value = name;
  $("#tool-name").textContent = TOOLS[name].title;
  document.title = `${TOOLS[name].title} · Security Tool`;
  store.set(APP_STORE.tool, name);
  if (toolFromHash() !== name) history.replaceState(null, "", `#${name}`);
  showEditButton();
  window.scrollTo(0, scrollPos[name] || 0);
}

function setUpToolPicker() {
  const select = $("#tool-select");
  for (const [key, tool] of Object.entries(TOOLS)) select.append(new Option(tool.title, key));
  select.addEventListener("change", () => showTool(select.value));
  window.addEventListener("hashchange", () => { if (toolFromHash()) showTool(toolFromHash()); });
  showTool(toolFromHash() || store.get(APP_STORE.tool) || DEFAULT_TOOL);
}

// Edit (crossing out round checkpoints) is only for the shift report.
function showEditButton() {
  const btn = $("#edit-btn");
  btn.hidden = !started || currentTool !== "shift-report";
  if (btn.hidden && ShiftReport.isEditing()) setEditing(false);
}

function setEditing(on) {
  ShiftReport.setEditing(on);
  const btn = $("#edit-btn");
  btn.textContent = on ? "Done" : "Edit";
  btn.setAttribute("aria-pressed", String(on));
}

// ---- Access code ---------------------------------------------------------

function showLock(message = "") {
  $("#tools").hidden = true;
  $("#tool-pick").hidden = true;
  $("#app-title").hidden = false;
  $("#lock-btn").hidden = true;
  $("#edit-btn").hidden = true;
  $("#lock").hidden = false;
  $("#lock-error").textContent = message;
  $("#lock-code").focus();
}

async function onUnlockSubmit(e) {
  e.preventDefault();
  const btn = $("#lock-submit");
  const err = $("#lock-error");
  btn.disabled = true;
  err.textContent = "Checking…";
  try {
    if (await Vault.unlock($("#lock-code").value, $("#lock-remember").checked)) {
      $("#lock-code").value = "";
      err.textContent = "";
      start();
    } else {
      err.textContent = "That code didn't work.";
      $("#lock-code").select();
    }
  } catch (ex) {
    console.error(ex);
    err.textContent = ex.message;
  } finally {
    btn.disabled = false;
  }
}

async function lockApp() {
  if (!confirm("Lock the app? The access code will need to be entered again on this device.")) return;
  await Vault.lock();
  location.reload();
}

// ---- Light / dark theme --------------------------------------------------
// Follows the device setting until the switch is used; the choice is then
// kept on this device (index.html applies it before the page paints).

const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? "dark" : "light");

function showThemeButton() {
  const dark = currentTheme() === "dark";
  const btn = $("#theme-btn");
  btn.innerHTML = dark ? SUN : MOON;
  btn.title = btn.ariaLabel = dark ? "Switch to light mode" : "Switch to dark mode";
  // iOS tints the status bar area (and a fade below it) with theme-color;
  // match the header so the fade doesn't show over the title.
  const color = dark ? "#1a2026" : "#ffffff";
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = color;
}

function setUpThemeSwitch() {
  $("#theme-btn").addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    store.set(APP_STORE.theme, next);
    showThemeButton();
  });
  systemDark.addEventListener("change", showThemeButton);
  showThemeButton();
}

// ---- Offline support -----------------------------------------------------

async function setUpOffline() {
  const el = $("#offline-status");
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    const check = async () => !!(await caches.match(BUNDLE_URL));
    for (let i = 0; i < 30 && !(await check()); i++) await new Promise((r) => setTimeout(r, 1000));
    if (await check()) {
      el.textContent = installedApp()
        ? "✓ Available offline."
        : "✓ Available offline. Add to Home Screen to open it without a connection.";
    }
  } catch (err) {
    console.warn("Offline support unavailable:", err);
  }
}

// ---- Version ---------------------------------------------------------------
// The version number, plus when the newest file this device is running was
// published. The date comes from the files the service worker cached, so it
// moves with any change, even one that didn't bump APP_VERSION.

async function showVersion() {
  const el = $("#app-version");
  el.textContent = `Version ${APP_VERSION}`;
  try {
    const cache = await caches.open(`security-tool-${APP_VERSION}`);
    let newest = 0;
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      const t = Date.parse(res?.headers.get("Last-Modified") || "");
      if (t > newest) newest = t;
    }
    if (!newest) return;
    const when = new Date(newest).toLocaleString(undefined,
      { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    el.textContent = `Version ${APP_VERSION} · updated ${when}`;
  } catch { /* no cache yet: the number alone */ }
}

// ---- Startup ---------------------------------------------------------------

let started = false;

function start() {
  $("#lock").hidden = true;
  $("#tools").hidden = false;
  $("#tool-pick").hidden = false;
  $("#app-title").hidden = true;
  $("#lock-btn").hidden = false;
  if (started) return;
  started = true;
  for (const tool of Object.values(TOOLS)) tool.module.start();
  showEditButton();
}

async function init() {
  // Saved by earlier versions of the separate apps.
  store.del("cg.staffSig");
  store.del("sr.employee");
  setUpThemeSwitch();
  setUpToolPicker();
  for (const tool of Object.values(TOOLS)) tool.module.init();
  // iOS puts focus back in the last field when the app wakes from sleep,
  // popping up the keyboard. Let go of it whenever the app is hidden.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && document.activeElement?.closest("form")) document.activeElement.blur();
  });
  $("#lock-form").addEventListener("submit", onUnlockSubmit);
  $("#lock-btn").addEventListener("click", lockApp);
  $("#edit-btn").addEventListener("click", () => setEditing(!ShiftReport.isEditing()));
  setUpOffline().then(showVersion);
  showVersion();
  if (!Vault.isSupported()) {
    showLock("This browser can't unlock the app. Open it over HTTPS.");
    $("#lock-submit").disabled = true;
    return;
  }
  let opened = false;
  try {
    opened = await Vault.unlockRemembered();
  } catch (err) {
    showLock(err.message);
    return;
  }
  opened ? start() : showLock();
}

init();
