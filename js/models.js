/* models.js — the Models tab: which ComfyUI folder to read, and what each model is made of.
 *
 * A diffusion model file generates nothing on its own: it needs the text encoder it was trained
 * against and that family's VAE. Until this tab existed those pairings were hardcoded to the file
 * names on one machine, which is the single thing that stopped the app running anywhere else.
 * /api/registry returns the folder, the files actually on disk, and the saved pairings; Save posts
 * them back and the server writes config.json (plus the presets/lists the rest of the app reads).
 */

import * as state from "./state-v2.js?v=x103";
import { mutableState } from "./state-v2.js?v=x103";
import { fetchRegistry, saveRegistry, detectComfy, fetchConfig, fetchVariants } from "./api.js?v=x103";
import { showToast, fillSelect, fillModelSelect } from "./ui.js?v=x103";

let reg = null;          // last /api/registry payload
let dirty = false;       // unsaved edits exist

const el = (id) => document.getElementById(id);

// ── Rendering ───────────────────────────────────────────────────────────────────
function optionList(select, names, current, emptyLabel) {
  select.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = emptyLabel;
  select.appendChild(blank);
  names.forEach(n => {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = n;
    select.appendChild(opt);
  });
  select.value = names.includes(current) ? current : "";
  if (current && !names.includes(current)) {
    // The file is named but not on disk: keep it visible instead of silently resetting the field
    const opt = document.createElement("option");
    opt.value = current;
    opt.textContent = current + "  (not in folder)";
    select.appendChild(opt);
    select.value = current;
  }
}

function filesOf(kind) {
  return (reg && reg.scanned && reg.scanned[kind]) || [];
}

function namesOf(kind) {
  return filesOf(kind).map(f => f.name);
}

function renderFolders() {
  if (!reg) return;
  el("modelsComfyRoot").value = reg.paths.comfy_root || "";
  el("modelsComfyPython").value = reg.paths.comfy_python || "";
  el("modelsOutputDir").value = reg.paths.output_dir || "";
  el("modelsLorasRoot").value = reg.paths.loras_root || "";
  el("modelsComfyHost").value = reg.paths.comfy_host || "";
  // One line: status + short counts. The scanned folder paths are diagnostic, so they live
  // under "More paths…" instead of taking a row under the field.
  const SHORT = { unet: "models", text_encoder: "enc", vae: "VAE", lora: "LoRA", clip: "CLIP" };
  const counts = Object.entries(reg.scanned || {})
    .map(([kind, files]) => `${files.length} ${SHORT[kind] || kind.replace("_", " ")}`)
    .join(" · ");
  const dirs = (reg.dirs_resolved && reg.dirs_resolved.unet) || [];
  // Kept short so the inline "(more paths…)" toggle fits on the same line in the panel column.
  const st = el("modelsFolderStatus");
  st.innerHTML =
    `<span class="${reg.comfy_running ? "ok" : "warn"}">${reg.comfy_running ? "● ComfyUI" : "○ ComfyUI"}</span>` +
    ` — ${counts || "found nothing"}`;
  st.title = (reg.comfy_running ? "ComfyUI answering" : "ComfyUI not answering") + " — found " +
    Object.entries(reg.scanned || {}).map(([k, f]) => `${f.length} ${k.replace("_", " ")}${f.length === 1 ? "" : "s"}`).join(", ");
  if (el("modelsDirs")) el("modelsDirs").textContent = dirs.length ? dirs.join(" · ") : "no model folders";
}

