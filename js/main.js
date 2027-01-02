/* main.js — event listeners, initialization, wiring everything together */

import * as state from "./state-v2.js?v=x103";
import { mutableState, msKey, getModelData } from "./state-v2.js?v=x103";
import * as api from "./api.js?v=x103";
import * as ui from "./ui.js?v=x103";
import * as generate from "./generate.js?v=x103";
import { MAX_SEED } from "./constants.js?v=x103";
import { initQwenTemplates } from "./qwen-templates.js?v=x103";
import { setOutputMode } from "./animation.js?v=x103";
import * as cropper from "./cropper.js?v=x103";
import * as defaults from "./defaults.js?v=x103";
import * as models from "./models.js?v=x103";
import * as postprocess from "./postprocess.js?v=x103";
import { initBridge, sendRender } from "./bridge.js?v=x103";
import { initAdjustments } from "./adjustments.js?v=x103";

/**
 * A finite number from a field, or the fallback.
 *
 * `parseInt("")` / `parseFloat("")` return NaN, and `??` only catches null/undefined — so
 * `parseInt(x) ?? 8` never falls back and an emptied field reaches the server as `null`, which the
 * request model rejects without naming the field.
 */
const num = (v, dflt = 0) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : dflt;
};

// Embedded in the PhotoCraft AI panel (?embed=1&theme=photocraft): the host owns the tabs, so the
// engine drops its own two tab rows and stacks Prompt -> Generation Setup -> Post-processing as one
// column; Defaults and Models move behind the panel's Settings button (see openEmbedSettings).
const EMBEDDED = !!new URLSearchParams(location.search).get("embed");

// ── Inter-app bridge (split wrapper / Prompt Assistant) ──
// initBridge handles the v1 protocol, replies pong, sends a *receipt* for each
// inbound prompt, and exposes sendRender() for reporting finished images back.
// That receipt is what lets the assistant's "Sent" state mean something.
initBridge((prompt) => {
  state.positivePrompt.value = prompt;
  ui.autoResizeTextarea(state.positivePrompt);
  ui.showToast("Prompt received from Prompt Assistant", "success");
  ui.switchTab("prompt");
});

// Report a finished render back to the assistant. Called from generate.js.
export function reportRender(info) {
  sendRender(info);
  // Embedded in the PhotoCraft AI panel (?theme=photocraft): hand the finished picture up to the
  // host, which opens it in PhotoCraft. postMessage, not fetch, so the panel and the engine can sit
  // on different ports without either one needing CORS.
  if (window.parent !== window && info && info.filename) {
    // ComfyUI files can live in a dated subfolder, and /view needs it to find the picture.
    let subfolder = "";
    try { subfolder = new URL(info.url, location.origin).searchParams.get("subfolder") || ""; } catch (e) {}
    window.parent.postMessage({
      type: "photocraft-ai-render",
      filename: info.filename,
      subfolder,
      prompt: (document.getElementById("positivePrompt") || {}).value || "",
      stage: info.stage || 1,
      // Set when the input picture came out of the editor: the panel then puts the render into
      // that same document as a new layer above it, instead of opening a second document.
      from_photocraft: !!renderSource.from_photocraft,
      photocraft_doc: renderSource.doc || "",
    }, "*");
  }
}
window.__ernieReportRender = reportRender;

// ── Theme persistence ──────────────────────
const themeSelect = document.getElementById("themeSelect");
if (themeSelect) {
  if (new URLSearchParams(location.search).get("embed")) document.body.classList.add("embedded");
  // ?theme= is the host's palette when this app is embedded (PhotoCraft AI); it must win over the
  // stored choice, and is not written back.
  const forcedTheme = new URLSearchParams(location.search).get("theme");
  const savedTheme = forcedTheme || localStorage.getItem("ceg_theme");
  if (savedTheme) {
    document.documentElement.dataset.theme = savedTheme;
    themeSelect.value = savedTheme;
  }
  if (forcedTheme) {
    const sel = document.getElementById("themeSelect");
    if (sel) sel.addEventListener("change", () => localStorage.removeItem("ceg_theme"), { once: true });
  }
  themeSelect.addEventListener("change", () => {
    const theme = themeSelect.value;
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("ceg_theme", theme);
    // Lazy-load non-default font families
    const urls = {
      ember:     "https://fonts.googleapis.com/css2?family=Syne:wght@400;500;600;700&family=DM+Sans:wght@400;500&display=swap",
      aurora:    "https://fonts.googleapis.com/css2?family=Quicksand:wght@400;500;600;700&family=Nunito:wght@400;500;600&family=Space+Mono:wght@400;700&display=swap",
      inferno:   "https://fonts.googleapis.com/css2?family=Kanit:wght@400;500;600;700&family=Barlow:wght@400;500;600&display=swap",
    };
    const url = urls[theme];
    if (url && !document.getElementById("font-" + theme)) {
      const link = document.createElement("link");
      link.id = "font-" + theme;
      link.rel = "stylesheet";
      link.href = url;
      document.head.appendChild(link);
    }
  });
}

// ── Init ───────────────────────────────────
api.fetchVariants()
  .then(v => {
    mutableState.variants = (v && v.variants) || {};
    try { window.dispatchEvent(new CustomEvent("variants-changed")); } catch (e) {}
  })
  .catch(() => {})
  .then(() => api.fetchConfig())
  .then(data => {
    mutableState.config = data;
    if (data.paths) mutableState.configPaths = data.paths;
    if (data.config_defaults) mutableState.configDefaults = data.config_defaults;
    ui.populateSelects(data);
    ui.populateDefaultsSelects(data);
    ui.populatePromptSelects(data);
    ui.populateProfileSelect(data.profiles, state.unetName?.value);
    // Defaults' per-model sub-tabs are built from the registry, not from the HTML.
    models.seedDefaultsTabs(data);
    // Pre-populate prompt fields for the current (T2I) mode
    const initialUnet = data.default_unet;
    const initialMode = state.generationMode.value === "I2I" ? "i2i" : "t2i";
    return api.fetchModels(initialUnet, initialMode, state.currentVariantId())
      .then(d => {
        if (d.status === "ok") {
          mutableState.modelUserSettings[msKey(initialUnet, initialMode)] = d;
          ui.applyPromptDefaultsFromModel(initialUnet, initialMode);
        }
      });
  })
  .then(() => {
    // Second then: config + initial model fetched — set up everything
    ui.updatePromptFieldVisibility();
    ui.updateInputImageVisibility();
    updateModelVisibility();
    // The model select only has its saved/default value from here on, and the preset that carries
    // the clip type is one more round-trip away: everything model-dependent is decided after it,
    // otherwise a 2.1 model picked by default opens with the one-image wording.
    ui.applyPreset(state.unetName.value).then(() => {
      updateModelDependentUi();
      generate.renderRefStrip();
      // The profile list is per model (a family may ship its own fast/quality pair) and the
      // select starts from whatever the loaded settings actually match.
      ui.populateProfileSelect(mutableState.config?.profiles, state.unetName.value);
      if (state.promptProfile) state.promptProfile.value = ui.detectProfile();
    });
    // Auto-save can only be armed now: until this point the fields still hold
    // the bare HTML defaults, and listening earlier would persist those over
    // whatever the user had actually saved.
    ui.initSettingsAutosave();
    // Pre-load all model defaults in background
    if (mutableState.config?.unet_models) {
      mutableState.config.unet_models.forEach(unet => {
        ["t2i", "i2i"].forEach(mode => {
          // Base model only (no variant) — stored under its own key.
          api.fetchModels(unet, mode, "")
            .then(d => {
              if (d.status === "ok") mutableState.modelUserSettings[msKey(unet, mode, "")] = d;
            })
            .catch(() => {}); // background, non-critical
        });
      });
    }
  })
  .catch(() => ui.showToast("Failed to load config", "error"));

