#!/usr/bin/env python3
"""Tests for the openfoam-studio foamForNuclear bridge."""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

FFN_GATE = os.environ.get("NUKE_E2E_FFN") == "1"
RUN_GATE = FFN_GATE and bool(os.environ.get("NUKE_TEST_PYTHON"))


def _build_request(tmp_path: Path, name: str = "guided") -> dict:
    return {
        "outputDirectory": str(tmp_path),
        "projectName": name,
        "templateId": "slab-1d-1g",
        "parameters": {},
    }


def _codes(result: dict) -> list[str]:
    return [str(finding.get("code", "")) for finding in result.get("findings", [])]


def test_service_import_is_ffn_free() -> None:
    """A fresh import does not touch foamForNuclear or OpenMC."""
    code = (
        "import sys; "
        f"sys.path.insert(0, {str(_SERVICE_DIR)!r}); "
        "import ffn_service; "
        "assert isinstance(ffn_service.HAS_FFN, bool); "
        "assert 'foamForNuclear' not in sys.modules; "
        "assert 'openmc' not in sys.modules"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


def test_default_state_matches_guided_tutorial() -> None:
    """The default state carries the guided slab mesh and cross sections."""
    state = ffn_service.default_state()
    assert state["templateId"] == "slab-1d-1g"
    assert state["solver"] == "GeN-Foam"
    assert state["mesh"]["length"] == pytest.approx(1.5)
    assert state["mesh"]["cells"] == 150
    assert state["mesh"]["crossSection"] == pytest.approx([0.1, 0.1])
    zone = state["nuclearData"]["zones"][0]
    assert zone["fuelFraction"] == pytest.approx(0.4)
    assert zone["removalXS"] == pytest.approx([5.0082])
    assert zone["nuFissionXS"] == pytest.approx([5.5675])
    assert zone["diffusionCoefficient"] == pytest.approx([0.1275])
    assert zone["inverseVelocity"] == pytest.approx([7.1e-8])
    assert len(zone["decayConstant"]) == 6
    assert len(zone["delayedFraction"]) == 6
    assert state["run"]["endTime"] == pytest.approx(1)
    assert state["run"]["deltaT"] == pytest.approx(1e-9)
    assert ffn_service._validate_state(state) == []


def test_state_validation_rejects_mismatched_groups_and_duplicate_patches() -> None:
    """Project validation catches group-vector and patch mistakes before a run."""
    state = ffn_service.default_state()
    state["nuclearData"]["zones"][0]["removalXS"] = [5.0082, 4.0]
    state["boundaryConditions"].append({"patch": "walls", "kind": "zeroGradient"})
    codes = _codes({"findings": ffn_service._validate_state(state)})
    assert "openfoam.invalid-nuclear-data" in codes
    assert "openfoam.duplicate-boundary-patch" in codes


def test_request_validation_is_profile_independent() -> None:
    """Missing fields fail before any dependency gate."""
    build = ffn_service.build_case({})
    assert build["success"] is False
    codes = _codes(build)
    assert "openfoam.missing-template" in codes
    assert "openfoam.missing-project-name" in codes
    assert "openfoam.missing-output-directory" in codes

    run = ffn_service.run_case({})
    assert run["success"] is False
    assert "openfoam.missing-project" in _codes(run)

    summary = ffn_service.summarize_results({})
    assert summary["success"] is False
    assert "openfoam.missing-case" in _codes(summary)


def test_unsupported_template_is_rejected_before_dependencies(tmp_path: Path) -> None:
    """Only the guided template is buildable."""
    request = _build_request(tmp_path)
    request["templateId"] = "2d-fftf"
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.unsupported-template" in _codes(result)


def test_forced_ffn_absence_returns_structured_finding(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A missing foamForNuclear install yields install guidance, not an exception."""
    monkeypatch.setattr(ffn_service, "HAS_FFN", False)
    result = ffn_service.build_case(_build_request(tmp_path))
    assert result["success"] is False
    assert "openfoam.missing-ffn" in _codes(result)
    assert "install" in result["findings"][0]["suggestion"].lower()
    assert result["files"] == []


def test_check_environment_forced_absence(monkeypatch: pytest.MonkeyPatch) -> None:
    """The environment probe reports a missing FFN import without raising."""
    monkeypatch.setitem(sys.modules, "foamForNuclear", None)
    status = ffn_service.check_environment({})
    assert status["success"] is True
    assert status["ready"] is False
    assert status["ffnAvailable"] is False
    assert "foamForNuclear" in status["missing"]
    assert "openfoam.missing-ffn" in _codes(status)


def test_solver_catalog() -> None:
    """The catalog lists the fixed neutronics, thermal-hydraulics, and fuel solvers."""
    result = ffn_service.list_solvers()
    assert result["success"] is True
    solvers = result["solvers"]
    assert len(solvers) == 10
    ids = {solver["id"] for solver in solvers}
    assert {
        "diffusionNeutronics",
        "SP3Neutronics",
        "SNNeutronics",
        "adjointDiffusion",
        "pointKinetics",
        "onePhase",
        "twoPhase",
        "compressibleInterFoam",
        "rhoPimpleFoam",
        "offbeat",
    } == ids
    assert all(isinstance(solver["available"], bool) for solver in solvers)


def test_tutorial_catalog() -> None:
    """The guided template is buildable; reactor and fuel references are not."""
    result = ffn_service.list_tutorials()
    assert result["success"] is True
    templates = {template["id"]: template for template in result["templates"]}
    assert set(templates) == {
        "slab-1d-1g",
        "2d-fftf",
        "3d-small-esfr",
        "msr",
        "htgr",
        "sfr",
        "offbeat-fuel-pin",
        "generic-pwr",
        "triso-benchmark",
    }
    assert templates["slab-1d-1g"]["buildable"] is True
    assert templates["slab-1d-1g"]["kind"] == "guided"
    assert templates["2d-fftf"]["buildable"] is False
    assert templates["3d-small-esfr"]["kind"] == "reactor"
    assert templates["offbeat-fuel-pin"]["kind"] == "fuel"
    assert {templates[template_id]["kind"] for template_id in ("msr", "htgr", "sfr")} == {"reactor"}
    assert {
        templates[template_id]["kind"] for template_id in ("generic-pwr", "triso-benchmark")
    } == {"fuel"}
    reference_only = [template for template in templates.values() if template["id"] != "slab-1d-1g"]
    assert len(reference_only) == 8
    assert all(template["buildable"] is False for template in reference_only)
    assert all(template["reference"].startswith("foamForNuclear") for template in reference_only)
    assert all(template["solver"] for template in reference_only)


def test_unknown_operation() -> None:
    """An unknown operation returns a structured error."""
    result = ffn_service.dispatch({"operation": "deleteEverything"})
    assert result["success"] is False
    assert "openfoam.unknown-operation" in _codes(result)


@pytest.mark.e2e
@pytest.mark.skipif(not FFN_GATE, reason="Set NUKE_E2E_FFN=1 to build a real guided case.")
def test_build_guided_case_full_profile(tmp_path: Path) -> None:
    """Build the guided case in a real foamForNuclear environment."""
    pytest.importorskip("foamForNuclear")
    result = ffn_service.build_case(_build_request(tmp_path))
    assert result["success"] is True, result.get("error")
    project_file = Path(result["projectFile"])
    case_directory = Path(result["caseDirectory"])
    assert project_file.is_file()
    assert project_file.suffix == ".nuke-openfoam"
    payload = json.loads(project_file.read_text(encoding="utf-8"))
    assert payload["version"] == "0.1.0"
    assert payload["state"]["templateId"] == "slab-1d-1g"
    assert (case_directory / "system" / "controlDict").is_file()
    assert (case_directory / "system" / "neutroRegion" / "blockMeshDict").is_file()
    assert (case_directory / "0").is_dir()
    assert result["files"]


@pytest.mark.e2e
@pytest.mark.skipif(
    not RUN_GATE,
    reason="Set NUKE_E2E_FFN=1 and NUKE_TEST_PYTHON to run a real GeN-Foam case.",
)
def test_run_guided_case_full_profile(tmp_path: Path) -> None:
    """Build, run, and summarize the guided case in a real environment."""
    pytest.importorskip("foamForNuclear")
    status = ffn_service.check_environment({})
    if not status["ready"]:
        pytest.skip(f"foamForNuclear/OpenFOAM environment is not ready: {status['missing']}")
    built = ffn_service.build_case(_build_request(tmp_path))
    assert built["success"] is True, built.get("error")
    result = ffn_service.run_case({"projectFile": built["projectFile"]})
    assert result["success"] is True, result.get("error")
    assert result["keff"] is not None
    assert math.isfinite(result["keff"])
    assert result["logTail"]
    assert result["artifacts"]
    poly_mesh = Path(built["caseDirectory"]) / "constant" / "polyMesh"
    if not poly_mesh.is_dir():
        poly_mesh = Path(built["caseDirectory"]) / "constant" / "neutroRegion" / "polyMesh"
    assert poly_mesh.is_dir()
    summary = ffn_service.summarize_results({"caseDirectory": built["caseDirectory"]})
    assert summary["success"] is True
    assert summary["keff"] == pytest.approx(result["keff"])
