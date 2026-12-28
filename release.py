"""
Publishes a version that Mozilla has signed. Installed copies then update themselves.

    python release.py path/to/signed.xpi

It puts the file on GitHub as a release and names it in updates.json, which Firefox
looks at about once a day. The version must be committed and pushed already. Needs
GitHub's command line tool, https://cli.github.com, signed in.
"""

import hashlib
import json
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
EXTENSION = ROOT / "youtube-viewport-ai"
UPDATES = ROOT / "updates.json"
REPOSITORY = "BenjiLangQc/viewport-upscaler"


def check(path):
    """The manifest of a signed file, if it holds exactly the version in this folder."""
    with zipfile.ZipFile(path) as file:
        names = {name for name in file.namelist() if not name.endswith("/")}
        signature = {name for name in names if name.startswith("META-INF/")}
        if "META-INF/mozilla.rsa" not in signature:
            raise SystemExit("This file isn't signed by Mozilla. Upload the zip there first.")
        manifest = json.loads(file.read("manifest.json"))
        version = json.loads((EXTENSION / "manifest.json").read_text("utf-8"))["version"]
        if manifest["version"] != version:
            raise SystemExit(f"This file is version {manifest['version']}, but the folder has {version}.")
        own = {file.relative_to(EXTENSION).as_posix() for file in EXTENSION.rglob("*") if file.is_file()}
        different = [name for name in own ^ (names - signature)] + [
            name for name in own & names if file.read(name) != (EXTENSION / name).read_bytes()]
        if different:
            raise SystemExit(f"These files differ from the folder: {', '.join(sorted(different))}")
    return manifest


def update_list(manifest, link, digest):
    """What Firefox reads. Only the newest version has to be in it."""
    gecko = manifest["browser_specific_settings"]["gecko"]
    update = {
        "version": manifest["version"],
        "update_link": link,
        "update_hash": f"sha256:{digest}",
        "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"]}},
    }
    return json.dumps({"addons": {gecko["id"]: {"updates": [update]}}}, indent=2) + "\n"


def run(*command):
    return subprocess.run(command, cwd=ROOT, check=True, stdout=subprocess.PIPE, text=True).stdout.strip()


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    path = Path(sys.argv[1])
    manifest = check(path)
    version = manifest["version"]

    run("git", "fetch", "origin")
    if run("git", "status", "--porcelain") or run("git", "rev-parse", "HEAD") != run("git", "rev-parse", "origin/main"):
        raise SystemExit("Commit and push everything first, on the main branch.")
    if input(f"Publish version {version} for everyone who has the extension? [y/N] ").lower() != "y":
        raise SystemExit("Nothing was published.")

    # The file has to be there before Firefox is told about it.
    name = f"viewport-upscaler-{version}.xpi"
    copy = ROOT / name
    copy.write_bytes(path.read_bytes())
    try:
        run("gh", "release", "create", f"v{version}", str(copy), "--repo", REPOSITORY,
            "--target", "main", "--title", version, "--generate-notes")
    finally:
        if copy.resolve() != path.resolve():
            copy.unlink()
    link = f"https://github.com/{REPOSITORY}/releases/download/v{version}/{name}"
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    with urllib.request.urlopen(link) as answer:
        if hashlib.sha256(answer.read()).hexdigest() != digest:
            raise SystemExit(f"{link} isn't the same file. Nobody has been told to update.")

    UPDATES.write_text(update_list(manifest, link, digest), "utf-8", newline="\n")
    run("git", "add", str(UPDATES))
    run("git", "commit", "-m", f"Release {version}")
    run("git", "push", "origin", "main")
    print(f"Version {version} is published. Firefox installs it within a day or so.")


if __name__ == "__main__":
    main()
