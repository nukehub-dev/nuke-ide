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
"""Derived OpenFOAM geometry tests (isosurfaces and inlet streamlines)."""

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))

import ffn_fields  # noqa: E402
import openfoam_derived  # noqa: E402


def write_field(directory: Path, name: str, dimensions: str, *, vector=False):
    directory.mkdir(parents=True, exist_ok=True)
    kind = "volVectorField" if vector else "volScalarField"
    (directory / name).write_text(
        f"FoamFile\n{{\n    class {kind};\n    object {name};\n}}\n"
        f"dimensions [{dimensions}];\n"
        "internalField uniform 1;\n"
    )


def iso_request(case: Path, **overrides):
    return {
        "caseDirectory": str(case),
        "templateId": "custom",
        "kind": "temperature-isosurface",
        "region": "default",
        "timeId": "1",
        "source": {
            "name": "T",
            "association": "cell",
            "components": 1,
            "dimensions": [0, 0, 0, 1, 0, 0, 0],
            "unit": "K",
        },
        **overrides,
    }


def streamline_request(case: Path, **overrides):
    return {
        "caseDirectory": str(case),
        "templateId": "custom",
        "kind": "velocity-streamlines",
        "region": "default",
        "timeId": "1",
        "source": {
            "name": "U",
            "association": "cell",
            "components": 3,
            "dimensions": [0, 1, -1, 0, 0, 0, 0],
            "unit": "m/s",
        },
        "seedPatch": "feed",
        "seedCount": 4,
        **overrides,
    }


def test_cache_key_normalizes_field_order_and_settings():
    request = iso_request(Path("/tmp/case"), isoValue=0.5)
    shuffled = {
        **request,
        "source": {
            "unit": "K",
            "dimensions": [0, 0, 0, 1, 0, 0, 0],
            "components": 1,
            "association": "cell",
            "name": "T",
        },
    }
    first = openfoam_derived._normalized_request(request, "temperature-isosurface")
    second = openfoam_derived._normalized_request(shuffled, "temperature-isosurface")
    assert openfoam_derived._request_digest(first) == openfoam_derived._request_digest(second)
    changed = openfoam_derived._normalized_request(
        {**request, "isoValue": 0.6}, "temperature-isosurface"
    )
    assert openfoam_derived._request_digest(first) != openfoam_derived._request_digest(changed)


def test_derived_view_rejects_wrong_fields_and_kinds_before_reading(tmp_path):
    case = tmp_path / "case"
    write_field(case / "1", "T", "0 0 0 1 0 0 0")
    wrong_kind = openfoam_derived.export_derived_view({**iso_request(case), "kind": "stream"})
    assert wrong_kind["findings"][0]["code"] == "openfoam.derived-invalid-request"
    wrong_unit = openfoam_derived.export_derived_view(
        {
            **iso_request(case),
            "source": {
                "name": "T",
                "association": "cell",
                "components": 1,
                "dimensions": [0, 0, 0, 1, 0, 0, 0],
                "unit": "C",
            },
        }
    )
    assert wrong_unit["findings"][0]["code"] == "openfoam.derived-unsupported-field"
    missing = openfoam_derived.export_derived_view(
        {**iso_request(case), "source": {**iso_request(case)["source"], "name": "Q"}}
    )
    assert missing["findings"][0]["code"] == "openfoam.derived-field-unavailable"
    incomplete = openfoam_derived.export_derived_view(iso_request(case))
    assert incomplete["findings"][0]["code"] == "openfoam.derived-unsupported-topology"
    alias = openfoam_derived.export_derived_view({**iso_request(case), "timeId": "1.0"})
    assert alias["findings"][0]["code"] == "openfoam.derived-ambiguous-write"


def test_streamline_requests_require_a_named_patch_and_bounded_settings(tmp_path):
    case = tmp_path / "case"
    with pytest.raises(openfoam_derived.DerivedViewError, match="named inlet patch"):
        openfoam_derived._write_streamlines(
            streamline_request(case, seedPatch="../feed"),
            case,
            [],
            "default",
            1.0,
            None,
            None,
            "0" * 24,
        )
    with pytest.raises(openfoam_derived.DerivedViewError, match="between 1 and 64"):
        openfoam_derived._write_streamlines(
            streamline_request(case, seedCount=65),
            case,
            [],
            "default",
            1.0,
            None,
            None,
            "0" * 24,
        )


