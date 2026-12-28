# For the page on addons.mozilla.org

Choose "On this site" when submitting. The headings below are the fields to fill in.

## Name

Viewport Upscaler

## Summary

Sharper YouTube and Twitch videos: upscales them to your screen's resolution on your graphics card, cleans up compression artifacts, and can fill the whole browser window.

## Description

Videos are often shown larger than they are, and Firefox simply stretches them. This extension enlarges them with a small neural network or with AMD's FSR 1 instead, so that edges and details look sharper.

What it does:

- Upscales to your screen's resolution, with four AI qualities from fast to thorough.
- Cleans up compression artifacts and visible steps in smooth colours.
- Fills the browser window without going fullscreen, and crops black bars where that makes the picture larger.
- Remembers the video quality you want, such as "Best available".
- Shows the original and the enhanced picture side by side, so you can judge for yourself.

Keys: U turns the enhancement on or off, N switches between AI and FSR, X compares, V fills the window, B crops black bars.

Good to know:

- It works on videos, live streams, recordings and clips on www.youtube.com and www.twitch.tv.
- It uses your graphics card. If videos stutter, choose a lower AI quality or FSR.
- There is nothing to upscale when a video is shown at its own size or smaller. Fill the window or choose a larger player then.
- Copy-protected videos can't be enhanced.

Everything happens on your computer. Nothing is collected.

The source code is on GitHub. This extension has no connection to YouTube, Twitch, Mozilla or AMD.

## Categories

Photos, Music & Videos

## Support website

https://github.com/BenjiLangQc/viewport-upscaler/issues

## Licence

MIT License

## Privacy policy

None is needed: no data is collected.

## Screenshots

- `1-compare.png`, with the caption: The same part of a 480p video on a 4K screen, original and enhanced. Video: "Ramen cooking 2" by FASTILY, CC BY-SA 4.0
- `2-settings.png`, with the caption: All settings

The first picture is under CC BY-SA 4.0, like the video it was made from:
https://commons.wikimedia.org/wiki/File:Ramen_cooking_2_2020-04-20.webm

## Source code

Answer "Yes" to the question about generators and other tools, and upload the source package (`viewport-upscaler-...-source.zip`): ai-weights.js is generated.

## Notes for the reviewer

One file is generated: ai-weights.js. To build the extension from the source package, run "python build.py" with Python 3.10 or newer; nothing else is needed. The README has the details under "Building". All other files are written by hand, and nothing is minified or combined. The same code is at https://github.com/BenjiLangQc/viewport-upscaler, with tests.

- ai-weights.js holds the weights of four small neural networks as base64. They are data, not code: numbers that the shaders in gpu.js and ai.js multiply with. They are the unmodified files cnn-xs.bin, cnn-s.bin, cnn-m.bin and cnn-l.bin from weights/websr in https://github.com/sb2702/websr (MIT License).
- sites.js uses wrappedJSObject to reach the players' own functions, only to read the offered video qualities and to choose one.
- sites.js makes one network request, for Twitch's clips. They come from another server, so it first asks that server whether the page may read the clip, and then loads the clip again in that mode. No other requests are made.

To test: open any video on YouTube at 720p or lower and make it larger than that, for example with V. U turns the enhancement on and off, and X shows both next to each other. No account is needed.