// ── Resource gauges ────────────────────────
const gaugeCpuFill = document.querySelector("#gaugeCpu .gauge-fill");
const gaugeCpuVal = document.querySelector("#gaugeCpu .gauge-value");
const gaugeRamFill = document.querySelector("#gaugeRam .gauge-fill");
const gaugeRamVal = document.querySelector("#gaugeRam .gauge-value");
const gaugeGpuFill = document.querySelector("#gaugeGpu .gauge-fill");
const gaugeGpuVal = document.querySelector("#gaugeGpu .gauge-value");

function setGauge(elFill, elVal, pct, label) {
  if (!elFill || !elVal) return;
  elFill.style.width = pct + "%";
  elFill.classList.remove("warn", "danger");
  if (pct >= 90) elFill.classList.add("danger");
  else if (pct >= 70) elFill.classList.add("warn");
  elVal.textContent = Math.round(pct) + "%" + (label ? " " + label : "");
  // In the panel the number is hidden and the full reading rides the tooltip of the whole gauge.
  const box = elFill.closest(".gauge");
  if (box) box.title = (box.querySelector(".gauge-label") || {}).textContent
    ? box.querySelector(".gauge-label").textContent + " " + elVal.textContent : elVal.textContent;
}

function updateGauges() {
  api.fetchStats()
    .then(data => {
      if (data.status !== "ok") return;
      setGauge(gaugeCpuFill, gaugeCpuVal, data.cpu);
      setGauge(gaugeRamFill, gaugeRamVal, data.ram,
        `(${data.ram_used_gb}/${data.ram_total_gb} GB)`);
      setGauge(gaugeGpuFill, gaugeGpuVal, data.gpu_mem,
        `(${data.gpu_mem_used_gb}/${data.gpu_mem_total_gb} GB) · core ${Math.round(data.gpu)}%`);
    })
    .catch(() => {});
}

updateGauges();
setInterval(updateGauges, 2000);

// ── Prompt sub-tabs (Prompt / Setup / Post) ─────────────────────────────────────────────────────
// The three sections used to stack and fold; they are now tabs so the Generate bar stays in reach
// in the narrow PhotoCraft column. The last sub-tab is remembered.
const PROMPT_SUBTAB_KEY = "qwen21_promptSubTab";
const promptSubTabs = document.getElementById("promptSubTabs");
const genSetupSection = document.getElementById("generationSetupPanel");
const genSetupSummary = document.getElementById("genSetupSummary");

// The one fact worth seeing on the Setup tab: mode, steps and the shape.
function updateGenSetupSummary() {
  if (!genSetupSummary) return;
  const model = (state.unetName.value || "").replace(/\.(safetensors|gguf|ckpt|pt)$/i, "");
  const steps = state.promptSteps ? state.promptSteps.value : "";
  const parts = [
    state.generationMode.value || "T2I",
    steps ? steps + " steps" : "",
    state.arInput ? state.arInput.value : "",
    model,
  ].filter(Boolean);
  genSetupSummary.textContent = parts.join(" · ");
}

function showPromptSubTab(name) {
  const panes = document.querySelectorAll("#promptPanel .prompt-pane");
  if (!panes.length) return;
  if (EMBEDDED) {
    // One flow, no sub-tabs: the three sections are concertinas and only one is open at a time.
    // The default (and anything unknown) opens Positive Prompt.
    showEmbedPane(name === "setup" || name === "post" ? name : "prompt");
    return;
  }
  const known = [...panes].some(p => p.dataset.pane === name);
  const tab = known ? name : "prompt";
  panes.forEach(p => {
    const on = p.dataset.pane === tab;
    p.classList.toggle("active", on);
    p.hidden = !on;
  });
  if (promptSubTabs) {
    promptSubTabs.querySelectorAll(".sub-tab-btn").forEach(b => {
      const on = b.dataset.ptab === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  }
  try { localStorage.setItem(PROMPT_SUBTAB_KEY, tab); } catch (e) {}
  window.dispatchEvent(new CustomEvent("prompt-sub-tab", { detail: { tab } }));
}

if (promptSubTabs) {
  promptSubTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".sub-tab-btn");
    if (btn && btn.dataset.ptab) showPromptSubTab(btn.dataset.ptab);
  });
}
if (genSetupSection) {
  ["input", "change"].forEach(ev =>
    genSetupSection.addEventListener(ev, () => updateGenSetupSummary(), true));
}
window.addEventListener("preset-applied", () => updateGenSetupSummary());
updateGenSetupSummary();
// A reload comes back to the last sub-tab (Prompt when the key was never written).
let savedSubTab = "prompt";
try { savedSubTab = localStorage.getItem(PROMPT_SUBTAB_KEY) || "prompt"; } catch (e) {}
showPromptSubTab(savedSubTab);

// ── Embedded settings sheet (Defaults + Models behind the panel's gear) ────────────────────────
// The panel posts photocraft-ai-settings {action:"open"} when its gear button is pressed. The two
// settings panels are moved in here on first open and stay here, hidden with the sheet; the
// standalone studio still reaches them through its own tabs.
function openEmbedSettings() {
  if (!EMBEDDED) return;
  const overlay = document.getElementById("embedSettings");
  const body = document.getElementById("embedSettingsBody");
  const d = document.getElementById("defaultsPanel");
  const m = document.getElementById("modelsPanel");
  const ml = document.getElementById("modelsListPanel");
  if (!overlay || !body || !d || !m || !ml) return;
  if (!body.dataset.filled) {
    body.append(d, m, ml);
    body.dataset.filled = "1";
    d.classList.add("set-pane");
    m.classList.add("set-pane");
    ml.classList.add("set-pane");
    // The settings areas are an accordion too: one open, Defaults by default.
    body.querySelectorAll("[data-set-head]").forEach(h => {
      const go = () => showSettingsPane(h.dataset.setHead);
      h.addEventListener("click", go);
      h.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
      });
    });
  }
  overlay.hidden = false;
  showSettingsPane("defaults");
  notifySettingsOpen(true);
  // The Defaults editor opens on the mode the next render will use (I2I work -> I2I defaults),
  // so "Save Defaults" can never write the T2I set while the user is looking at I2I numbers.
  try { defaults.syncModeToGeneration(); } catch (e) {}
  try { defaults.loadDefaultsTab(); } catch (e) {}
  try { models.loadModelsTab(); } catch (e) {}
}
const SETTINGS_PANES = { defaults: "defaultsPanel", models: "modelsPanel", list: "modelsListPanel" };
function showSettingsPane(name) {
  const body = document.getElementById("embedSettingsBody");
  if (!body) return;
  const key = SETTINGS_PANES[name] ? name : "defaults";
  const paneId = SETTINGS_PANES[key];
  body.querySelectorAll(".set-pane").forEach(p => {
    p.classList.toggle("open", p.id === paneId);
  });
  body.querySelectorAll("[data-set-head]").forEach(h => {
    h.setAttribute("aria-expanded", h.dataset.setHead === key ? "true" : "false");
  });
}
function closeEmbedSettings() {
  const overlay = document.getElementById("embedSettings");
  if (overlay) { overlay.hidden = true; notifySettingsOpen(false); }
}
const embedSettingsDone = document.getElementById("embedSettingsDone");
if (embedSettingsDone) embedSettingsDone.addEventListener("click", closeEmbedSettings);

