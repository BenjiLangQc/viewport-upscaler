"use strict";

const BUTTON_ID = "ytvp-button";
const SVG_NS = "http://www.w3.org/2000/svg";
const root = document.documentElement;

const state = {
  enabled: false, // the player fills the browser window
  size: "fit", // then: "fit" the window, or "native" for the video's own size
  crop: true, // cut off black bars when that makes the picture larger
  quality: "auto", // or "best", or the highest of YouTube's levels to use
  upscale: true, // send videos through upscaler.js, using the settings below
  method: "ai", // or "fsr"
  aiQuality: "medium", // or "low", "high", "ultra"; see AI_MODELS
  sharpness: 0.5, // for FSR
  strength: 0.45, // for AI: how much of the detail it predicts to add
  autoStrength: true, // choose the strength from the video's resolution instead
  cleanup: 0.25,
  autoCleanup: true, // choose the cleanup from the video's resolution instead
  deband: true,
};

// The neural networks in ai.js.
const AI_MODELS = { low: "xs", medium: "s", high: "m", ultra: "l" };

const QUALITIES = ["hd2160", "hd1440", "hd1080", "hd720", "large", "medium", "small", "tiny"];

const bars = new BlackBarDetector();
let upscaler = null;
let comparing = false;
let splitAt = 0.5;
let qualitySetFor = null;
let toastTimer = 0;

const findPlayer = () => document.querySelector("#movie_player");
const findVideo = () => document.querySelector("#movie_player video.html5-main-video");

function isWatchPage() {
  return location.pathname === "/watch" || location.pathname.startsWith("/live/");
}

function isActive() {
  return root.hasAttribute("data-ytvp");
}

function apply() {
  // In real fullscreen YouTube's own layout takes over.
  const mode =
    state.enabled && isWatchPage() && !document.fullscreenElement ? state.size : null;

  if (mode !== root.getAttribute("data-ytvp")) {
    if (mode) {
      root.setAttribute("data-ytvp", mode);
    } else {
      root.removeAttribute("data-ytvp");
    }
    // YouTube lays out the video and its controls only on window resize.
    window.dispatchEvent(new Event("resize"));
  }
  updateVideo();
  updateQuality();
  updateButton();
}

function updateVideo() {
  updateBox();
  updateUpscaler();
}

/* Size and position of the video */

// YouTube resizes the player without a window resize too, e.g. for theater mode.
const playerObserver = new ResizeObserver(updateBox);

function updateBox() {
  const video = findVideo();
  const box = video?.videoWidth ? chooseBox(video, findPlayer()) : null;
  root.toggleAttribute("data-ytvp-box", box !== null);
  for (const [name, value] of Object.entries(box ?? {})) {
    root.style.setProperty(`--ytvp-${name}`, `${value}px`);
  }
}

// Where to put the video inside the player, or null to leave that to YouTube.
function chooseBox(video, player) {
  const { videoWidth, videoHeight } = video;
  const { clientWidth, clientHeight } = player;
  const fit = Math.min(clientWidth / videoWidth, clientHeight / videoHeight);

  let scale;
  let middle = 0.5; // the part of the picture's height to centre
  if (root.getAttribute("data-ytvp") === "native") {
    // videoWidth is in device pixels; CSS pixels differ on HiDPI or zoomed pages.
    scale = Math.min(1 / devicePixelRatio, fit);
  } else if (state.crop && bars.bars) {
    const { top, bottom } = bars.bars;
    const visible = 1 - top - bottom;
    scale = Math.min(clientWidth / videoWidth, clientHeight / (videoHeight * visible));
    if (scale < fit * 1.005) return null;
    middle = top + visible / 2;
  } else {
    return null;
  }

  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return {
    width,
    height,
    left: (clientWidth - width) / 2,
    top: clientHeight / 2 - height * middle,
  };
}

function lookForBars() {
  const video = findVideo();
  if (!state.crop || !video?.videoWidth || video.paused || video.mediaKeys) return;
  if (video.readyState < video.HAVE_CURRENT_DATA) return;
  // Cropping helps only where the player is wider than the video.
  const { clientWidth, clientHeight } = findPlayer();
  if (clientWidth / clientHeight < (video.videoWidth / video.videoHeight) * 1.01) return;

  const before = bars.bars;
  bars.sample(video);
  if (bars.bars !== before) updateBox();
}

/* Enhancement */

// The resolution's usual name, as in 1080 for 1080p. Counts wide films, stored
// without their black bars, as their full format.
function linesOf({ videoWidth, videoHeight }) {
  return Math.max(
    Math.min(videoWidth, videoHeight),
    (Math.max(videoWidth, videoHeight) * 9) / 16
  );
}

// Levels that scored best on test clips at each resolution's usual bitrate.
function automaticCleanup(video) {
  const lines = linesOf(video);
  if (lines < 300) return 0.5;
  if (lines < 420) return 0.35;
  if (lines < 1300) return 0.25;
  return 0.15;
}

