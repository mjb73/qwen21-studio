/* generate.js — job queue logic, polling, generation workflow, image upload handling */

import * as state from "./state-v2.js?v=x103";
import { mutableState } from "./state-v2.js?v=x103";
import { uploadImage, uploadReference, generateImage, fetchStatus } from "./api.js?v=x103";
import { MAX_POLL_ATTEMPTS, POLL_INTERVAL_MS } from "./constants.js?v=x103";
import {
  showToast,
  abbreviateModel
} from "./ui.js?v=x103";
import { startGeneratingAnimation, stopGeneratingAnimation, setOutputMode } from "./animation.js?v=x103";
import { updateDimensionVisibility, updateI2IDimensions } from "./dimensions.js?v=x103";
import * as postprocess from "./postprocess.js?v=x103";


export function renderQueue() {
  if (!state.queueStripT2I || !state.queueStripStage2 || !state.queueBadge) return;

  state.queueStripT2I.innerHTML = "";
  state.queueStripStage2.innerHTML = "";

  const count = mutableState.jobQueue.length;
  state.queueBadge.textContent = count;
  state.queueBadge.classList.toggle("hidden", count === 0);

  const t2iJobs = mutableState.jobQueue.filter(j => !j.isStage2);
  const stage2Jobs = mutableState.jobQueue.filter(j => j.isStage2);

  const t2iLabel = state.queueSectionT2I.querySelector(".queue-section-label");
  const stage2Label = state.queueSectionStage2.querySelector(".queue-section-label");

  const firstT2IMode = t2iJobs[0]?.snapshot?.generation_mode || "T2I";
  const firstStage2Mode = stage2Jobs[0]?.snapshot?.generation_mode || "I2I";
  if (t2iLabel) t2iLabel.textContent = firstT2IMode;
  if (stage2Label) stage2Label.textContent = firstStage2Mode;

  state.queueSectionT2I.classList.toggle("hidden", t2iJobs.length === 0);
  state.queueSectionStage2.classList.toggle("hidden", stage2Jobs.length === 0);

  const escHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function renderCard(job, container) {
    const card = document.createElement("div");
    card.className = `queue-card ${job.status} enter`;
    card.dataset.jobId = job.id;

    const promptText = (job.snapshot.positive_prompt || "").slice(0, 40);
    const dims = `${job.snapshot.width}x${job.snapshot.height}`;
    const model = abbreviateModel(job.snapshot.unet_name);
    const upscale = parseFloat(job.snapshot.upscale) || 1.0;
    const upscaleStr = upscale !== 1.0 ? ` &middot; ${upscale}x` : "";

    card.innerHTML = `
      <div class="qc-prompt" title="${escHtml(job.snapshot.positive_prompt)}">${escHtml(promptText)}</div>
      <div class="qc-meta"><span class="qc-model">${escHtml(model)} &middot; </span><span class="qc-dims">${escHtml(dims)}${upscaleStr}</span></div>
      <div class="qc-status">${escHtml(job.status)}</div>
    `;

    if (job.status === "waiting") {
      const removeBtn = document.createElement("button");
      removeBtn.className = "qc-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "Remove from queue";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        removeJob(job.id);
      });
      card.appendChild(removeBtn);
    }

    container.appendChild(card);
  }

  t2iJobs.forEach(job => renderCard(job, state.queueStripT2I));
  stage2Jobs.forEach(job => renderCard(job, state.queueStripStage2));
}

export function removeJob(id) {
  mutableState.jobQueue = mutableState.jobQueue.filter(j => j.id !== id);
  renderQueue();
  if (!mutableState.isProcessing && mutableState.jobQueue.length > 0) {
    processQueue();
  }
}

/**
 * A finite number, or the fallback.
 *
 * This is the payload builder every submit goes through, and `parseInt("")` is NaN — which
 * `JSON.stringify` turns into `null`, so the request model rejects the job without naming the field.
 * Every numeric field here defaults instead.
 */
const num = (v, dflt = 0) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : dflt;
};