// ── Embedded concertina (Positive Prompt / Generation Setup / Post-processing) ──────────────────
// In the panel the three panes are an accordion: exactly one open, Positive Prompt by default; the
// panel itself stays visible and the .pane-body of a closed pane is hidden by CSS.
function showEmbedPane(name) {
  const panes = document.querySelectorAll("#promptPanel .prompt-pane");
  if (!panes.length) return;
  const known = [...panes].some(p => p.dataset.pane === name);
  const tab = known ? name : "prompt";
  panes.forEach(p => {
    const on = p.dataset.pane === tab;
    p.classList.toggle("open", on);
    p.classList.add("active");
    p.hidden = false;
  });
  document.querySelectorAll("#promptPanel [data-pane-head]").forEach(h => {
    h.setAttribute("aria-expanded", h.dataset.paneHead === tab ? "true" : "false");
  });
  updatePromptPaneSummary();
}
function updatePromptPaneSummary() {
  const el = document.getElementById("promptPaneSummary");
  if (!el) return;
  const v = (state.positivePrompt && state.positivePrompt.value || "").trim().replace(/\s+/g, " ");
  el.textContent = v ? (v.length > 34 ? v.slice(0, 33) + "…" : v) : "";
}
if (EMBEDDED) {
  document.querySelectorAll("#promptPanel [data-pane-head]").forEach(h => {
    const go = () => showEmbedPane(h.dataset.paneHead);
    h.addEventListener("click", go);
    h.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
    });
  });
  if (state.positivePrompt) state.positivePrompt.addEventListener("input", updatePromptPaneSummary);
}
// Tell the host panel when the sheet opens/closes, so it can hide its bottom bar: the sheet then
// covers the whole column instead of stopping above "Generated images go to".
function notifySettingsOpen(open) {
  if (window.parent === window) return;
  let origin = "*";
  try { origin = new URL(document.referrer).origin || "*"; } catch (e) {}
  try { window.parent.postMessage({ type: "photocraft-ai-settings-state", open }, origin); } catch (e) {}
}
window.addEventListener("message", (ev) => {
  const d = ev.data;
  if (!d || d.type !== "photocraft-ai-settings" || ev.source !== window.parent) return;
  if (d.action === "open") openEmbedSettings();
  else if (d.action === "close") closeEmbedSettings();
});

// ── Preset on model change ─────────────────
state.unetName.addEventListener("change", () => {
  const unet = state.unetName.value;
  const mode = state.generationMode.value === "I2I" ? "i2i" : "t2i";

  // Remember the choice so a reload comes back to it.
  ui.saveLastModel(unet);
  // Silence auto-save until the new model's settings have been painted in:
  // the fetch below is async, and the 600ms debounce would otherwise fire
  // first and write the OUTGOING model's values under the incoming name.
  ui.setAutosaveSuspended(true);

  const variantId = state.currentVariantId();
  // Always fetch fresh model data for the current mode
  api.fetchModels(unet, mode, variantId)
    .then(data => {
      if (data.status !== "ok") return;
      mutableState.modelUserSettings[msKey(unet, mode)] = data;
      // Populate the visible prompt-tab fields for the chosen model+mode
      ui.applyPromptDefaultsFromModel(unet, mode);
      ui.fillLoras(data.loras || ["none"]);
      // And the preset itself: a model from another family brings its own text encoder, VAE,
      // clip type, sampler and step count. Without this the previous model's pairing stayed on
      // screen, so picking an ERNIE / Z-Image / Krea model silently sampled with the Qwen
      // encoder and VAE.
      // The preset (text encoder, VAE, clip type) arrives asynchronously — wait for it before
      // judging anything model-dependent, or the reference strip, the PhotoCraft checkbox wording
      // and the template button keep describing the previous model.
      ui.updateTitle(unet);
      ui.applyPreset(unet).then(() => {
        // A non-2.1 model sends image 1 only, and the strip has to say so rather than showing
        // layers nobody will receive.
        generate.renderRefStrip();
        updateModelDependentUi();
        // Sampling profiles can be scoped to a family (MOSS-Image's fast/quality pair), so the
        // list is rebuilt per model and the select re-detected from the values just loaded.
        ui.populateProfileSelect(mutableState.config?.profiles, unet);
        if (state.promptProfile) state.promptProfile.value = ui.detectProfile();
        updateGenSetupSummary();
      });
    })
    .catch(() => {})
    .finally(() => ui.setAutosaveSuspended(false));
});

// A preset carries the clip type as well, and the 2.1 test looks at both halves: switching only
// the encoder must move the PhotoCraft wording and the template button with it.
if (state.clipType) state.clipType.addEventListener("change", () => updateModelDependentUi());

// Variants changed in the Defaults tab: rebuild the Generation Setup model list with them, keeping
// the current pick (base or variant) selected.
window.addEventListener("variants-changed", () => {
  const sel = state.unetName;
  if (!sel) return;
  const cur = sel.selectedOptions[0];
  const prevVal = sel.value;
  const prevVar = (cur && cur.dataset && cur.dataset.variant) || "";
  ui.fillModelSelect(sel, mutableState.config?.unet_info, mutableState.config?.unet_models);
  const hit = [...sel.options].find(o => o.value === prevVal && (o.dataset.variant || "") === prevVar)
    || [...sel.options].find(o => o.value === prevVal);
  if (hit) hit.selected = true;
});

// ── Random seed ────────────────────────────
state.btnRandomSeed.addEventListener("click", () => {
  state.seed.value = Math.floor(Math.random() * MAX_SEED);
});

// ── Refresh models ─────────────────────────
state.btnRefreshModels.addEventListener("click", () => {
  const unet = state.unetName.value;
  api.fetchModels(unet)
    .then(data => {
      if (data.status === "ok") {
        const prevOpt = state.unetName.selectedOptions[0];
        const prevVar = (prevOpt && prevOpt.dataset && prevOpt.dataset.variant) || "";
        ui.fillModelSelect(state.unetName, data.unet_info, data.unet_models);
        const hit = [...state.unetName.options].find(o => o.value === unet && (o.dataset.variant || "") === prevVar);
        if (hit) hit.selected = true; else state.unetName.value = unet;
        ui.fillLoras(data.loras);
        state.status.value = data.message;
        ui.showToast(data.message, "success");
      }
    });
});

// ── Tab switching ──────────────────────────
state.tabBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    ui.switchTab(tab);
    if (tab === "defaults") { defaults.syncModeToGeneration(); defaults.loadDefaultsTab(); }
    if (tab === "models") models.loadModelsTab();
  });
});

function updateModelVisibility() {
  if (state.modelSelectWrap) state.modelSelectWrap.style.display = "";
}

// ── Generation mode change ─────────────────
state.generationMode.addEventListener("change", () => {
  const mode = state.generationMode.value;

  ui.updatePromptFieldVisibility();
  ui.updateInputImageVisibility(); // legacy
  ui.updateDimensionVisibility();

  // Populate prompt tab fields with defaults for the selected mode
  ui.applyPromptDefaultsForMode(mode);
  // ...then fetch the picked model + variant for THIS mode: the cached block may be the base
  // model's (background preload) or belong to another variant, and switching T2I -> I2I never
  // re-read the variant's I2I block before this.
  {
    const unet = state.unetName.value;
    const modeKey = mode === "I2I" ? "i2i" : "t2i";
    ui.setAutosaveSuspended(true);
    api.fetchModels(unet, modeKey, state.currentVariantId())
      .then(data => {
        if (data.status !== "ok") return;
        mutableState.modelUserSettings[msKey(unet, modeKey)] = data;
        ui.fillLoras(data.loras || ["none"]);
        ui.applyPromptDefaultsFromModel(unet, modeKey);
        return ui.applyPreset(unet).then(() => { updateGenSetupSummary(); });
      })
      .catch(() => {})
      .finally(() => ui.setAutosaveSuspended(false));
  }
  // Keep the Defaults editor on the same mode (if the sheet is open, its form is re-read for it).
  try {
    const was = state.defaultsMode.value;
    defaults.syncModeToGeneration();
    if (state.defaultsMode.value !== was) defaults.loadDefaultsTab();
  } catch (e) {}
  // A mode switch can bring its model preset with it (clip type included), so the button's
  // condition is re-read rather than assumed unchanged.
  updateModelDependentUi();
});