// Came closest to the 4K originals of twelve real videos: the lower the
// resolution, the more detail is worth adding. Nothing measured in the picture
// itself predicted the best strength any better.
function automaticStrength(video) {
  // The large networks predict stronger detail, so they need less of it.
  const large = state.aiQuality === "high" || state.aiQuality === "ultra";
  const [low, middle, high] = large ? [0.4, 0.35, 0.25] : [0.7, 0.55, 0.45];
  const lines = linesOf(video);
  if (lines < 600) return low;
  if (lines < 900) return middle;
  return high;
}

function updateUpscaler() {
  const video = findVideo();
  if (upscaler && upscaler.video !== video) {
    upscaler.dispose();
    upscaler = null;
  }
  if (!video) return;
  if (!upscaler) {
    upscaler = new Upscaler(video);
    upscaler.onUpdate = placeDivider;
    playerObserver.disconnect();
    playerObserver.observe(findPlayer());
  }
  upscaler.split = comparing ? splitAt : 0;
  upscaler.configure(state.upscale, {
    method: state.method === "fsr" ? "fsr" : AI_MODELS[state.aiQuality],
    sharpness: state.sharpness,
    strength: state.autoStrength ? automaticStrength(video) : state.strength,
    cleanup: state.autoCleanup ? automaticCleanup(video) : state.cleanup,
    deband: state.deband,
  });
}

function describe() {
  const video = upscaler?.video;
  return {
    status: video?.videoWidth ? upscaler.status : "no-video",
    source: video?.videoWidth ? [video.videoWidth, video.videoHeight] : null,
    output: upscaler?.output ?? null,
    ai: upscaler?.usesAi ?? false,
    cleanup: upscaler?.cleanup ?? null,
    strength: upscaler?.strength ?? null,
    comparing,
  };
}

function toggleUpscaling() {
  state.upscale = !state.upscale;
  updateUpscaler();
  browser.storage.local.set({ upscale: state.upscale });

  const { status, source, output, ai } = describe();
  if (status === "active" && output[1] > source[1]) {
    showToast(`Upscaled ${source[1]}p → ${output[1]}p${ai ? " with AI" : ""}`);
  }
  else if (status === "active") showToast(`Cleaned up at ${source[1]}p`);
  else if (status === "off") showToast("Enhancement off");
  else if (status === "idle") showToast("Enhancement on, but not needed at this size");
  else showToast("Enhancement on");
}

// Switches between AI and FSR, to compare them on a playing video.
function toggleMethod() {
  state.method = state.method === "fsr" ? "ai" : "fsr";
  updateUpscaler();
  browser.storage.local.set({ method: state.method });
  showToast(
    state.method === "fsr" ? "Upscaling with FSR" : `Upscaling with AI, ${state.aiQuality} quality`
  );
}

/* Comparison with the original */

function toggleComparing() {
  comparing = !comparing;
  updateUpscaler();
  if (comparing && upscaler?.status !== "active") {
    showToast("Nothing to compare: this video isn't being enhanced");
  }
}

function placeDivider() {
  let divider = document.getElementById("ytvp-split");
  if (!comparing || upscaler?.status !== "active") {
    divider?.remove();
    return;
  }
  if (!divider) {
    divider = createDivider();
    findPlayer().append(divider);
  }
  const player = findPlayer().getBoundingClientRect();
  const picture = upscaler.canvas.getBoundingClientRect();
  const top = Math.max(picture.top, player.top);
  const bottom = Math.min(picture.bottom, player.bottom);
  divider.style.left = `${picture.left - player.left + picture.width * splitAt}px`;
  divider.style.top = `${top - player.top}px`;
  divider.style.height = `${bottom - top}px`;
  divider.setAttribute("aria-valuenow", Math.round(splitAt * 100));
}

function moveDivider(position) {
  splitAt = Math.min(1, Math.max(0, position));
  updateUpscaler();
}

function createDivider() {
  const divider = document.createElement("div");
  divider.id = "ytvp-split";
  divider.tabIndex = 0;
  divider.setAttribute("role", "slider");
  divider.setAttribute("aria-label", "Comparison divider");
  for (const text of ["Original", "Enhanced"]) {
    const label = document.createElement("span");
    label.textContent = text;
    divider.append(label);
  }

  divider.addEventListener("pointerdown", (event) => divider.setPointerCapture(event.pointerId));
  divider.addEventListener("pointermove", (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const picture = upscaler.canvas.getBoundingClientRect();
    moveDivider((event.clientX - picture.left) / picture.width);
  });
  divider.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -0.02, ArrowRight: 0.02 }[event.key];
    if (!step) return;
    moveDivider(splitAt + step);
    event.preventDefault();
    event.stopPropagation();
  });
  // Otherwise YouTube takes a drag for a click and pauses the video.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) {
    divider.addEventListener(type, (event) => event.stopPropagation());
  }
  return divider;
}

/* Playback quality */

