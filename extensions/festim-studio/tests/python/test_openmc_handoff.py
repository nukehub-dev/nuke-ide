#!/usr/bin/env python3
"""Minimal-profile tests for the OpenMC handoff driver."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

# Ensure the service modules are importable.
_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import openmc_handoff  # noqa: E402


def _handoff_state() -> dict:
    """A minimal case state (single 1D volume, analytic T)."""
    return {
        "mesh": [{"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 1]}],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
    }


def _messages(result: dict) -> list[str]:
    return [str(finding.get("message", "")) for finding in result.get("findings", [])]


def test_importable_without_openmc() -> None:
    """The driver stays importable and exposes the OpenMC probe flag."""
    assert isinstance(openmc_handoff.HAS_OPENMC, bool)


def test_forced_absence_require_deps(monkeypatch: pytest.MonkeyPatch) -> None:
    """Forcing openmc absence makes _require_deps raise; import still works."""
    monkeypatch.setitem(sys.modules, "openmc", None)
    monkeypatch.setattr(openmc_handoff, "HAS_OPENMC", False)
    with pytest.raises(RuntimeError, match="OpenMC"):
        openmc_handoff._require_deps()


def test_preview_missing_state_is_cheap_error() -> None:
    """A missing state errors before any dependency gate."""
    result = openmc_handoff.preview_handoff({})
    assert result["success"] is False
    assert "state" in result["error"]
    assert result["findings"]
    for finding in result["findings"]:
        assert finding.get("fix")
        assert finding.get("suggestion")


def test_preview_flux_maps_to_particle_descriptor() -> None:
    """A flux tally maps to a ParticleSource (uniform-per-volume) descriptor."""
    request = {
        "state": _handoff_state(),
        "tallies": [{"id": 1, "name": "flux", "scores": ["flux"], "mean": [2.5e13]}],
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is True
    descriptors = result["sourceDescriptors"]
    particle = [d for d in descriptors if d["kind"] == "particle" and d["tallyId"] == 1]
    assert particle, descriptors
    assert particle[0]["value"] == pytest.approx(2.5e13)
    assert particle[0]["unit"] == "atoms/m^3/s"
    assert particle[0]["spatial"] == "uniform-per-volume"
    assert particle[0]["volumeId"] == 1
    assert "ParticleSource(value=" in result["modelPyPatch"]
    assert openmc_handoff.PATCH_MARKER in result["modelPyPatch"]
    assert result["changedPaths"] == []


def test_preview_heating_maps_to_heat_descriptor() -> None:
    """A heating tally maps to a HeatSource descriptor."""
    request = {
        "state": _handoff_state(),
        "tallies": [{"id": 2, "name": "heat", "scores": ["heating"], "mean": [1.2]}],
        "includeTritiumPreset": False,
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is True
    kinds = [d["kind"] for d in result["sourceDescriptors"]]
    assert "heat" in kinds
    assert "HeatSource(value=" in result["modelPyPatch"]


def test_preview_tritium_preset_by_default() -> None:
    """The tritium generation preset is added unless disabled."""
    result = openmc_handoff.preview_handoff({"state": _handoff_state()})
    assert result["success"] is True
    assert any(d.get("source") == "tritium-preset" for d in result["sourceDescriptors"])
    assert any("tritium" in message.lower() for message in _messages(result))
    disabled = openmc_handoff.preview_handoff(
        {"state": _handoff_state(), "includeTritiumPreset": False}
    )
    assert not any(d.get("source") == "tritium-preset" for d in disabled["sourceDescriptors"])


def test_preview_checkpoint_same_mesh() -> None:
    """A matching checkpoint mesh plans the temperature import (same-mesh)."""
    request = {
        "state": _handoff_state(),
        "checkpoint": {"filename": "state.h5", "backend": "h5py", "meshId": 1},
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is True
    assert any("same Mesh" in message for message in _messages(result))
    assert "model.temperature = F.read_function_from_file(" in result["modelPyPatch"]
    assert "filename='state.h5'" in result["modelPyPatch"]


def test_preview_checkpoint_mesh_mismatch_errors() -> None:
    """A mismatched checkpoint mesh errors with the same-mesh path diagram."""
    request = {
        "state": _handoff_state(),
        "checkpoint": {"filename": "state.h5", "backend": "h5py", "meshId": 99},
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is False
    assert any("same Mesh" in message for message in _messages(result))
    assert any("-->" in message for message in _messages(result))


def test_preview_mesh_filter_is_info_not_spatial() -> None:
    """Mesh-filter tallies keep the uniform mean and note the .h5 follow-up."""
    request = {
        "state": _handoff_state(),
        "tallies": [
            {
                "id": 1,
                "name": "flux",
                "scores": ["flux"],
                "mean": [1.0],
                "filters": [{"type": "mesh"}],
            }
        ],
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is True
    assert any(".h5" in message for message in _messages(result))
    descriptors = result["sourceDescriptors"]
    for descriptor in descriptors:
        assert descriptor["spatial"] == "uniform-per-volume"


def test_preview_project_file_tallies(tmp_path: Path) -> None:
    """Tally definitions are read from a .nuke-openmc-style project file."""
    project = tmp_path / "case.nuke-openmc"
    project.write_text(
        json.dumps(
            {"state": {"tallies": [{"id": 1, "name": "flux", "scores": ["flux"], "mean": [3.0]}]}}
        )
    )
    result = openmc_handoff.preview_handoff(
        {"state": _handoff_state(), "openmcProjectPath": str(project)}
    )
    assert result["success"] is True
    assert any(d["tallyId"] == 1 for d in result["sourceDescriptors"])


def test_preview_statepoint_without_openmc_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    """Reading a statepoint without OpenMC errors (cheap checks still first)."""
    monkeypatch.setitem(sys.modules, "openmc", None)
    monkeypatch.setattr(openmc_handoff, "HAS_OPENMC", False)
    result = openmc_handoff.preview_handoff(
        {"state": _handoff_state(), "openmcStatepointPath": str(Path("sp.h5").resolve())}
    )
    assert result["success"] is False
    assert "OpenMC" in result["error"]


def test_apply_writes_model_patch_and_project_copy(tmp_path: Path) -> None:
    """Apply writes model.py and a patched project copy (never runs FESTIM)."""
    request = {
        "state": _handoff_state(),
        "tallies": [{"id": 1, "name": "flux", "scores": ["flux"], "mean": [2.0]}],
        "workingDirectory": str(tmp_path),
        "checkpoint": {"filename": "state.h5", "backend": "h5py", "meshId": 1},
    }
    result = openmc_handoff.apply_handoff(request)
    assert result["success"] is True
    assert len(result["changedPaths"]) == 2
    model_py = tmp_path / "model.py"
    assert model_py.is_file()
    patch_text = model_py.read_text(encoding="utf-8")
    assert "ParticleSource(value=" in patch_text
    assert "read_function_from_file" in patch_text
    patched = list(tmp_path.glob("*.patched.nuke-festim"))
    assert patched, list(tmp_path.iterdir())
    state = json.loads(patched[0].read_text(encoding="utf-8"))["state"]
    assert any(entry.get("kind") == "particle" for entry in state["sources"])
    assert any(entry.get("kind") == "checkpoint" for entry in state.get("temperature", []))
    # The result carries the same updated state that the patched copy holds.
    assert result["state"] == state
    # Re-applying replaces the patch section instead of duplicating it.
    again = openmc_handoff.apply_handoff(request)
    assert again["success"] is True
    assert model_py.read_text(encoding="utf-8").count(openmc_handoff.PATCH_MARKER) == 1


def test_apply_result_carries_the_patched_state(tmp_path: Path) -> None:
    """Apply returns the updated state and writes the identical copy to disk."""
    request = {
        "state": _handoff_state(),
        "tallies": [{"id": 1, "name": "flux", "scores": ["flux"], "mean": [2.0]}],
        "workingDirectory": str(tmp_path),
        "checkpoint": {"filename": "state.h5", "backend": "h5py", "meshId": 1},
        "includeTritiumPreset": False,
    }
    result = openmc_handoff.apply_handoff(request)
    assert result["success"] is True
    returned = result["state"]
    assert returned["sources"][0]["kind"] == "particle"
    assert returned["sources"][0]["value"] == pytest.approx(2.0)
    assert returned["temperature"][0]["kind"] == "checkpoint"
    assert returned["temperature"][0]["file"] == "state.h5"
    patched = list(tmp_path.glob("*.patched.nuke-festim"))
    assert len(patched) == 1
    file_state = json.loads(patched[0].read_text(encoding="utf-8"))["state"]
    assert returned == file_state


def test_apply_missing_working_directory() -> None:
    """Apply without a working directory is an error."""
    result = openmc_handoff.apply_handoff({"state": _handoff_state()})
    assert result["success"] is False
    assert "workingDirectory" in result["error"]


def test_main_unknown_operation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    """An unknown operation exits 1 with the standard error shape."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "bogus", "state": {}}))
    monkeypatch.setattr(sys, "argv", ["openmc_handoff", "--request", str(request_file)])
    assert openmc_handoff.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is False
    assert "Unknown operation" in payload["error"]


