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
"""Line profiles, cut-plane measurements, and named patch measurements."""

from __future__ import annotations

import csv
import re
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))

import openfoam_analysis  # noqa: E402
import openfoam_custom  # noqa: E402
import openfoam_sampling  # noqa: E402
from ffn_fields import FieldError  # noqa: E402
from openfoam_analysis import (  # noqa: E402
    duplicate_triangles,
    measure_run_patch,
    patch_measurements,
    plane_measurements,
    triangle_geometry,
)
from openfoam_sampling import line_stations, profile_run, sample_run  # noqa: E402


def write_field(directory: Path, name: str, dimensions: str, *, vector=False, kind=None):
    directory.mkdir(parents=True, exist_ok=True)
    cls = kind or ("volVectorField" if vector else "volScalarField")
    (directory / name).write_text(
        f"FoamFile\n{{\n class {cls};\n object {name};\n}}\ndimensions [{dimensions}];\n"
    )


def write_boundary(case: Path, patches: tuple[str, ...]):
    mesh = case / "constant/polyMesh"
    mesh.mkdir(parents=True)
    entries = "\n".join(
        f"    {name} {{ type patch; nFaces 2; startFace {2 * index}; }}"
        for index, name in enumerate(patches)
    )
    (mesh / "boundary").write_text(
        f"FoamFile\n{{\n class polyBoundaryMesh;\n}}\n\n(\n{entries}\n)\n"
    )


class LineGrid:
    """Two axial cells and an outside band used by the line sampler."""

    def __init__(self):
        self.cell_data = {"T": np.array([300.0, 400.0])}

    def find_containing_cell(self, position):
        if not 0 <= position[0] <= 1:
            return -1
        return 0 if position[0] < 0.5 else 1


class VectorLineGrid(LineGrid):
    def __init__(self):
        self.cell_data = {"U": np.array([[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]])}


