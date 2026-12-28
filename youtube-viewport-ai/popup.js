"use strict";

const $ = (id) => document.getElementById(id);
const switches = ["upscale", "autoStrength", "autoCleanup", "deband", "crop", "enabled"];
// Sliders that can be set automatically, and the switch for that.
const automatic = [["strength", "autoStrength"], ["cleanup", "autoCleanup"]];
const sizes = [...document.querySelectorAll('input[name="size"]')];

const defaults = {
  enabled: false,
  size: "fit",
  crop: true,
  quality: "auto",
  upscale: true,
  method: "ai",
  aiQuality: "medium",
  sharpness: 0.5,
  strength: 0.45,
  autoStrength: true,
  cleanup: 0.25,
  autoCleanup: true,
  deband: true,
};
let settings = defaults;

function showSlider(name, value) {
  $(name).value = value;
  $(`${name}-value`).textContent = `${Math.round(value * 100)}%`;
}

function showSettings(saved) {
  settings = saved;
  for (const name of switches) $(name).checked = saved[name];
  for (const input of sizes) input.checked = input.value === saved.size;
  $("quality").value = saved.quality;
  $("method").value = saved.method === "fsr" ? "fsr" : "ai";
  $("aiQuality").value = saved.aiQuality;
  $("aiQuality-row").hidden = saved.method === "fsr";
  $("autoStrength-row").hidden = saved.method === "fsr";
  $("strength-row").hidden = saved.method === "fsr";
  $("sharpness-row").hidden = saved.method !== "fsr";
  showSlider("sharpness", saved.sharpness);
  for (const [name, auto] of automatic) {
    // While a level is automatic, refresh shows the one that was chosen.
    if (!saved[auto]) showSlider(name, saved[name]);
    $(name).disabled = saved[auto];
    $(`${name}-row`).toggleAttribute("data-inactive", saved[auto]);
  }
  $("enhancements").toggleAttribute("data-inactive", !saved.upscale);
  $("size-row").toggleAttribute("data-inactive", !saved.enabled);
}

const DETAILS = {
  off: "Enhancement is off.",
  waiting: "Waiting for the video to play.",
  idle: "Shown smaller than its own resolution, so there is nothing to upscale.",
  protected: "This video is copy-protected and can't be enhanced.",
  unreadable: "This video's server doesn't let it be enhanced.",
  unsupported: "Enhancing video needs WebGPU or WebGL 2, and neither is available.",
};

// Sends a message to the video in the current tab and shows its answer.
async function refresh(message = "status") {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  // No content script answers on other websites.
  const info = await browser.tabs.sendMessage(tab.id, message).catch(() => null);

  let resolution = "No video";
  let detail = "Open a video on YouTube or Twitch to see its resolution here.";
  if (info?.source) {
    resolution = info.source.join(" × ");
    detail = DETAILS[info.status];
    if (info.status === "active" && info.output[0] === info.source[0]) {
      detail = "Shown at its own resolution, with compression artifacts cleaned up.";
    } else if (info.status === "active") {
      resolution += ` → ${info.output.join(" × ")}`;
      const factor = (info.output[0] / info.source[0]).toFixed(2);
      detail = `Upscaled ${factor}× with ${info.ai ? "AI" : "FSR"} to match your screen's pixels.`;
    }
  }
  // Unchanged text is left alone so screen readers don't repeat it.
  if ($("resolution").textContent !== resolution) $("resolution").textContent = resolution;
  if ($("detail").textContent !== detail) $("detail").textContent = detail;

  $("comparing").checked = info?.comparing ?? false;
  $("comparing").disabled = !info?.source;
  for (const [name, auto] of automatic) {
    if (settings[auto]) showSlider(name, info?.[name] ?? defaults[name]);
  }
}

const load = () => browser.storage.local.get(defaults).then(showSettings);
const save = (change) => browser.storage.local.set(change);

for (const name of switches) {
  $(name).addEventListener("change", (event) => {
    const change = { [name]: event.target.checked };
    // Turning a level's automatic mode off keeps the level it had chosen.
    for (const [slider, auto] of automatic) {
      if (name === auto) change[slider] = $(slider).valueAsNumber;
    }
    save(change);
  });
}
for (const name of ["sharpness", "strength", "cleanup"]) {
  $(name).addEventListener("input", (event) => save({ [name]: event.target.valueAsNumber }));
}
for (const name of ["quality", "method", "aiQuality"]) {
  $(name).addEventListener("change", (event) => save({ [name]: event.target.value }));
}
$("comparing").addEventListener("change", () => refresh("toggle-comparing"));
for (const input of sizes) {
  input.addEventListener("change", () => save({ size: input.value }));
}

browser.storage.onChanged.addListener(load);
load().then(() => refresh());
setInterval(refresh, 500);