function renderCard(entry, index) {
  const card = document.createElement("div");
  card.className = "model-card";
  card.dataset.idx = String(index);

  const head = document.createElement("div");
  head.className = "model-card-head";
  head.innerHTML = `
    <input class="model-name" type="text" placeholder="Name shown in the app" value="${(entry.name || "").replace(/"/g, "&quot;")}">
    <span class="model-flag ${entry.exists ? "hidden" : ""}">file missing</span>
    <button class="model-del" title="Remove this model">&times;</button>`;
  card.appendChild(head);

  const field = (label, node) => {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const lab = document.createElement("label");
    lab.textContent = label;
    wrap.append(lab, node);
    return wrap;
  };

  const unet = document.createElement("select");
  unet.className = "model-unet";
  optionList(unet, namesOf("unet"), entry.unet || "", "— choose a model file —");
  card.appendChild(field("Model file (diffusion model)", unet));

  const encoder = document.createElement("select");
  encoder.className = "model-encoder";
  optionList(encoder, namesOf("text_encoder"), entry.text_encoder || "", "— choose a text encoder —");
  card.appendChild(field("Text encoder", encoder));

  const encType = document.createElement("select");
  encType.className = "model-enc-type";
  optionList(encType, (reg && reg.encoder_types) || [], entry.encoder_type || "", "— encoder type —");
  card.appendChild(field("Encoder type (CLIP type)", encType));

  const vae = document.createElement("select");
  vae.className = "model-vae";
  optionList(vae, namesOf("vae"), entry.vae || "", "— choose a VAE —");
  card.appendChild(field("VAE", vae));

  const row = document.createElement("div");
  row.className = "form-row three";
  const num = (cls, label, value, min, max, step) => {
    const input = document.createElement("input");
    input.type = "number";
    input.className = cls;
    input.value = value === undefined || value === null ? "" : value;
    input.min = min; input.max = max; input.step = step;
    return field(label, input);
  };
  row.append(
    num("model-steps", "Steps", entry.steps, 1, 100, 1),
    num("model-cfg", "CFG", entry.cfg, 0, 20, 0.1),
  );
  const samplerWrap = document.createElement("div");
  samplerWrap.className = "field";
  const sampler = document.createElement("select");
  sampler.className = "model-sampler";
  optionList(sampler, (reg && reg.samplers) || [], entry.sampler || "euler", "— sampler —");
  const slabel = document.createElement("label");
  slabel.textContent = "Sampler";
  samplerWrap.append(slabel, sampler);
  row.appendChild(samplerWrap);
  card.appendChild(row);

  const row2 = document.createElement("div");
  row2.className = "form-row two";
  const schedWrap = document.createElement("div");
  schedWrap.className = "field";
  const sched = document.createElement("select");
  sched.className = "model-scheduler";
  optionList(sched, (reg && reg.schedulers) || [], entry.scheduler || "simple", "— scheduler —");
  const slabel2 = document.createElement("label");
  slabel2.textContent = "Scheduler";
  schedWrap.append(slabel2, sched);
  row2.appendChild(schedWrap);
  card.appendChild(row2);

  // ── behaviour ──
  card.addEventListener("input", () => { dirty = true; });
  card.addEventListener("change", () => { dirty = true; });

  // No confirm() dialog: removing a card only edits the list in front of you — nothing is written
  // until Save models, so a mistake costs a reload. A modal here also blocks a panel that hosts
  // this app in an iframe.
  card.querySelector(".model-del").addEventListener("click", () => {
    const idx = Number(card.dataset.idx);
    collect();                     // keep the other cards' edits
    mutableState.registryModels.splice(idx, 1);
    renderList();
    dirty = true;
  });

  return card;
}

function renderList() {
  const list = el("modelsList");
  list.innerHTML = "";
  const models = mutableState.registryModels || [];
  if (!models.length) {
    const empty = document.createElement("div");
    empty.className = "models-hint";
    empty.textContent = "No models yet. Set the ComfyUI folder above, press Scan folder, then Add model "
      + "and pair the model file with its text encoder and VAE.";
    list.appendChild(empty);
    return;
  }
  models.forEach((entry, i) => list.appendChild(renderCard(entry, i)));
}

