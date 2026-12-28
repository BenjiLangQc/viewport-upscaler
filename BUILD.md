# Building the extension

One file is generated: `youtube-viewport-ai/ai-weights.js`, which holds the numbers of the neural networks as text. All other files in `youtube-viewport-ai` are written by hand and included as they are. Nothing is minified or combined.

You need Python 3.10 or newer on any system, without extra packages.

1. Make the file from the originals in `weights`:

       python make_weights.py

2. Zip what is in `youtube-viewport-ai`, for example with Mozilla's own tool:

       npx web-ext build --source-dir youtube-viewport-ai