// ── MP input change ────────────────────────
if (state.mpInput) {
  state.mpInput.addEventListener("input", () => {
    if (state.generationMode.value === "I2I" && mutableState.detectedImageAR) {
      ui.updateI2IDimensions();
    } else if (state.generationMode.value === "T2I") {
      ui.recalcDimensions();
    }
  });
}

// ── Aspect ratio change ────────────────────
if (state.arInput) {
  state.arInput.addEventListener("input", () => {
    if (state.generationMode.value === "I2I") {
      mutableState.i2iArTouched = true;
      ui.updateI2IDimensions();
    } else if (state.generationMode.value === "T2I") {
      ui.recalcDimensions();
    }
  });
}

// ── Remove image 1 ──────────────────────────
if (state.image1Clear) {
  state.image1Clear.addEventListener("click", () => {
    mutableState.inputImageFilename = null;
    mutableState.sourceImageSize = null;
    mutableState.detectedImageAR = null;
    mutableState.sourceOrigin = null;
    mutableState.i2iArTouched = false;
    if (state.inputImage) state.inputImage.value = "";
    generate.clearImage1Preview();
    state.status.value = "Input image: choose a file.";
    updateGenSetupSummary();
  });
}

// ── Image upload ───────────────────────────
// A picture from disk — file picker, clipboard paste or a file dropped on the window — becomes
// image 1. One place so the three paths cannot drift apart.
function takeImageFile(file) {
  renderSource.from_photocraft = false;
  renderSource.doc = "";
  mutableState.i2iArTouched = false;   // a new picture resets the ratio to its own
  // A picture from disk carries no layer references: image_2+ came from the editor's layers.
  generate.clearReferences();
  return generate.handleImageUpload(file);
}

state.inputImage.addEventListener("change", () => {
  const file = state.inputImage.files[0];
  if (!file) return;
  takeImageFile(file);
});

// ── Clipboard paste ────────────────────────
document.addEventListener("paste", (e) => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (let i = 0; i < items.length; i++) {
    if (items[i].type.indexOf("image") !== -1) {
      const file = items[i].getAsFile();
      if (file) {
        e.preventDefault();
        if (!generate.takesImageInput(state.unetName.value, state.clipType && state.clipType.value)) {
          // MOSS-Image pasted into an edit that has no image input: the picture would sit in the
          // panel and never reach the graph, so say so instead of switching mode for nothing.
          ui.showToast("This model writes from text only — no image was added", "error");
          break;
        }
        if (state.generationMode.value !== "I2I") {
          state.generationMode.value = "I2I";
          ui.updateInputImageVisibility();
          ui.updatePromptFieldVisibility();
          ui.updateDimensionVisibility();
          ui.applyPromptDefaultsForMode("I2I");
        }
        acceptDroppedImage(file, {});
        break;
      }
    }
  }
});

