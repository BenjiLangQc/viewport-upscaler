"""Runs the extension in a real Firefox, on pages that imitate YouTube's and Twitch's."""

import base64
import contextlib
import http.server
import io
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import numpy as np
from PIL import Image

from clips import FOLDER as CLIPS

TESTS = Path(__file__).parent
EXTENSION = TESTS.parent / "youtube-viewport-ai"
EXTENSION_ID = "native-viewport-youtube@extension.local"
POPUP = "moz-extension://11111111-2222-4333-8444-555555555555/popup.html"
ESCAPE, LEFT, RIGHT = "\ue00c", "\ue012", "\ue014"

PREFERENCES = {
    "marionette.port": 0,  # any free one
    "extensions.webextensions.uuids": json.dumps({EXTENSION_ID: urlsplit(POPUP).netloc}),
    "media.autoplay.default": 0,
    "media.volume_scale": "0.0",
    "full-screen-api.allow-trusted-requests-only": False,
    "full-screen-api.warning.timeout": 0,
    # Windows count as visible and focused even when they aren't.
    "widget.windows.window_occlusion_tracking.enabled": False,
    "focusmanager.testmode": True,
    "dom.min_background_timeout_value": 100,
    "dom.timeout.enable_budget_timer_throttling": False,
    "browser.shell.checkDefaultBrowser": False,
    "datareporting.policy.dataSubmissionEnabled": False,
}


class Server(http.server.BaseHTTPRequestHandler):
    """Serves the pages, the clips and the extension's own scripts."""

    PAGES = {"/watch": "youtube.html", "/bare": "youtube.html", "/channel": "twitch.html"}

    TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
             ".webm": "video/webm", ".mp4": "video/mp4"}

    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        folder, _, name = path.strip("/").rpartition("/")
        file = {"clips": CLIPS, "extension": EXTENSION, "tests": TESTS}.get(folder, TESTS) / name
        if path in self.PAGES:
            file = TESTS / self.PAGES[path]
        if not file.is_file():
            return self.send_error(404)
        body = file.read_bytes()
        if path == "/bare":
            body = body.replace(b"<!-- scripts -->", bare_scripts().encode())
        self.answer(body, self.TYPES.get(file.suffix, "application/octet-stream"))

    def answer(self, body, content_type):
        size = len(body)
        wanted = self.headers.get("Range")  # needed for seeking in videos
        if wanted:
            first, last = wanted.removeprefix("bytes=").split("-")
            first, last = int(first), int(last or size - 1)
            body = body[first:last + 1]
        with contextlib.suppress(OSError):  # the browser may stop listening
            self.send_response(206 if wanted else 200)
            if wanted:
                self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
            self.send_header("Accept-Ranges", "bytes")
            if urlsplit(self.path).query == "readable":  # by pages from other servers
                self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)


def bare_scripts():
    manifest = json.loads((EXTENSION / "manifest.json").read_text("utf-8"))
    names = [name for name in manifest["content_scripts"][0]["js"] if name != "content.js"]
    sources = [f"/extension/{name}" for name in names] + ["/tests/bare.js"]
    return '<link rel="stylesheet" href="/extension/content.css">' + "".join(
        f'<script src="{source}"></script>' for source in sources)


def find_firefox():
    places = [os.environ.get("FIREFOX"), shutil.which("firefox"),
              r"C:\Program Files\Mozilla Firefox\firefox.exe",
              "/Applications/Firefox.app/Contents/MacOS/firefox"]
    for place in places:
        if place and Path(place).exists():
            return place
    raise SystemExit("Firefox wasn't found. Set FIREFOX to its full path.")