def test_integration_advances_in_fixed_arc_length_and_stops_at_mesh_exit():
    def sample(point):
        point = np.asarray(point, dtype=float)
        if 0.0 <= point[0] <= 1.0 and abs(point[1]) <= 0.5 and abs(point[2]) <= 0.5:
            return np.array([1.0, 0.0, 0.0])
        return None

    line, termination = openfoam_derived._integrate(sample, [0.1, 0.0, 0.0], 0.1, 100, 100.0, 1000)
    assert termination == "mesh-exit"
    assert line is not None
    points, speeds = line
    assert points[0] == pytest.approx([0.1, 0.0, 0.0])
    assert points[-1][0] <= 1.0
    assert np.linalg.norm(np.diff(points, axis=0), axis=1) == pytest.approx(0.1)
    assert speeds == pytest.approx([1.0] * len(points))


def test_integration_finishes_at_step_and_length_budgets():
    def sample(point):
        return np.array([0.5, 0.0, 0.0])

    line, termination = openfoam_derived._integrate(sample, [0.0, 0.0, 0.0], 0.1, 3, 100.0, 1000)
    assert termination == "step-budget"
    assert line is not None
    assert len(line[0]) == 4
    line, termination = openfoam_derived._integrate(sample, [0.0, 0.0, 0.0], 0.1, 100, 0.25, 1000)
    assert termination == "length-budget"
    assert line is not None
    assert line[0][-1][0] == pytest.approx(0.25)


def test_linear_temperature_field_contours_at_the_analytic_position():
    pv = pytest.importorskip("pyvista")
    grid = pv.ImageData(dimensions=(11, 3, 3), spacing=(0.1, 0.1, 0.1))
    centers = grid.cell_centers().points
    grid.cell_data["T"] = centers[:, 0]
    field = ffn_fields.Field("T", "Temperature", "K", (0, 0, 0, 1, 0, 0, 0))
    points, faces, values, cell_count = openfoam_derived._isosurface_polydata(grid, field, 0.5)
    assert cell_count > 0
    assert points[:, 0] == pytest.approx([0.5] * len(points), abs=1e-9)
    assert values == pytest.approx([0.5] * len(values), abs=1e-9)
    assert np.unique(faces[:, 0]).tolist() == [3]


def test_inlet_seeds_are_deterministic_and_inside_the_mesh(monkeypatch):
    pv = pytest.importorskip("pyvista")
    grid = pv.ImageData(dimensions=(11, 3, 3), spacing=(0.1, 0.1, 0.1))
    grid.cell_data["U"] = np.tile([1.0, 0.0, 0.0], (grid.n_cells, 1))
    patch = pv.PolyData(
        np.array([[0, 0, 0], [0, 0.2, 0], [0, 0.2, 0.2], [0, 0, 0.2]], dtype=float),
        np.array([4, 0, 3, 2, 1]),
    )
    patch.cell_data["U"] = np.array([[1.0, 0.0, 0.0]])
    monkeypatch.setattr(openfoam_derived, "_patch_geometry", lambda *args: patch)
    field = ffn_fields.Field("U", "Velocity", "m/s", (0, 1, -1, 0, 0, 0, 0), 3)
    first = openfoam_derived._seed_patch(Path("case"), [], "default", 0.1, "feed", field, grid, 4)
    second = openfoam_derived._seed_patch(Path("case"), [], "default", 0.1, "feed", field, grid, 4)
    assert first["requested"] == 4
    assert first["accepted"] == 1
    assert first["skipped"] == 3
    assert first["positions"] == pytest.approx(second["positions"])
    assert first["positions"][0][0] > 0
    assert grid.find_containing_cell(first["positions"][0]) >= 0
    assert first["density"] == pytest.approx(25.0)


def test_outlet_patch_cannot_seed_inlet_streamlines(monkeypatch):
    pv = pytest.importorskip("pyvista")
    grid = pv.ImageData(dimensions=(11, 3, 3), spacing=(0.1, 0.1, 0.1))
    patch = pv.PolyData(
        np.array([[0, 0, 0], [0, 0.2, 0], [0, 0.2, 0.2], [0, 0, 0.2]], dtype=float),
        np.array([4, 0, 1, 2, 3]),
    )
    patch.cell_data["U"] = np.array([[1.0, 0.0, 0.0]])
    monkeypatch.setattr(openfoam_derived, "_patch_geometry", lambda *args: patch)
    field = ffn_fields.Field("U", "Velocity", "m/s", (0, 1, -1, 0, 0, 0, 0), 3)
    with pytest.raises(openfoam_derived.DerivedViewError, match="does not point"):
        openfoam_derived._seed_patch(Path("case"), [], "default", 0.1, "feed", field, grid, 4)


