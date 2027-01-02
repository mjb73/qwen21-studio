/* defaults.js — defaults tab logic (model picker, variants, save/reset) */

import * as state from "./state-v2.js?v=x103";
import { mutableState } from "./state-v2.js?v=x103";
import { fetchDefaults, fetchVariants, saveVariant } from "./api.js?v=x103";
import { showToast, fillSelect } from "./ui.js?v=x103";

export function getActiveDefaultsModel() {
  const sel = document.getElementById("defaultsModelTabs");
  return (sel && sel.value) || "qwen_image_2.1_int8_convrot.safetensors";
}

function getActiveVariant() {
  return (state.defaultsVariant && state.defaultsVariant.value) || "";
}

// The variant dropdown: "Default" (the model's own defaults) plus one entry per variant.
function renderVariantOptions(model, keep) {
  const sel = state.defaultsVariant;
  if (!sel) return;
  const variants = mutableState.variants[model] || [];
  sel.innerHTML = "";
  const base = document.createElement("option");
  base.value = "";
  base.textContent = "Default";
  sel.appendChild(base);
  variants.forEach(v => {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = v.name;
    sel.appendChild(opt);
  });
  if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  else sel.value = "";
  if (state.btnDeleteVariant) state.btnDeleteVariant.disabled = !sel.value;
}

function fillFormFromDefaults(data) {
  if (!data || data.status !== "ok" || !data.defaults) return;
  const d = data.defaults;
  // `??` not `||`: a stored 0 (an I2I megapixel count of 0 means "no resize") is a real value —
  // `|| 1.54` silently replaced it and the next Save wrote the fallback over it.
  const lorasList = (data.loras && data.loras.length > 0) ? data.loras : ["none"];
  fillSelect(state.defaultsLora1Name, lorasList);
  fillSelect(state.defaultsLora2Name, lorasList);
  state.defaultsSampler.value = d.sampler ?? "euler";
  state.defaultsScheduler.value = d.scheduler ?? "simple";
  state.defaultsSteps.value = d.steps ?? 8;
  state.defaultsStepsVal.textContent = d.steps ?? 8;
  state.defaultsCFG.value = d.cfg ?? 1.0;
  state.defaultsCFGVal.textContent = d.cfg ?? 1.0;
  state.defaultsDenoise.value = d.denoise ?? 1.0;
  state.defaultsDenoiseVal.textContent = d.denoise ?? 1.0;
  state.defaultsMP.value = d.mp ?? 1.54;
  state.defaultsAR.value = d.ar ?? "9:16";
  state.defaultsLora1Name.value = d.lora1_name ?? "none";
  state.defaultsLora1Strength.value = d.lora1_strength ?? 0.0;
  state.defaultsLora1StrengthVal.textContent = d.lora1_strength ?? 0.0;
  state.defaultsLora2Name.value = d.lora2_name ?? "none";
  state.defaultsLora2Strength.value = d.lora2_strength ?? 0.0;
  state.defaultsLora2StrengthVal.textContent = d.lora2_strength ?? 0.0;
}

function collectFormDefaults() {
  return {
    sampler: state.defaultsSampler.value,
    scheduler: state.defaultsScheduler.value,
    steps: parseInt(state.defaultsSteps.value, 10),
    cfg: parseFloat(state.defaultsCFG.value),
    denoise: parseFloat(state.defaultsDenoise.value),
    mp: parseFloat(state.defaultsMP.value),
    ar: state.defaultsAR.value,
    lora1_name: state.defaultsLora1Name.value,
    lora1_strength: parseFloat(state.defaultsLora1Strength.value),
    lora2_name: state.defaultsLora2Name.value,
    lora2_strength: parseFloat(state.defaultsLora2Strength.value),
  };
}

function refreshVariants(model, keep, after) {
  return fetchVariants(model).then(vdata => {
    if (vdata && vdata.status === "ok") {
      mutableState.variants[model] = vdata.variants || [];
      renderVariantOptions(model, keep);
      try { window.dispatchEvent(new CustomEvent("variants-changed")); } catch (e) {}
    }
    if (typeof after === "function") after();
  }).catch(() => {});
}

export function loadDefaultsTab() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  const wanted = getActiveVariant();
  fetchDefaults({ action: "load", unet_name: model, mode, variant_id: wanted })
    .then(fillFormFromDefaults);
  refreshVariants(model, wanted);
}

/** Point the Defaults mode selector at the Generation mode — the settings being edited are the
 * ones the next render will use. Called when the settings sheet opens and when the mode changes. */
