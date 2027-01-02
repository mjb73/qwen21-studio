/* state.js — all state variables, constants, and DOM element references */

// Mutable runtime state lives inside this object so imports can mutate it
// (module-namespace objects may be frozen in file:// contexts, e.g. inside
// wrapper iframes, so exported `let` bindings cannot be reassigned).
// Every parameter is a plain number field now, so it shows its own value and the little readout
// span that used to sit under each slider is gone. The many `state.xVal.textContent = v` mirrors
// still run (presets, restores, defaults), so they write here instead of into a null element.
const readoutSink = Object.freeze({
  get textContent() { return ""; },
  set textContent(_value) {},
});

export const mutableState = {
  config: null,
  toastTimeout: null,
  cursorTimeout: null,
  pollInterval: null,
  inputImageFilename: null,
  sourceImageSize: null,   // exact [w, h] of the loaded I2I source picture
  // image_2 … image_N sent with the next job: [{slot, name, filename}] uploaded from the panel's
  // layers. Empty means a plain single-image edit (today's behaviour).
  referenceFilenames: [],
  // Layers named image 2, image 3 … that were not exported because the model takes one image only.
  ignoredRefLayers: [],
  detectedImageAR: null,
  i2iArTouched: false,   // user typed/chose the I2I aspect ratio (keep it across PhotoCraft re-pulls)

  jobQueue: [],
  isProcessing: false,
  nextJobId: 1,

  modelUserSettings: {},
  variants: {},          // per-model variant lists, {unet: [{id, name, ...fields}]}
  modelLabels: {},       // friendly names from the registry, {unet: name}

  _savedT2IDims: null,
  _detectorImg: null,

  cropCtx: null,
  isDrawing: false,
  isDragging: false,
  cropStart: { x: 0, y: 0 },
  cropEnd: { x: 0, y: 0 },
  dragStartMouse: { x: 0, y: 0 },
  dragStartRect: { x: 0, y: 0, w: 0, h: 0 },
};

export const cursorGlow = document.getElementById("cursorGlow");
export const toast = document.getElementById("toast");
export const appTitle = document.getElementById("appTitle");

export const tabBtns = document.querySelectorAll(".tab-btn");
export const tabPanels = document.querySelectorAll(".tab-panel");

export const positivePrompt = document.getElementById("positivePrompt");
export const btnPastePrompt = document.getElementById("btnPastePrompt");
export const btnQwenTemplates = document.getElementById("btnQwenTemplates");
export const qwenTplMenu = document.getElementById("qwenTplMenu");

export const unetName = document.getElementById("unetName");
export const modelSelectWrap = document.getElementById("modelSelectWrap");
export const clipName = document.getElementById("clipName");
export const clipType = document.getElementById("clipType");
export const vaeName = document.getElementById("vaeName");
export const lora1Name = document.getElementById("lora1Name");
export const lora1Strength = document.getElementById("lora1Strength");
export const lora1StrengthVal = readoutSink;
export const lora2Name = document.getElementById("lora2Name");
export const lora2Strength = document.getElementById("lora2Strength");
export const lora2StrengthVal = readoutSink;
export const sampler = document.getElementById("sampler");
export const scheduler = document.getElementById("scheduler");
export const steps = document.getElementById("steps");
export const stepsVal = document.getElementById("stepsVal");
export const cfg = document.getElementById("cfg");
export const cfgVal = document.getElementById("cfgVal");
export const denoise = document.getElementById("denoise");
export const denoiseVal = readoutSink;

// Prompt tab per-mode generation fields (new)
export const promptSampler = document.getElementById("promptSampler");
export const promptScheduler = document.getElementById("promptScheduler");
export const promptSteps = document.getElementById("promptSteps");
export const promptStepsVal = readoutSink;
export const promptCFG = document.getElementById("promptCFG");
export const promptCFGVal = readoutSink;
export const promptPAG = document.getElementById("promptPAG");
export const promptPAGVal = readoutSink;
export const promptPAGWrap = document.getElementById("promptPAGWrap");
export const promptDenoiseWrap = document.getElementById("promptDenoiseWrap");
export const promptSeedWrap = document.getElementById("promptSeedWrap");
export const promptSamplingRow = document.getElementById("promptSamplingRow");
export const promptProfile = document.getElementById("promptProfile");
export const profileRow = document.getElementById("profileRow");
export const promptParamsRow = document.getElementById("promptParamsRow");
export const promptLora1Row = document.getElementById("promptLora1Row");
export const promptLora2Row = document.getElementById("promptLora2Row");
export const mpLabel = document.getElementById("mpLabel");
export const arLabel = document.getElementById("arLabel");