// ── Reading the cards back ──────────────────────────────────────────────────────
function collect() {
  const list = el("modelsList");
  const out = [];
  list.querySelectorAll(".model-card").forEach(card => {
    const val = (sel) => (card.querySelector(sel) || {}).value || "";
    const unet = val(".model-unet");
    if (!unet) return;                       // a card with no file chosen is not a model yet
    out.push({
      name: val(".model-name").trim() || unet.replace(/\.(safetensors|gguf)$/i, ""),
      unet,
      loader: /\.gguf$/i.test(unet) ? "UnetLoaderGGUF" : "UNETLoader",
      text_encoder: val(".model-encoder"),
      encoder_type: val(".model-enc-type"),
      vae: val(".model-vae"),
      steps: val(".model-steps") === "" ? undefined : Number(val(".model-steps")),
      cfg: val(".model-cfg") === "" ? undefined : Number(val(".model-cfg")),
      sampler: val(".model-sampler") || undefined,
      scheduler: val(".model-scheduler") || undefined,
    });
  });
  mutableState.registryModels = out;
  return out;
}

// ── Public API ─────────────────────────────────────────────────────────────────
export function isDirty() {
  return dirty;
}

export function loadModelsTab(force) {
  if (reg && !force && !dirty) {
    renderFolders();
    renderList();
    return;
  }
  el("modelsFolderStatus").textContent = "Scanning…";
  fetchRegistry().then(data => {
    if (data.status !== "ok") {
      el("modelsFolderStatus").textContent = data.message || "Could not read the registry";
      return;
    }
    reg = data;
    mutableState.registryModels = (data.models || []).map(m => ({ ...m }));
    renderFolders();
    renderList();
    refreshAppFromRegistry(data);
    dirty = false;
  });
}

function refreshAppFromRegistry(data) {
  // The saved registry is what the rest of the app selects from, so rebuild both the Prompt tab's
  // model list and the Defaults sub-tabs from the payload the server just returned.
  // The select value stays the file name (that is what the API takes); the label shown to the
  // user is the friendly model name from the registry ("Qwen-Image 2.1", not the .safetensors file).
  mutableState.modelLabels = Object.fromEntries((data.models || []).map(m => [m.unet, m.name || ""]));
  const info = (data.models || []).map(m => ({
    name: m.unet,
    label: m.name || "", 
    kind: /\.gguf$/i.test(m.unet) ? "gguf" : "safetensors",
    size_gb: null,
  }));
  const names = info.map(i => i.name);
  if (state.unetName) {
    const previous = state.unetName.value;
    const prevOpt = state.unetName.selectedOptions[0];
    const prevVar = (prevOpt && prevOpt.dataset && prevOpt.dataset.variant) || "";
    fillModelSelect(state.unetName, info, names);
    const hit = [...state.unetName.options].find(o => o.value === previous && (o.dataset.variant || "") === prevVar)
      || [...state.unetName.options].find(o => o.value === previous);
    if (hit) hit.selected = true;
  }
  rebuildDefaultsTabs(data.models || []);
  // Variants may have been created before this page loaded (another window, a saved file):
  // pull the full list so the model picker can show them under "Variants".
  api.fetchVariants().then(v => {
    if (v && v.status === "ok" && v.variants) {
      mutableState.variants = v.variants;
      try { window.dispatchEvent(new CustomEvent("variants-changed")); } catch (e) {}
    }
  }).catch(() => {});
  try { window.dispatchEvent(new CustomEvent("registry-saved", { detail: { models: data.models || [] } })); } catch (e) {}
}

export function rebuildDefaultsTabs(models) {
  const sel = el("defaultsModelTabs");
  if (!sel) return;
  const activeModel = sel.value || "";
  sel.innerHTML = "";
  models.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.unet;
    opt.textContent = m.name || m.unet;
    opt.title = m.unet;
    sel.appendChild(opt);
  });
  if (activeModel && [...sel.options].some(o => o.value === activeModel)) sel.value = activeModel;

}

function save() {
  const models = collect();
  const body = {
    paths: {
      comfy_root: el("modelsComfyRoot").value.trim(),
      comfy_python: el("modelsComfyPython").value.trim(),
      output_dir: el("modelsOutputDir").value.trim(),
      loras_root: el("modelsLorasRoot").value.trim(),
      comfy_host: el("modelsComfyHost").value.trim(),
    },
    model_dirs: (reg && reg.model_dirs) || {},
    models,
  };
  const btn = el("btnSaveModels");
  btn.disabled = true;
  saveRegistry(body).then(data => {
    btn.disabled = false;
    if (data.status !== "ok") {
      showToast(data.message || "Could not save", "error");
      return;
    }
    reg = data;
    mutableState.registryModels = (data.models || []).map(m => ({ ...m }));
    renderFolders();
    renderList();
    refreshAppFromRegistry(data);
    dirty = false;
    const warn = (data.warnings || []).length;
    showToast(data.message || "Models saved", warn ? "error" : "success");
    if (warn) {
      el("modelsFolderStatus").innerHTML =
        `<span class="warn">${data.warnings.map(w => `• ${w}`).join("<br>")}</span>`;
    }
  }).catch(err => {
    btn.disabled = false;
    showToast(`Could not save: ${err.message}`, "error");
  });
}

