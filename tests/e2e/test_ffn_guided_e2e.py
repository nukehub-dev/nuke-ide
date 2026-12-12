#!/usr/bin/env python3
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
"""End-to-end: guided OpenFOAM Studio slab through foamForNuclear.

Builds the guided ``slab-1d-1g`` case into a temporary directory with the
bridge's structured build request, runs GeN-Foam from the written
``.nuke-openfoam`` project, and summarizes the resulting k-eff. The project
state carries structured fields only: the bridge writes every OpenFOAM
dictionary from the foamForNuclear API.

Gates:
    NUKE_E2E_FFN      Set to ``1`` to enable foamForNuclear end-to-end runs.
    NUKE_TEST_PYTHON  Full-dependency Python environment.

The selected interpreter must import ``foamForNuclear`` and expose a ready
ESI OpenFOAM ``v2606`` plus ``GeN-Foam`` environment; otherwise the test skips
with the environment findings. The minimal profile skips cleanly.
"""

from __future__ import annotations

import json
import math
import os
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

pytestmark = pytest.mark.e2e

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SERVICE_DIR = _REPO_ROOT / "extensions" / "openfoam-studio" / "python"
if str(_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

_FFN_GATE = os.environ.get("NUKE_E2E_FFN") == "1"
_FULL_PROFILE_GATE = bool(os.environ.get("NUKE_TEST_PYTHON"))
_RUN_GATE = _FFN_GATE and _FULL_PROFILE_GATE

_STRUCTURED_STATE_KEYS = {
    "metadata",
    "solver",
    "templateId",
    "mesh",
    "nuclearData",
    "boundaryConditions",
    "run",
    "artifacts",
}
_RAW_DICTIONARY_KEYS = {
    "controlDict",
    "fvSchemes",
    "fvSolution",
    "blockMeshDict",
    "constant",
    "system",
    "zero",
    "dictionaries",
    "rawInput",
    "shellCommand",
    "command",
}


def _iter_keys(value: Any) -> Iterator[str]:
    """Yield every mapping key in a nested JSON value."""
    if isinstance(value, dict):
        for key, entry in value.items():
            yield str(key)
            yield from _iter_keys(entry)
    elif isinstance(value, list):
        for entry in value:
            yield from _iter_keys(entry)


def _assert_structured_state(state: dict[str, Any], project_text: str) -> None:
    """The project stores structured fields, never OpenFOAM dictionary text."""
    assert set(state) == _STRUCTURED_STATE_KEYS, sorted(state)
    assert not (_RAW_DICTIONARY_KEYS & set(_iter_keys(state))), sorted(
        _RAW_DICTIONARY_KEYS & set(_iter_keys(state))
    )
    assert "FoamFile" not in project_text

    mesh = state["mesh"]
    assert mesh["kind"] == "blockMesh"
    assert mesh["region"] == "neutroRegion"
    assert mesh["length"] == pytest.approx(1.5)
    assert mesh["cells"] == 150
    assert mesh["crossSection"] == pytest.approx([0.1, 0.1])

    zone = state["nuclearData"]["zones"][0]
    assert zone["name"] == "zone0"
    assert zone["removalXS"] == pytest.approx([5.0082])
    assert zone["nuFissionXS"] == pytest.approx([5.5675])
    assert zone["diffusionCoefficient"] == pytest.approx([0.1275])
    assert len(zone["decayConstant"]) == len(zone["delayedFraction"]) == 6

    boundaries = state["boundaryConditions"]
    assert {boundary["patch"] for boundary in boundaries} == {"walls", "top", "bottom"}
    for boundary in boundaries:
        assert set(boundary) <= {"patch", "kind", "value"}
        assert boundary["kind"] in {"zeroGradient", "fixedValue", "wall", "symmetry"}

    run = state["run"]
    assert run["endTime"] == pytest.approx(1.0)
    assert run["deltaT"] == pytest.approx(1e-9)
    assert run["writeControl"] == "adjustableRunTime"
    assert run["processes"] == 1

    artifacts = state["artifacts"]
    assert set(artifacts) == {"caseDirectory", "projectFile", "logFile"}
    assert all(isinstance(path, str) and path for path in artifacts.values())


def _poly_mesh_directory(case_directory: Path) -> Path | None:
    """Post-preprocessing polyMesh directory, with or without a region."""
    candidates = (
        case_directory / "constant" / "neutroRegion" / "polyMesh",
        case_directory / "constant" / "polyMesh",
    )
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return None


def _error_findings(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Error-severity findings; warnings are allowed on a successful run."""
    return [finding for finding in findings if finding.get("severity") == "error"]


@pytest.mark.skipif(
    not _RUN_GATE,
    reason="Set NUKE_E2E_FFN=1 and NUKE_TEST_PYTHON to run the guided FFN case.",
)
def test_guided_case_builds_runs_and_summarizes(tmp_path: Path) -> None:
    """Build, run, and summarize the guided slab in a real FFN environment."""
    pytest.importorskip(
        "foamForNuclear",
        reason="foamForNuclear is not installed in this Python environment.",
    )

    environment = ffn_service.check_environment({})
    if not environment.get("ready"):
        codes = sorted(
            {
                str(finding.get("code"))
                for finding in environment.get("findings", [])
                if finding.get("code")
            }
        )
        pytest.skip(
            "foamForNuclear/OpenFOAM environment is not ready: "
            f"missing={environment.get('missing')} findings={codes}"
        )

    built = ffn_service.build_case(
        {
            "outputDirectory": str(tmp_path),
            "workingDirectory": str(tmp_path),
            "projectName": "ffn-guided-e2e",
            "templateId": "slab-1d-1g",
            "parameters": {},
        }
    )
    assert built["success"] is True, built.get("error")

    project_file = Path(built["projectFile"])
    case_directory = Path(built["caseDirectory"])
    assert project_file.is_file()
    assert project_file.suffix == ".nuke-openfoam"
    assert case_directory.is_dir()
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "0").is_dir()
    assert built["files"]

    project_text = project_file.read_text(encoding="utf-8")
    payload = json.loads(project_text)
    assert payload["version"] == "0.1.0"
    state = payload["state"]
    assert state["templateId"] == "slab-1d-1g"
    assert state["solver"] == "GeN-Foam"
    _assert_structured_state(state, project_text)

    run = ffn_service.run_case({"projectFile": str(project_file)})
    assert run["success"] is True, run.get("error")
    assert run["keff"] is not None
    assert math.isfinite(run["keff"])
    assert run["keff"] > 0
    assert run["logTail"].strip()
    assert run["artifacts"]
    assert _error_findings(run["findings"]) == [], run["findings"]
    log_file = case_directory / ffn_service.GUIDED_LOG_NAME
    assert log_file.is_file()
    assert str(log_file) in run["artifacts"]
    assert _poly_mesh_directory(case_directory) is not None

    summary = ffn_service.summarize_results({"caseDirectory": str(case_directory)})
    assert summary["success"] is True, summary.get("error")
    assert summary["keff"] == pytest.approx(run["keff"], rel=1e-4)
    assert summary["artifacts"]
    assert _error_findings(summary["findings"]) == [], summary["findings"]
