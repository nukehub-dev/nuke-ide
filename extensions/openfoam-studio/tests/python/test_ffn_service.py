#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2024 NukeHub and others.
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
"""Tests for the openfoam-studio foamForNuclear bridge."""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

FFN_GATE = os.environ.get("NUKE_E2E_FFN") == "1"
RUN_GATE = FFN_GATE and bool(os.environ.get("NUKE_TEST_PYTHON"))


def _build_request(tmp_path: Path, name: str = "guided") -> dict:
    return {
        "outputDirectory": str(tmp_path),
        "workingDirectory": str(tmp_path),
        "projectName": name,
        "templateId": "slab-1d-1g",
        "parameters": {},
    }


def _codes(result: dict) -> list[str]:
    return [str(finding.get("code", "")) for finding in result.get("findings", [])]


def test_service_import_is_dependency_free() -> None:
    """A fresh import leaves solver and field-reader dependencies unloaded."""
    code = (
        "import sys; "
        f"sys.path.insert(0, {str(_SERVICE_DIR)!r}); "
        "import ffn_service; "
        "assert isinstance(ffn_service.HAS_FFN, bool); "
        "assert 'foamForNuclear' not in sys.modules; "
        "assert 'openmc' not in sys.modules; "
        "assert 'pyvista' not in sys.modules"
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


def test_guided_state_caps_cells_and_processes() -> None:
    """Guided validation mirrors the custom 2M-cell and 1-64-process bounds."""
    state = ffn_service.default_state()
    state["mesh"]["cells"] = ffn_service.MAX_GUIDED_CELLS
    state["run"]["processes"] = ffn_service.MAX_GUIDED_PROCESSES
    assert ffn_service._validate_state(state) == []

    state["mesh"]["cells"] = ffn_service.MAX_GUIDED_CELLS + 1
    state["run"]["processes"] = ffn_service.MAX_GUIDED_PROCESSES + 1
    findings = ffn_service._validate_state(state)
    by_code = {finding["code"]: finding for finding in findings}
    assert by_code["openfoam.invalid-mesh-cells"]["message"] == (
        "Mesh cells must be a positive integer up to 2000000."
    )
    assert by_code["openfoam.invalid-run-processes"]["message"] == (
        "Choose an integer process count between 1 and 64."
    )


def test_guided_parameter_caps_fail_before_dependencies(tmp_path: Path) -> None:
    """Build parameters over the caps are rejected before any dependency gate."""
    for parameters in (
        {"cells": ffn_service.MAX_GUIDED_CELLS + 1},
        {"processes": ffn_service.MAX_GUIDED_PROCESSES + 1},
    ):
        request = _build_request(tmp_path)
        request["parameters"] = parameters
        result = ffn_service.build_case(request)
        assert result["success"] is False
        assert "openfoam.invalid-parameters" in _codes(result)
    fftf = ffn_service._validate_template_parameters(
        "2d-fftf", {"processes": ffn_service.MAX_GUIDED_PROCESSES + 1}
    )
    assert [finding["code"] for finding in fftf] == ["openfoam.invalid-parameters"]


def test_build_output_containment_is_unconditional(tmp_path: Path) -> None:
    """Output must stay inside the workspace, and a workspace is required."""
    inside = ffn_service._resolve_output_directory("case", str(tmp_path))
    assert inside == (tmp_path / "case").resolve()
    with pytest.raises(ValueError, match="inside the workspace"):
        ffn_service._resolve_output_directory(str(tmp_path.parent), str(tmp_path))
    with pytest.raises(ValueError, match="inside the workspace"):
        ffn_service._resolve_output_directory("../outside", str(tmp_path))
    with pytest.raises(ValueError, match="working directory is required"):
        ffn_service._resolve_output_directory(str(tmp_path), None)

    request = _build_request(tmp_path)
    del request["workingDirectory"]
    result = ffn_service.build_case(request)
    assert result["success"] is False
    assert "openfoam.invalid-output-directory" in _codes(result)


def test_log_tail_reads_only_a_bounded_tail(tmp_path: Path) -> None:
    """Log tails come from a bounded read and keep whole trailing lines."""
    log = tmp_path / "log.GeN-Foam"
    log.write_text("\n".join(f"line {index}" for index in range(5000)) + "\n", encoding="utf-8")
    tail = ffn_service._log_tail(log)
    assert tail.splitlines() == [f"line {index}" for index in range(4920, 5000)]

    log.write_text("filler line\n" * 40_000 + "final keff = 1.25\n", encoding="utf-8")
    tail = ffn_service._log_tail(log)
    assert tail.splitlines()[-1] == "final keff = 1.25"
    assert len(tail.splitlines()) == 80
    assert set(tail.splitlines()) <= {"filler line", "final keff = 1.25"}
    assert ffn_service._parse_keff(tail) == pytest.approx(1.25)

    log.write_text("1234567890\nsecond\nthird\n", encoding="utf-8")
    assert ffn_service._read_bounded_tail(log, 15) == "second\nthird\n"


def test_xml_root_refuses_oversized_input(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """XML parsing is gated on a size bound before ElementTree reads the file."""
    monkeypatch.setattr(ffn_service, "MAX_XML_BYTES", 16)
    model = tmp_path / "materials.xml"
    model.write_text("<materials></materials>", encoding="utf-8")
    with pytest.raises(ffn_service._HandoffError):
        ffn_service._xml_root(model)


def test_summarize_results_requires_a_case_like_directory(tmp_path: Path) -> None:
    """A plain tree with reactor-state bait is not summarized as a case."""
    plain = tmp_path / "plain"
    reactor = plain / "uniform" / "reactorState"
    reactor.parent.mkdir(parents=True)
    reactor.write_text("keff 1.25;\n", encoding="utf-8")
    result = ffn_service.summarize_results({"caseDirectory": str(plain)})
    assert result["success"] is False
    assert "openfoam.missing-case" in _codes(result)
    assert "does not look like" in result["error"]


def test_summarize_results_bounds_artifact_scan(tmp_path: Path) -> None:
    """Artifact listing is depth/count bounded and keeps reporting metrics."""
    case = tmp_path / "case"
    (case / "system").mkdir(parents=True)
    (case / "log.GeN-Foam").write_text("keff = 1.25\n", encoding="utf-8")
    exports = case / "exports"
    exports.mkdir()
    for index in range(300):
        (exports / f"field-{index}.vtk").write_text("vtk", encoding="utf-8")
    deep = case / "a" / "b" / "c" / "d" / "e"
    deep.mkdir(parents=True)
    (deep / "deep.vtk").write_text("vtk", encoding="utf-8")

    result = ffn_service.summarize_results({"caseDirectory": str(case)})
    assert result["success"], result
    assert result["keff"] == pytest.approx(1.25)
    assert len(result["artifacts"]) == ffn_service.MAX_ARTIFACTS
    assert not any("deep.vtk" in artifact for artifact in result["artifacts"])
    assert any("field-0.vtk" in artifact for artifact in result["artifacts"])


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
    """Reference-only templates are rejected before dependency gates."""
    request = _build_request(tmp_path)
    request["templateId"] = "sfr"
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
    monkeypatch.setitem(sys.modules, "openmc", None)
    status = ffn_service.check_environment({})
    assert status["success"] is True
    assert status["ready"] is False
    assert status["ffnAvailable"] is False
    assert status["openmcAvailable"] is False
    assert "foamForNuclear" in status["missing"]
    assert "openfoam.missing-ffn" in _codes(status)
    # OpenMC is informational and must never appear as a blocking finding.
    assert "openmc" not in " ".join(_codes(status))


def test_check_environment_reports_optional_openmc(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An installed OpenMC is reported with its version and does not affect readiness."""
    original_module_available = ffn_service._module_available
    monkeypatch.setattr(
        ffn_service,
        "_module_available",
        lambda name: True if name == "openmc" else original_module_available(name),
    )
    original_version = ffn_service._distribution_version
    monkeypatch.setattr(
        ffn_service,
        "_distribution_version",
        lambda name: "0.15.2" if name == "openmc" else original_version(name),
    )
    status = ffn_service.check_environment({})
    assert status["success"] is True
    assert status["openmcAvailable"] is True
    assert status["openmcVersion"] == "0.15.2"


@pytest.mark.parametrize("executable", ["GeN-Foam", "offbeat"])
def test_environment_distinguishes_solver_readiness(monkeypatch, tmp_path, executable) -> None:
    monkeypatch.setitem(sys.modules, "foamForNuclear", SimpleNamespace())
    monkeypatch.setattr(ffn_service, "_module_available", lambda name: name == "foamlib")
    monkeypatch.setattr(ffn_service, "_distribution_version", lambda name: "2512")
    monkeypatch.setenv("WM_PROJECT_VERSION", "v2606")
    monkeypatch.setenv("WM_PROJECT_DIR", str(tmp_path))
    monkeypatch.setattr(
        ffn_service.shutil,
        "which",
        lambda name: name if name in (executable, "blockMesh") else None,
    )
    status = ffn_service.check_environment({})
    assert status["ready"] is (executable == "GeN-Foam")
    assert status["offbeatReady"] is (executable == "offbeat")


def test_runtime_observation_keeps_unknown_values_explicit(monkeypatch) -> None:
    """A bridge without an OpenFOAM environment reports unavailable, not a guess."""
    monkeypatch.delenv("WM_PROJECT_VERSION", raising=False)
    report = ffn_service._runtime_observation()
    assert report["version"] == 1
    assert report["source"] == "bridge"
    assert report["solverDistribution"] == {"status": "unavailable", "reason": "not-reported"}
    assert report["solverVersion"] == {"status": "unavailable", "reason": "not-reported"}
    assert report["pythonBridge"]["pythonVersion"]["status"] == "observed"
    assert report["pythonBridge"]["ffnVersion"] == {
        "status": "unavailable",
        "reason": "not-reported",
    }


def test_custom_run_reports_its_bridge_runtime(monkeypatch, tmp_path) -> None:
    """A custom run records the environment of the process that launched it."""
    from test_openfoam_custom import channel_state

    project = tmp_path / "input.json"
    project.write_text(json.dumps({"state": channel_state()}))
    case = tmp_path / "case"

    def fake_build(_state, case_directory, _folder):
        case_directory.mkdir()
        log = case_directory / "log.icoFoam"
        log.write_text("Time = 0.2\n")
        return {"log": str(log), "logs": [str(log)]}

    original_distribution = ffn_service._distribution_version
    monkeypatch.setattr(ffn_service, "build_custom_case", fake_build)
    monkeypatch.setattr(ffn_service.subprocess, "run", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        ffn_service.shutil,
        "which",
        lambda name: f"/fake/bin/{name}" if name == "icoFoam" else None,
    )
    monkeypatch.setattr(
        ffn_service,
        "_distribution_version",
        lambda name: "v2512" if name == "foamForNuclear" else original_distribution(name),
    )
    monkeypatch.setenv("WM_PROJECT_VERSION", "v2606")

    result = ffn_service.run_case({"projectFile": str(project)})

    assert result["success"], result
    assert result["runtimeObservation"]["source"] == "bridge"
    assert result["runtimeObservation"]["solverDistribution"] == {
        "status": "observed",
        "value": "esi",
    }
    assert result["runtimeObservation"]["solverVersion"] == {"status": "observed", "value": "v2606"}
    assert result["runtimeObservation"]["pythonBridge"]["ffnVersion"] == {
        "status": "observed",
        "value": "v2512",
    }
    assert case.is_dir()


def test_parallel_failure_retains_solver_log(monkeypatch, tmp_path: Path) -> None:
    case = tmp_path / "parallel"
    case.mkdir()
    project = case.with_suffix(ffn_service.PROJECT_SUFFIX)
    project.write_text(json.dumps(ffn_service.default_state({"processes": 2})))
    monkeypatch.setattr(
        ffn_service, "check_environment", lambda _: {"ready": True, "mpiAvailable": True}
    )
    model = SimpleNamespace(settings=SimpleNamespace(application="GeN-Foam"))
    monkeypatch.setattr(ffn_service, "_build_model", lambda *_: model)
    prepared = []
    monkeypatch.setitem(
        sys.modules, "foamForNuclear", SimpleNamespace(run_preprocessing=prepared.append)
    )

    def fail_mpi(args, *, cwd, stdout, stderr, check):
        assert cwd == case and stderr == subprocess.STDOUT and check
        assert args == ["mpirun", "-np", "2", "GeN-Foam", "-parallel"]
        stdout.write(b"Example solver failure\n")
        raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(ffn_service.subprocess, "run", fail_mpi)
    result = ffn_service.run_case({"projectFile": str(project)})
    assert prepared == [model]
    assert result["success"] is False
    assert "openfoam.run-failed" in _codes(result)
    assert "Example solver failure" in result["logTail"]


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
    """The guided, FFTF, SmallESFR, MSFR, HTGR, and generic-PWR templates are buildable."""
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
    assert templates["2d-fftf"]["buildable"] is True
    assert templates["2d-fftf"]["kind"] == "reactor"
    assert templates["generic-pwr"]["buildable"] is True
    assert templates["generic-pwr"]["kind"] == "fuel"
    assert templates["3d-small-esfr"]["kind"] == "reactor"
    assert templates["offbeat-fuel-pin"]["kind"] == "fuel"
    assert {templates[template_id]["kind"] for template_id in ("msr", "htgr", "sfr")} == {"reactor"}
    assert {
        templates[template_id]["kind"] for template_id in ("generic-pwr", "triso-benchmark")
    } == {"fuel"}
    buildable = {template["id"] for template in templates.values() if template["buildable"]}
    assert buildable == {"slab-1d-1g", "2d-fftf", "3d-small-esfr", "msr", "htgr", "generic-pwr"}
    reference_only = [template for template in templates.values() if not template["buildable"]]
    assert len(reference_only) == 3
    assert all(template["limitations"] for template in reference_only)
    assert all(template["reference"].startswith("foamForNuclear") for template in reference_only)
    assert all(template["solver"] for template in reference_only)
    assert all(template["parameters"] for template in templates.values() if template["buildable"])


def test_custom_runtime_dependencies_follow_mesh_and_field_actions(monkeypatch, tmp_path):
    import sys

    monkeypatch.setitem(sys.modules, "gmsh", None)
    monkeypatch.setitem(sys.modules, "pyvista", None)
    monkeypatch.setattr(
        ffn_service, "custom_environment", lambda: {"blockMesh": True, "checkMesh": True}
    )
    monkeypatch.setattr(
        ffn_service.shutil, "which", lambda name: "/bin/ssh" if name == "ssh" else None
    )

    def no_subprocess(*_args, **_kwargs):
        pytest.fail("A local readiness probe must not start a subprocess.")

    monkeypatch.setattr(ffn_service.subprocess, "run", no_subprocess)
    source = tmp_path / "mesh.msh"
    source.write_text("$MeshFormat\n2.2 0 8\n")
    request = {"operation": "customEnvironment", "gmshSource": str(source)}
    standard = ffn_service.dispatch(request)
    assert standard["tools"] == {"blockMesh": True, "checkMesh": True, "ssh": True}
    assert standard["runtime"]["pythonCommand"] == sys.executable
    assert not standard["buildFindings"]
    converted = ffn_service.dispatch({**request, "gmshUnits": "mm"})
    assert converted["tools"]["Gmsh Python package"] is False
    source.write_text("$MeshFormat\n4.1 1 8\n")
    assert ffn_service.dispatch(request)["tools"]["Gmsh Python package"] is False
    fields = ffn_service.dispatch({"operation": "fieldEnvironment"})
    assert fields["tools"] == {"PyVista and VTK": False}
    assert "openfoamVersion" not in fields["runtime"]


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