class Firefox:
    """
    A Firefox with a new profile, controlled through Marionette.

    WebGPU needs a real window. It is put beyond the edge of the screen, unless
    it should be visible. Without WebGPU, no window is opened.
    """

    def __init__(self, webgpu, bare=False, size=(2700, 1700), scale=1.0, visible=False):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Server)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.folder = Path(tempfile.mkdtemp(prefix="upscaler-test-"))
        self.messages = 0
        self.popup_tab = None
        self.process = None
        self.socket = None
        try:
            for attempt in range(3):
                try:
                    self.launch(self.folder / f"profile-{attempt}", webgpu, size, scale, visible)
                    break
                except RuntimeError:
                    # In about one start in a hundred, Firefox's first tab never works.
                    if attempt == 2:
                        raise
                    self.quit()
            if not bare:
                self.install()
        except BaseException:
            self.close()
            raise

    def launch(self, profile, webgpu, size, scale, visible):
        preferences = {**PREFERENCES, "layout.css.devPixelsPerPx": str(scale), "dom.webgpu.enabled": webgpu}
        profile.mkdir()
        (profile / "user.js").write_text("".join(
            f"user_pref({json.dumps(name)}, {json.dumps(value)});\n" for name, value in preferences.items()))
        window = [] if webgpu or visible else ["--headless"]
        self.process = subprocess.Popen(
            [find_firefox(), *window, "--no-remote", "--marionette", "--profile", str(profile), "about:blank"],
            env={**os.environ, "MOZ_HEADLESS_WIDTH": str(size[0]), "MOZ_HEADLESS_HEIGHT": str(size[1]),
                 "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        self.connect(profile / "MarionetteActivePort")
        place = {} if not webgpu or visible else {"x": -6000, "y": -6000}
        self.command("WebDriver:SetWindowRect", width=size[0], height=size[1], **place)
        self.command("WebDriver:SetTimeouts", script=60000)

    def connect(self, port_file):
        end = time.time() + 30
        while time.time() < end and self.socket is None:
            with contextlib.suppress(OSError, ValueError):
                self.socket = socket.create_connection(("127.0.0.1", int(port_file.read_text())))
            time.sleep(0.1)
        if self.socket is None:
            raise RuntimeError("Firefox didn't start")
        self.socket.settimeout(70)
        self.receive()
        self.command("WebDriver:NewSession")

    def install(self):
        # A copy that also runs on the imitation pages.
        copy = self.folder / "extension"
        shutil.copytree(EXTENSION, copy)
        manifest = json.loads((copy / "manifest.json").read_text("utf-8"))
        manifest["content_scripts"][0]["matches"] += ["http://127.0.0.1/*", "http://twitch.localhost/*"]
        (copy / "manifest.json").write_text(json.dumps(manifest), "utf-8")
        self.command("Addon:Install", path=str(copy), temporary=True)

    def __enter__(self):
        return self

    def __exit__(self, *error):
        self.close()

    def quit(self):
        if self.socket:
            with contextlib.suppress(Exception):
                self.command("Marionette:Quit", flags=["eForceQuit"])
        if self.process:
            try:
                self.process.wait(8 if self.socket else 0)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process = self.socket = None

    def close(self):
        self.quit()
        self.server.shutdown()
        shutil.rmtree(self.folder, ignore_errors=True)

    # --- Marionette

    def receive(self):
        length = b""
        while (byte := self.socket.recv(1)) != b":":
            if not byte:
                raise EOFError("Firefox closed the connection")
            length += byte
        body = b""
        while len(body) < int(length):
            body += self.socket.recv(int(length) - len(body))
        return json.loads(body)

    def command(self, name, **parameters):
        self.messages += 1
        body = json.dumps([0, self.messages, name, parameters]).encode()
        self.socket.sendall(b"%d:%s" % (len(body), body))
        _, _, error, result = self.receive()
        if error:
            raise RuntimeError(f"{name}: {error['message']}")
        return result.get("value") if isinstance(result, dict) else result

    def js(self, script, *args):
        """Runs a script beside the page's own; use `return` for a result."""
        return self.command("WebDriver:ExecuteScript", script=script, args=list(args))

    def page(self, script):
        """Runs a script as one of the page's own, with its variables and `await`."""
        wrapped = f"""(async () => {{{script}}})().then(
            (value) => JSON.stringify({{ value }}),
            (error) => JSON.stringify({{ error: `${{error}} ${{error.stack}}` }}))"""
        result = json.loads(self.command("WebDriver:ExecuteAsyncScript", args=[wrapped], script="""
            const [script, done] = arguments;
            (window.wrappedJSObject ?? window).eval(script).then(done);"""))
        if "error" in result:
            raise RuntimeError(result["error"])
        return result.get("value")

    def chrome(self, script, *args):
        """Runs a script in Firefox's own window."""
        self.command("Marionette:SetContext", value="chrome")
        try:
            return self.command("WebDriver:ExecuteAsyncScript", args=list(args), script=f"""
                const done = arguments[arguments.length - 1];
                (async () => {{{script}}})().then(done, (error) => done(`Failed: ${{error}}`));""")
        finally:
            self.command("Marionette:SetContext", value="content")

    # --- The video page

    def open(self, clip, width=1280, height=720, paused=False, path="watch", **query):
        host = "twitch.localhost" if path == "channel" else "127.0.0.1"
        query = urlencode(dict(clip=clip, width=width, height=height, **query))
        self.command("WebDriver:Navigate", url=f"http://{host}:{self.server.server_port}/{path}?{query}")
        self.wait_for("document.querySelector('video').currentTime > 0.1")
        if paused:
            self.js("const v = document.querySelector('video'); v.pause(); v.currentTime = 0.5")
            self.wait_for("!document.querySelector('video').seeking")
            time.sleep(0.3)

    def wait_for(self, condition, seconds=15):
        end = time.time() + seconds
        while not (value := self.js(f"return {condition}")):
            assert time.time() < end, f"waited in vain for {condition}"
            time.sleep(0.05)
        return value

    def key(self, key):
        actions = [{"type": kind, "value": key} for kind in ("keyDown", "keyUp")]
        self.command("WebDriver:PerformActions", actions=[{"type": "key", "id": "keys", "actions": actions}])
        time.sleep(0.3)

    def toast(self):
        return self.js("return document.querySelector('#ytvp-toast')?.textContent")

    def screenshot(self):
        image = self.command("WebDriver:TakeScreenshot", full=False, hash=False)
        return np.asarray(Image.open(io.BytesIO(base64.b64decode(image))).convert("RGB")).astype(int)

    # --- The popup's page, open in a tab behind the video

    @contextlib.contextmanager
    def popup(self):
        main = self.command("WebDriver:GetWindowHandle")
        if not self.popup_tab:
            self.chrome("Services.wm.getMostRecentWindow('navigator:browser').gBrowser.addTrustedTab(arguments[0])", POPUP)
            while not (new := set(self.command("WebDriver:GetWindowHandles")) - {main}):
                time.sleep(0.05)
            self.popup_tab = new.pop()
        self.command("WebDriver:SwitchToWindow", handle=self.popup_tab, focus=False)
        try:
            # Empty until the settings have been loaded.
            self.wait_for("document.querySelector('#cleanup-value')?.textContent")
            yield
        finally:
            self.command("WebDriver:SwitchToWindow", handle=main, focus=False)

    def set(self, **settings):
        """Changes settings the way a user does, and waits until they took effect."""
        with self.popup():
            for name, value in settings.items():
                self.js("""
                    const [name, value] = arguments;
                    const input = document.getElementById(name) ?? document.querySelector(`[name="${name}"][value="${value}"]`);
                    if (input.type === "radio") input.click();
                    else if (input.type === "checkbox") { if (input.checked !== value) input.click(); }
                    else {
                      input.value = value;
                      input.dispatchEvent(new Event(input.type === "range" ? "input" : "change"));
                    }""", name, value)
                time.sleep(0.05)
        self.wait_until_drawn()

    def info(self):
        """What the popup shows: its texts, and which rows are visible or greyed out."""
        with self.popup():
            # Emptied, so that the next text is the video's current state.
            self.js("document.getElementById('detail').textContent = ''")
            self.wait_for("document.getElementById('detail').textContent")
            return self.js("""
                const text = (id) => document.getElementById(id).textContent;
                const row = (id) => document.getElementById(`${id}-row`);
                const rows = ["aiQuality", "autoStrength", "strength", "sharpness", "cleanup"];
                return {
                  detail: text("detail"),
                  strength: text("strength-value"),
                  sharpness: text("sharpness-value"),
                  cleanup: text("cleanup-value"),
                  method: document.getElementById("method").value,
                  aiQuality: document.getElementById("aiQuality").value,
                  visible: rows.filter((id) => row(id).offsetHeight > 0),
                  locked: rows.filter((id) => row(id).querySelector("input:disabled")),
                };""")

    def wait_until_drawn(self):
        """Until the chosen method has drawn the current picture, if there is one to draw."""
        time.sleep(0.3)  # for a changed setting to arrive
        end = time.time() + 20
        while True:
            info = self.info()
            busy = info["method"] == "ai" and "with FSR" in info["detail"]
            if not busy and "Waiting" not in info["detail"]:
                break
            assert time.time() < end, f"nothing was drawn: {info['detail']}"
            time.sleep(0.1)
        time.sleep(0.2)