export function syncModeToGeneration() {
  if (!state.defaultsMode) return;
  const gen = (state.generationMode && state.generationMode.value === "I2I") ? "i2i" : "t2i";
  if (state.defaultsMode.value !== gen) state.defaultsMode.value = gen;
}

export function saveDefaults() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  const variant = getActiveVariant();
  fetchDefaults({
    action: "save",
    unet_name: model,
    mode,
    variant_id: variant,
    defaults: collectFormDefaults(),
  }).then(data => {
    showToast(data.message || "Defaults saved", data.status === "ok" ? "success" : "error");
    if (data.status === "ok" && variant) refreshVariants(model, variant, loadDefaultsTab);
  });
}

export function resetDefaults() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  const variant = getActiveVariant();
  fetchDefaults({ action: "reset", unet_name: model, mode, variant_id: variant })
    .then(data => {
      if (data.status !== "ok") {
        showToast(data.message || "Could not reset defaults", "error");
        return;
      }
      fillFormFromDefaults(data);
      const v = (mutableState.variants[model] || []).find(x => x.id === variant);
      showToast(variant
        ? `${v ? v.name : "Variant"} ${mode.toUpperCase()} reset to model defaults`
        : "Defaults reset to config", "success");
    })
    .catch(() => showToast("Failed to reset defaults", "error"));
}

// ── Variants: create / delete ────────────────────────────────────────────────────────────────
function openNewVariantRow() {
  if (!state.variantNewRow) return;
  state.variantNewRow.classList.remove("hidden");
  if (state.variantNameInput) { state.variantNameInput.value = ""; state.variantNameInput.focus(); }
}

function closeNewVariantRow() {
  if (state.variantNewRow) state.variantNewRow.classList.add("hidden");
}

export function bindDefaultsTab() {
  if (state.defaultsModelTabs) {
    state.defaultsModelTabs.addEventListener("change", () => {
      // A different model has its own variants: start from its Default.
      if (state.defaultsVariant) state.defaultsVariant.value = "";
      loadDefaultsTab();
    });
  }
  if (state.defaultsMode) state.defaultsMode.addEventListener("change", loadDefaultsTab);
  if (state.defaultsVariant) {
    state.defaultsVariant.addEventListener("change", () => {
      if (state.btnDeleteVariant) state.btnDeleteVariant.disabled = !state.defaultsVariant.value;
      loadDefaultsTab();
    });
  }
  if (state.btnNewVariant) state.btnNewVariant.addEventListener("click", openNewVariantRow);
  if (state.btnVariantCancel) state.btnVariantCancel.addEventListener("click", closeNewVariantRow);
  if (state.variantNameInput) {
    state.variantNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); addVariant(); }
      if (e.key === "Escape") closeNewVariantRow();
    });
  }
  if (state.btnVariantAdd) state.btnVariantAdd.addEventListener("click", addVariant);
  if (state.btnDeleteVariant) {
    state.btnDeleteVariant.addEventListener("click", () => {
      const model = getActiveDefaultsModel();
      const id = getActiveVariant();
      if (!id) { showToast("Pick a variant to delete", "error"); return; }
      saveVariant({ action: "delete", unet_name: model, id }).then(data => {
        showToast(data.message || "Deleted variant", data.status === "ok" ? "success" : "error");
        closeNewVariantRow();
        refreshVariants(model, "", loadDefaultsTab);
      }).catch(() => showToast("Could not delete the variant", "error"));
    });
  }
  if (state.btnSaveDefaults) state.btnSaveDefaults.addEventListener("click", saveDefaults);
  if (state.btnResetDefaults) state.btnResetDefaults.addEventListener("click", resetDefaults);
}

function addVariant() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  const name = ((state.variantNameInput && state.variantNameInput.value) || "").trim();
  if (!name) {
    showToast("Type a name for the variant", "error");
    if (state.variantNameInput) state.variantNameInput.focus();
    return;
  }
  // Starts from whatever the form shows now (so a tweaked model defaults can be saved as-is).
  // An existing name is overwritten (that mode's block only); a new name makes a variant that
  // covers both modes (the other mode is seeded from the model's defaults server-side).
  saveVariant({ action: "save", unet_name: model, name, mode, defaults: collectFormDefaults() })
    .then(data => {
      if (data.status !== "ok") {
        showToast(data.message || "Could not create the variant", "error");
        return;
      }
      closeNewVariantRow();
      showToast(data.message || `Created ${name}`, "success");
      refreshVariants(model, data.variant && data.variant.id, loadDefaultsTab);
    })
    .catch(() => showToast("Could not create the variant", "error"));
}