function addModel() {
  const models = collect();
  models.push({ name: "", unet: "", text_encoder: "", encoder_type: "", vae: "", steps: 8, cfg: 1.0 });
  mutableState.registryModels = models;
  renderList();
  dirty = true;
  const cards = el("modelsList").querySelectorAll(".model-card");
  const last = cards[cards.length - 1];
  if (last) {
    last.scrollIntoView({ block: "nearest" });
    const nameInput = last.querySelector(".model-name");
    if (nameInput) nameInput.focus();
  }
}

function scan() {
  // Re-read the folder with the path as typed, without saving the registry first.
  const root = el("modelsComfyRoot").value.trim();
  if (root && reg && root !== reg.paths.comfy_root) {
    // collect() keeps edits the user made to the model cards; the old code posted the stale `reg`.
    const edited = typeof collect === "function" ? collect() : null;
    const body = {
      paths: { ...(edited?.paths || reg.paths), comfy_root: root },
      model_dirs: edited?.model_dirs || reg.model_dirs || {},
      models: edited?.models || (reg.models || []).map(m => ({ ...m })),
    };
    el("modelsFolderStatus").textContent = "Scanning " + root + " …";
    saveRegistry(body).then(data => {
      if (data.status !== "ok") {
        showToast(data.message || "That folder did not work", "error");
        el("modelsFolderStatus").textContent = data.message || "Scan failed";
        return;
      }
      reg = data;
      dirty = false;
      renderFolders();
      renderList();
      refreshAppFromRegistry(data);
      showToast("Rescanned " + data.paths.comfy_root, "success");
    });
    return;
  }
  loadModelsTab(true);
}

function detect() {
  el("modelsFolderStatus").textContent = "Looking for a ComfyUI install…";
  detectComfy().then(data => {
    const hits = (data.candidates || []).filter(c => c.has_models || c.has_main);
    if (!hits.length) {
      el("modelsFolderStatus").innerHTML =
        '<span class="warn">No ComfyUI install found in the usual places — type its folder above.</span>';
      return;
    }
    const best = hits[0];
    el("modelsComfyRoot").value = best.path;
    if (best.python) el("modelsComfyPython").value = best.python;
    el("modelsFolderStatus").innerHTML = hits
      .map(c => `<span class="${c.path === best.path ? "ok" : "dim"}">${c.path}` +
        ` — ${c.models.unet} models, ${c.models.text_encoder} encoders, ${c.models.vae} VAEs</span>`)
      .join("<br>");
    showToast(hits.length === 1 ? "Found " + best.path : `Found ${hits.length} installs — the first is filled in`,
      "success");
  });
}

export function bindModelsTab() {
  if (!el("modelsPanel")) return;
  el("btnSaveModels").addEventListener("click", save);
  el("btnAddModel").addEventListener("click", addModel);
  el("btnScanModels").addEventListener("click", scan);
  el("btnDetectComfy").addEventListener("click", detect);
  el("btnToggleAdvanced").addEventListener("click", () => {
    el("modelsAdvanced").classList.toggle("hidden");
  });
  // Load the registry once at startup so the model pickers show the friendly names from the
  // first paint instead of raw .safetensors file names.
  loadModelsTab();
}

// Rebuild the Defaults sub-tabs from the config the app already loaded (called once at startup).
export function seedDefaultsTabs(config) {
  const models = (config.unet_models || []).map(name => ({ name, unet: name }));
  rebuildDefaultsTabs(models);
}
