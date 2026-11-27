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
    """Uniform mesh-filter tallies keep the mean and point at the spatial mode."""
    request = {
        "state": _handoff_state(),
        "tallies": [
            {
                "id": 1,
                "name": "flux",
                "scores": ["flux"],
                "mean": [1.0],
                "filters": [{"type": "mesh"}],
                "mesh": {
                    "type": "regular",
                    "id": 2,
                    "nElements": 1,
                    "bounds": [[0, 0, 0], [1, 1, 1]],
                },
            }
        ],
    }
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is True
    assert result["mode"] == "uniform"
    assert any("Spatial (same mesh)" in message for message in _messages(result))
    assert result["meshTallies"][0]["meshType"] == "regular"
    assert result["meshTallies"][0]["supported"] is False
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


def _spatial_request(
    state: dict,
    tally: dict,
    *,
    unit: str = "atoms/m^3/s",
    source_rate: float = 1.0,
    scale: float = 1.0,
    per_volume: bool = False,
    **extra,
) -> dict:
    request = {
        "state": state,
        "mode": "spatial",
        "tallies": [tally],
        "includeTritiumPreset": False,
        "spatial": {
            "tallyId": tally["id"],
            "score": tally["scores"][0],
            "sourceRate": source_rate,
            "scale": scale,
            "perVolume": per_volume,
            "unit": unit,
        },
    }
    request["spatial"].update(extra)
    return request


def _regular_mesh_tally() -> dict:
    return {
        "id": 4,
        "name": "regular flux",
        "scores": ["flux"],
        "mean": [[1.0], [2.0]],
        "filters": [{"type": "mesh"}],
        "mesh": {
            "type": "regular",
            "id": 2,
            "nElements": 2,
            "bounds": [[0, 0, 0], [1, 1, 1]],
        },
    }


def test_spatial_regular_mesh_falls_back_to_uniform() -> None:
    """A structured tally mesh is never treated as a same-mesh field."""
    result = openmc_handoff.preview_handoff(
        _spatial_request(_handoff_state(), _regular_mesh_tally())
    )
    assert result["success"] is True
    assert result["mode"] == "uniform"
    assert result["spatial"]["applied"] is False
    assert any("only an unstructured tally mesh" in message for message in _messages(result))
    assert any(
        descriptor.get("spatial") == "uniform-per-volume"
        for descriptor in result["sourceDescriptors"]
    )


def test_spatial_transformed_mesh_filter_falls_back() -> None:
    """A translated/rotated mesh filter cannot use the untransformed mesh coordinates."""
    tally = {
        "id": 6,
        "name": "transformed flux",
        "scores": ["flux"],
        "mean": [[1.0], [2.0]],
        "filters": [{"type": "meshfilter"}],
        "meshFilterTransformed": True,
        "mesh": {
            "type": "unstructured",
            "id": 3,
            "nElements": 2,
            "centroids": [[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]],
        },
    }
    result = openmc_handoff.preview_handoff(_spatial_request(_handoff_state(), tally))
    assert result["success"] is True
    assert result["mode"] == "uniform"
    assert any("translation or rotation" in message for message in _messages(result))


def test_spatial_requires_explicit_unit() -> None:
    """Spatial normalization refuses to guess the result unit."""
    request = _spatial_request(_handoff_state(), _regular_mesh_tally())
    del request["spatial"]["unit"]
    result = openmc_handoff.preview_handoff(request)
    assert result["success"] is False
    assert any("unit" in message.lower() for message in _messages(result))


def test_spatial_requires_positive_scale() -> None:
    """A zero scale is rejected before any field is planned."""
    result = openmc_handoff.preview_handoff(
        _spatial_request(_handoff_state(), _regular_mesh_tally(), scale=0.0)
    )
    assert result["success"] is False
    assert any("scale" in message.lower() for message in _messages(result))