// ── Dropping an image file on the window ───
// A picture dragged out of the file manager (Dolphin, Nautilus, Finder …) arrives as
// dataTransfer.files; dropping it does exactly what pasting it does — image 1 is uploaded and the
// mode moves to I2I. A drag that carries no image file (a link, a pose card, text) is left alone.
function droppedImageFiles(dt) {
  const files = Array.from((dt && dt.files) || []);
  const ok = f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(f.name);
  return files.filter(ok);
}
// During dragover only items is readable (not files), so the "is this an image?" test uses the
// item's MIME type and accepts an unknown type — the drop handler is the one that decides.
function dragCarriesImageFile(dt) {
  const types = Array.from((dt && dt.types) || []);
  if (!types.includes("Files")) return false;
  const items = Array.from((dt && dt.items) || []);
  return !items.length || items.some(it => it.kind === "file" && (!it.type || /^image\//.test(it.type)));
}
// A layer chip dragged out of the PhotoCraft layers list carries this type (visible during dragover).
function dragCarriesPcLayer(dt) {
  const types = Array.from((dt && dt.types) || []);
  return types.includes("application/x-photocraft-layer");
}
// Is the pointer over the image area of the form (upload field, previews)?
function overImageArea(e) {
  return !!(e.target && e.target.closest &&
    e.target.closest("#inputImageWrap, #imagePreviews, #image1PreviewRow, #refStrip"));
}
// PhotoCraft's own window drags a layer with types we do not control (or none we can read), so
// inside the panel any drag over the image area is accepted and the drop falls back to the layer
// selected in PhotoCraft.
function dragAccepted(e) {
  const dt = e.dataTransfer;
  const types = Array.from((dt && dt.types) || []);
  if (!types.length && !dragCarriesImageFile(dt)) return false;
  if (dragCarriesPcLayer(dt) || dragCarriesImageFile(dt)) return true;
  return EMBEDDED && overImageArea(e);
}
// Diagnostic: every drag event that reaches this page, so a drag that never arrives can be told
// apart from a drop that arrives with data we do not recognise (read via window.__dragLog).
window.__dragLog = window.__dragLog || [];
let lastEngDiag = 0;
["dragenter", "dragover", "drop"].forEach((t) => {
  document.addEventListener(t, (e) => {
    const dt = e.dataTransfer;
    try {
      const types = Array.from((dt && dt.types) || []);
      const target = (e.target && (e.target.id || e.target.tagName)) || "";
      window.__dragLog.push({ t, types, target, ts: Date.now() });
      if (window.__dragLog.length > 300) window.__dragLog.shift();
      const now = Date.now();
      if (t !== "dragover" || now - lastEngDiag > 500) {
        lastEngDiag = now;
        try {
          if (window.parent !== window) {
            window.parent.postMessage({ type: "photocraft-ai-dragdiag", ev: t, types, target,
              detail: JSON.stringify({ x: e.clientX, y: e.clientY }) }, "*");
          }
        } catch (err2) { /* logging only */ }
      }
    } catch (err) { /* logging must never break the drop */ }
  }, true);
});
document.addEventListener("dragenter", (e) => {
  if (!dragAccepted(e)) return;
  e.preventDefault();
  document.body.classList.add("image-drop");
});
document.addEventListener("dragover", (e) => {
  if (!dragAccepted(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  document.body.classList.add("image-drop");
});
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget && e.target !== document && e.target !== document.body) return;
  document.body.classList.remove("image-drop");
});
// Shared by the drop handler and the panel's forwarded drop: switch to I2I, show Generation
// Setup so the new Image 1 (and the mode) are visible, then upload.
function acceptDroppedImage(file, opts) {
  if (!generate.takesImageInput(state.unetName.value, state.clipType && state.clipType.value)) {
    ui.showToast("This model writes from text only — no image was added", "error");
    return;
  }
  if (state.generationMode.value !== "I2I") {
    state.generationMode.value = "I2I";
    ui.updateInputImageVisibility();
    ui.updatePromptFieldVisibility();
    ui.updateDimensionVisibility();
    ui.applyPromptDefaultsForMode("I2I");
    updateGenSetupSummary();
  }
  const ontoImage1 = !!(opts && opts.ontoImage1);
  const hasImage1 = !!mutableState.inputImageFilename;
  const canRefs = generate.supportsReferences(state.unetName.value, state.clipType && state.clipType.value);
  if (EMBEDDED && typeof showEmbedPane === "function") showEmbedPane("setup");
  // Drop/paste rule: the first picture is image 1 (the edit target). A further picture becomes the
  // next reference (image 2, image 3 …) on a model that takes references, so dropping a second
  // picture no longer overwrites the first. Dropped directly on the image 1 row, it replaces
  // image 1 instead — the pointer says which slot it means. One-image models always replace.
  if (!hasImage1 || ontoImage1 || !canRefs) {
    takeImageFile(file);
    ui.showToast(hasImage1 && (!canRefs || ontoImage1)
      ? "Image dropped — replaced Image 1"
      : "Image dropped — uploaded as Image 1", "success");
    return;
  }
  return generate.uploadExtraReference(file).then(slot => {
    if (slot) ui.showToast(`Image dropped — uploaded as Image ${slot}`, "success");
    return slot;
  });
}
document.addEventListener("drop", (e) => {
  document.body.classList.remove("image-drop");
  const ontoImage1 = !!(e.target && e.target.closest &&
    e.target.closest("#image1PreviewRow, #inputImageWrap"));
  // A PhotoCraft layer dragged here: it becomes image 1 (onto the image 1 row or when image 1 is
  // empty) or the next reference (dropped elsewhere in the image area with image 1 already set).
  let layer = null;
  try {
    const raw = e.dataTransfer && e.dataTransfer.getData("application/x-photocraft-layer");
    if (raw) layer = JSON.parse(raw);
  } catch (err) { layer = null; }
  // A layer dropped on the image 1 thumbnail replaces image 1; dropped anywhere else in the
  // image area it is added as the next reference (image 2, image 3 …) when image 1 is set.
  const ontoThumb = !!(e.target && e.target.closest && e.target.closest("#image1PreviewRow"));
  if (layer) { e.preventDefault(); loadPcLayer(layer, { ontoImage1: ontoThumb }); return; }
  const files = droppedImageFiles(e.dataTransfer);
  if (!files.length) {
    if (!EMBEDDED || !overImageArea(e)) return;
    e.preventDefault();
    // No picture and no layer id in the drag: PhotoCraft's own layer drags carry nothing we can
    // read, so take what the drag names as a layer if it matches one, else the selected layer.
    let text = "";
    try { text = (e.dataTransfer.getData("text/plain") || "").trim(); } catch (err) { text = ""; }
    const named = text && pcLayers.find(l => (l.name || "").toLowerCase() === text.toLowerCase());
    loadPcLayer(named || { id: "@active", name: "active layer" }, { ontoImage1: ontoThumb });
    return;
  }
  e.preventDefault();
  // Several pictures dropped at once: the first takes the free slot (image 1, or image 2 … when
  // image 1 is already set), each next one the slot after it.
  (async () => { for (const f of files) await acceptDroppedImage(f, { ontoImage1 }); })();
});
// The PhotoCraft AI panel forwards a file dropped on its own chrome (topbar, tabs) while the
// Generate tab is showing: the drop happens outside the iframe, so it arrives here as a message.
// The panel's own chrome reports when a drag is over it, so this frame drops its overlay instead
// of leaving it stuck behind a drop that lands outside the frame.
window.addEventListener("message", (ev) => {
  const d = ev.data;
  if (!d || d.type !== "photocraft-ai-panel-drag" || ev.source !== window.parent) return;
  document.body.classList.remove("image-drop");
});
window.addEventListener("message", (ev) => {
  const d = ev.data;
  if (!d || d.type !== "photocraft-ai-image-file" || !d.file) return;
  const blob = d.file;
  const file = (typeof File === "function")
    ? new File([blob], blob.name || "dropped.png", { type: blob.type || "image/png" })
    : blob;
  acceptDroppedImage(file);
});

// ── Auto-resize textarea ─────────────────
state.positivePrompt.addEventListener("input", () => ui.autoResizeTextarea(state.positivePrompt));

if (typeof ResizeObserver !== "undefined") {
  const ro = new ResizeObserver(() => ui.autoResizeTextarea(state.positivePrompt));
  ro.observe(state.positivePrompt);
}

// ── Resolve model default (user override > preset > fallback) ──
function resolveModelDefault(unet, field, fallback) {
  const data = getModelData(unet);
  if (data?.user_settings && data.user_settings[field] !== undefined) return data.user_settings[field];
  if (data?.preset && data.preset[field] !== undefined) return data.preset[field];
  return fallback;
}

// ── PhotoCraft as the I2I source (inside the panel only) ─────────
// The panel is the only place with an editor to ask, so the checkbox is hidden when the studio
// runs on its own; when it is ticked the file input is disabled, because the picture comes from
// PhotoCraft instead of from disk. EMBEDDED is declared with the modules' constants at the top.
// Where the next render's input came from: cleared whenever a file is chosen or pasted instead.
const renderSource = { from_photocraft: false, doc: "", size: null };
if (state.pcLayersWrap) state.pcLayersWrap.style.display = EMBEDDED ? "flex" : "none";

// ── PhotoCraft layers ───────────────────────
// Inside the PhotoCraft AI panel the open document's layers are listed here as chips. Drag a
// layer onto the image 1 thumbnail to make it image 1, or drop it anywhere in the image area to
// add it as image 2, image 3 …; a click does the same as a drop. Each layer is exported by the
// panel (only it can talk to PhotoCraft) and arrives as a picture for the normal upload path.
let pcLayers = [];

function renderPcLayers() {
  const list = state.pcLayersList;
  if (!list) return;
  list.innerHTML = "";
  if (!pcLayers.length) {
    if (state.pcLayersWrap) state.pcLayersWrap.style.display = EMBEDDED ? "flex" : "none";
    return;
  }
  if (state.pcLayersWrap) state.pcLayersWrap.style.display = "flex";
  for (const layer of pcLayers) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "pc-layer-chip" + (layer.visible ? "" : " hidden-layer");
    chip.textContent = layer.name || ("Layer " + layer.id);
    chip.title = `Drag into the image area to use “${layer.name || layer.id}” as an image`;
    chip.draggable = true;
    chip.addEventListener("dragstart", (ev) => {
      ev.dataTransfer.effectAllowed = "copy";
      ev.dataTransfer.setData("application/x-photocraft-layer", JSON.stringify(layer));
      ev.dataTransfer.setData("text/plain", "photocraft-layer:" + (layer.name || layer.id));
    });
    chip.addEventListener("click", () => loadPcLayer(layer, { ontoImage1: false }));
    list.appendChild(chip);
  }
}

async function loadPcLayer(layer, opts) {
  if (!generate.takesImageInput(state.unetName.value, state.clipType && state.clipType.value)) {
    ui.showToast("This model writes from text only — no image was added", "error");
    return;
  }
  if (state.generationMode.value !== "I2I") {
    state.generationMode.value = "I2I";
    ui.updateInputImageVisibility();
    ui.updatePromptFieldVisibility();
    ui.updateDimensionVisibility();
    ui.applyPromptDefaultsForMode("I2I");
    updateGenSetupSummary();
  }
  if (EMBEDDED && typeof showEmbedPane === "function") showEmbedPane("setup");
  state.status.value = `Exporting layer “${layer.name || layer.id}” from PhotoCraft…`;
  let file;
  try {
    file = await generate.fetchPhotoCraftLayer(layer);
  } catch (e) {
    state.status.value = e.message;
    ui.showToast(e.message, "error");
    return;
  }
  const intoImage1 = !!(opts && opts.ontoImage1);
  const hasImage1 = !!mutableState.inputImageFilename;
  const canRefs = generate.supportsReferences(state.unetName.value, state.clipType && state.clipType.value);
  if (!hasImage1 || intoImage1 || !canRefs) {
    takeImageFile(file);
    state.status.value = `Using PhotoCraft layer “${layer.name || layer.id}” as image 1.`;
    ui.showToast(`Layer “${layer.name || layer.id}” is image 1`, "success");
    return;
  }
  const slot = await generate.uploadExtraReference(file);
  if (slot) {
    state.status.value = `Using PhotoCraft layer “${layer.name || layer.id}” as image ${slot}.`;
    ui.showToast(`Layer “${layer.name || layer.id}” is image ${slot}`, "success");
  }
}

