"""Publishing new versions, see release.py."""

import json
import sys
import tempfile
import zipfile
from pathlib import Path

from helpers import options

sys.path.insert(0, str(Path(__file__).parent.parent))
import release


def signed_file(folder, name, change=lambda files: None):
    """The extension as Mozilla returns it, but with a pretended signature."""
    files = {file.name: file.read_bytes() for file in release.EXTENSION.iterdir()}
    files["META-INF/mozilla.rsa"] = b""
    change(files)
    path = Path(folder) / name
    with zipfile.ZipFile(path, "w") as file:
        for name, content in files.items():
            file.writestr(name, content)
    return path


def refusal(path):
    try:
        release.check(path)
    except SystemExit as error:
        return str(error)


@options(only="webgl")
def test_release_takes_only_the_signed_version_in_this_folder(firefox):
    def older(files):
        files["manifest.json"] = files["manifest.json"].replace(b'"version": "', b'"version": "0.')

    with tempfile.TemporaryDirectory() as folder:
        assert refusal(signed_file(folder, "right.xpi")) is None
        unsigned = signed_file(folder, "unsigned.xpi", lambda files: files.pop("META-INF/mozilla.rsa"))
        assert "isn't signed" in refusal(unsigned)
        assert "is version 0." in refusal(signed_file(folder, "older.xpi", older))
        changed = signed_file(folder, "changed.xpi", lambda files: files.update({"gpu.js": b"", "extra.js": b""}))
        assert refusal(changed) == "These files differ from the folder: extra.js, gpu.js"


@options(only="webgl")
def test_firefox_understands_the_update_list(firefox):
    manifest = json.loads((release.EXTENSION / "manifest.json").read_text("utf-8"))
    gecko = manifest["browser_specific_settings"]["gecko"]
    assert gecko["update_url"].endswith(f"/{release.REPOSITORY}/main/{release.UPDATES.name}")

    def newest(update_list):
        return firefox.chrome("""
            const [id, text] = arguments;
            const { AddonUpdateChecker } = ChromeUtils.importESModule("resource://gre/modules/addons/AddonUpdateChecker.sys.mjs");
            const updates = await new Promise((resolve, reject) => AddonUpdateChecker.checkForUpdates(
              id, "data:application/json," + encodeURIComponent(text),
              { onUpdateCheckComplete: resolve, onUpdateCheckError: (code) => reject(`error ${code}`) }));
            const found = await AddonUpdateChecker.getNewestCompatibleUpdate(updates, { id });
            return found && [found.version, found.updateURL, found.updateHash];""", gecko["id"], update_list)

    link = "https://example.com/new.xpi"
    new = release.update_list({**manifest, "version": "99.0"}, link, "ab" * 32)
    assert newest(new) == ["99.0", link, "sha256:" + "ab" * 32]
    published = release.UPDATES.read_text("utf-8")
    assert list(json.loads(published)["addons"]) == [gecko["id"]]
    assert newest(published) is None or newest(published)[0] <= manifest["version"]