export function buildJobPayload(snapshot) {
  return {
    positive_prompt: snapshot.positive_prompt,
    width: Math.round(num(snapshot.width, 832)),
    height: Math.round(num(snapshot.height, 1664)),
    seed: Math.round(num(snapshot.seed, 0)),
    denoise: num(snapshot.denoise, 1.0),
    steps: Math.round(num(snapshot.steps, 8)),
    cfg: num(snapshot.cfg, 1.0),
    scheduler: snapshot.scheduler,
    sampler: snapshot.sampler,
    lora1_name: snapshot.lora1_name,
    lora1_strength: num(snapshot.lora1_strength, 0.0),
    lora2_name: snapshot.lora2_name,
    lora2_strength: num(snapshot.lora2_strength, 0.0),
    unet_name: snapshot.unet_name,
    clip_name: snapshot.clip_name,
    clip_type: snapshot.clip_type,
    vae_name: snapshot.vae_name,
    generation_mode: snapshot.generation_mode,
    input_image_filename: snapshot.input_image_filename,
    reference_images: snapshot.reference_images || [],
    dimension_mode: snapshot.dimension_mode,
    mp: num(snapshot.mp, 1.0),
    ar: snapshot.ar || "9:16",
    upscale: num(snapshot.upscale, 1.0),
    pag_scale: num(snapshot.pag_scale, 0.0),
  };
}

export function processQueue() {
  if (mutableState.isProcessing || mutableState.jobQueue.length === 0) {
    console.log("[processQueue] skipped — isProcessing:", mutableState.isProcessing, "queueLen:", mutableState.jobQueue.length);
    return;
  }
  mutableState.isProcessing = true;
  const job = mutableState.jobQueue[0];
  job.status = "running";
  renderQueue();
  startGeneratingAnimation();

  const payload = buildJobPayload(job.snapshot);
  console.log("[processQueue] submitting job", job.id);

  generateImage(payload)
    .then(data => {
      console.log("[processQueue] generateImage response:", data.status, data.prompt_id);
      if (data.status === "ok" && data.prompt_id) {
        state.status.value = "Generation started...";
        startPolling(job.id, data.prompt_id);
      } else {
        state.status.value = data.message || "Error";
        showToast(data.message || "Generation failed", "error");
        job.status = "error";
        renderQueue();
        setTimeout(() => {
          mutableState.jobQueue = mutableState.jobQueue.filter(j => j.id !== job.id);
          renderQueue();
          mutableState.isProcessing = false;
          processQueue();
        }, 2000);
      }
    })
    .catch(err => {
      console.error("[processQueue] generateImage error:", err);
      state.status.value = "Error: " + err.message;
      showToast("Connection error", "error");
      job.status = "error";
      renderQueue();
      setTimeout(() => {
        mutableState.jobQueue = mutableState.jobQueue.filter(j => j.id !== job.id);
        renderQueue();
        mutableState.isProcessing = false;
        processQueue();
      }, 2000);
    });
  }

export function setGenerateStatus(msg) {
  if (!state.generateStatus) return;
  if (msg) {
    state.generateStatus.textContent = msg;
    state.generateStatus.classList.remove("hidden");
  } else {
    state.generateStatus.classList.add("hidden");
    state.generateStatus.textContent = "";
  }
}

export function startPolling(jobId, prompt_id) {
  let attempts = 0;
  const maxAttempts = MAX_POLL_ATTEMPTS;

  if (mutableState.pollInterval) clearInterval(mutableState.pollInterval);

  mutableState.pollInterval = setInterval(() => {
    attempts++;
    if (attempts > maxAttempts) {
      clearInterval(mutableState.pollInterval);
      state.status.value = "Generation timed out";
      showToast("Generation timed out", "error");
      finishJob(jobId, "error");
      return;
    }

    fetchStatus(prompt_id)
      .then(async data => {
        if (data.state === "done") {
          clearInterval(mutableState.pollInterval);
          setOutputMode('final');
          // No Output tab any more: the picture is announced to PhotoCraft AI and opened there, so
          // there is no in-engine <img> to point at (the element is gone).
          if (state.outputImage) state.outputImage.src = data.image_url;
          postprocess.onImageSet();
          state.status.value = data.status_msg || `Success: ${data.filename}`;
          showToast("Image generated!", "success");
          window.__ernieReportRender?.({
            filename: data.filename, url: data.image_url, stage: 2,
          });
          finishJob(jobId, "done");
        } else if (data.state === "error") {
          clearInterval(mutableState.pollInterval);
          state.status.value = "Error: " + (data.message || "Unknown error");
          showToast(data.message || "Generation error", "error");
          finishJob(jobId, "error");
        } else if (data.queue) {
          const qp = data.progress;
          if (qp && qp.active && qp.max) {
            state.status.value = `Step ${qp.value} of ${qp.max} — ${attempts * 2}s elapsed`;
          } else {
            state.status.value = `Queued (${data.queue}) — ${attempts * 2}s elapsed`;
          }
        } else {
          // Live sampler step from ComfyUI's WebSocket (relayed by /api/status as `progress`):
          // "Step 7 of 45" while sampling, plain elapsed time during load/encode/decode phases.
          const pr = data.progress;
          state.status.value = (pr && pr.active && pr.max)
            ? `Step ${pr.value} of ${pr.max} — ${attempts * 2}s elapsed`
            : `Running — ${attempts * 2}s elapsed`;
        }
      })
      .catch(() => {
        // Keep polling on transient errors
      });
  }, POLL_INTERVAL_MS);
}