// A layer dropped on the panel chrome (outside the engine frame) arrives here as a picture.
window.addEventListener("message", (ev) => {
  const d = ev.data;
  if (ev.source !== window.parent) return;
  if (!d || d.type !== "photocraft-ai-layer-push" || !d.buffer) return;
  let file;
  try { file = new File([d.buffer], d.name || "photocraft-layer.png", { type: d.mime || "image/png" }); }
  catch (e) { return; }
  if (!generate.takesImageInput(state.unetName.value, state.clipType && state.clipType.value)) {
    ui.showToast("This model writes from text only — no image was added", "error");
    return;
  }
  if (state.generationMode.value !== "I2I") {
    state.generationMode.value = "I2I";
    ui.updateInputImageVisibility();
    ui.updatePromptFieldVisibility();
    ui.updateDimensionVisibility();
    ui.applyPromptDefaultsForMode("I2I");
    updateGenSetupSummary();
  }
  if (EMBEDDED && typeof showEmbedPane === "function") showEmbedPane("setup");
  const hasImage1 = !!mutableState.inputImageFilename;
  const canRefs = generate.supportsReferences(state.unetName.value, state.clipType && state.clipType.value);
  if (!hasImage1 || !canRefs) {
    takeImageFile(file);
    state.status.value = `Using dropped PhotoCraft layer as image 1.`;
    ui.showToast(`Dropped layer is image 1`, "success");
    return;
  }
  generate.uploadExtraReference(file).then(slot => {
    if (slot) {
      state.status.value = `Using dropped PhotoCraft layer as image ${slot}.`;
      ui.showToast(`Dropped layer is image ${slot}`, "success");
    }
  });
});

// The panel pushes the layer list every time it changes; an id-less message is the push.
window.addEventListener("message", (ev) => {
  const d = ev.data;
  if (ev.source !== window.parent) return;
  if (!d || d.type !== "photocraft-ai-layers" || d.id) return;
  pcLayers = (Array.isArray(d.layers) ? d.layers : []).slice(0, 3);
  renderPcLayers();
});

async function refreshPcLayers() {
  if (!EMBEDDED) return;
  const layers = await generate.fetchPhotoCraftLayers();
  if (layers.length || pcLayers.length) {
    pcLayers = layers.slice(0, 3);
    renderPcLayers();
  }
}
if (EMBEDDED) setTimeout(refreshPcLayers, 800);

// ── Generate ───────────────────────────────/ ── Generate ───────────────────────────────
state.btnGenerate.addEventListener("click", async () => {
  generate.setGenerateStatus("");
  const prompt = state.positivePrompt.value.trim();
  if (!prompt) {
    generate.setGenerateStatus("Positive prompt is required");
    return;
  }

  generate.setGenerateStatus("");
  setOutputMode('placeholder');
  state.status.value = "Generation queued...";

  const mode = state.generationMode.value;
  const unet = state.unetName.value;
  // Backstop for a text-only model (MOSS-Image) reaching a queued job: the mode select blocks it,
  // and so does the server, but a job must never be queued that cannot see its own source.
  if (mode === "I2I" && !generate.takesImageInput(unet, state.clipType && state.clipType.value)) {
    const why = "This model writes from text only — switch Generation Mode to T2I";
    state.status.value = why;
    generate.setGenerateStatus(why);
    return;
  }
  if (mode === "I2I" && !mutableState.inputImageFilename) {
    state.status.value = "I2I mode requires an input image";
    generate.setGenerateStatus("I2I mode requires an input image");
    return;
  }

  // Ensure model defaults are loaded
  const _genModeKey = mode === "I2I" ? "i2i" : "t2i";
  let modelData = mutableState.modelUserSettings[msKey(unet, _genModeKey)];
  if (!modelData || !modelData.preset) {
    try {
      modelData = await api.fetchModels(unet, _genModeKey, state.currentVariantId());
      if (modelData.status === "ok") mutableState.modelUserSettings[msKey(unet, _genModeKey)] = modelData;
    } catch (e) {
      console.warn("[Generate] Could not fetch model defaults:", e);
    }
  }

  // Snapshot: read every field from the visible prompt-tab inputs
  // (The clip type is read once, before the literal, because the reference gate below needs it:
  //  `snapshot.clip_type` inside the literal that defines `snapshot` is a TDZ ReferenceError.)
  const snapshotClipType = resolveModelDefault(unet, "clip_type", "");
  const snapshot = {
    positive_prompt: prompt,
    unet_name: unet,
    clip_name: resolveModelDefault(unet, "clip_name", ""),
    clip_type: snapshotClipType,
    vae_name: resolveModelDefault(unet, "vae_name", ""),
    lora1_name: state.lora1Name.value || "none",
    lora1_strength: num(state.lora1Strength.value, 0.0),
    lora2_name: state.lora2Name.value || "none",
    lora2_strength: num(state.lora2Strength.value, 0.0),
    sampler: (state.promptSampler && state.promptSampler.value) || resolveModelDefault(unet, "sampler", "euler"),
    scheduler: (state.promptScheduler && state.promptScheduler.value) || resolveModelDefault(unet, "scheduler", "simple"),
    steps: Math.round(num(state.promptSteps?.value, resolveModelDefault(unet, "steps", 8))),
    cfg: num(state.promptCFG?.value, resolveModelDefault(unet, "cfg", 1.0)),
    denoise: num(state.denoise.value, 1.0),
    generation_mode: mode,
    seed: state.seed.value,
    input_image_filename: mutableState.inputImageFilename,
    // image_2 … image_N, already uploaded by the PhotoCraft pull (empty for a disk file). Only the
    // 2.1 encoder has those slots, so a Krea/ERNIE/Z-Image edit sends image 1 and nothing else —
    // the server refuses references on any other model, and this never asks it to.
    reference_images: generate.supportsReferences(unet, snapshotClipType)
      ? (mutableState.referenceFilenames || []).map(r => r.filename)
      : [],
    pag_scale: num(state.promptPAG?.value, resolveModelDefault(unet, "pag_scale", 0.0)),
  };

  // Resolve dimensions from the visible prompt-tab inputs
  // A stored mp of 0 means "no resize" (the I2I default carries mp: 0). The API rejects
  // mp < 0.05 with a 422 on /api/generate, and calcDimensions(0) would floor the canvas to
  // 64×64 — so resolve 0 here: the source's own megapixels in I2I, the house 1.54 in T2I.
  const srcSize = mutableState.sourceImageSize;
  const srcMP = srcSize ? (srcSize[0] * srcSize[1]) / 1e6 : 0;
  const rawMP = num(state.mpInput.value, 1.54);
  if (mode === "T2I") {
    const mp = rawMP > 0 ? rawMP : 1.54;
    const ar = state.arInput.value || "9:16";
    snapshot.dimension_mode = "MP + AR";
    snapshot.mp = mp;
    snapshot.ar = ar;
    const arVal = ui.parseAspectRatio(ar);
    [snapshot.width, snapshot.height] = ui.calcDimensions(mp, arVal);
  } else if (mode === "I2I") {
    const mp = rawMP > 0 ? rawMP : (srcMP > 0 ? srcMP : 1.54);
    snapshot.dimension_mode = "MP + AR";
    snapshot.mp = mp;
    // The canvas follows the aspect-ratio field (defaults to the source's own ratio, editable).
    // Parse the exact field, not a rounded "9:16" label: calcDimensions floors to multiples of 64.
    snapshot.ar = state.arInput.value || "9:16";
    const exactAR = ui.parseAspectRatio(snapshot.ar);
    [snapshot.width, snapshot.height] = ui.calcDimensions(snapshot.mp, exactAR);
    // A source at its own megapixel count AND its own ratio renders at exactly that size
    // ("Direct" — "MP + AR" would floor it to multiples of 64 and a delivered layer would leave
    // a strip of the picture underneath showing). Any other ratio/size is MP + chosen AR; the
    // server centre-crops the input to that ratio.
    const sameAR = ui.i2iAspectMatchesSource && ui.i2iAspectMatchesSource(snapshot.ar);
    if (srcSize && sameAR && Math.abs(snapshot.mp - srcMP) / srcMP < 0.02) {
      snapshot.dimension_mode = "Direct";
      snapshot.width = srcSize[0];
      snapshot.height = srcSize[1];
      snapshot.mp = +srcMP.toFixed(3);
      snapshot.ar = `${srcSize[0]}:${srcSize[1]}`;
    }
    // The canvas an I2I job samples at is not free-form: the VAEs floor the latent to a
    // multiple of 8 and Qwen 2.1's encoder returns the edit latent at the reference's own
    // size rounded to 32, so 32 is the grid both accept. Snap before submitting, then hand
    // the server those exact pixels (below) so the field, the job card and the file all agree.
    [snapshot.width, snapshot.height] = ui.snapI2IDims(snapshot.width, snapshot.height);
    // Submit the pixels, not "MP + AR". The server recomputes that mode from the mp and the
    // ar *string*, and the string is a rounded label ("9:16" for a source that is really
    // 0.600), so it could render a different size than the one just computed and shown —
    // a card reading 960×1600 submitted as 896×1600. I2I always knows its exact size.
    snapshot.dimension_mode = "Direct";
  }

  const job = {
    id: mutableState.nextJobId++,
    status: "waiting",
    snapshot: snapshot,
    timestamp: Date.now(),
  };


  mutableState.jobQueue.push(job);
  generate.renderQueue();

  // The Output tab is gone — a finished render is announced to PhotoCraft AI and opened there, so
  // there is nothing to show here. Progress stays visible on every tab: the queue strips under the
  // status field and the Generate bar's status text.

  generate.processQueue();
});

