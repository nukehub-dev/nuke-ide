#!/usr/bin/env python3
"""Tests for the same-mesh OpenFOAM CFD field handoff driver.

The minimal profile (pytest + numpy only) exercises request/state validation,
the structured missing-dependency result, and the one-JSON-object CLI. The
full-profile class reads the committed OpenFOAM channel fixture with both
readers, previews the fields, writes the artifacts, and reads them back.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
if str(_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(_SERVICE_DIR))

import cfd_handoff  # noqa: E402

_FIXTURE_DIR = Path(__file__).parent.parent / "e2e" / "assets" / "openfoam-channel"
_FIXTURE_CASE = _FIXTURE_DIR / "openfoam-channel.foam"
_HAS_FULL_PROFILE = (
    cfd_handoff.HAS_FOAM2DOLFINX and cfd_handoff.HAS_DOLFINX and cfd_handoff.HAS_NUMPY
)
_FULL_REASON = "foam2dolfinx and dolfinx are not installed in this profile"


def _state(**overrides: object) -> dict:
    state: dict = {
        "metadata": {"name": "CFD handoff case"},
        "mesh": [],
        "subdomains": [],
        "materials": [{"id": 1, "name": "EUROFER97", "d0": 1e-7, "eD": 0.3}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "temperature": [{"id": 1, "kind": "constant", "value": 573}],
        "driftTerms": [],
        "settings": {},
    }
    state.update(overrides)
    return state


def _request(state: dict | None = None, case: Path | None = None, **overrides: object) -> dict:
    request: dict = {
        "state": _state() if state is None else state,
        "foamFile": str(_FIXTURE_CASE if case is None else case),
        "fields": {
            "velocity": "U",
            "temperature": "T",
            "turbulentViscosity": "nut",
            "source": {
                "field": "tritProd",
                "kind": "particle",
                "name": "tritium_production",
                "unit": "1/m^3/s",
                "scale": 1.0,
                "speciesId": 1,
            },
        },
        "diffusivity": {
            "materialId": 1,
            "speciesId": 1,
            "turbulentSchmidtNumber": 0.9,
            "stabilizationDelta": 0.5,
            "includeStabilization": True,
        },
    }
    request.update(overrides)
    return request


def _findings(result: dict) -> list[dict]:
    findings = result.get("findings")
    if findings is None:
        findings = result.get("warnings")
    return findings if isinstance(findings, list) else []


def _codes(result: dict) -> list[str]:
    return [str(finding.get("code")) for finding in _findings(result)]


def _error(result: dict) -> str:
    return str(result.get("error") or "")


def _copy_case(tmp_path: Path) -> Path:
    destination = tmp_path / "openfoam-channel"
    shutil.copytree(_FIXTURE_DIR, destination)
    return destination / "openfoam-channel.foam"


def test_driver_importable_without_heavy_dependencies() -> None:
    """The driver imports and exposes its dependency probes in every profile."""
    assert isinstance(cfd_handoff.HAS_FOAM2DOLFINX, bool)
    assert isinstance(cfd_handoff.HAS_DOLFINX, bool)
    assert isinstance(cfd_handoff.HAS_NUMPY, bool)


def test_forced_absence_returns_install_hint(monkeypatch: pytest.MonkeyPatch) -> None:
    """A missing foam2dolfinx/dolfinx stack returns a structured install hint."""
    monkeypatch.setattr(cfd_handoff, "HAS_FOAM2DOLFINX", False)
    monkeypatch.setattr(cfd_handoff, "HAS_DOLFINX", False)
    monkeypatch.setattr(cfd_handoff, "HAS_NUMPY", False)
    result = cfd_handoff.preview_cfd_handoff(_request())
    assert result["success"] is False
    assert "foam2dolfinx" in _error(result)
    findings = _findings(result)
    assert findings
    assert any("foam2dolfinx" in json.dumps(finding) for finding in findings)
    assert any("foam2dolfinx>=1.1,<1.2" in json.dumps(finding) for finding in findings)
    inspection = cfd_handoff.inspect_cfd_case({"foamFile": str(_FIXTURE_CASE)})
    assert inspection["success"] is False
    assert any("foam2dolfinx" in json.dumps(finding) for finding in _findings(inspection))


def test_unsupported_dolfinx_line_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    """DOLFINx 0.8 is refused with a distinct upgrade finding, not a missing package."""
    monkeypatch.setattr(cfd_handoff, "HAS_FOAM2DOLFINX", True)
    monkeypatch.setattr(cfd_handoff, "HAS_DOLFINX", True)
    monkeypatch.setattr(cfd_handoff, "HAS_NUMPY", True)
    monkeypatch.setattr(cfd_handoff, "DOLFINX_VERSION", "0.8.0")

    with pytest.raises(cfd_handoff.CfdFailure) as failure:
        cfd_handoff._require_cfd_deps()

    finding = failure.value.findings[0]
    assert finding["code"] == "cfd.unsupported-dolfinx"
    assert "0.9" in finding["message"]
    assert "0.8.0" in finding["message"]


def test_supported_dolfinx_line_passes_the_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    """DOLFINx 0.9+ passes the dependency gate when the reader stack is present."""
    monkeypatch.setattr(cfd_handoff, "HAS_FOAM2DOLFINX", True)
    monkeypatch.setattr(cfd_handoff, "HAS_DOLFINX", True)
    monkeypatch.setattr(cfd_handoff, "HAS_NUMPY", True)
    monkeypatch.setattr(cfd_handoff, "DOLFINX_VERSION", "0.11.0")

    cfd_handoff._require_cfd_deps()


def _make_overlay(tmp_path: Path) -> tuple[Path, Path]:
    """Build a disposable overlay (symlinks + marker) under ``tmp_path``."""
    case = tmp_path / "case"
    (case / "constant").mkdir(parents=True)
    overlay = tmp_path / "handoff" / "festim-overlay"
    overlay.mkdir(parents=True)
    (overlay / "constant").symlink_to(case / "constant", target_is_directory=True)
    marker = overlay / "source.foam"
    marker.touch()
    return overlay, marker


def test_remove_consumed_overlay_requires_overlay_marker_and_links_only(tmp_path: Path) -> None:
    """Only a symlink-only overlay with its marker is removed; targets survive."""
    overlay, marker = _make_overlay(tmp_path)
    assert cfd_handoff._remove_consumed_festim_overlay(marker.resolve()) is True
    assert not overlay.exists()
    assert (tmp_path / "case" / "constant").is_dir()

    # A plain case marker is not an overlay and must be kept.
    plain = tmp_path / "plain"
    plain.mkdir()
    plain_marker = plain / "source.foam"
    plain_marker.touch()
    assert cfd_handoff._remove_consumed_festim_overlay(plain_marker.resolve()) is False
    assert plain_marker.is_file()

    # Mixed content (a real file) refuses removal and is left untouched.
    mixed_overlay, mixed_marker = _make_overlay(tmp_path / "mixed")
    (mixed_overlay / "real.txt").write_text("keep me", encoding="utf-8")
    assert cfd_handoff._remove_consumed_festim_overlay(mixed_marker.resolve()) is False
    assert (mixed_overlay / "real.txt").read_text(encoding="utf-8") == "keep me"
    assert mixed_marker.is_file()

    # A missing marker refuses removal.
    bare = tmp_path / "bare" / "festim-overlay"
    bare.mkdir(parents=True)
    assert cfd_handoff._remove_consumed_festim_overlay(bare / "source.foam") is False
    assert bare.exists()


def _fake_apply_pipeline(monkeypatch: pytest.MonkeyPatch, working_dir: Path) -> None:
    """Stub the dolfinx-backed apply steps so cleanup wiring runs headless."""
    from types import SimpleNamespace

    def fake_mesh(staging_dir: Path, stem: str, _plan: dict) -> tuple[object, Path, Path]:
        volume = staging_dir / f"{stem}.cfd-mesh.xdmf"
        volume.write_text("<mesh/>", encoding="utf-8")
        volume.with_suffix(".h5").write_bytes(b"volume")
        facet = staging_dir / f"{stem}.cfd-facets.xdmf"
        facet.write_text("<mesh/>", encoding="utf-8")
        facet.with_suffix(".h5").write_bytes(b"facet")
        model_mesh = SimpleNamespace(topology=SimpleNamespace(dim=3))
        return model_mesh, volume, facet

    def fake_checkpoint(path: Path, _mesh: object, _fields: object) -> None:
        path.write_bytes(b"checkpoint")

    monkeypatch.setattr(
        cfd_handoff,
        "_build_plan",
        lambda _request, _state: {
            "workingDir": working_dir,
            "info": {},
            "functions": {
                "velocity": object(),
                "temperature": object(),
                "turbulentViscosity": object(),
                "source": None,
            },
            "d0": 1e-7,
            "eD": 0.3,
            "diffusivity": {},
            "findings": [],
            "fields": [],
        },
    )
    monkeypatch.setattr(cfd_handoff, "_stable_model_mesh", fake_mesh)
    monkeypatch.setattr(cfd_handoff, "_cg1_space", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(cfd_handoff, "_interpolate_to", lambda source, _space: source)
    monkeypatch.setattr(cfd_handoff, "_diffusivity_values", lambda *_args: {"function": object()})
    monkeypatch.setattr(cfd_handoff, "_write_checkpoint", fake_checkpoint)
    monkeypatch.setattr(cfd_handoff, "_patched_state", lambda state, *_args: (dict(state), [], []))


def test_apply_removes_consumed_overlay(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A successful apply drops the overlay it consumed (fakes; minimal profile)."""
    overlay, marker = _make_overlay(tmp_path)
    project = tmp_path / "project"
    _fake_apply_pipeline(monkeypatch, project)
    result = cfd_handoff.apply_cfd_handoff(
        _request(case=marker, projectPath=str(project / "cfd_case.nuke-festim"))
    )
    assert result["success"] is True, result.get("error")
    assert not overlay.exists()
    assert (tmp_path / "case" / "constant").is_dir()


