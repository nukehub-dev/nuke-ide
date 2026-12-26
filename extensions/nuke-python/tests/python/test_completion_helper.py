# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
#
# Redistribution and use in source and binary forms, with or without
# modification, are permitted provided that the following conditions are met:
#
# 1. Redistributions of source code must retain the above copyright notice,
#    this list of conditions and the following disclaimer.
#
# 2. Redistributions in binary form must reproduce the above copyright notice,
#    this list of conditions and the following disclaimer in the documentation
#    and/or other materials provided with the distribution.
#
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
# AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
# IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
# ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
# LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
# CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
# SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
# INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
# CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
# ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
# POSSIBILITY OF SUCH DAMAGE.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************

"""Tests for the target-aware Python intelligence helper."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

HELPER = Path(__file__).resolve().parents[2] / "python" / "completion_helper.py"
HAS_JEDI = importlib.util.find_spec("jedi") is not None


def invoke(request: dict[str, Any] | str, cwd: Path | None = None) -> dict[str, Any]:
    payload = request if isinstance(request, str) else json.dumps(request)
    completed = subprocess.run(
        [sys.executable, "-I", "-u", str(HELPER)],
        input=payload + "\n",
        text=True,
        capture_output=True,
        timeout=15,
        cwd=str(cwd) if cwd else None,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    assert completed.stderr == ""
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert len(lines) == 1
    return json.loads(lines[0])


def test_complete_fallback_returns_matching_keywords_and_builtins():
    result = invoke(
        {
            "version": 1,
            "kind": "complete",
            "source": "pri",
            "line": 1,
            "column": 4,
        }
    )
    assert result["ok"] is True
    labels = [item["label"] for item in result["items"]]
    assert "print" in labels
    if not HAS_JEDI:
        assert result["engine"] == "keywords"


def test_signature_is_bounded_and_validates_requests():
    empty = invoke(
        {
            "version": 1,
            "kind": "signature",
            "source": "print(",
            "line": 1,
            "column": 7,
        }
    )
    assert empty["ok"] is True
    assert isinstance(empty["signatures"], list)
    if not HAS_JEDI:
        assert empty["engine"] == "keywords"
        assert empty["signatures"] == []

    invalid = invoke(
        {
            "version": 1,
            "kind": "signature",
            "source": "x",
            "line": 0,
            "column": 1,
        }
    )
    assert invalid["ok"] is False
    assert invalid["signatures"] == []


def test_rejects_invalid_protocol_source_and_positions():
    assert invoke("{not-json")["ok"] is False
    assert invoke({"version": 99, "kind": "complete"})["ok"] is False
    assert invoke({"version": 1, "kind": "unknown"})["ok"] is False
    assert (
        invoke(
            {
                "version": 1,
                "kind": "complete",
                "source": "x",
                "line": 0,
                "column": 1,
            }
        )["ok"]
        is False
    )
    assert (
        invoke(
            {
                "version": 1,
                "kind": "complete",
                "source": "x" * (1024 * 1024 + 1),
                "line": 1,
                "column": 1,
            }
        )["ok"]
        is False
    )


@pytest.mark.skipif(not HAS_JEDI, reason="jedi is not installed in this minimal test profile")
def test_target_import_completion_hover_and_definition(tmp_path: Path):
    module = tmp_path / "alpha_mod.py"
    module.write_text(
        'def greet_alpha(who: str) -> str:\n    """Return an alpha greeting."""\n    return \'alpha \' + who\n',
        encoding="utf-8",
    )
    source = "import alpha_mod\nalpha_mod.gr"
    completed = invoke(
        {
            "version": 1,
            "kind": "complete",
            "source": source,
            "line": 2,
            "column": 13,
            "filePath": str(tmp_path / "main.py"),
            "cwd": str(tmp_path),
        },
        cwd=tmp_path,
    )
    assert completed["ok"] is True
    assert completed["engine"] == "jedi"
    assert any(item["label"] == "greet_alpha" for item in completed["items"])

    hovered = invoke(
        {
            "version": 1,
            "kind": "hover",
            "source": "import alpha_mod\nalpha_mod.greet_alpha('x')",
            "line": 2,
            "column": 12,
            "filePath": str(tmp_path / "main.py"),
            "cwd": str(tmp_path),
        },
        cwd=tmp_path,
    )
    assert hovered["ok"] is True
    assert any("greet_alpha" in entry for entry in hovered["contents"])

    defined = invoke(
        {
            "version": 1,
            "kind": "definition",
            "source": "import alpha_mod\nalpha_mod.greet_alpha('x')",
            "line": 2,
            "column": 12,
            "filePath": str(tmp_path / "main.py"),
            "cwd": str(tmp_path),
        },
        cwd=tmp_path,
    )
    assert defined["ok"] is True
    assert defined["locations"][0]["filePath"] == str(module.resolve())
    assert defined["locations"][0]["line"] == 1

    signatures = invoke(
        {
            "version": 1,
            "kind": "signature",
            "source": "import alpha_mod\nalpha_mod.greet_alpha(",
            "line": 2,
            "column": 23,
            "filePath": str(tmp_path / "main.py"),
            "cwd": str(tmp_path),
        },
        cwd=tmp_path,
    )
    assert signatures["ok"] is True
    assert signatures["engine"] == "jedi"
    assert signatures["signatures"]
    assert any(
        "greet_alpha" in signature["label"]
        or any("who" in parameter["label"] for parameter in signature["parameters"])
        for signature in signatures["signatures"]
    )
