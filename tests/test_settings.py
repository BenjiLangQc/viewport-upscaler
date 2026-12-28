"""The popup, and what its settings do."""

import time

from firefox import EXTENSION_ID
from helpers import options, same


def test_defaults_and_what_the_popup_shows(firefox):
    firefox.open("detail-1080.webm", 2560, 1440)
    firefox.wait_until_drawn()
    info = firefox.info()
    assert (info["method"], info["aiQuality"]) == ("ai", "medium"), info
    assert (info["strength"], info["sharpness"], info["cleanup"]) == ("45%", "50%", "25%"), info
    assert info["visible"] == ["aiQuality", "autoStrength", "strength", "cleanup"], info
    assert info["locked"] == ["strength", "cleanup"], info

    firefox.set(autoStrength=False, autoCleanup=False)
    assert firefox.info()["locked"] == []
    firefox.set(method="fsr")
    assert firefox.info()["visible"] == ["sharpness", "cleanup"]
    firefox.set(method="ai")
    assert firefox.info()["aiQuality"] == "medium"


def test_settings_change_only_what_they_should(firefox):
    firefox.open("detail-480.webm", 1920, 1080, paused=True)

    def changes(**settings):
        before = firefox.screenshot()
        firefox.set(**settings)
        return not same(firefox.screenshot(), before)

    firefox.wait_until_drawn()
    automatic = firefox.screenshot()
    assert not changes(autoStrength=False)  # keeps the level it had
    assert not changes(autoCleanup=False)
    assert changes(strength=0.1)
    assert changes(cleanup=0.9)
    assert changes(deband=False)
    assert not changes(sharpness=1)
    firefox.set(autoStrength=True, autoCleanup=True, deband=True)
    assert same(firefox.screenshot(), automatic)

    assert changes(method="fsr")
    assert changes(sharpness=0.2)
    assert not changes(autoStrength=False, strength=1)


def test_automatic_levels(firefox):
    # Strength for low and medium, strength for high and ultra, cleanup
    levels = {
        240: ("70%", "40%", "50%"),
        360: ("70%", "40%", "35%"),
        480: ("70%", "40%", "25%"),
        720: ("55%", "35%", "25%"),
        1080: ("45%", "25%", "25%"),
        1440: ("45%", "25%", "15%"),
        2160: ("45%", "25%", "15%"),
    }
    for lines, (medium, ultra, cleanup) in levels.items():
        firefox.open(f"detail-{lines}.webm", 2560, 1440)
        firefox.set(aiQuality="medium")
        info = firefox.info()
        assert (info["strength"], info["cleanup"]) == (medium, cleanup), (lines, info)
        firefox.set(aiQuality="ultra")
        assert firefox.info()["strength"] == ultra, (lines, firefox.info())


@options(only="webgl", size=(1500, 1000))
def test_real_toolbar_popup(firefox):
    """Clicks in the popup that opens from the toolbar, not in its page in a tab."""
    firefox.open("detail-360.webm", paused=True)
    firefox.wait_until_drawn()
    automatic = firefox.screenshot()
    with firefox.popup():
        switches = firefox.js("""
            const { left } = document.body.getBoundingClientRect();
            return Object.fromEntries(["comparing", "autoCleanup"].map((id) => {
              const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
              return [id, [x - left + width / 2, y + height / 2]];
            }));""")
    popup_x, popup_y = firefox.chrome("""
        const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const window = Services.wm.getMostRecentWindow("navigator:browser");
        const { extension } = WebExtensionPolicy.getByID(arguments[0]);
        await ExtensionParent.apiManager.global.browserActionFor(extension).openPopup(window, true);
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        const popup = [...window.document.querySelectorAll("panel browser")]
          .find((browser) => browser.currentURI?.spec.endsWith("popup.html"));
        const { x, y } = popup.getBoundingClientRect();
        return [x, y];""", EXTENSION_ID)

    def click(switch):
        x, y = switches[switch]
        firefox.command("Marionette:SetContext", value="chrome")
        try:
            firefox.command("WebDriver:PerformActions", actions=[{
                "type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
                "actions": [
                    {"type": "pointerMove", "x": round(popup_x + x), "y": round(popup_y + y), "duration": 0},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}],
            }])
        finally:
            firefox.command("Marionette:SetContext", value="content")
        time.sleep(0.7)

    def is_comparing():
        return firefox.js("return document.querySelector('#ytvp-split') !== null")

    click("comparing")
    assert is_comparing()
    click("comparing")
    assert not is_comparing()

    click("autoCleanup")
    assert same(firefox.screenshot(), automatic)  # keeps the level it had
    info = firefox.info()
    assert info["locked"] == ["strength"] and info["cleanup"] == "35%", info