def test_polydata_writer_preserves_array_names_units_and_budget(tmp_path):
    pv = pytest.importorskip("pyvista")
    directory = tmp_path / "derived"
    directory.mkdir()
    artifact, cells = openfoam_derived._write_polydata(
        directory,
        "a" * 24 + "-" + "b" * 12,
        np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=float),
        None,
        [[0, 1, 2]],
        [("speed", np.array([0.1, 0.2, 0.3]), 1)],
        [("units", ["m/s"]), ("kind", ["velocity-streamlines"])],
    )
    assert cells == 1
    assert artifact.suffix == ".vtp"
    assert artifact.stat().st_size < openfoam_derived._MAX_ARTIFACT_BYTES
    mesh = pv.read(artifact)
    assert mesh.n_cells == 1
    assert mesh.point_data["speed"] == pytest.approx([0.1, 0.2, 0.3])
    assert mesh.field_data["units"][0] == "m/s"


def test_cache_validation_requires_owned_artifact_and_sidecar(tmp_path):
    directory = tmp_path / "derived"
    directory.mkdir()
    key = "c" * 24 + "-" + "d" * 12
    artifact = directory / f"derived-{key}.vtp"
    artifact.write_text('<VTKFile type="PolyData"><PolyData/></VTKFile>')
    assert openfoam_derived._valid_cached(directory, key, "c" * 24, "velocity-streamlines") is None
    result = {"success": True, "kind": "velocity-streamlines"}
    openfoam_derived._stamp_cache(
        directory, artifact, key, "velocity-streamlines", "c" * 24, result
    )
    assert (
        openfoam_derived._valid_cached(directory, key, "c" * 24, "velocity-streamlines") == result
    )
    assert openfoam_derived._valid_cached(directory, key, "e" * 24, "velocity-streamlines") is None
    other_key = "f" * 24 + "-" + "a" * 12
    other = directory / f"derived-{other_key}.vtp"
    openfoam_derived._stamp_cache(
        directory, artifact, other_key, "velocity-streamlines", "c" * 24, result
    )
    other.symlink_to(artifact)
    assert (
        openfoam_derived._valid_cached(directory, other_key, "c" * 24, "velocity-streamlines")
        is None
    )


def test_cache_eviction_removes_sidecars_and_existing_orphans(tmp_path, monkeypatch):
    monkeypatch.setattr(openfoam_derived, "_MAX_CACHE_ENTRIES", 2)
    orphan = tmp_path / f"derived-{'f' * 24}-{'a' * 12}.json"
    orphan.write_text("{}")
    for index in range(4):
        key = f"{index:024x}-{'a' * 12}"
        artifact = tmp_path / f"derived-{key}.vtp"
        artifact.write_text('<VTKFile type="PolyData">')
        openfoam_derived._stamp_cache(tmp_path, artifact, key, "velocity-streamlines", "b" * 24, {})
        openfoam_derived._prune(tmp_path, artifact)
    retained = {file.stem for file in tmp_path.glob("*.vtp")}
    assert len(retained) == 2
    assert {file.stem for file in tmp_path.glob("*.json")} == retained


def test_bridge_dispatches_the_derived_view_operation(monkeypatch):
    import ffn_service

    monkeypatch.setattr(
        ffn_service,
        "export_derived_view",
        lambda request: {"success": True, "kind": request["kind"]},
    )
    assert ffn_service.dispatch(
        {"operation": "exportRunDerivedView", "kind": "temperature-isosurface"}
    ) == {"success": True, "kind": "temperature-isosurface"}


def test_source_fingerprint_changes_when_a_saved_write_is_replaced(tmp_path):
    case = tmp_path / "case"
    write_field(case / "1", "T", "0 0 0 1 0 0 0")
    field = case / "1" / "T"
    mesh = case / "constant/polyMesh"
    mesh.mkdir(parents=True)
    for name in ("points", "faces", "owner", "neighbour", "boundary"):
        (mesh / name).write_text(name)
    sources = [field, *sorted(mesh.iterdir())]
    first = ffn_fields._fingerprint(case, sources)
    stat = field.stat()
    field.write_text(field.read_text() + "replaced\n")
    import os

    os.utime(field, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
    assert ffn_fields._fingerprint(case, sources) != first


def test_integration_stops_at_invalid_or_stagnant_values():
    def exits(point):
        point = np.asarray(point, dtype=float)
        return np.array([1.0, 0.0, 0.0]) if point[0] < 0.5 else None

    line, termination = openfoam_derived._integrate(exits, [0.0, 0.0, 0.0], 0.2, 100, 10.0, 100)
    assert line is not None
    assert termination == "mesh-exit"
    assert line[0][-1][0] == pytest.approx(0.4)

    def stagnant(point):
        return np.array([0.0, 0.0, 0.0])

    assert openfoam_derived._integrate(stagnant, [0.0, 0.0, 0.0], 0.1, 10, 1.0, 100) == (
        None,
        "invalid-seed",
    )