export function finishJob(jobId, finalStatus) {
  const job = mutableState.jobQueue.find(j => j.id === jobId);
  if (job) job.status = finalStatus;
  renderQueue();
  stopGeneratingAnimation();

  if (finalStatus === "error") {
    setOutputMode('placeholder');
  }

  setTimeout(() => {
    const card = document.querySelector(`[data-job-id="${jobId}"]`);
    if (card) {
      card.classList.remove("enter");
      card.classList.add("leave");
      let handled = false;
      const cleanup = () => {
        if (handled) return;
        handled = true;
        mutableState.jobQueue = mutableState.jobQueue.filter(j => j.id !== jobId);
        renderQueue();
        mutableState.isProcessing = false;
        processQueue();
      };
      card.addEventListener("animationend", cleanup, { once: true });
      // Fallback in case animationend doesn't fire (reduced motion, throttled tabs, etc.)
      setTimeout(cleanup, 600);
    } else {
      mutableState.jobQueue = mutableState.jobQueue.filter(j => j.id !== jobId);
      renderQueue();
      mutableState.isProcessing = false;
      processQueue();
    }
  }, finalStatus === "done" ? 2000 : 500);
}

export function resetGenerateBtn() {
  state.btnGenerate.disabled = false;
  state.btnGenerate.textContent = "Generate Image";
}

/** Show the thumbnail of image 1 (the file picked as the edit target). */
export function showImage1Preview(file, url) {
  const row = state.image1PreviewRow;
  const img = state.image1Preview;
  if (!row || !img) return;
  if (url) {
    if (mutableState.image1PreviewUrl && mutableState.image1PreviewUrl !== url) {
      URL.revokeObjectURL(mutableState.image1PreviewUrl);
    }
    mutableState.image1PreviewUrl = url;
    img.src = url;
  }
  row.style.display = "flex";
}

/** Hide the image 1 preview (no picture chosen, or the PhotoCraft source was unticked). */
export function clearImage1Preview() {
  const row = state.image1PreviewRow;
  const img = state.image1Preview;
  if (img) img.removeAttribute("src");
  if (row) row.style.display = "none";
  if (mutableState.image1PreviewUrl) {
    URL.revokeObjectURL(mutableState.image1PreviewUrl);
    mutableState.image1PreviewUrl = null;
  }
}

