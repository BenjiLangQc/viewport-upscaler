"use strict";

/*
 * What differs between the websites: where the player is, and how to control it.
 * Each site has the same functions, which content.js uses.
 */

// How many lines the levels of the "Quality" setting have, and YouTube's own.
const QUALITY_LINES = {
  hd2160: 2160,
  hd1440: 1440,
  hd1080: 1080,
  hd720: 720,
  large: 480,
  medium: 360,
  small: 240,
  tiny: 144,
};

// Firefox hides from extensions what the page's scripts added to an element.
const withPageData = (element) => element?.wrappedJSObject ?? element;

const YOUTUBE = {
  findPlayer: () => document.querySelector("#movie_player"),
  findVideo: () => document.querySelector("#movie_player video.html5-main-video"),

  // Whether this page is for watching a video, so that keys should work.
  isWatchPage: () => location.pathname === "/watch" || location.pathname.startsWith("/live/"),
  canFillWindow: () => YOUTUBE.isWatchPage(),

  isMenuOpen: () =>
    [...document.querySelectorAll("#movie_player .ytp-popup")].some((menu) => menu.offsetParent),

  // Puts the button among the player's own, once those are there.
  addButton(button) {
    button.className = "ytp-button";
    document.querySelector("#movie_player .ytp-size-button")?.before(button);
  },

  // Which video is playing and in which qualities it is offered, the best
  // first, or null while that isn't known.
  getQualities() {
    const player = withPageData(YOUTUBE.findPlayer());
    if (typeof player?.getAvailableQualityLevels !== "function") return null;
    const levels = Array.from(player.getAvailableQualityLevels()).filter((level) => level !== "auto");
    return {
      video: player.getVideoData?.().video_id,
      offered: levels.map((level) => ({
        lines: QUALITY_LINES[level] ?? Infinity,
        choose: () => player.setPlaybackQualityRange(level, level),
      })),
      chooseAutomatically: () => player.setPlaybackQualityRange("auto", "auto"),
    };
  },
};

const TWITCH = {
  findPlayer: () => document.querySelector(".video-player__container"),
  findVideo: () => document.querySelector(".video-player__container video"),

  // Not the small player that stays in the corner on other pages.
  isWatchPage: () =>
    document.querySelector('[data-a-player-type="site"], [data-a-player-type="clips-viewing"]') !== null,
  // Clips are shown in a player that can't be moved like the others.
  canFillWindow: () =>
    document.querySelector('.persistent-player [data-a-player-type="site"]') !== null,

  isMenuOpen: () => document.querySelector('[data-a-target="player-settings-menu"]') !== null,

  addButton(button) {
    document
      .querySelector(".video-player__default-player .player-controls__right-control-group")
      ?.prepend(button);
  },

  getQualities() {
    const player = TWITCH.findPlayerObject();
    if (!player) return null;
    const lines = ({ width, height }) => Math.min(width, height);
    const levels = Array.from(player.getQualities()).sort(
      (a, b) => lines(b) - lines(a) || b.bitrate - a.bitrate
    );
    return {
      video: location.pathname,
      offered: levels.map((level) => ({
        lines: lines(level),
        // Once what is already loaded has played: the stream would stand still for
        // up to a second otherwise.
        choose: () => player.setQuality(level, true),
      })),
      chooseAutomatically: () => player.setAutoQualityMode(true),
    };
  },

  // Twitch's own player object can only be reached through the data that React,
  // which builds the page, keeps with its elements.
  findPlayerObject() {
    const element = withPageData(document.querySelector(".video-player"));
    const name = element && Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    let component = name && element[name];
    for (let i = 0; component && i < 60; i++) {
      const player = component.memoizedProps?.mediaPlayerInstance;
      if (typeof player?.getQualities === "function") return player;
      component = component.return;
    }
    return null;
  },
};

const site = location.hostname.split(".").includes("twitch") ? TWITCH : YOUTUBE;

// A video from another server, like Twitch's clips, may only be read if that
// server agrees and is asked while the video loads. If it does agree, this loads
// the video again, asking.
async function makeReadable(video) {
  const { currentSrc } = video;
  if (video.crossOrigin !== null || !currentSrc.startsWith("http")) return;
  try {
    await fetch(currentSrc, { mode: "cors", credentials: "omit", headers: { Range: "bytes=0-0" } });
  } catch {
    return; // it doesn't
  }
  if (video.currentSrc !== currentSrc) return;
  const { currentTime, paused } = video;
  video.crossOrigin = "anonymous";
  video.src = currentSrc;
  video.currentTime = currentTime;
  if (!paused) video.play().catch(() => {});
}
