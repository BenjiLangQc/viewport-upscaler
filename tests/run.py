"""
Runs the tests, several at a time, each in a new Firefox.

    python tests/run.py            all of them
    python tests/run.py compare    those with "compare" in their name
"""

import importlib
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import clips
from firefox import Firefox

AT_ONCE = 6


def find_tests(words):
    """Every test function, once with WebGPU and once with the WebGL fallback."""
    for file in sorted(Path(__file__).parent.glob("test_*.py")):
        module = importlib.import_module(file.stem)
        for name, function in vars(module).items():
            if not name.startswith("test_") or not all(word in f"{file.stem} {name}" for word in words):
                continue
            options = dict(getattr(function, "options", {}))
            only = options.pop("only", None)
            for mode in ("webgpu", "webgl"):
                if only in (None, mode):
                    yield f"{mode}  {file.stem[5:]}: {name[5:].replace('_', ' ')}", function, mode, options


def run(test):
    name, function, mode, options = test
    start = time.time()
    problem = ""
    try:
        with Firefox(webgpu=mode == "webgpu", **options) as firefox:
            function(firefox)
    except Exception:
        problem = traceback.format_exc(limit=-3)
    print(f"{'FAIL' if problem else 'ok  '}  {name}  ({time.time() - start:.0f} s)\n{problem}", end="", flush=True)
    return not problem


def main():
    clips.make_all()
    tests = list(find_tests(sys.argv[1:]))
    start = time.time()
    with ThreadPoolExecutor(AT_ONCE) as pool:
        passed = sum(pool.map(run, tests))
    print(f"\n{passed} of {len(tests)} passed in {time.time() - start:.0f} s")
    sys.exit(passed != len(tests) or not tests)


if __name__ == "__main__":
    main()