export function handleImageUpload(file) {
  if (!file || !file.type.startsWith("image/")) return Promise.resolve(false);

  const objectUrl = URL.createObjectURL(file);

  // The picture chosen as image 1 is shown right under the file input: a thumbnail and the file's
  // name/size. The prompt says "image 1", so the picture that name refers to should be visible.
  // Its own object URL: the one below is revoked as soon as the dimensions are read.
  showImage1Preview(file, URL.createObjectURL(file));

  // Resolves when the picture's own size is known. The panel pulls the editor's document right
  // before Generate, so the caller has to be able to wait for that: I2I derives its dimensions
  // from the source, and submitting with the previous picture's aspect ratio is a silent miss.
  let settleDims;
  const dimsReady = new Promise((res) => { settleDims = res; });

  // Per-call image + sequence token: a second upload before the first loads must not have its
  // dimensions read by the first callback (the old shared _detectorImg did exactly that).
  const seq = (mutableState._uploadSeq = (mutableState._uploadSeq || 0) + 1);
  const img = new Image();
  mutableState._detectorImg = img;
  img.onload = () => {
    if (seq !== mutableState._uploadSeq) { URL.revokeObjectURL(objectUrl); return; }
    const actualW = img.naturalWidth;
    const actualH = img.naturalHeight;
    mutableState.detectedImageAR = actualW / actualH;
    mutableState.sourceImageSize = [actualW, actualH];
    const actualMP = (actualW * actualH) / 1_000_000;
    mutableState.originalImageMP = actualMP;
    state.mpInput.value = parseFloat(actualMP.toFixed(3));
    state.width.value = actualW;
    state.height.value = actualH;
    URL.revokeObjectURL(objectUrl);
    if (seq === mutableState._uploadSeq) mutableState._detectorImg = null;
    if (seq !== mutableState._uploadSeq) { settleDims(false); return; }
    if (state.generationMode.value === "I2I") {
      updateDimensionVisibility();
      updateI2IDimensions();
    }
    settleDims(true);
  };
  img.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    if (seq === mutableState._uploadSeq) mutableState._detectorImg = null;
    showToast("Could not read image dimensions", "error");
    settleDims(false);
  };
  img.src = objectUrl;

  // No thumbnail: the source picture is not shown here (PhotoCraft is where the picture lives, and
  // the file input already names the file). Only its size and aspect ratio are read from it.

  const formData = new FormData();
  formData.append("file", file);

  const uploaded = uploadImage(formData)
    .then(data => {
      if (data.status === "ok") {
        mutableState.inputImageFilename = data.filename;
        showToast("Image uploaded", "success");
        return true;
      }
      showToast(data.message || "Upload failed", "error");
      return false;
    })
    .catch(() => {
      showToast("Upload error", "error");
      return false;
    });

  return Promise.all([uploaded, dimsReady]).then(([ok]) => ok);
}

/**
 * Ask the surrounding PhotoCraft AI panel for the picture open in the editor.
 *
 * The panel is a different origin, so this is a postMessage round-trip, not a fetch: the panel
 * reads the document out of PhotoCraft (doc_export, so unsaved edits are included) and posts the
 * PNG back as a transferred ArrayBuffer. Standalone (no parent) there is no editor to ask.
 */
export function pullFromPhotoCraft(timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    if (window.parent === window) {
      reject(new Error("Not inside the PhotoCraft AI panel — no editor to read from."));
      return;
    }
    // Only the 2.1 encoder has image_2 … image_16. Ask the panel for the document's layer
    // references only when the selected model can take them, so a Krea/ERNIE/Z-Image edit stays a
    // single image (and never pays for exports it cannot use).
    const wantsRefs = supportsReferences(state.unetName && state.unetName.value,
                                        state.clipType && state.clipType.value);
    const id = "pc-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    let timer = null;
    const finish = (fn, arg) => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      fn(arg);
    };
    function onMessage(ev) {
      const d = ev.data;
      if (ev.source !== window.parent) return;
      if (!d || d.type !== "photocraft-ai-source" || d.id !== id) return;
      if (d.error) { finish(reject, new Error(d.error)); return; }
      const type = d.mime || "image/png";
      let file;
      try {
        file = new File([d.buffer], d.name || "photocraft.png", { type });
      } catch (e) {
        finish(reject, new Error("PhotoCraft sent a picture that could not be read"));
        return;
      }
      // Which document it came out of: the panel hands the render back into that same document,
      // as a layer above the picture it was derived from.
      file.photocraftDoc = d.doc || "";
      file.photocraftSize = (d.width && d.height) ? [d.width, d.height] : null;
      // Extra references the panel pulled out of the document's layers (image 2, image 3 …). Each is
      // {slot, name, buffer}; they are uploaded separately and become the encoder's image_N slots.
      file.photocraftRefs = Array.isArray(d.refs) ? d.refs : [];
      // Layers the panel saw but did not export because this model takes one image only.
      file.photocraftIgnored = Array.isArray(d.ignoredRefs) ? d.ignoredRefs : [];
      finish(resolve, file);
    }
    timer = setTimeout(
      () => finish(reject, new Error("PhotoCraft did not hand the picture over in time")),
      timeoutMs);
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "photocraft-ai-want-source", id, references: wantsRefs }, "*");
  });
}

/** The layers of the PhotoCraft document, asked from the panel (which alone can read PhotoCraft). */
export function fetchPhotoCraftLayers(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (window.parent === window) { resolve([]); return; }
    const id = "pcl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let timer = null;
    const finish = (v) => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(v);
    };
    function onMessage(ev) {
      const d = ev.data;
      if (ev.source !== window.parent) return;
      if (!d || d.type !== "photocraft-ai-layers" || d.id !== id) return;
      finish(Array.isArray(d.layers) ? d.layers : []);
    }
    timer = setTimeout(() => finish([]), timeoutMs);
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "photocraft-ai-want-layers", id }, "*");
  });
}

