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
"""End-to-end: reduced SmallESFR template through foamForNuclear.

Builds the ``3d-small-esfr`` template with the bridge, runs GeN-Foam at the
template's fixed coarse sector settings, and asserts a finite positive
k-eff, nonzero fuel-pin power in the log, and finite coolant temperatures
at the written time. The run uses the short transient settings of the FFTF
qualification (two 0.05 s steps) so the loose coupling transfers neutronics
power into the fuel pins; the physics switches match the template builder
(one-group diffusion plus sodium one-phase thermal hydraulics with the
fuel-pin power model), and only the geometry is reduced to a sector, as
documented in the template descriptor.

Gates:
    NUKE_E2E_FFN      Set to ``1`` to enable foamForNuclear end-to-end runs.
    NUKE_TEST_PYTHON  Full-dependency Python environment.
"""

from __future__ import annotations

import math
import os
import re
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SERVICE_DIR = _REPO_ROOT / "extensions" / "openfoam-studio" / "python"
if str(_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

_RUN_GATE = os.environ.get("NUKE_E2E_FFN") == "1" and bool(os.environ.get("NUKE_TEST_PYTHON"))

_FUEL_PIN_POWER = re.compile(r"Total power in nuclearFuelPin\s*=\s*([-+0-9.eE]+)\s*W")
_NUMBER = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?")


def _finite_field_values(path: Path) -> list[float]:
    values = [float(token) for token in _NUMBER.findall(path.read_text(encoding="utf-8"))]
    assert values
    assert all(math.isfinite(value) for value in values)
    return values


@pytest.mark.skipif(
    not _RUN_GATE,
    reason="Set NUKE_E2E_FFN=1 and NUKE_TEST_PYTHON to run the SmallESFR FFN case.",
)
def test_small_esfr_builds_runs_and_summarizes(tmp_path: Path) -> None:
    """Build, run, and summarize the reduced SmallESFR case in a real FFN environment."""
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
            "projectName": "ffn-small-esfr-e2e",
            "templateId": "3d-small-esfr",
            "parameters": {"transient": True, "endTime": 0.1, "deltaT": 0.05},
        }
    )
    assert built["success"] is True, built.get("error")

    case_directory = Path(built["caseDirectory"])
    assert Path(built["projectFile"]).is_file()
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "system" / "fluidRegion" / "blockMeshDict").is_file()

    run = ffn_service.run_case({"projectFile": built["projectFile"]})
    if run["success"] is not True and "SIGFPE" in str(run.get("error", "")):
        # CI-built toolchain SIGFPEs in tetTetOverlap during mapped-field
        # initialization (foamForNuclear#16); local/source builds pass.
        pytest.xfail(
            "GeN-Foam SIGFPE in tetTetOverlap (cellVolumeWeight meshToMesh); "
            "upstream foamForNuclear#16"
        )
    assert run["success"] is True, run.get("error")
    assert run["keff"] is not None
    assert math.isfinite(run["keff"])
    assert 0 < run["keff"] < 5
    if run.get("power") is not None:
        assert math.isfinite(run["power"])
        assert run["power"] > 0

    log_text = (case_directory / "log.GeN-Foam").read_text(encoding="utf-8", errors="replace")
    pin_powers = [float(value) for value in _FUEL_PIN_POWER.findall(log_text)]
    assert pin_powers
    assert all(math.isfinite(value) for value in pin_powers)
    assert max(pin_powers) > 0

    for field in ("fluidRegion/T", "fluidRegion/U", "neutroRegion/powerDensity"):
        assert (case_directory / "0.1" / field).stat().st_size > 0

    temperatures = _finite_field_values(case_directory / "0.1" / "fluidRegion" / "T")
    written = [value for value in temperatures if 200 < value < 2000]
    assert written
    assert min(written) >= 250
    assert max(written) <= 1500

    summary = ffn_service.summarize_results({"caseDirectory": str(case_directory)})
    assert summary["success"] is True, summary.get("error")
    assert summary["keff"] == pytest.approx(run["keff"], rel=1e-4)