export const generationMode = document.getElementById("generationMode");
export const dimensionMode = document.getElementById("dimensionMode");
export const inputImage = document.getElementById("inputImage");
export const inputImageWrap = document.getElementById("inputImageWrap");
export const pcLayersWrap = document.getElementById("pcLayersWrap");
export const pcLayersList = document.getElementById("pcLayersList");
export const refStrip = document.getElementById("refStrip");
export const image1PreviewRow = document.getElementById("image1PreviewRow");
export const image1Preview = document.getElementById("image1Preview");
export const image1Clear = document.getElementById("image1Clear");
export const width = document.getElementById("width");
export const height = document.getElementById("height");
export const seed = document.getElementById("seed");
export const btnRandomSeed = document.getElementById("btnRandomSeed");
export const mpInput = document.getElementById("mpInput");
export const arInput = document.getElementById("arInput");
export const mpArRow = document.getElementById("mpArRow");
export const calcDisplay = document.getElementById("calcDisplay");
export const calcDisplayWrap = document.getElementById("calcDisplayWrap");
export const outputImage = document.getElementById("outputImage");
export const outputPlaceholder = document.getElementById("outputPlaceholder");
export const outputWrap = document.getElementById("outputWrap");
export const stage1OutputBlock = document.getElementById("stage1OutputBlock");
export const stage1OutputImage = document.getElementById("stage1OutputImage");
export const outputGlassPanel = outputWrap ? outputWrap.closest(".glass-panel") : null;
export const outputSectionHeader = outputGlassPanel ? outputGlassPanel.querySelector(".section-header") : null;
export const generatingCanvas = document.getElementById("generatingCanvas");
export const status = document.getElementById("status");

export const queueStripT2I = document.getElementById("queueStripT2I");
export const queueStripStage2 = document.getElementById("queueStripStage2");
export const queueSectionT2I = document.getElementById("queueSectionT2I");
export const queueSectionStage2 = document.getElementById("queueSectionStage2");
export const queueBadge = document.getElementById("queueBadge");
export const generateStatus = document.getElementById("generateStatus");

export const btnGenerate = document.getElementById("btnGenerate");
export const btnRefreshModels = document.getElementById("btnRefreshModels");
export const btnOpenOutput = document.getElementById("btnOpenOutput");
export const btnResetPrompt = document.getElementById("btnResetPrompt");

export const defaultsModelTabs = document.getElementById("defaultsModelTabs");
export const defaultsVariant = document.getElementById("defaultsVariant");
export const btnNewVariant = document.getElementById("btnNewVariant");
export const btnDeleteVariant = document.getElementById("btnDeleteVariant");
export const variantNewRow = document.getElementById("variantNewRow");
export const variantNameInput = document.getElementById("variantNameInput");
export const btnVariantAdd = document.getElementById("btnVariantAdd");
export const btnVariantCancel = document.getElementById("btnVariantCancel");
export const defaultsMode = document.getElementById("defaultsMode");
export const defaultsModeRow = document.getElementById("defaultsModeRow");
export const defaultsModelSections = document.getElementById("defaultsModelSections");
export const defaultsSampler = document.getElementById("defaultsSampler");
export const defaultsScheduler = document.getElementById("defaultsScheduler");
export const defaultsSteps = document.getElementById("defaultsSteps");
export const defaultsStepsVal = readoutSink;
export const defaultsCFG = document.getElementById("defaultsCFG");
export const defaultsCFGVal = readoutSink;
export const defaultsDenoise = document.getElementById("defaultsDenoise");
export const defaultsDenoiseVal = readoutSink;
export const defaultsMP = document.getElementById("defaultsMP");
export const defaultsAR = document.getElementById("defaultsAR");
export const defaultsClipName = document.getElementById("defaultsClipName");
export const defaultsClipType = document.getElementById("defaultsClipType");
export const defaultsVaeName = document.getElementById("defaultsVaeName");
export const defaultsLora1Name = document.getElementById("defaultsLora1Name");
export const defaultsLora1Strength = document.getElementById("defaultsLora1Strength");
export const defaultsLora1StrengthVal = readoutSink;
export const defaultsLora2Name = document.getElementById("defaultsLora2Name");
export const defaultsLora2Strength = document.getElementById("defaultsLora2Strength");
export const defaultsLora2StrengthVal = readoutSink;
export const btnSaveDefaults = document.getElementById("btnSaveDefaults");
export const btnResetDefaults = document.getElementById("btnResetDefaults");