/** Export one layer of the open PhotoCraft document as a File (same handshake as pullFromPhotoCraft). */
export function fetchPhotoCraftLayer(layer, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    if (window.parent === window) {
      reject(new Error("Not inside the PhotoCraft AI panel — no editor to read from."));
      return;
    }
    const id = "pcl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let timer = null;
    const finish = (fn, arg) => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      fn(arg);
    };
    function onMessage(ev) {
      const d = ev.data;
      if (ev.source !== window.parent) return;
      if (!d || d.type !== "photocraft-ai-layer" || d.id !== id) return;
      if (d.error) { finish(reject, new Error(d.error)); return; }
      const type = d.mime || "image/png";
      let file;
      try {
        file = new File([d.buffer], d.name || "photocraft-layer.png", { type });
      } catch (e) {
        finish(reject, new Error("PhotoCraft sent a layer that could not be read"));
        return;
      }
      file.photocraftDoc = d.doc || "";
      file.photocraftSize = (d.width && d.height) ? [d.width, d.height] : null;
      finish(resolve, file);
    }
    timer = setTimeout(
      () => finish(reject, new Error("PhotoCraft did not hand the layer over in time")),
      timeoutMs);
    window.addEventListener("message", onMessage);
    window.parent.postMessage({
      type: "photocraft-ai-want-layer", id,
      layer: String(layer.id), name: layer.name || "",
    }, "*");
  });
}

/** image_2 … image_16 exist on the Qwen-Image 2.1 encoder and nowhere else. */
export function supportsReferences(unet, clipType) {
  return String(clipType || "") === "qwen_image" && String(unet || "").toLowerCase().includes("2.1");
}

/**
 * Does this model take a picture at all?
 *
 * MOSS-Image is text-to-image only: `moss_image` has no image input and no LoadImage node in its
 * graph (its docs put a reference picture on the prompt upsampler, never on the model), so an I2I
 * job on it would sample without ever seeing the source. The Generation Mode select does not offer
 * I2I for it, and the server refuses the job in the same words as a backstop.
 */
export function takesImageInput(unet, clipType) {
  return String(clipType || "") !== "moss_image";
}

/**
 * Upload the references that came with a PhotoCraft pull as image_2 … image_N.
 *
 * The panel decides which layers are references (a layer named "image 2", "image 3" …) and hands
 * each one over as {slot, name, buffer}. Nothing here interprets the names: the slot number is the
 * mapping, so the prompt's "image 2" means that layer.
 */
export async function uploadReferenceFiles(refs, ignored) {
  const list = (Array.isArray(refs) ? refs : []).filter(r => r && r.buffer);
  mutableState.referenceFilenames = [];
  mutableState.ignoredRefLayers = Array.isArray(ignored) ? ignored : [];
  const failures = [];
  for (const ref of list) {
    const slot = parseInt(ref.slot, 10) || 2;
    const blob = new Blob([ref.buffer], { type: ref.mime || "image/png" });
    // The thumbnail the chip shows. Built from the same blob, and kept until clearReferences.
    const previewUrl = URL.createObjectURL(blob);
    const formData = new FormData();
    formData.append("file", blob, ref.name || `image_${slot}.png`);
    try {
      const data = await uploadReference(formData, slot);
      if (data.status === "ok") {
        mutableState.referenceFilenames.push({
          slot,
          name: ref.name || `image_${slot}`,
          filename: data.filename,
          width: data.width,
          height: data.height,
          previewUrl,
        });
      } else {
        URL.revokeObjectURL(previewUrl);
        failures.push(`image ${slot}: ${data.message || "upload failed"}`);
      }
    } catch (e) {
      URL.revokeObjectURL(previewUrl);
      failures.push(`image ${slot}: ${e.message || "upload error"}`);
    }
  }
  mutableState.referenceFilenames.sort((a, b) => a.slot - b.slot);
  renderRefStrip();
  if (failures.length) showToast("Reference upload failed — " + failures.join("; "), "error");
  return mutableState.referenceFilenames;
}

/** Slots being uploaded right now: reserved so two quick drops cannot both take image 2. */
const pendingSlots = new Set();