def test_cli_preview(tmp_path: Path) -> None:
    """The CLI preview operation returns descriptors over subprocess."""
    request_file = tmp_path / "request.json"
    request_file.write_text(
        json.dumps(
            {
                "operation": "previewOpenMcHandoff",
                "state": _handoff_state(),
                "tallies": [{"id": 1, "name": "flux", "scores": ["flux"], "mean": [2.0]}],
            }
        )
    )
    result = subprocess.run(
        [sys.executable, str(_SERVICE_DIR / "openmc_handoff.py"), "--request", str(request_file)],
        cwd=_SERVICE_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    parsed = json.loads(result.stdout)
    assert parsed["success"] is True
    assert parsed["sourceDescriptors"]
    assert "ParticleSource(value=" in parsed["modelPyPatch"]


def test_cli_apply(tmp_path: Path) -> None:
    """The CLI apply operation writes model.py and the project copy."""
    request_file = tmp_path / "request.json"
    request_file.write_text(
        json.dumps(
            {
                "operation": "applyOpenMcHandoff",
                "state": _handoff_state(),
                "workingDirectory": str(tmp_path),
            }
        )
    )
    result = subprocess.run(
        [sys.executable, str(_SERVICE_DIR / "openmc_handoff.py"), "--request", str(request_file)],
        cwd=_SERVICE_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    parsed = json.loads(result.stdout)
    assert parsed["success"] is True
    assert len(parsed["changedPaths"]) == 2
    assert (tmp_path / "model.py").is_file()


def test_score_kind_mapping() -> None:
    """MT and current/scatter scores follow the source mapping table."""
    assert openmc_handoff._score_kind("heating") == "heat"
    assert openmc_handoff._score_kind("(n,gamma)") == "particle"
    assert openmc_handoff._score_kind("scatter") is None


def test_openmc_heavy_import_skipped_without_openmc() -> None:
    """Heavy assertions only run when OpenMC is importable."""
    pytest.importorskip("openmc")
    assert openmc_handoff.HAS_OPENMC is True
