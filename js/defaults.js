/* defaults.js — defaults tab logic (sub-tabs, mode switching, save/reset) */

import * as state from "./state-v2.js?v=x78";
import { fetchDefaults } from "./api.js?v=x78";
import { showToast, fillSelect } from "./ui.js?v=x78";

export function getActiveDefaultsModel() {
  const sel = document.getElementById("defaultsModelTabs");
  return (sel && sel.value) || "qwen_image_2.1_int8_convrot.safetensors";
}

export function loadDefaultsTab() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  fetchDefaults({ action: "load", unet_name: model, mode })
    .then(data => {
      if (data.status !== "ok") return;
      const d = data.defaults || {};
      const lorasList = (data.loras && data.loras.length > 0) ? data.loras : ["none"];
      fillSelect(state.defaultsLora1Name, lorasList);
      fillSelect(state.defaultsLora2Name, lorasList);
      state.defaultsSampler.value = d.sampler || "euler";
      state.defaultsScheduler.value = d.scheduler || "simple";
      state.defaultsSteps.value = d.steps || 8;
      state.defaultsStepsVal.textContent = d.steps || 8;
      state.defaultsCFG.value = d.cfg || 1.0;
      state.defaultsCFGVal.textContent = d.cfg || 1.0;
      state.defaultsDenoise.value = d.denoise || 1.0;
      state.defaultsDenoiseVal.textContent = d.denoise || 1.0;
      state.defaultsMP.value = d.mp || 1.54;
      state.defaultsAR.value = d.ar || "9:16";
      state.defaultsLora1Name.value = d.lora1_name || "none";
      state.defaultsLora1Strength.value = d.lora1_strength || 0.0;
      state.defaultsLora1StrengthVal.textContent = d.lora1_strength || 0.0;
      state.defaultsLora2Name.value = d.lora2_name || "none";
      state.defaultsLora2Strength.value = d.lora2_strength || 0.0;
      state.defaultsLora2StrengthVal.textContent = d.lora2_strength || 0.0;
    });
}

export function saveDefaults() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  const payload = {
    action: "save",
    unet_name: model,
    mode,
    defaults: {
      sampler: state.defaultsSampler.value,
      scheduler: state.defaultsScheduler.value,
      steps: parseInt(state.defaultsSteps.value),
      cfg: parseFloat(state.defaultsCFG.value),
      denoise: parseFloat(state.defaultsDenoise.value),
      mp: parseFloat(state.defaultsMP.value),
      ar: state.defaultsAR.value,
      lora1_name: state.defaultsLora1Name.value,
      lora1_strength: parseFloat(state.defaultsLora1Strength.value),
      lora2_name: state.defaultsLora2Name.value,
      lora2_strength: parseFloat(state.defaultsLora2Strength.value),
    },
  };
  fetchDefaults(payload)
    .then(data => {
      showToast(data.message || "Defaults saved", data.status === "ok" ? "success" : "error");
    });
}

export function resetDefaults() {
  const model = getActiveDefaultsModel();
  const mode = state.defaultsMode.value || "t2i";
  fetchDefaults({ action: "reset", unet_name: model, mode })
    .then(data => {
      if (data.status !== "ok" || !data.defaults) {
        showToast(data.message || "Could not reset defaults", "error");
        return;
      }
      if (data.status === "ok" && data.defaults) {
        const d = data.defaults;
        state.defaultsSampler.value = d.sampler || "euler";
        state.defaultsScheduler.value = d.scheduler || "simple";
        state.defaultsSteps.value = d.steps || 8;
        state.defaultsStepsVal.textContent = d.steps || 8;
        state.defaultsCFG.value = d.cfg || 1.0;
        state.defaultsCFGVal.textContent = d.cfg || 1.0;
        state.defaultsDenoise.value = d.denoise || 1.0;
        state.defaultsDenoiseVal.textContent = d.denoise || 1.0;
        state.defaultsMP.value = d.mp || 1.54;
        state.defaultsAR.value = d.ar || "9:16";
        state.defaultsLora1Name.value = d.lora1_name || "none";
        state.defaultsLora1Strength.value = d.lora1_strength || 0.0;
        state.defaultsLora1StrengthVal.textContent = d.lora1_strength || 0.0;
        state.defaultsLora2Name.value = d.lora2_name || "none";
        state.defaultsLora2Strength.value = d.lora2_strength || 0.0;
        state.defaultsLora2StrengthVal.textContent = d.lora2_strength || 0.0;
      }
      showToast("Defaults reset to config", "success");
    })
    .catch(() => showToast("Failed to reset defaults", "error"));
}
