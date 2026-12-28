# Viewport Upscaler

A Firefox extension that upscales YouTube and Twitch videos on your graphics card, cleans up compression artifacts, and can make the player fill the whole browser window.

## What it does

- **Upscales** to your screen's resolution with a neural network or with AMD's FSR 1. There are four AI qualities, from Low (6 KB, the fastest) to Ultra (364 KB, for fast graphics cards).
- **Cleans up** compression artifacts and banding, more or less strongly depending on the video's resolution.
- **Fills the browser window** without going fullscreen, and crops black bars where that makes the picture larger.
- **Keeps the quality** you choose, such as "Best available", for every video.
- **Compares** the enhanced picture with the original, side by side.

It works on www.youtube.com and www.twitch.tv: videos, live streams, recordings and clips. Copy-protected videos can't be enhanced. Nothing is collected or sent anywhere.

| Key | |
|---|---|
| <kbd>U</kbd> | Enhancement on or off |
| <kbd>N</kbd> | Switch between AI and FSR |
| <kbd>X</kbd> | Compare with the original |
| <kbd>V</kbd> | Fill the browser window |
| <kbd>B</kbd> | Crop black bars |

## Trying it out

You need Firefox 142 or newer. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `youtube-viewport-ai/manifest.json`. It stays until Firefox is closed.

It isn't on addons.mozilla.org yet, which is what it takes for an extension to stay installed.

## How fast it is

Time per frame on an RTX 5080, upscaling 1080p to 4K. At 60 fps there are 16.7 ms for each frame.

| | WebGPU | WebGL |
|---|---|---|
| FSR | 0.4 ms | 0.4 ms |
| AI, Low | 0.5 ms | 0.6 ms |
| AI, Medium | 1.6 ms | 1.8 ms |
| AI, High | 3.9 ms | 6.0 ms |
| AI, Ultra | 12.5 ms | 16.4 ms |

Everything runs in WebGPU, with the networks in half precision. WebGL takes over where that isn't available. Other graphics cards haven't been measured.

## What is where

- `youtube-viewport-ai`: the extension. It can be used as it is.
- `weights`: the neural networks' original files, for building.
- `tests`: runs the extension in a real Firefox, see [its README](tests/README.md).
- `store`: the texts and pictures for its page on addons.mozilla.org.
- `model-comparison`: a page that compares the networks on real footage. Download the folder and open `index.html`.

## Building

This makes an exact copy of the extension's files. One of them is generated: `ai-weights.js`, which holds the numbers of the neural networks as text. All others are written by hand and included as they are. Nothing is minified or combined.

What you need:

- Windows, macOS or Linux.
- Python 3.10 or newer, from [python.org](https://www.python.org/downloads/). On Windows, tick "Add python.exe to PATH" in its installer. No other programs or packages are used, and no internet connection is needed. Version 3.8.3 was built with Python 3.15.2 on Windows 11.

Steps:

1. Open a terminal in the folder with `build.py`.
2. Run `python build.py`, or `python3 build.py` on macOS and Linux.

It writes `youtube-viewport-ai/ai-weights.js` from the files in `weights`, and then zips the folder as `viewport-upscaler-<version>.zip`.

## Licence

[MIT](LICENSE). The parts listed below keep their own licences.

## Credits

- The neural networks are from [WebSR](https://github.com/sb2702/websr) by Sam Bhattacharyya (MIT License). The shaders that run them are written for this extension.
- EASU and RCAS are ports of AMD's [FidelityFX Super Resolution 1.0](https://github.com/GPUOpen-Effects/FidelityFX-FSR) (MIT License).
- The pictures in `model-comparison` are from Wikimedia Commons, under the Creative Commons licences named on the page. The MIT License doesn't cover them.

This project has no connection to YouTube, Twitch, Mozilla or AMD.