// Set once per video, so that a choice made in YouTube's own menu stands.
function updateQuality() {
  const element = findPlayer();
  // YouTube's functions are on the page's own view of the element.
  const player = element?.wrappedJSObject ?? element;
  if (typeof player?.getAvailableQualityLevels !== "function") return;
  if (state.quality === "auto" && !qualitySetFor) return;

  const wanted = `${player.getVideoData?.().video_id} ${state.quality}`;
  if (wanted === qualitySetFor) return;

  if (state.quality === "auto") {
    player.setPlaybackQualityRange("auto", "auto");
    qualitySetFor = null;
    return;
  }
  const offered = Array.from(player.getAvailableQualityLevels()).filter((level) => level !== "auto");
  if (!offered.length) return; // not known yet; "playing" tries again
  const highest = QUALITIES.indexOf(state.quality);
  // YouTube lists the best first.
  const level =
    state.quality === "best"
      ? offered[0]
      : offered.find((name) => QUALITIES.indexOf(name) >= highest) ?? offered.at(-1);
  player.setPlaybackQualityRange(level, level);
  qualitySetFor = wanted;
}

/* Controls */

function showToast(text) {
  const player = findPlayer();
  if (!player) return;
  let toast = document.getElementById("ytvp-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "ytvp-toast";
    toast.setAttribute("role", "status");
    player.append(toast);
  }
  toast.textContent = text;
  toast.toggleAttribute("data-visible", true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.toggleAttribute("data-visible", false), 1200);
}

function setEnabled(enabled) {
  state.enabled = enabled;
  apply();
  browser.storage.local.set({ enabled });
}

function toggleCrop() {
  state.crop = !state.crop;
  bars.reset();
  updateBox();
  browser.storage.local.set({ crop: state.crop });
  showToast(state.crop ? "Black bars will be cropped" : "Black bars stay");
}

function createButton() {
  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.className = "ytp-button";
  button.setAttribute("aria-keyshortcuts", "v");

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "white");
  path.setAttribute("fill-rule", "evenodd");
  // A browser window whose content area is filled.
  path.setAttribute(
    "d",
    "M3 3h18a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" +
      "M3 5v2h18V5H3ZM3 9v10h18V9H3ZM5 11h14v6H5Z"
  );
  svg.append(path);
  button.append(svg);
  button.addEventListener("click", () => setEnabled(!state.enabled));
  return button;
}

function updateButton() {
  let button = document.getElementById(BUTTON_ID);
  if (!button) {
    const theater = document.querySelector("#movie_player .ytp-size-button");
    if (!theater) return;
    button = createButton();
    theater.before(button);
  }
  const label = isActive() ? "Exit viewport mode (v)" : "Fill viewport (v)";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(isActive()));
}

function isTyping(event) {
  const target = event.composedPath()[0];
  return (
    target instanceof Element &&
    (target.isContentEditable || target.matches("input, textarea, select"))
  );
}

function isPlayerMenuOpen() {
  return [...document.querySelectorAll("#movie_player .ytp-popup")].some(
    (menu) => menu.offsetParent !== null
  );
}

function onKeyDown(event) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.repeat || !isWatchPage() || isTyping(event)) return;

  switch (event.key.toLowerCase()) {
    case "v":
      // In fullscreen this is YouTube's own key for more videos.
      if (!document.fullscreenElement) setEnabled(!state.enabled);
      break;
    case "u":
      toggleUpscaling();
      break;
    case "n":
      toggleMethod();
      break;
    case "x":
      toggleComparing();
      break;
    case "b":
      toggleCrop();
      break;
    case "escape":
      if (isActive() && !isPlayerMenuOpen()) setEnabled(false);
      break;
  }
}

// Remove what is left behind if the extension was reloaded on an open page.
for (const id of [BUTTON_ID, "ytvp-canvas", "ytvp-toast", "ytvp-split"]) {
  document.getElementById(id)?.remove();
}

document.addEventListener("keydown", onKeyDown, true);
document.addEventListener("fullscreenchange", apply);
document.addEventListener("yt-navigate-finish", apply);
// Media events don't bubble, but they can be captured.
document.addEventListener("loadedmetadata", () => { bars.reset(); apply(); }, true);
document.addEventListener("playing", updateQuality, true);
// Fires on the video when its resolution changes, e.g. on a quality switch.
document.addEventListener("resize", updateVideo, true);
window.addEventListener("resize", updateBox);
setInterval(lookForBars, 700);

browser.storage.onChanged.addListener((changes) => {
  for (const key of Object.keys(state)) {
    if (changes[key]) state[key] = changes[key].newValue;
  }
  if (changes.crop) bars.reset();
  apply();
});

// Sent by the popup while it is open.
browser.runtime.onMessage.addListener((message) => {
  if (message === "toggle-comparing") toggleComparing();
  return Promise.resolve(describe());
});

browser.storage.local.get(state).then((saved) => {
  Object.assign(state, saved);
  apply();
});