def test_apply_keeps_mixed_overlay(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Apply still succeeds but refuses to delete a mixed-content overlay."""
    overlay, marker = _make_overlay(tmp_path)
    (overlay / "real.txt").write_text("keep me", encoding="utf-8")
    project = tmp_path / "project"
    _fake_apply_pipeline(monkeypatch, project)
    result = cfd_handoff.apply_cfd_handoff(
        _request(case=marker, projectPath=str(project / "cfd_case.nuke-festim"))
    )
    assert result["success"] is True, result.get("error")
    assert (overlay / "real.txt").read_text(encoding="utf-8") == "keep me"
    assert marker.is_file()


class _FakeIndexMap:
    def __init__(self, size_local: int) -> None:
        self.size_local = size_local


class _FakeTopology:
    dim = 3

    def index_map(self, _dim: int) -> _FakeIndexMap:
        return _FakeIndexMap(1)


class _FakeGeometry:
    def __init__(self, np: object) -> None:
        self.x = np.zeros((2, 3))  # type: ignore[attr-defined]


class _FakeMesh:
    def __init__(self, np: object) -> None:
        self.topology = _FakeTopology()
        self.geometry = _FakeGeometry(np)


class _FakeSpace:
    """A scalar space stand-in carrying explicit dof coordinates."""

    def __init__(self, np: object, coordinates: object) -> None:
        self.mesh = _FakeMesh(np)
        self._coordinates = coordinates

    def tabulate_dof_coordinates(self) -> object:
        return self._coordinates


class _FakeFunction:
    def __init__(self, function_space: _FakeSpace, values: object) -> None:
        self.function_space = function_space
        self.x = type("X", (), {"array": values})()


class _FakeFem:
    """``dolfinx.fem`` stand-in whose interpolation machinery always fails."""

    def __init__(self, np: object) -> None:
        self._np = np
        self.targets: list[_FakeFunction] = []

    def create_interpolation_data(self, *_args: object, **_kwargs: object) -> object:
        raise RuntimeError("interpolation data unavailable")

    def Function(self, space: _FakeSpace) -> _FakeFunction:  # noqa: N802 - dolfinx name
        coordinates = space.tabulate_dof_coordinates()
        target = _FakeFunction(space, self._np.zeros(len(coordinates)))  # type: ignore[attr-defined]
        self.targets.append(target)
        return target


def _fake_interpolation_spaces(np: object, monkeypatch: pytest.MonkeyPatch) -> _FakeFem:
    fem = _FakeFem(np)
    monkeypatch.setattr(cfd_handoff, "fem", fem, raising=False)
    return fem


def test_dof_coordinate_match_uses_tolerance() -> None:
    """Dof identity is coordinate equality within a sub-mesh-spacing tolerance."""
    np = pytest.importorskip("numpy")
    coordinates = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    assert cfd_handoff._dof_coordinates_match(coordinates, coordinates.copy())
    jittered = coordinates.copy()
    jittered[1, 0] += 1e-12
    assert cfd_handoff._dof_coordinates_match(coordinates, jittered)
    moved = coordinates.copy()
    moved[1, 0] += 1e-6
    assert not cfd_handoff._dof_coordinates_match(coordinates, moved)
    reordered = coordinates[[1, 0, 2]]
    assert not cfd_handoff._dof_coordinates_match(coordinates, reordered)
    assert not cfd_handoff._dof_coordinates_match(coordinates, coordinates[:2])


def test_interpolation_failure_with_identical_dofs_copies_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When interpolation fails but dof order is verified identical, copy is allowed."""
    np = pytest.importorskip("numpy")
    _fake_interpolation_spaces(np, monkeypatch)
    coordinates = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    source_space = _FakeSpace(np, coordinates)
    target_space = _FakeSpace(np, coordinates.copy())
    source = _FakeFunction(source_space, np.array([10.0, 20.0, 30.0]))

    result = cfd_handoff._interpolate_to(source, target_space)

    assert list(result.x.array) == [10.0, 20.0, 30.0]


def test_interpolation_failure_with_reordered_dofs_refuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Reordered dofs must refuse the index copy instead of scrambling values."""
    np = pytest.importorskip("numpy")
    fem = _fake_interpolation_spaces(np, monkeypatch)
    coordinates = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    source_space = _FakeSpace(np, coordinates)
    target_space = _FakeSpace(np, coordinates[[1, 0, 2]])
    source = _FakeFunction(source_space, np.array([10.0, 20.0, 30.0]))

    with pytest.raises(cfd_handoff.CfdFailure) as failure:
        cfd_handoff._interpolate_to(source, target_space)

    finding = failure.value.findings[0]
    assert finding["code"] == "cfd.interpolation-failed"
    assert finding["severity"] == "error"
    assert "same order" in finding["message"]
    # No scrambled field was written into the would-be target.
    assert fem.targets
    assert list(fem.targets[-1].x.array) == [0.0, 0.0, 0.0]


def test_interpolation_failure_with_dof_count_mismatch_refuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Different dof counts also refuse the copy: there is nothing to align."""
    np = pytest.importorskip("numpy")
    _fake_interpolation_spaces(np, monkeypatch)
    coordinates = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    source_space = _FakeSpace(np, coordinates)
    target_space = _FakeSpace(np, coordinates[:2])
    source = _FakeFunction(source_space, np.array([10.0, 20.0, 30.0]))

    with pytest.raises(cfd_handoff.CfdFailure) as failure:
        cfd_handoff._interpolate_to(source, target_space)

    assert failure.value.findings[0]["code"] == "cfd.interpolation-failed"
    assert "dofs" in failure.value.findings[0]["message"]


def test_missing_state_is_a_cheap_error() -> None:
    """A missing state fails before any dependency gate."""
    result = cfd_handoff.preview_cfd_handoff({})
    assert result["success"] is False
    assert "state" in _error(result)
    assert "cfd.missing-state" in _codes(result)
    for finding in _findings(result):
        assert finding.get("id")
        assert finding.get("code")
        assert finding.get("severity")
        assert finding.get("message")
        assert finding.get("fix")
        assert finding.get("suggestion")
        assert finding.get("path")


def test_missing_case_file_is_a_cheap_error(tmp_path: Path) -> None:
    """A missing `.foam` path returns a structured finding without importing heavy deps."""
    missing = tmp_path / "missing.foam"
    result = cfd_handoff.preview_cfd_handoff(_request(case=missing))
    assert result["success"] is False
    assert "does not exist" in _error(result)
    assert "cfd.missing-path" in _codes(result)


def test_missing_field_selection_is_rejected() -> None:
    """The velocity/temperature/turbulent-viscosity mapping is required."""
    request = _request()
    request["fields"] = {}
    result = cfd_handoff.preview_cfd_handoff(request)
    assert result["success"] is False
    assert "cfd.invalid-fields" in _codes(result)


def test_invalid_turbulent_schmidt_number_is_rejected() -> None:
    """Sc_t must be finite and > 0."""
    request = _request()
    request["diffusivity"] = dict(request["diffusivity"], turbulentSchmidtNumber=0)
    result = cfd_handoff.preview_cfd_handoff(request)
    assert result["success"] is False
    assert "cfd.invalid-diffusivity" in _codes(result)


def test_negative_stabilization_delta_is_rejected() -> None:
    """The artificial-diffusion delta must be >= 0."""
    request = _request()
    request["diffusivity"] = dict(request["diffusivity"], stabilizationDelta=-1)
    result = cfd_handoff.preview_cfd_handoff(request)
    assert result["success"] is False
    assert "cfd.invalid-diffusivity" in _codes(result)


def test_material_without_arrhenius_pair_is_rejected() -> None:
    """The import never invents D_0/E_D; a material without them errors."""
    state = _state(materials=[{"id": 1, "name": "EUROFER97"}])
    result = cfd_handoff.preview_cfd_handoff(_request(state))
    assert result["success"] is False
    assert "cfd.invalid-diffusivity" in _codes(result)


def test_immobile_species_is_rejected() -> None:
    """The CFD-derived diffusivity needs a mobile species."""
    state = _state(species=[{"id": 1, "name": "H", "mobile": False}])
    result = cfd_handoff.preview_cfd_handoff(_request(state))
    assert result["success"] is False
    assert "cfd.material-species" in _codes(result)


def test_multiple_mobile_species_are_rejected() -> None:
    """One material/species pair carries the CFD-derived diffusivity."""
    state = _state(
        species=[
            {"id": 1, "name": "H", "mobile": True},
            {"id": 2, "name": "D", "mobile": True},
        ]
    )
    result = cfd_handoff.preview_cfd_handoff(_request(state))
    assert result["success"] is False
    assert "cfd.multiple-mobile-species" in _codes(result)


def test_unknown_source_species_is_rejected() -> None:
    """A particle source needs a defined mobile species."""
    request = _request()
    request["fields"]["source"] = dict(request["fields"]["source"], speciesId=99)
    result = cfd_handoff.preview_cfd_handoff(request)
    assert result["success"] is False
    assert "cfd.invalid-source" in _codes(result)


def test_different_existing_mesh_is_rejected() -> None:
    """Any existing mesh that is not the previous CFD import blocks the import."""
    state = _state(
        mesh=[
            {
                "id": 1,
                "kind": "xdmf",
                "volumeFile": "other/mesh.xdmf",
                "facetFile": "other/facets.xdmf",
                "meshName": "mesh",
                "volumeMeshtagsName": "mesh_tags",
                "surfaceMeshtagsName": "mesh_tags",
            }
        ]
    )
    result = cfd_handoff.preview_cfd_handoff(_request(state))
    assert result["success"] is False
    assert "cfd.mesh-mismatch" in _codes(result)
    assert "mesh" in _error(result).lower()


def test_multiple_cfd_imports_are_rejected() -> None:
    """A case imports at most one CFD case."""
    entry = {
        "id": 1,
        "casePath": "case.foam",
        "sourceTime": 0,
        "cellType": "hexahedron",
        "cellCount": 8,
        "meshFile": "case.cfd-mesh.xdmf",
        "facetFile": "case.cfd-facets.xdmf",
        "checkpointFile": "case.cfd-fields.h5",
        "fields": {
            "velocity": "U",
            "temperature": "T",
            "turbulentViscosity": "nut",
            "diffusivity": "D_eff",
        },
        "diffusivity": {
            "materialId": 1,
            "speciesId": 1,
            "turbulentSchmidtNumber": 1,
            "stabilizationDelta": 0,
            "includeStabilization": False,
        },
        "patches": [],
        "importedAt": "2026-01-01T00:00:00Z",
    }
    state = _state(cfd=[entry, dict(entry, id=2)])
    result = cfd_handoff.preview_cfd_handoff(_request(state))
    assert result["success"] is False
    assert "cfd.multiple-imports" in _codes(result)


def test_cli_prints_exactly_one_json_object(tmp_path: Path) -> None:
    """The driver's stdout contract stays one JSON object in the minimal profile."""
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps({"state": _state()}), encoding="utf-8")
    completed = subprocess.run(
        [
            sys.executable,
            str(_SERVICE_DIR / "cfd_handoff.py"),
            "--request",
            str(request_path),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert completed.returncode == 1
    assert completed.stdout.count("\n") <= 1
    parsed = json.loads(completed.stdout)
    assert parsed["success"] is False
    assert "cfd.missing-path" in _codes(parsed)


@pytest.mark.skipif(not _HAS_FULL_PROFILE, reason=_FULL_REASON)
class TestFullProfile:
    """End-to-end checks on the committed OpenFOAM channel fixture."""

    def test_fixture_reads_with_both_readers(self) -> None:
        pyvista = pytest.importorskip("pyvista")
        foam2dolfinx = pytest.importorskip("foam2dolfinx")

        reader = pyvista.POpenFOAMReader(str(_FIXTURE_CASE))
        assert [float(value) for value in reader.time_values] == [0.0, 1.0]
        reader.set_active_time_value(1.0)
        block = reader.read()
        mesh = block["internalMesh"]
        assert mesh.n_cells == 8
        assert mesh.n_points == 27
        assert [int(key) for key in mesh.cells_dict] == [12]
        assert list(block["boundary"].keys()) == ["inlet", "outlet", "walls"]
        assert {"U", "T", "nut", "tritProd"} <= set(mesh.cell_data.keys())
        assert {"U", "T", "nut", "tritProd"} <= set(mesh.point_data.keys())

        foam = foam2dolfinx.OpenFOAMReader(str(_FIXTURE_CASE), cell_type=12)
        temperature = foam.create_dolfinx_function_with_point_data(t=1.0, name="T")
        dolfinx_mesh = temperature.function_space.mesh
        assert dolfinx_mesh.topology.cell_name() == "hexahedron"
        assert dolfinx_mesh.topology.dim == 3
        assert dolfinx_mesh.geometry.x.shape == (27, 3)
        velocity = foam.create_dolfinx_function_with_point_data(t=1.0, name="U")
        assert len(velocity.x.array) == 3 * 27
        cell_tags = foam.create_cell_meshtags(t=1.0)
        facet_tags = foam.create_facet_meshtags(t=1.0)
        assert sorted({int(value) for value in cell_tags.values}) == [1]
        assert sorted({int(value) for value in facet_tags.values}) == [1, 2, 3]

    def test_cli_inspect_stdout_is_one_json_object(self, tmp_path: Path) -> None:
        """Reader chatter stays on stderr; stdout carries one JSON object."""
        request_path = tmp_path / "request.json"
        request_path.write_text(
            json.dumps({"operation": "inspectCfdCase", "foamFile": str(_FIXTURE_CASE)}),
            encoding="utf-8",
        )
        completed = subprocess.run(
            [sys.executable, str(_SERVICE_DIR / "cfd_handoff.py"), "--request", str(request_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        assert completed.returncode == 0, completed.stderr
        assert completed.stdout.count("\n") <= 1, completed.stdout
        parsed = json.loads(completed.stdout)
        assert parsed["success"] is True
        assert parsed["cellCount"] == 8
        assert [patch["name"] for patch in parsed["patches"]] == ["inlet", "outlet", "walls"]

    def test_inspect_case(self) -> None:
        result = cfd_handoff.inspect_cfd_case({"foamFile": str(_FIXTURE_CASE)})
        assert result["success"] is True, result
        assert result["times"] == [0.0, 1.0]
        assert result["regions"] == ["default"]
        assert result["cellType"] == "hexahedron"
        assert result["cellCount"] == 8
        assert {"U", "T", "nut", "tritProd"} <= set(result["fields"])
        assert result["patches"] == [
            {"name": "inlet", "type": "patch", "tag": 1},
            {"name": "outlet", "type": "patch", "tag": 2},
            {"name": "walls", "type": "wall", "tag": 3},
        ]

    def test_preview_is_read_only(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        work = tmp_path / "project"
        result = cfd_handoff.preview_cfd_handoff(
            _request(case=case, projectPath=str(work / "cfd_case.nuke-festim"))
        )
        assert result["success"] is True, result.get("error")
        assert not work.exists(), "preview must not create the project directory"
        inspection = result["inspection"]
        assert inspection["cellCount"] == 8
        assert inspection["patches"][2]["name"] == "walls"
        fields = {summary["role"]: summary for summary in result["fields"]}
        assert set(fields) == {
            "velocity",
            "temperature",
            "turbulentViscosity",
            "source",
            "diffusivity",
        }
        assert fields["velocity"]["unit"] == "m/s"
        assert fields["velocity"]["max"] > 0
        assert 500 <= fields["temperature"]["min"] <= fields["temperature"]["max"] <= 700
        assert fields["turbulentViscosity"]["min"] > 0
        assert fields["source"]["unit"] == "1/m^3/s"
        assert fields["source"]["min"] > 0
        assert fields["diffusivity"]["min"] >= 0
        assert fields["diffusivity"]["max"] > 0
        assert all(
            value == value and value not in (float("inf"), float("-inf"))
            for value in (fields["diffusivity"]["min"], fields["diffusivity"]["max"])
        )
        changed = {change["path"] for change in result["changes"]}
        assert {
            "mesh.0",
            "subdomains",
            "driftTerms",
            "temperature.0",
            "sources",
            "cfd.0",
        } <= changed
        assert "materials.1.diffusivity" in changed
        assert "cfd.same-mesh" in _codes(result)

    def test_preview_returns_inspection_before_fields_are_selected(self, tmp_path: Path) -> None:
        """The dialog reads a case before the field/diffusivity mapping is complete."""
        case = _copy_case(tmp_path)
        request = _request(case=case)
        request["fields"] = {
            "velocity": "",
            "temperature": "",
            "turbulentViscosity": "",
        }
        result = cfd_handoff.preview_cfd_handoff(request)
        assert result["success"] is False
        assert result["inspection"] is not None
        assert result["inspection"]["cellCount"] == 8
        assert result["inspection"]["fields"] == ["T", "U", "nut", "tritProd"]
        assert [patch["tag"] for patch in result["patches"]] == [1, 2, 3]
        assert "cfd.invalid-fields" in _codes(result)
        assert result["fields"] == []

    def test_preview_selects_the_requested_time(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        result = cfd_handoff.preview_cfd_handoff(_request(case=case, sourceTime=0))
        assert result["success"] is True, result.get("error")
        fields = {summary["role"]: summary for summary in result["fields"]}
        assert fields["temperature"]["max"] == 640
        assert fields["source"]["min"] == pytest.approx(1e17)

    def test_preview_scales_the_source_field(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        baseline = cfd_handoff.preview_cfd_handoff(_request(case=case))
        scaled_request = _request(case=case)
        scaled_request["fields"]["source"]["scale"] = 2.5
        scaled = cfd_handoff.preview_cfd_handoff(scaled_request)
        assert baseline["success"] is True and scaled["success"] is True
        baseline_source = next(f for f in baseline["fields"] if f["role"] == "source")
        scaled_source = next(f for f in scaled["fields"] if f["role"] == "source")
        assert scaled_source["min"] == pytest.approx(2.5 * baseline_source["min"])
        assert scaled_source["max"] == pytest.approx(2.5 * baseline_source["max"])

    def test_apply_writes_artifacts_and_state(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        project = tmp_path / "project"
        project_path = project / "cfd_case.nuke-festim"
        result = cfd_handoff.apply_cfd_handoff(_request(case=case, projectPath=str(project_path)))
        assert result["success"] is True, result.get("error")
        mesh_file = project / result["meshFile"]
        facet_file = project / result["facetFile"]
        checkpoint_file = project / result["checkpointFile"]
        assert mesh_file.is_file()
        assert facet_file.is_file()
        assert checkpoint_file.is_file()
        assert (project / mesh_file.with_suffix(".h5").name).is_file()
        assert (project / facet_file.with_suffix(".h5").name).is_file()
        assert not (project / "model.py").exists()
        assert not project_path.exists(), "apply must not save the project"

        state = result["state"]
        assert len(state["mesh"]) == 1
        mesh = state["mesh"][0]
        assert mesh["id"] == 1
        assert mesh["kind"] == "xdmf"
        assert mesh["coordinateSystem"] == "cartesian"
        assert mesh["meshDimension"] == 3
        assert mesh["meshName"] == "mesh"
        assert mesh["volumeMeshtagsName"] == "mesh_tags"
        assert mesh["surfaceMeshtagsName"] == "mesh_tags"
        assert mesh["volumeFile"] == result["meshFile"]
        assert mesh["facetFile"] == result["facetFile"]
        assert not Path(mesh["volumeFile"]).is_absolute()

        subdomains = state["subdomains"]
        volume = next(entry for entry in subdomains if entry["kind"] == "volume")
        assert volume == {
            "id": 1,
            "kind": "volume",
            "name": "CFD volume",
            "materialId": 1,
        }
        surfaces = {
            entry["id"]: entry["name"] for entry in subdomains if entry["kind"] == "surface"
        }
        assert surfaces == {1: "inlet", 2: "outlet", 3: "walls"}

        assert len(state["driftTerms"]) == 1
        term = state["driftTerms"][0]
        assert term["kind"] == "advection"
        assert term["speciesId"] == 1
        assert term["subdomainId"] == 1
        assert term["velocity"]["kind"] == "fem-function"
        assert term["velocity"]["checkpoint"] == {
            "filename": result["checkpointFile"],
            "name": "U",
            "timestamp": 0.0,
            "backend": "h5py",
            "meshId": 1,
        }

        assert state["temperature"] == [
            {
                "id": 1,
                "kind": "checkpoint",
                "file": result["checkpointFile"],
                "checkpointName": "T",
                "checkpointTimestamp": 0.0,
                "checkpointBackend": "h5py",
                "checkpointMeshId": 1,
            }
        ]
        assert len(state["sources"]) == 1
        source = state["sources"][0]
        assert source["kind"] == "particle"
        assert source["speciesId"] == 1
        assert source["volumeId"] == 1
        assert source["unit"] == "1/m^3/s"
        assert source["scale"] == 1.0
        assert source["checkpoint"] == {
            "filename": result["checkpointFile"],
            "name": "tritium_production",
            "timestamp": 0.0,
            "backend": "h5py",
            "meshId": 1,
        }

        material = state["materials"][0]
        assert material["d0"] == 1e-7
        assert material["eD"] == 0.3
        override = material["diffusivity"]
        assert override["kind"] == "checkpoint"
        assert override["source"] == "cfd"
        assert override["cfdImportId"] == 1
        assert override["materialId"] == 1
        assert override["speciesId"] == 1
        assert override["checkpoint"] == {
            "filename": result["checkpointFile"],
            "name": "D_eff",
            "timestamp": 0.0,
            "backend": "h5py",
            "family": "P",
            "order": 1,
            "meshId": 1,
        }

        assert len(state["cfd"]) == 1
        cfd = state["cfd"][0]
        assert cfd["id"] == 1
        assert cfd["sourceTime"] == 1.0
        assert cfd["cellType"] == "hexahedron"
        assert cfd["cellCount"] == 8
        assert cfd["meshFile"] == result["meshFile"]
        assert cfd["facetFile"] == result["facetFile"]
        assert cfd["checkpointFile"] == result["checkpointFile"]
        assert cfd["fields"] == {
            "velocity": "U",
            "temperature": "T",
            "turbulentViscosity": "nut",
            "source": "tritium_production",
            "diffusivity": "D_eff",
        }
        assert cfd["source"]["kind"] == "particle"
        assert cfd["source"]["volumeId"] == 1
        assert cfd["diffusivity"]["turbulentSchmidtNumber"] == 0.9
        assert cfd["diffusivity"]["includeStabilization"] is True
        assert [patch["tag"] for patch in cfd["patches"]] == [1, 2, 3]
        parsed = datetime.fromisoformat(cfd["importedAt"].replace("Z", "+00:00"))
        assert parsed.tzinfo is not None

        assert result["changedPaths"] == sorted(
            [
                "mesh.0",
                "subdomains",
                "driftTerms",
                "temperature.0",
                "sources",
                "materials.1.diffusivity",
                "cfd.0",
            ]
        )
        assert {summary["role"] for summary in result["fields"]} == {
            "velocity",
            "temperature",
            "turbulentViscosity",
            "source",
            "diffusivity",
        }

    def test_apply_artifacts_read_back(self, tmp_path: Path) -> None:
        pytest.importorskip("io4dolfinx")
        pytest.importorskip("dolfinx")
        import basix.ufl
        import io4dolfinx
        import numpy as np
        from dolfinx import fem
        from dolfinx.io import XDMFFile
        from mpi4py import MPI

        case = _copy_case(tmp_path)
        project = tmp_path / "project"
        request = _request(case=case, projectPath=str(project / "cfd_case.nuke-festim"))
        request["fields"]["source"]["scale"] = 2.0
        result = cfd_handoff.apply_cfd_handoff(request)
        assert result["success"] is True, result.get("error")
        mesh_path = project / result["meshFile"]
        facet_path = project / result["facetFile"]
        checkpoint_path = project / result["checkpointFile"]

        with XDMFFile(MPI.COMM_WORLD, mesh_path, "r") as handle:
            mesh = handle.read_mesh(name="mesh")
            volume_tags = handle.read_meshtags(mesh, name="mesh_tags")
        assert mesh.topology.cell_name() == "hexahedron"
        assert mesh.topology.dim == 3
        assert mesh.topology.index_map(3).size_global == 8
        assert sorted({int(value) for value in volume_tags.values}) == [1]
        # The reader-facing cell order is the file order so checkpoints map exactly.
        assert list(mesh.topology.original_cell_index) == list(range(8))

        mesh.topology.create_entities(2)
        mesh.topology.create_connectivity(2, 3)
        with XDMFFile(MPI.COMM_WORLD, facet_path, "r") as handle:
            facet_tags = handle.read_meshtags(mesh, name="mesh_tags")
        assert sorted({int(value) for value in facet_tags.values}) == [1, 2, 3]
        assert len(facet_tags.indices) == 24

        velocity_space = fem.functionspace(
            mesh, basix.ufl.element("P", mesh.topology.cell_name(), 1, shape=(mesh.geometry.dim,))
        )
        velocity = fem.Function(velocity_space)
        io4dolfinx.read_function(str(checkpoint_path), velocity, time=0.0, name="U", backend="h5py")
        magnitude = np.linalg.norm(velocity.x.array.reshape(-1, 3), axis=1)
        assert np.all(np.isfinite(magnitude))
        assert 0.08 < magnitude.max() < 0.09
        assert magnitude.min() >= 0

        scalar_space = fem.functionspace(mesh, ("Lagrange", 1))
        temperature = fem.Function(scalar_space)
        io4dolfinx.read_function(
            str(checkpoint_path), temperature, time=0.0, name="T", backend="h5py"
        )
        assert 500 <= temperature.x.array.min()
        assert temperature.x.array.max() <= 700

        diffusivity = fem.Function(scalar_space)
        io4dolfinx.read_function(
            str(checkpoint_path), diffusivity, time=0.0, name="D_eff", backend="h5py"
        )
        assert np.all(np.isfinite(diffusivity.x.array))
        assert np.all(diffusivity.x.array >= 0)
        assert diffusivity.x.array.max() > 0

        source = fem.Function(scalar_space)
        io4dolfinx.read_function(
            str(checkpoint_path),
            source,
            time=0.0,
            name="tritium_production",
            backend="h5py",
        )
        assert source.x.array.min() > 3.9e17
        assert source.x.array.max() == pytest.approx(3.2e18, rel=1e-6)

        # The checkpoint carries its own mesh for read_function_from_file.
        stored_mesh = io4dolfinx.read_mesh(str(checkpoint_path), MPI.COMM_WORLD, backend="h5py")
        assert stored_mesh.topology.cell_name() == "hexahedron"
        assert stored_mesh.topology.index_map(3).size_global == 8

    def test_apply_artifacts_open_in_festim(self, tmp_path: Path) -> None:
        festim = pytest.importorskip("festim")
        case = _copy_case(tmp_path)
        project = tmp_path / "project"
        result = cfd_handoff.apply_cfd_handoff(
            _request(case=case, projectPath=str(project / "cfd_case.nuke-festim"))
        )
        assert result["success"] is True, result.get("error")
        mesh = festim.MeshFromXDMF(
            volume_file=str(project / result["meshFile"]),
            facet_file=str(project / result["facetFile"]),
            mesh_name="mesh",
            surface_meshtags_name="mesh_tags",
            volume_meshtags_name="mesh_tags",
        )
        assert mesh.mesh.topology.dim == 3
        assert sorted({int(value) for value in mesh.define_volume_meshtags().values}) == [1]
        assert sorted({int(value) for value in mesh.define_surface_meshtags().values}) == [
            1,
            2,
            3,
        ]
        temperature = festim.read_function_from_file(
            filename=str(project / result["checkpointFile"]),
            name="T",
            timestamp=0,
            mesh=mesh.mesh,
            backend="h5py",
        )
        assert temperature.x.array.min() >= 500
        assert temperature.x.array.max() <= 700
        diffusivity = festim.read_function_from_file(
            filename=str(project / result["checkpointFile"]),
            name="D_eff",
            timestamp=0,
            family="P",
            order=1,
            mesh=mesh.mesh,
            backend="h5py",
        )
        assert diffusivity.x.array.min() >= 0

    def test_reimport_reuses_the_mesh_and_replaces_mappings(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        project_path = tmp_path / "project" / "cfd_case.nuke-festim"
        first = cfd_handoff.apply_cfd_handoff(_request(case=case, projectPath=str(project_path)))
        assert first["success"] is True, first.get("error")
        request = _request(case=case, projectPath=str(project_path))
        request["state"] = first["state"]
        request["fields"] = {
            "velocity": "U",
            "temperature": "T",
            "turbulentViscosity": "nut",
        }
        request["diffusivity"] = dict(request["diffusivity"], turbulentSchmidtNumber=1.2)
        second = cfd_handoff.apply_cfd_handoff(request)
        assert second["success"] is True, second.get("error")
        state = second["state"]
        assert len(state["cfd"]) == 1
        assert len(state["mesh"]) == 1
        assert state["mesh"][0]["id"] == first["state"]["mesh"][0]["id"]
        assert len(state["driftTerms"]) == 1
        assert len(state["temperature"]) == 1
        assert state["sources"] == []
        assert "source" not in state["cfd"][0]
        assert "source" not in state["cfd"][0]["fields"]
        assert state["cfd"][0]["diffusivity"]["turbulentSchmidtNumber"] == 1.2
        assert (
            state["materials"][0]["diffusivity"]["checkpoint"]["filename"]
            == second["checkpointFile"]
        )
        assert state["cfd"][0]["id"] == 1
        assert "sources" in second["changedPaths"]
        assert (tmp_path / "project" / second["meshFile"]).is_file()

    def test_different_existing_mesh_writes_nothing(self, tmp_path: Path) -> None:
        case = _copy_case(tmp_path)
        project = tmp_path / "project"
        project.mkdir()
        state = _state(
            mesh=[
                {
                    "id": 1,
                    "kind": "xdmf",
                    "volumeFile": "other/mesh.xdmf",
                    "facetFile": "other/facets.xdmf",
                }
            ]
        )
        result = cfd_handoff.apply_cfd_handoff(
            _request(state=state, case=case, projectPath=str(project / "cfd_case.nuke-festim"))
        )
        assert result["success"] is False
        assert "cfd.mesh-mismatch" in _codes(result)
        assert list(project.iterdir()) == []