/** Next free reference slot (image_2 … image_16), or null when all are taken. */
export function nextRefSlot() {
  const used = new Set((mutableState.referenceFilenames || []).map(r => r.slot));
  for (const s of pendingSlots) used.add(s);
  for (let s = 2; s <= 16; s++) if (!used.has(s)) return s;
  return null;
}

/**
 * Upload one picture the user dropped or pasted as the next image_2 … image_N.
 * Image 1 is the edit target; every further picture is a reference. Returns the slot or null.
 */
export async function uploadExtraReference(file) {
  const slot = nextRefSlot();
  if (slot == null) { showToast("All reference slots are taken", "error"); return null; }
  pendingSlots.add(slot);
  const blob = new Blob([await file.arrayBuffer()], { type: file.type || "image/png" });
  const previewUrl = URL.createObjectURL(blob);
  const formData = new FormData();
  formData.append("file", blob, file.name || `image_${slot}.png`);
  try {
    const data = await uploadReference(formData, slot);
    if (data.status !== "ok") {
      pendingSlots.delete(slot);
      URL.revokeObjectURL(previewUrl);
      showToast(data.message || "Reference upload failed", "error");
      return null;
    }
    mutableState.referenceFilenames.push({
      slot,
      name: file.name || `image_${slot}`,
      filename: data.filename,
      width: data.width,
      height: data.height,
      previewUrl,
    });
    pendingSlots.delete(slot);
    mutableState.referenceFilenames.sort((a, b) => a.slot - b.slot);
    renderRefStrip();
    return slot;
  } catch (e) {
    pendingSlots.delete(slot);
    URL.revokeObjectURL(previewUrl);
    showToast("Reference upload failed — " + (e.message || "upload error"), "error");
    return null;
  }
}

/** Remove one reference (image_N) from the job and its chip from the strip. */
export function removeReference(slot) {
  const list = mutableState.referenceFilenames || [];
  const hit = list.find(r => r.slot === slot);
  if (hit && hit.previewUrl) URL.revokeObjectURL(hit.previewUrl);
  mutableState.referenceFilenames = list.filter(r => r.slot !== slot);
  renderRefStrip();
}

export function clearReferences() {
  for (const r of (mutableState.referenceFilenames || [])) {
    if (r && r.previewUrl) URL.revokeObjectURL(r.previewUrl);
  }
  mutableState.referenceFilenames = [];
  mutableState.ignoredRefLayers = [];
  renderRefStrip();
}

// One listener for the whole strip: clicking a chip's ✕ drops that reference.
if (state.refStrip) {
  state.refStrip.addEventListener("click", (ev) => {
    const btn = ev.target.closest && ev.target.closest(".ref-remove");
    if (!btn) return;
    removeReference(Number(btn.dataset.slot));
  });
}

/** The line under image 1 naming what the next job will send as image_2, image_3 … */
export function renderRefStrip() {
  const strip = state.refStrip;
  if (!strip) return;
  const refs = mutableState.referenceFilenames || [];
  const ignored = mutableState.ignoredRefLayers || [];
  if (!refs.length && !ignored.length) {
    strip.innerHTML = "";
    strip.style.display = "none";
    return;
  }
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  strip.style.display = "";   /* CSS: display: contents — the chips join the image-1 flex row */
  strip.innerHTML = refs
    .map(r => {
      // The layer is usually called "image 2" too, which would read "image 2 image 2": keep only
      // what the name adds beyond the slot ("image 2 — red jacket" -> "red jacket").
      const thumb = r.previewUrl
        ? `<img class="ref-thumb" src="${esc(r.previewUrl)}" alt="image ${r.slot} preview">`
        : "";
      const tip = (r.width && r.height) ? `${r.name} · ${r.width}×${r.height}` : (r.name || `image ${r.slot}`);
      return `<span class="ref-chip" title="${esc(tip)}">` +
             `<b>&lt;image ${r.slot}&gt;</b>` + thumb +
             `<button type="button" class="ref-remove" data-slot="${r.slot}" ` +
             `title="Remove image ${r.slot}" aria-label="Remove image ${r.slot}">✕</button></span>`;
    })
    .join("") +
    (ignored.length
      ? `<span class="ref-note">${ignored.map(esc).join(", ")} not sent — ` +
        `${esc(abbreviateModel(state.unetName ? state.unetName.value : ""))} takes one image</span>`
      : "");
}