def test_spatial_without_dolfinx_falls_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A missing dolfinx environment keeps the uniform plan with a clear finding."""
    volume_file = tmp_path / "case.xdmf"
    volume_file.write_text("<Xdmf/>", encoding="utf-8")
    state = _handoff_state()
    state["mesh"] = [{"id": 1, "kind": "xdmf", "volumeFile": str(volume_file), "meshName": "mesh"}]
    tally = {
        "id": 5,
        "name": "mesh flux",
        "scores": ["flux"],
        "mean": [[1.0], [2.0]],
        "filters": [{"type": "meshfilter"}],
        "mesh": {
            "type": "unstructured",
            "id": 3,
            "nElements": 2,
            "centroids": [[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]],
        },
    }
    monkeypatch.setattr(openmc_handoff, "HAS_DOLFINX", False)
    result = openmc_handoff.preview_handoff(_spatial_request(state, tally))
    assert result["success"] is True
    assert result["mode"] == "uniform"
    assert any("dolfinx" in message for message in _messages(result))


def _build_case_mesh(tmp_path: Path):
    """Write a unit-cube tetrahedral XDMF mesh and return its cell geometry."""
    import numpy as np

    pytest.importorskip("mpi4py")
    from mpi4py import MPI

    dolfinx_mesh = pytest.importorskip("dolfinx.mesh")
    from dolfinx.io import XDMFFile

    case_mesh = dolfinx_mesh.create_unit_cube(
        MPI.COMM_WORLD, 1, 1, 1, cell_type=dolfinx_mesh.CellType.tetrahedron
    )
    volume_file = tmp_path / "case.xdmf"
    with XDMFFile(MPI.COMM_WORLD, str(volume_file), "w") as handle:
        handle.write_mesh(case_mesh)
    tdim = case_mesh.topology.dim
    cells = np.arange(case_mesh.topology.index_map(tdim).size_local)
    centroids = dolfinx_mesh.compute_midpoints(case_mesh, tdim, cells)
    connectivity = case_mesh.topology.connectivity(tdim, 0).array.reshape(-1, 4)
    state = {
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "volumeFile": "case.xdmf",
                "meshName": "mesh",
            }
        ],
        "subdomains": [{"id": 1, "kind": "volume", "material": "W"}],
        "species": [{"id": 1, "name": "H"}],
        "metadata": {"name": "spatial probe"},
    }
    return case_mesh, state, centroids, connectivity


def _same_mesh_tally(centroids, values, volumes=None) -> dict:
    volumes = volumes or [1e6 / len(values)] * len(values)
    return {
        "id": 7,
        "name": "mesh flux",
        "scores": ["flux"],
        "mean": [[value] for value in values],
        "filters": [{"type": "meshfilter"}],
        "mesh": {
            "type": "unstructured",
            "id": 3,
            "nElements": len(values),
            "centroids": (centroids * 100.0).tolist(),
            "volumes": volumes,
            "bounds": [[0.0, 0.0, 0.0], [100.0, 100.0, 100.0]],
        },
    }


def test_spatial_same_mesh_writes_dg0_checkpoint(tmp_path: Path) -> None:
    """A matching unstructured tally becomes a DG0 checkpoint source field."""
    import numpy as np

    case_mesh, state, centroids, _connectivity = _build_case_mesh(tmp_path)
    values = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
    tally = _same_mesh_tally(centroids, values)
    request = _spatial_request(
        state,
        tally,
        source_rate=100.0,
        scale=2.0,
        per_volume=True,
    )
    request["projectPath"] = str(tmp_path / "probe.nuke-festim")
    preview = openmc_handoff.preview_handoff(request)
    assert preview["success"] is True
    assert preview["mode"] == "spatial"
    assert preview["spatial"]["applied"] is True
    assert preview["spatial"]["meshMatch"]["status"] == "match"
    assert preview["spatial"]["meshMatch"]["tallyElementCount"] == 6
    expected = np.asarray(values) * 100.0 * 2.0 / (1.0 / 6.0)
    assert preview["spatial"]["field"]["min"] == pytest.approx(float(expected.min()))
    assert preview["spatial"]["field"]["max"] == pytest.approx(float(expected.max()))
    checkpoint = preview["spatial"]["checkpoint"]
    assert checkpoint["family"] == "DG"
    assert checkpoint["order"] == 0
    assert checkpoint["meshId"] == 1
    assert checkpoint["filename"].endswith(".h5")
    descriptor = preview["sourceDescriptors"][0]
    assert descriptor["spatial"] == "checkpoint-field"
    assert descriptor["checkpoint"] == checkpoint
    assert "read_function_from_file(" in preview["modelPyPatch"]
    assert "family='DG'" in preview["modelPyPatch"]

    request["workingDirectory"] = str(tmp_path)
    applied = openmc_handoff.apply_handoff(request)
    assert applied["success"] is True
    checkpoint_path = tmp_path / checkpoint["filename"]
    assert checkpoint_path.is_file()
    assert str(checkpoint_path) in applied["changedPaths"]
    assert len(applied["changedPaths"]) == 3
    source = applied["state"]["sources"][0]
    assert source["checkpoint"] == checkpoint
    assert "value" not in source

    festim = pytest.importorskip("festim")
    restored = festim.read_function_from_file(
        filename=str(checkpoint_path),
        name=checkpoint["name"],
        timestamp=checkpoint["timestamp"],
        family="DG",
        order=0,
        mesh=case_mesh,
        backend="h5py",
    )
    assert np.allclose(restored.x.array, expected)


def test_spatial_mesh_mismatch_falls_back(tmp_path: Path) -> None:
    """A tally on different cell coordinates never interpolates."""
    _case_mesh, state, centroids, _connectivity = _build_case_mesh(tmp_path)
    shifted = centroids + 0.1
    tally = _same_mesh_tally(shifted, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
    request = _spatial_request(state, tally)
    request["projectPath"] = str(tmp_path / "probe.nuke-festim")
    preview = openmc_handoff.preview_handoff(request)
    assert preview["success"] is True
    assert preview["mode"] == "uniform"
    assert preview["spatial"]["applied"] is False
    assert any("does not match the case mesh" in message for message in _messages(preview))
    assert preview["meshTallies"][0]["supported"] is True


def _write_statepoint(path: Path, vertices_m, connectivity, values) -> None:
    """Write a minimal OpenMC 0.15/0.16 statepoint with one unstructured tally."""
    h5py = pytest.importorskip("h5py")
    import numpy as np

    vertices_cm = np.asarray(vertices_m, dtype=float) * 100.0
    connectivity_array = np.full((len(values), 8), -1, dtype=np.int32)
    connectivity_array[:, :4] = np.asarray(connectivity, dtype=np.int32)
    results = np.zeros((len(values), 1, 3), dtype=float)
    results[:, 0, 0] = np.asarray(values, dtype=float)
    results[:, 0, 1] = np.asarray(values, dtype=float)
    with h5py.File(path, "w") as handle:
        handle.attrs["filetype"] = np.bytes_("statepoint")
        handle.attrs["version"] = np.array([18, 0, 0], dtype=np.int32)
        handle.attrs["tallies_present"] = 1
        handle.create_dataset("n_realizations", data=1)
        tallies = handle.create_group("tallies")
        tallies.attrs["n_tallies"] = 1
        tallies.attrs["ids"] = np.array([1], dtype=np.int32)
        tally = tallies.create_group("tally 1")
        tally.create_dataset("name", data=np.bytes_("mesh flux"))
        tally.create_dataset("estimator", data=np.bytes_("tracklength"))
        tally.create_dataset("n_filters", data=1)
        tally.create_dataset("filters", data=np.array([1], dtype=np.int32))
        tally.create_dataset("nuclides", data=np.array([], dtype="S1"))
        tally.create_dataset("n_score_bins", data=1)
        tally.create_dataset("score_bins", data=np.array([b"flux"]))
        tally.create_dataset("n_realizations", data=1)
        tally.create_dataset("results", data=results)
        meshes = tallies.create_group("meshes")
        mesh = meshes.create_group("mesh 3")
        mesh.create_dataset("type", data=np.bytes_("unstructured"))
        mesh.create_dataset("filename", data=np.bytes_("mesh.h5m"))
        mesh.create_dataset("library", data=np.bytes_("moab"))
        mesh.create_dataset("volumes", data=np.full(len(values), 1e6 / len(values)))
        mesh.create_dataset("vertices", data=vertices_cm)
        mesh.create_dataset("connectivity", data=connectivity_array)
        mesh.create_dataset("element_types", data=np.full((len(values), 1), 2, dtype=np.int32))
        filters = tallies.create_group("filters")
        filters.attrs["n_filters"] = 1
        filters.attrs["ids"] = np.array([1], dtype=np.int32)
        mesh_filter = filters.create_group("filter 1")
        mesh_filter.create_dataset("type", data=np.bytes_("mesh"))
        mesh_filter.create_dataset("bins", data=3)
        runtime = handle.create_group("runtime")
        runtime.create_dataset("simulation", data=1.0)


def test_spatial_statepoint_unstructured_mesh(tmp_path: Path) -> None:
    """The real OpenMC statepoint reader supplies the mesh for spatial mode."""
    pytest.importorskip("openmc")
    import numpy as np

    _case_mesh, state, _centroids, connectivity = _build_case_mesh(tmp_path)
    vertices_m = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [1.0, 1.0, 0.0],
            [1.0, 1.0, 1.0],
            [1.0, 0.0, 1.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 1.0, 1.0],
        ]
    )
    statepoint = tmp_path / "statepoint.1.h5"
    _write_statepoint(statepoint, vertices_m, connectivity, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
    request = {
        "state": state,
        "mode": "spatial",
        "openmcStatepointPath": str(statepoint),
        "projectPath": str(tmp_path / "probe.nuke-festim"),
        "includeTritiumPreset": False,
        "spatial": {
            "tallyId": 1,
            "score": "flux",
            "sourceRate": 1.0,
            "scale": 1.0,
            "perVolume": False,
            "unit": "atoms/m^3/s",
        },
    }
    preview = openmc_handoff.preview_handoff(request)
    assert preview["success"] is True
    assert preview["mode"] == "spatial"
    assert preview["spatial"]["applied"] is True
    assert preview["spatial"]["meshMatch"]["status"] == "match"
    assert preview["spatial"]["field"]["max"] == pytest.approx(6.0)


def test_score_kind_mapping() -> None:
    """MT and current/scatter scores follow the source mapping table."""
    assert openmc_handoff._score_kind("heating") == "heat"
    assert openmc_handoff._score_kind("(n,gamma)") == "particle"
    assert openmc_handoff._score_kind("scatter") is None


def test_openmc_heavy_import_skipped_without_openmc() -> None:
    """Heavy assertions only run when OpenMC is importable."""
    pytest.importorskip("openmc")
    assert openmc_handoff.HAS_OPENMC is True
