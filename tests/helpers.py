"""Shared by the tests."""

import numpy as np


def options(**values):
    """How Firefox is started for a test; only="webgpu" or "webgl" skips the other."""
    def mark(function):
        function.options = values
        return function
    return mark


def difference(a, b):
    """The largest difference between two pictures, from 0 to 255."""
    assert a.shape == b.shape, f"sizes differ: {a.shape} and {b.shape}"
    return int(np.abs(a - b).max())


def same(a, b):
    return difference(a, b) == 0


def is_shown(firefox):
    return firefox.js("""
        const canvas = document.querySelector("#ytvp-canvas");
        return !!canvas && getComputedStyle(canvas).display !== "none";""")