// ── Open image browser (separate tab) ───────
// The button lived in the Output tab, so this never runs now; guarded the way #btnView100 is, so the
// module still loads when the element is absent.
if (state.btnOpenOutput) state.btnOpenOutput.addEventListener("click", () => {
  // Open the tab synchronously, inside the click handler — a window.open() after
  // an await/fetch is treated as a popup and blocked by the browser.
  let tab = null;
  try { tab = window.open("", "_blank"); } catch (_e) { tab = null; }

  if (tab) {
    // Placeholder page that waits for the Image Browser to answer, then goes there.
    // Without this the new tab shows "connection refused" while Flask boots.
    tab.document.write(
      "<!doctype html><title>Opening Image Browser…</title>" +
      "<body style=\"margin:0;display:flex;align-items:center;justify-content:center;" +
      "height:100vh;background:#0d0d12;color:#cfc9ff;" +
      "font:14px system-ui,sans-serif\">Starting Image Browser…</body>"
    );
  }

  state.status.value = "Opening Image Browser…";

  const fail = (msg) => {
    if (tab) { try { tab.close(); } catch (_e) {} }
    state.status.value = msg;
    ui.showToast(msg, "error");
  };

  api.openOutput()
    .then(data => {
      if (data.status !== "ok" || !data.url) {
        return fail(data.message || "Could not open Image Browser");
      }
      state.status.value = data.message;
      if (!tab) {
        // Popup blocked — fall back to navigating this tab.
        window.location.href = data.url;
        return;
      }
      const target = data.url;
      const deadline = Date.now() + 30000;
      const ping = () => {
        if (Date.now() > deadline) {
          tab.close();
          state.status.value = "Image Browser did not respond";
          ui.showToast("Image Browser did not respond", "error");
          return;
        }
        // no-cors: opaque response on any HTTP answer, rejects while the port is shut.
        fetch(target, { mode: "no-cors", cache: "no-store" })
          .then(() => { tab.location.replace(target); })
          .catch(() => setTimeout(ping, 700));
      };
      ping();
    })
    .catch(err => fail("Error: " + err.message));
});

// ── Prompt templates ───────────────────────
// The Templates menu always offers the user's saved prompts (define, load, save, delete — stored
// server-side in prompt-templates.json). The fourteen built-in Qwen-Image 2.1 edit prompts appear
// under it only while that model is selected: they are that engine's own idiom, and every other
// family would just be handed a prompt written for a different encoder. Picking an entry replaces
// the prompt (the button means "use this one") and shuts the menu again.
const qwenTemplates = initQwenTemplates({
  btn: state.btnQwenTemplates,
  menu: state.qwenTplMenu,
  onPromptText: () => (state.positivePrompt ? state.positivePrompt.value : ""),
  onNotice: (msg, kind) => ui.showToast(msg, kind === "error" ? "error" : "success"),
  onPick(tpl) {
    const ta = state.positivePrompt;
    if (!ta) return;
    ta.value = tpl.prompt;
    ta.focus();
    ta.setSelectionRange(tpl.prompt.length, tpl.prompt.length);
    // Autosave and the setup summary listen for these; setting .value alone leaves both stale.
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    if (tpl.saved) {
      state.status.value = `Template · ${tpl.title}.`;
    } else {
      const need = tpl.images > 1 ? `image 1 + image ${tpl.images === 2 ? "2" : `2–${tpl.images}`}` : "one image";
      state.status.value = `Template ${tpl.n} · ${tpl.title} — its example uses ${need}.`;
    }
  },
});

// Everything that depends on the selected model rather than on the mode. One test decides all of
// it: whether the run can take the extra reference layers (Qwen-Image 2.1 only), so the template
// button and the PhotoCraft checkbox wording can never disagree with what the server will accept.
function updateModelDependentUi() {
  const unetNow = state.unetName && state.unetName.value;
  const clipNow = state.clipType && state.clipType.value;
  const refs = generate.supportsReferences(unetNow, clipNow);
  qwenTemplates.setBuiltinsVisible(refs);

  // Text-only models (MOSS-Image) cannot run I2I: the picture would be uploaded and then never
  // reach the graph. The option is disabled rather than silently failing, and a mode left over
  // from the previous model falls back to T2I with a line saying why.
  const takesImage = generate.takesImageInput(unetNow, clipNow);
  const i2iOption = state.generationMode && state.generationMode.querySelector('option[value="I2I"]');
  if (i2iOption) {
    i2iOption.disabled = !takesImage;
    i2iOption.textContent = takesImage ? "I2I" : "I2I (no image input)";
  }
  if (!takesImage && state.generationMode.value === "I2I") {
    state.generationMode.value = "T2I";
    ui.updatePromptFieldVisibility();
    ui.updateDimensionVisibility();
    ui.applyPromptDefaultsForMode("T2I");
    // A family name reads better than the checkpoint filename in a 430 px column.
    const label = clipNow === "moss_image"
      ? "MOSS-Image"
      : String(unetNow || "This model").replace(/\.(safetensors|gguf|ckpt|pt)$/i, "");
    state.status.value = `${label} writes from text only — switched to T2I.`;
  }
}
updateModelDependentUi();

