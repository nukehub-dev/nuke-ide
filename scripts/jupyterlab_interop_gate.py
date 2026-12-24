#!/usr/bin/env python3
"""Run the JupyterLab interoperability tests and fail if any test skips.

The dedicated CI job installs jupyterlab, jupyter_server, nbclient and the
other notebook runtime packages. This wrapper turns pytest's clean skip exit
into a failing gate so a missing dependency can never silently shrink the
interoperability evidence.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

DEFAULT_TARGET = "extensions/nuke-notebook/tests/python/test_jupyterlab_interoperability.py"


def _suite_totals(root: ET.Element) -> tuple[int, int, int, int]:
    tests = failures = errors = skipped = 0
    for suite in root.findall(".//testsuite"):
        tests += int(suite.attrib.get("tests", "0"))
        failures += int(suite.attrib.get("failures", "0"))
        errors += int(suite.attrib.get("errors", "0"))
        skipped += int(suite.attrib.get("skipped", "0"))
    return tests, failures, errors, skipped


def main(argv: list[str]) -> int:
    target = argv[1] if len(argv) > 1 else DEFAULT_TARGET
    if not Path(target).is_file():
        print(f"[jupyterlab-interop-gate] test file not found: {target}", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory(prefix="nuke-jupyterlab-interop-") as temp_dir:
        junit_path = Path(temp_dir) / "junit.xml"
        completed = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", target, f"--junitxml={junit_path}"],
            check=False,
        )
        if completed.returncode != 0:
            print(
                f"[jupyterlab-interop-gate] pytest failed with exit code {completed.returncode}",
                file=sys.stderr,
            )
            return completed.returncode or 1
        if not junit_path.is_file():
            print(
                "[jupyterlab-interop-gate] pytest did not produce a JUnit report", file=sys.stderr
            )
            return 1
        root = ET.parse(junit_path).getroot()
        tests, failures, errors, skipped = _suite_totals(root)
    if tests == 0:
        print("[jupyterlab-interop-gate] no interoperability tests were collected", file=sys.stderr)
        return 1
    if skipped > 0:
        print(
            "[jupyterlab-interop-gate] "
            f"{skipped}/{tests} interoperability test(s) skipped; install jupyterlab, jupyter_server, "
            "nbclient, nbformat, jupyter_client and ipykernel in this environment",
            file=sys.stderr,
        )
        return 1
    if failures > 0 or errors > 0:
        print(
            f"[jupyterlab-interop-gate] {failures} failure(s), {errors} error(s) in {tests} test(s)",
            file=sys.stderr,
        )
        return 1
    print(
        f"[jupyterlab-interop-gate] {tests} JupyterLab interoperability tests passed with zero skips"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