export const pathsSection = document.getElementById("pathsSection");
export const pathComfyRoot = document.getElementById("pathComfyRoot");
export const pathComfyPython = document.getElementById("pathComfyPython");
export const pathOutputDir = document.getElementById("pathOutputDir");
export const pathLorasRoot = document.getElementById("pathLorasRoot");
export const pathComfyHost = document.getElementById("pathComfyHost");
export const btnSavePaths = document.getElementById("btnSavePaths");
export const btnResetPaths = document.getElementById("btnResetPaths");
export const defaultsBtnRow = document.getElementById("defaultsBtnRow");

export const btnView100 = document.getElementById("btnView100");
export const cropperModal = document.getElementById("cropperModal");
export const cropperBackdrop = document.getElementById("cropperBackdrop");
export const btnCropperClose = document.getElementById("btnCropperClose");
export const cropperImage = document.getElementById("cropperImage");
export const cropperCanvas = document.getElementById("cropperCanvas");
export const cropperStats = document.getElementById("cropperStats");
export const cropperPreviewPanel = document.getElementById("cropperPreviewPanel");
export const cropperPreviewCanvas = document.getElementById("cropperPreviewCanvas");
export const btnCopyCrop = document.getElementById("btnCopyCrop");
export const cropperAR = document.getElementById("cropperAR");

// Post-process DOM refs
export const postProcessPanel = document.getElementById("postProcessPanel");
export const ppShadows = document.getElementById("ppShadows");
export const ppShadowsVal = document.getElementById("ppShadowsVal");
export const ppHighlights = document.getElementById("ppHighlights");
export const ppHighlightsVal = document.getElementById("ppHighlightsVal");
export const ppOutMin = document.getElementById("ppOutMin");
export const ppOutMinVal = document.getElementById("ppOutMinVal");
export const ppOutMax = document.getElementById("ppOutMax");
export const ppOutMaxVal = document.getElementById("ppOutMaxVal");
export const ppContrast = document.getElementById("ppContrast");
export const ppContrastVal = document.getElementById("ppContrastVal");
export const ppSaturation = document.getElementById("ppSaturation");
export const ppSaturationVal = document.getElementById("ppSaturationVal");
export const ppTemperature = document.getElementById("ppTemperature");
export const ppTemperatureVal = document.getElementById("ppTemperatureVal");
export const ppBrilliance = document.getElementById("ppBrilliance");
export const ppBrillianceVal = document.getElementById("ppBrillianceVal");
export const ppVigExposure = document.getElementById("ppVigExposure");
export const ppVigExposureVal = document.getElementById("ppVigExposureVal");
export const ppVigHardness = document.getElementById("ppVigHardness");
export const ppVigHardnessVal = document.getElementById("ppVigHardnessVal");
export const ppVigScale = document.getElementById("ppVigScale");
export const ppVigScaleVal = document.getElementById("ppVigScaleVal");
export const ppVigShape = document.getElementById("ppVigShape");
export const ppVigShapeVal = document.getElementById("ppVigShapeVal");
export const ppSaveMode = document.getElementById("ppSaveMode");
export const ppEnabled = document.getElementById("ppEnabled");
export const ppControlsRow = document.getElementById("ppControlsRow");
export const outputVignetteCanvas = document.getElementById("outputVignetteCanvas");
export const btnApplyPostProcess = document.getElementById("btnApplyPostProcess");
export const btnResetPostProcess = document.getElementById("btnResetPostProcess");

export const promptSingleControls = document.getElementById("promptSingleControls");




// Per-mode model settings: the same unet has different presets/user settings in T2I and I2I
// (denoise 1.0 vs 0.8, LoRAs …), so the cache must be keyed by both.
// The variant id is part of the key: a variant's block and the base model's block for the same
// mode are different settings, and sharing one cache slot let the background preload's base
// values (or another variant's) be painted as the picked variant's.
export const msKey = (unet, mode, variantId) => {
  const m = mode === "i2i" || mode === "I2I" ? "i2i" : "t2i";
  const v = variantId !== undefined ? variantId : currentVariantId();
  return `${unet}|${m}${v ? "|" + v : ""}`;
};
export function getModelData(unet, mode) {
  const key = mode !== undefined ? msKey(unet, mode)
    : msKey(unet, (typeof document !== "undefined" && document.getElementById("generationMode")?.value === "I2I") ? "i2i" : "t2i");
  return mutableState.modelUserSettings[key] || mutableState.modelUserSettings[unet] || null;
}

// The variant picked in Generation Setup: the base model lives on the option's value (so
// every existing `unetName.value` read keeps working); the variant id rides a data attribute.
export function currentVariantId() {
  const opt = unetName && unetName.selectedOptions && unetName.selectedOptions[0];
  return (opt && opt.dataset && opt.dataset.variant) || "";
}