// ── Paste into the prompt ───────────────────
// Reads the clipboard straight into #positivePrompt at the caret, behaving like a real paste:
// the selection (or the insertion point) is replaced, not the whole prompt. Chromium only exposes
// the clipboard API in a secure context and to a frame the host allows (see the panel's iframe
// `allow=`) — over plain http on a LAN address it is simply absent, so say so and put the caret
// back in the field rather than failing silently.
if (state.btnPastePrompt) {
  state.btnPastePrompt.addEventListener("click", async () => {
    const ta = state.positivePrompt;
    if (!ta) return;
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      ta.focus();
      state.status.value = "Clipboard needs https or localhost — press Ctrl+V in the prompt";
      return;
    }
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      ta.focus();
      state.status.value = "The browser blocked the clipboard — press Ctrl+V in the prompt";
      return;
    }
    if (!text) {
      ta.focus();
      state.status.value = "The clipboard is empty";
      return;
    }
    // Replace, do not merge: the button answers "put this in the prompt", so the old text goes. A
    // caret insert is still available the normal way — Ctrl+V in the field.
    ta.value = text;
    ta.focus();
    ta.setSelectionRange(text.length, text.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    state.status.value = `Pasted ${text.length} characters from the clipboard`;
  });
}

// ── Reset prompt tab to defaults ─────────────
if (state.btnResetPrompt) {
  state.btnResetPrompt.addEventListener("click", () => {
    ui.resetPromptTabToDefaults();
  });
}

// ── Cursor glow ────────────────────────────
document.addEventListener("mousemove", (e) => {
  ui.moveCursorGlow(e.clientX, e.clientY);
  if (mutableState.cursorTimeout) clearTimeout(mutableState.cursorTimeout);
  mutableState.cursorTimeout = setTimeout(() => {
    ui.hideCursorGlow();
  }, 1000);
});

// ── Sticky header offset ───────────────────
// The topbar is sticky and the sub-tab bar pins beneath it. Its height
// varies (font loading, narrow screens), so measure it rather than hardcoding
// the offsets in CSS.
function syncTopbarHeight() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  document.documentElement.style.setProperty(
    "--topbar-h", Math.round(topbar.getBoundingClientRect().height) + "px"
  );
}
syncTopbarHeight();
window.addEventListener("resize", syncTopbarHeight);
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(syncTopbarHeight);
}

// ── Image Cropper ──────────────────────────
if (state.cropperCanvas) {
  state.cropperCanvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const pos = cropper.getMousePos(e);
    const r = cropper.constrainRect(mutableState.cropStart.x, mutableState.cropStart.y, mutableState.cropEnd.x, mutableState.cropEnd.y);
    if (r.w > 0 && r.h > 0 && cropper.pointInRect(pos.x, pos.y, r.x, r.y, r.w, r.h)) {
      mutableState.isDragging = true;
      mutableState.dragStartMouse = { x: pos.x, y: pos.y };
      mutableState.dragStartRect = { x: r.x, y: r.y, w: r.w, h: r.h };
    } else {
      mutableState.isDrawing = true;
      mutableState.cropStart = { x: pos.x, y: pos.y };
      mutableState.cropEnd = { x: pos.x, y: pos.y };
    }
    state.cropperPreviewPanel.classList.add("hidden");
    cropper.drawCropOverlay();
  });

  state.cropperCanvas.addEventListener("mousemove", (e) => {
    if (mutableState.isDrawing) {
      const pos = cropper.getMousePos(e);
      mutableState.cropEnd = { x: pos.x, y: pos.y };
      cropper.drawCropOverlay();
    } else if (mutableState.isDragging) {
      const pos = cropper.getMousePos(e);
      const dx = pos.x - mutableState.dragStartMouse.x;
      const dy = pos.y - mutableState.dragStartMouse.y;
      mutableState.cropStart = { x: mutableState.dragStartRect.x + dx, y: mutableState.dragStartRect.y + dy };
      mutableState.cropEnd = { x: mutableState.dragStartRect.x + mutableState.dragStartRect.w + dx, y: mutableState.dragStartRect.y + mutableState.dragStartRect.h + dy };
      cropper.drawCropOverlay();
    }
  });

  state.cropperCanvas.addEventListener("mouseup", cropper.endCrop);
  state.cropperCanvas.addEventListener("mouseleave", cropper.endCrop);
}

if (state.btnView100) state.btnView100.addEventListener("click", cropper.openCropper);
if (state.btnCropperClose) state.btnCropperClose.addEventListener("click", cropper.closeCropper);
if (state.cropperBackdrop) state.cropperBackdrop.addEventListener("click", cropper.closeCropper);
if (state.cropperAR) state.cropperAR.addEventListener("change", () => {
  if (!mutableState.isDrawing) cropper.drawCropOverlay();
});
if (state.btnCopyCrop) {
  state.btnCopyCrop.addEventListener("click", cropper.copyCropToClipboard);
}

// ── Defaults Tab Logic ─────────────────────
// The model sub-tabs are built from the registry (js/models.js) after /api/config answers, so
// these are delegated rather than bound to the buttons that happened to exist at load.
// The model picker is a dropdown (space over eight tabs); picking one loads its defaults.
// Model picker, variants, save and reset live in js/defaults.js (bindDefaultsTab).
defaults.bindDefaultsTab();
// Paths moved to the Models tab (js/models.js owns those fields).
models.bindModelsTab();

// Bind range value displays in Prompt tab
ui.bindRange(state.denoise, state.denoiseVal);
ui.bindRange(state.lora1Strength, state.lora1StrengthVal);
ui.bindRange(state.lora2Strength, state.lora2StrengthVal);
if (state.promptSteps) ui.bindRange(state.promptSteps, state.promptStepsVal);
if (state.promptCFG) ui.bindRange(state.promptCFG, state.promptCFGVal);
if (state.promptPAG) ui.bindRange(state.promptPAG, state.promptPAGVal);

// Sampling profile selector: applying a profile writes the four sampling
// fields; editing any of them by hand flips the selector to Custom.
if (state.promptProfile) {
  state.promptProfile.addEventListener("change", () => {
    ui.applyProfile(state.promptProfile.value);
  });
  [state.promptSampler, state.promptScheduler, state.promptSteps, state.promptCFG]
    .forEach(el => {
      if (!el) return;
      el.addEventListener(el === state.promptSteps || el === state.promptCFG ? "input" : "change",
        () => { state.promptProfile.value = ui.detectProfile(); });
    });
}
// Bind range value displays in Defaults tab
ui.bindRange(state.defaultsSteps, state.defaultsStepsVal);
ui.bindRange(state.defaultsCFG, state.defaultsCFGVal);
ui.bindRange(state.defaultsDenoise, state.defaultsDenoiseVal);
ui.bindRange(state.defaultsLora1Strength, state.defaultsLora1StrengthVal);
ui.bindRange(state.defaultsLora2Strength, state.defaultsLora2StrengthVal);
// Prompt tab Phase 1 / Phase 2 ranges

// ── Post-processing: Vibrance / Curves layers in the picture open in PhotoCraft ──
initAdjustments();

// ── Post-Process bindings ──────────────────
postprocess.bindPostProcessRanges();
postprocess.bindPostProcessToggle();
if (state.btnApplyPostProcess) state.btnApplyPostProcess.addEventListener("click", postprocess.applyPostProcess);
if (state.btnResetPostProcess) state.btnResetPostProcess.addEventListener("click", postprocess.resetPostProcess);
// Always default toggle OFF — sliders stay at their restored/persisted positions
if (state.ppEnabled) state.ppEnabled.checked = false;
postprocess.updateToggleUI?.();
postprocess.restoreOriginalImage?.();