def test_profile_run_labels_vector_components_and_native_values(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.1", "U", "0 1 -1 0 0 0 0", vector=True)
    monkeypatch.setattr(openfoam_sampling, "_read_grid", lambda *args, **kwargs: VectorLineGrid())
    result = profile_run(
        line_request(
            case,
            name="U",
            components=3,
            dimensions=[0, 1, -1, 0, 0, 0, 0],
            stations=2,
        )
    )
    assert result["success"], result
    assert result["unit"] == "m/s"
    assert result["rows"][0]["values"] == pytest.approx([0.1, 0.2, 0.3])
    assert result["rows"][1]["values"] == pytest.approx([0.4, 0.5, 0.6])
    with Path(result["csv"]).open() as handle:
        rows = list(csv.DictReader(handle))
    assert {"distance_m", "x_m", "y_m", "z_m", "status", "X", "Y", "Z"} <= rows[0].keys()
    assert rows[0]["field"] == "U"
    assert rows[0]["field_unit"] == "m/s"
    assert [float(rows[0][axis]) for axis in "XYZ"] == pytest.approx([0.1, 0.2, 0.3])


def line_request(case: Path, **overrides):
    return {
        "caseDirectory": str(case),
        "templateId": "custom",
        "region": "default",
        "timeId": "0.1",
        "name": "T",
        "components": 1,
        "dimensions": [0, 0, 0, 1, 0, 0, 0],
        "start": [0, 0, 0],
        "end": [1, 0, 0],
        "stations": 3,
        "runId": "attempt",
        **overrides,
    }


def test_line_stations_include_endpoints_and_measure_metres():
    stations = line_stations([0, 0, 0], [0.3, 0.4, 0], 5)
    assert [distance for distance, _ in stations] == pytest.approx([0, 0.125, 0.25, 0.375, 0.5])
    assert stations[0][1] == [0, 0, 0]
    assert stations[-1][1] == pytest.approx([0.3, 0.4, 0])
    with pytest.raises(FieldError, match="distinct"):
        line_stations([1, 2, 3], [1, 2, 3], 2)
    with pytest.raises(FieldError, match="between 2 and 500"):
        line_stations([0, 0, 0], [1, 0, 0], 1)
    with pytest.raises(FieldError, match="between 2 and 500"):
        line_stations([0, 0, 0], [1, 0, 0], 501)


def test_profile_run_writes_evenly_spaced_station_csv(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.1", "T", "0 0 0 1 0 0 0")
    monkeypatch.setattr(openfoam_sampling, "_read_grid", lambda *args, **kwargs: LineGrid())
    result = profile_run(line_request(case))
    assert result["success"], result
    assert result["timeUnit"] == "s"
    assert result["timeId"] == "0.1"
    assert result["time"] == pytest.approx(0.1)
    assert result["unit"] == "K"
    assert [row["distance"] for row in result["rows"]] == pytest.approx([0, 0.5, 1])
    assert [row["status"] for row in result["rows"]] == ["sampled"] * 3
    assert [row["values"] for row in result["rows"]] == [[300], [400], [400]]
    assert result["rows"][0]["position"] == [0, 0, 0]
    assert result["rows"][-1]["position"] == pytest.approx([1, 0, 0])
    csv_path = Path(result["csv"])
    assert csv_path.parent == tmp_path / "samples"
    assert re.fullmatch(r"sample-[0-9a-f]{24}\.csv", csv_path.name)
    with csv_path.open() as handle:
        rows = list(csv.DictReader(handle))
    assert {"distance_m", "x_m", "y_m", "z_m", "status", "T"} <= rows[0].keys()
    assert rows[0]["attempt"] == "attempt"
    assert rows[0]["region"] == "default"
    assert rows[0]["written_time"] == "0.1"
    assert rows[0]["time_unit"] == "s"
    assert rows[0]["field_unit"] == "K"
    assert rows[0]["method"] == "containing-cell"
    assert [row["status"] for row in rows] == ["sampled"] * 3
    assert [float(row["distance_m"]) for row in rows] == pytest.approx([0, 0.5, 1])
    assert [float(row["T"]) for row in rows] == pytest.approx([300, 400, 400])
    assert float(rows[0]["x_m"]) == pytest.approx(0)
    assert float(rows[-1]["x_m"]) == pytest.approx(1)
    inferred = profile_run(line_request(case, components=None, dimensions=None))
    assert inferred["success"], inferred
    assert inferred["unit"] == "K"
    assert [row["values"] for row in inferred["rows"]] == [[300], [400], [400]]


def test_profile_run_keeps_outside_stations_and_defaults_to_fifty(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.1", "T", "0 0 0 1 0 0 0")
    monkeypatch.setattr(openfoam_sampling, "_read_grid", lambda *args, **kwargs: LineGrid())
    outside = profile_run(line_request(case, end=[1.2, 0, 0], start=[0, 0, 0], stations=3))
    assert outside["success"]
    assert [row["status"] for row in outside["rows"]] == ["sampled", "sampled", "outside-region"]
    assert "values" not in outside["rows"][-1]
    default = profile_run(line_request(case, stations=None))
    assert len(default["rows"]) == 50
    assert default["rows"][0]["distance"] == 0
    assert default["rows"][-1]["distance"] == pytest.approx(1)
    assert default["rows"][-1]["position"] == pytest.approx([1, 0, 0])


def test_profile_run_reports_missing_field_write_and_station_bounds(tmp_path, monkeypatch):
    case = tmp_path / "case"
    (case / "0.1").mkdir(parents=True)
    monkeypatch.setattr(openfoam_sampling, "_read_grid", lambda *args, **kwargs: LineGrid())
    missing = profile_run(line_request(case))
    assert not missing["success"]
    assert missing["findings"][0]["code"] == "openfoam.line-field-unavailable"
    assert [row["status"] for row in missing["rows"]] == ["unavailable-field"] * 3
    assert Path(missing["csv"]).is_file()

    write_field(case / "0.1", "T", "0 0 0 1 0 0 0")
    write = profile_run(line_request(case, timeId="0.2"))
    assert not write["success"]
    assert write["findings"][0]["code"] == "openfoam.line-write-unavailable"
    assert write["rows"] == []

    bounded = profile_run(line_request(case, stations=501))
    assert not bounded["success"]
    assert bounded["findings"][0]["code"] == "openfoam.invalid-line-stations"
    assert bounded["rows"] == []

    identical = profile_run(line_request(case, end=[0, 0, 0]))
    assert not identical["success"]
    assert identical["findings"][0]["code"] == "openfoam.invalid-line"

    external = profile_run(line_request(case, templateId="external"))
    assert not external["success"]
    assert external["findings"][0]["code"] == "openfoam.line-unavailable"


def reference_rectangle(splits: int = 2):
    """Return a 0.1 m by 0.1 m cut in the y-z plane at x = 0."""
    if splits == 2:
        points = np.array([[0, 0, 0], [0, 0.1, 0], [0, 0.1, 0.1], [0, 0, 0.1]], dtype=float)
        faces = np.array([3, 0, 1, 2, 3, 0, 2, 3])
        return points, faces
    points = np.array(
        [
            [0, 0, 0],
            [0, 0.05, 0],
            [0, 0.1, 0],
            [0, 0.1, 0.05],
            [0, 0.1, 0.1],
            [0, 0.05, 0.1],
            [0, 0, 0.1],
            [0, 0, 0.05],
            [0, 0.05, 0.05],
        ],
        dtype=float,
    )
    faces = np.concatenate(
        [
            [3, 0, 1, 8],
            [3, 1, 2, 8],
            [3, 2, 3, 8],
            [3, 3, 4, 8],
            [3, 4, 5, 8],
            [3, 5, 6, 8],
            [3, 6, 7, 8],
            [3, 7, 0, 8],
        ]
    )
    return points, faces


def test_plane_measurements_integrate_area_mean_and_signed_flow():
    points, faces = reference_rectangle()
    values = np.array([300.0, 400.0])
    velocity = np.array([[0.2, 0, 0], [0.2, 0, 0]], dtype=float)
    measured, findings = plane_measurements(points, faces, values, [1, 0, 0], velocity)
    assert findings == []
    assert measured["area"] == pytest.approx(0.01)
    assert measured["means"] == pytest.approx([350])
    assert measured["flow"] == pytest.approx(0.002)
    reversed_measured, _ = plane_measurements(points, faces, values, [-1, 0, 0], velocity)
    assert reversed_measured["area"] == pytest.approx(measured["area"])
    assert reversed_measured["means"] == pytest.approx(measured["means"])
    assert reversed_measured["flow"] == pytest.approx(-measured["flow"])
    scalar, _ = plane_measurements(points, faces, values, [0, 1, 0], velocity)
    assert scalar["flow"] == pytest.approx(0)
    assert scalar["area"] == pytest.approx(0.01)


def test_plane_measurements_survive_triangle_repartitioning():
    values = np.array([300.0] * 8)
    velocity = np.array([[0.2, 0, 0]] * 8, dtype=float)
    points, faces = reference_rectangle(splits=6)
    measured, findings = plane_measurements(points, faces, values, [1, 0, 0], velocity)
    assert findings == []
    assert measured["area"] == pytest.approx(0.01)
    assert measured["means"] == pytest.approx([300])
    assert measured["flow"] == pytest.approx(0.002)


def test_plane_measurements_flag_empty_degenerate_and_ambiguous_cuts():
    empty, findings = plane_measurements(np.empty((0, 3)), np.empty(0), [], [1, 0, 0])
    assert empty is None
    assert findings[0]["code"] == "openfoam.plane-empty"

    points = np.array([[0, 0, 0], [0, 0, 0], [0, 0.1, 0], [0, 0.1, 0.1]], dtype=float)
    faces = np.array([3, 0, 1, 2, 3, 0, 3, 2])
    measured, findings = plane_measurements(points, faces, np.array([300.0, 300.0]), [1, 0, 0])
    assert measured is None
    assert findings[0]["code"] == "openfoam.plane-degenerate"

    points, faces = reference_rectangle()
    vertices, _, _ = triangle_geometry(points, faces)
    assert duplicate_triangles(np.vstack([vertices, vertices])) == 2
    duplicated = np.vstack([points, points])
    duplicated_faces = np.array([3, 0, 1, 2, 3, 0, 2, 3, 3, 4, 5, 6, 3, 4, 6, 7])
    measured, findings = plane_measurements(
        duplicated, duplicated_faces, np.array([300.0, 400.0, 300.0, 400.0]), [1, 0, 0]
    )
    assert measured is None
    assert findings[0]["code"] == "openfoam.plane-ambiguous"

    with pytest.raises(ValueError, match="triangles"):
        triangle_geometry(points, np.array([4, 0, 1, 2, 3]))


def patch_surface(values, velocity=(0.2, 0, 0, 0.2, 0, 0)):
    class Surface:
        n_cells = 2

        def __init__(self):
            self.cell_data = {
                "T": np.asarray(values, dtype=float),
                "U": np.asarray(velocity, dtype=float).reshape(2, 3),
            }

        def compute_cell_sizes(self, *, length, volume):
            assert not length and not volume
            self.cell_data["Area"] = np.array([0.005, 0.005])
            return self

        def compute_normals(self, *, cell_normals, point_normals, consistent_normals):
            assert cell_normals and not point_normals and not consistent_normals
            self.cell_data["Normals"] = np.array([[1.0, 0, 0], [1.0, 0, 0]])
            return self

    return Surface()


def patch_case(tmp_path, *, velocity=True, phi=True):
    case = tmp_path / "case"
    write_boundary(case, ("inlet", "outlet"))
    write_field(case / "1", "T", "0 0 0 1 0 0 0")
    if velocity:
        write_field(case / "1", "U", "0 1 -1 0 0 0 0", vector=True)
    if phi:
        write_field(case / "1", "phi", "1 0 -1 0 0 0 0", kind="surfaceScalarField")
    report = case / "postProcessing/nukeMass_outlet/1"
    report.mkdir(parents=True)
    (report / "surfaceFieldValue.dat").write_text("# time value\n1 0.003\n")
    return case


def patch_request(case: Path, **overrides):
    return {
        "caseDirectory": str(case),
        "templateId": "custom",
        "region": "default",
        "patch": "outlet",
        "timeId": "1",
        "name": "T",
        **overrides,
    }


def test_patch_measurements_weight_by_face_area_and_use_outward_normals():
    measured = patch_measurements(
        [0.005, 0.005],
        [300.0, 400.0],
        np.array([[1.0, 0, 0], [1.0, 0, 0]]),
        np.array([[0.2, 0, 0], [0.2, 0, 0]]),
    )
    assert measured["area"] == pytest.approx(0.01)
    assert measured["means"] == pytest.approx([350])
    assert measured["flow"] == pytest.approx(0.002)
    with pytest.raises(ValueError, match="zero-area"):
        patch_measurements([0.0], [300.0])


def test_measure_run_patch_prefers_solver_flux_and_falls_back_to_velocity(tmp_path, monkeypatch):
    case = patch_case(tmp_path)
    monkeypatch.setattr(
        openfoam_analysis, "_patch_surface", lambda *args: patch_surface([300, 400])
    )
    result = measure_run_patch(patch_request(case))
    assert result["success"], result
    assert result["timeUnit"] == "s"
    assert result["time"] == pytest.approx(1)
    assert result["area"] == pytest.approx(0.01)
    assert result["areaWeightedMean"] == pytest.approx(350)
    assert result["unit"] == "K"
    assert result["flux"] == pytest.approx(0.003)
    assert result["fluxMethod"] == "solver-face-flux"
    assert "outward" in result["signConvention"]
    assert result["findings"][0]["code"] == "openfoam.patch-flux-source"
    assert "kg/s" in result["findings"][0]["message"]

    (case / "postProcessing/nukeMass_outlet/1/surfaceFieldValue.dat").unlink()
    estimate = measure_run_patch(patch_request(case))
    assert estimate["success"], estimate
    assert estimate["area"] == pytest.approx(0.01)
    assert estimate["areaWeightedMean"] == pytest.approx(350)
    assert estimate["flux"] == pytest.approx(0.002)
    assert estimate["fluxMethod"] == "velocity-estimate"
    assert estimate["findings"][0]["code"] == "openfoam.patch-flux-estimated"
    assert "m³/s" in estimate["findings"][0]["message"]


def test_measure_run_patch_returns_area_without_velocity_and_reports_gaps(tmp_path, monkeypatch):
    case = patch_case(tmp_path, phi=False)
    monkeypatch.setattr(
        openfoam_analysis, "_patch_surface", lambda *args: patch_surface([300, 400])
    )
    (case / "1/U").unlink()
    (case / "postProcessing/nukeMass_outlet/1/surfaceFieldValue.dat").unlink()
    result = measure_run_patch(patch_request(case))
    assert result["success"], result
    assert result["area"] == pytest.approx(0.01)
    assert result["areaWeightedMean"] == pytest.approx(350)
    assert "flux" not in result and "fluxMethod" not in result
    assert result["findings"][0]["code"] == "openfoam.flow-unavailable"

    missing_patch = measure_run_patch(patch_request(case, patch="missing"))
    assert not missing_patch["success"]
    assert missing_patch["findings"][0]["code"] == "openfoam.patch-unavailable"

    (case / "1/T").unlink()
    missing_field = measure_run_patch(patch_request(case))
    assert not missing_field["success"]
    assert missing_field["findings"][0]["code"] == "openfoam.patch-field-unavailable"

    missing_time = measure_run_patch(patch_request(case, timeId="2"))
    assert not missing_time["success"]
    assert missing_time["findings"][0]["code"] == "openfoam.patch-time-unavailable"


def test_dispatch_routes_line_and_patch_measurements(tmp_path, monkeypatch):
    from ffn_service import dispatch

    case = tmp_path / "case"
    write_field(case / "0.1", "T", "0 0 0 1 0 0 0")
    write_field(case / "0.1", "U", "0 1 -1 0 0 0 0", vector=True)
    write_boundary(case, ("inlet", "outlet"))
    monkeypatch.setattr(openfoam_sampling, "_read_grid", lambda *args, **kwargs: LineGrid())
    monkeypatch.setattr(
        openfoam_analysis, "_patch_surface", lambda *args: patch_surface([300, 400])
    )
    line = dispatch(
        {
            "operation": "profileRun",
            **line_request(case),
        }
    )
    assert line["success"], line
    assert [row["distance"] for row in line["rows"]] == pytest.approx([0, 0.5, 1])
    monkeypatch.setattr(openfoam_analysis, "_phi_unit", lambda *args: None)
    patch = dispatch(
        {
            "operation": "measureRunPatch",
            **patch_request(case, timeId="0.1"),
        }
    )
    assert patch["success"], patch
    assert patch["area"] == pytest.approx(0.01)
    assert patch["areaWeightedMean"] == pytest.approx(350)
    assert patch["fluxMethod"] == "velocity-estimate"


def test_measure_run_patch_reports_vector_component_means(tmp_path, monkeypatch):
    case = patch_case(tmp_path, phi=False)
    monkeypatch.setattr(
        openfoam_analysis,
        "_patch_surface",
        lambda *args: patch_surface([300, 400], velocity=(0.2, 0, 0, 0.4, 0, 0)),
    )
    (case / "postProcessing/nukeMass_outlet/1/surfaceFieldValue.dat").unlink()
    result = measure_run_patch(patch_request(case, name="U"))
    assert result["success"], result
    assert result["componentMeans"] == pytest.approx([0.3, 0, 0])
    assert result["flux"] == pytest.approx(0.003)
    assert result["fluxMethod"] == "velocity-estimate"
    assert result["unit"] == "m/s"


def test_sample_run_section_measures_area_mean_and_signed_flow(tmp_path, monkeypatch):
    pyvista = pytest.importorskip("pyvista")
    case = tmp_path / "case"
    write_field(case / "1", "T", "0 0 0 1 0 0 0")
    write_field(case / "1", "U", "0 1 -1 0 0 0 0", vector=True)
    grid = pyvista.ImageData(dimensions=(3, 3, 3), spacing=(0.5, 0.5, 0.5))
    grid.cell_data["T"] = np.array([100, 600, 100, 600, 100, 600, 100, 600], dtype=float)
    grid.cell_data["U"] = np.tile([0.2, 0.0, 0.0], (grid.n_cells, 1))
    monkeypatch.setattr(openfoam_sampling, "_read_grid_fields", lambda *args, **kwargs: grid.copy())
    sample = {
        "kind": "plane",
        "id": "section",
        "label": "Cross section",
        "region": "default",
        "position": [0.75, 0.5, 0.5],
        "normal": [1, 0, 0],
        "units": "m",
        "field": {
            "name": "T",
            "label": "Temperature",
            "unit": "K",
            "components": 1,
            "dimensions": [0, 0, 0, 1, 0, 0, 0],
        },
    }
    request = {
        "caseDirectory": str(case),
        "templateId": "custom",
        "sample": sample,
        "mode": "section",
        "timeId": "1",
        "runId": "attempt",
    }
    result = sample_run(request)
    assert result["success"], result
    assert result["cellCount"] == 8
    measurements = result["measurements"]
    assert measurements["area"] == pytest.approx(1)
    assert measurements["areaWeightedMean"] == pytest.approx(600)
    assert measurements["volumetricFlow"] == pytest.approx(0.2)
    assert measurements["flowMethod"] == "cell-velocity"
    assert measurements["fieldName"] == "T"
    assert measurements["unit"] == "K"
    assert measurements["normal"] == pytest.approx([1, 0, 0])
    assert "normal" in measurements["signConvention"]
    assert Path(result["artifact"]).is_file() and Path(result["csv"]).is_file()

    reversed_result = sample_run({**request, "sample": {**sample, "normal": [-1, 0, 0]}})
    assert reversed_result["measurements"]["area"] == pytest.approx(1)
    assert reversed_result["measurements"]["areaWeightedMean"] == pytest.approx(600)
    assert reversed_result["measurements"]["volumetricFlow"] == pytest.approx(-0.2)

    (case / "1/U").unlink()
    unavailable = sample_run(request)
    assert unavailable["success"], unavailable
    assert unavailable["measurements"]["area"] == pytest.approx(1)
    assert unavailable["measurements"]["areaWeightedMean"] == pytest.approx(600)
    assert "volumetricFlow" not in unavailable["measurements"]
    assert unavailable["findings"][0]["code"] == "openfoam.flow-unavailable"

    empty = sample_run({**request, "sample": {**sample, "position": [2, 0.5, 0.5]}})
    assert not empty["success"]
    assert empty["findings"][0]["code"] == "openfoam.plane-empty"


def test_patch_measurement_matches_saved_patch_history(tmp_path):
    pytest.importorskip("pyvista")
    source = Path(__file__).parents[3] / "festim-studio/tests/e2e/assets/openfoam-channel"
    case = tmp_path / "openfoam-channel"
    shutil.copytree(source, case)
    measurement = measure_run_patch(
        {
            "caseDirectory": str(case),
            "templateId": "external",
            "region": "default",
            "patch": "outlet",
            "timeId": "1",
            "name": "U",
        }
    )
    assert measurement["success"], measurement
    assert measurement["area"] == pytest.approx(1)
    assert measurement["componentMeans"][0] == pytest.approx(0.0875)
    assert measurement["flux"] == pytest.approx(0.0875)
    assert measurement["fluxMethod"] == "velocity-estimate"
    assert measurement["unit"] == "m/s"
    assert "outward" in measurement["signConvention"]
    temperature = measure_run_patch(
        {
            "caseDirectory": str(case),
            "templateId": "external",
            "region": "default",
            "patch": "outlet",
            "timeId": "1",
            "name": "T",
        }
    )
    assert temperature["success"], temperature
    assert temperature["area"] == pytest.approx(1)
    assert temperature["areaWeightedMean"] == pytest.approx(622)
    assert temperature["unit"] == "K"

    history = openfoam_custom.sample_case(
        case,
        {
            "inlet": "inlet",
            "outlet": "outlet",
            "fieldOutputDirectory": str(tmp_path / "history"),
        },
    )
    row = next(entry for entry in history["series"] if entry["time"] == 1)
    assert measurement["flux"] == pytest.approx(row["values"]["Outlet volumetric flow (m³/s)"])

    section = sample_run(
        {
            "caseDirectory": str(case),
            "templateId": "custom",
            "runId": "fixture",
            "mode": "section",
            "timeId": "1",
            "sample": {
                "kind": "plane",
                "id": "shared-face",
                "label": "Shared face",
                "region": "default",
                "position": [1, 0.5, 0.5],
                "normal": [1, 0, 0],
                "units": "m",
                "field": {
                    "name": "T",
                    "label": "Temperature",
                    "unit": "K",
                    "components": 1,
                    "dimensions": [0, 0, 0, 1, 0, 0, 0],
                },
            },
        }
    )
    assert section["success"], section
    assert "measurements" not in section
    assert section["findings"][0]["code"] == "openfoam.plane-ambiguous"
