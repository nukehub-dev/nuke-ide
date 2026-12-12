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
"""Custom case and external snapshot regressions."""

from __future__ import annotations

import csv
import json
import os
import re
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))

from ffn_fields import export_run_field, export_run_frame, list_run_fields  # noqa: E402
from ffn_service import run_case, run_case_stream
from openfoam_analysis import measure_run_patch, measure_surface_history
from openfoam_cht import cht_region_names, interface_history
from openfoam_custom import (
    _prepare_festim_overlay,
    build_custom_case,
    build_preview,
    inspect_external,
    inspect_gmsh,
    prepare_festim,
    sample_case,
    write_decomposition,
)
from openfoam_heating import map_block_heating
from openfoam_sampling import sample_run
from openfoam_tetra_heating import map_tetra_heating


def channel_state() -> dict:
    return {
        "kind": "custom",
        "solver": "icoFoam",
        "mesh": {"kind": "block", "size": [1, 0.1, 0.1], "cells": [10, 4, 4]},
        "patches": [
            {"name": "feed", "role": "inlet"},
            {"name": "drain", "role": "outlet"},
            {"name": "sides", "role": "wall"},
        ],
        "viscosity": 0.001,
        "initialVelocity": [0, 0, 0],
        "initialPressure": 0,
        "inletVelocity": [0.05, 0, 0],
        "outletPressure": 0,
        "endTime": 0.2,
        "deltaT": 0.01,
        "writeInterval": 0.1,
    }


def test_incomplete_draft_does_not_build(tmp_path):
    case = tmp_path / "case"
    with pytest.raises(ValueError, match="Choose icoFoam"):
        build_custom_case({"kind": "custom"}, case, tmp_path)
    assert not case.exists()


def test_heating_overlap_preserves_power_and_uses_cfd_cell_order():
    heating = {"dimensions": [2, 1, 1], "lower": [0, 0, 0], "upper": [3, 1, 1], "watts": [3, 9]}
    stats, density = map_block_heating(
        heating,
        [3, 1, 1],
        [3, 1, 1],
        [[2.5, 0.5, 0.5], [0.5, 0.5, 0.5], [1.5, 0.5, 0.5]],
        [1, 1, 1],
    )
    assert stats == {"sourceWatts": 12, "mappedWatts": 12, "coverage": 1, "cells": 3}
    assert density == pytest.approx([6, 2, 4])
    with pytest.raises(ValueError, match="cover the entire"):
        map_block_heating(heating, [2, 1, 1], [3, 1, 1])


def test_tetrahedral_heating_reports_power_outside_the_cfd_mesh():
    np = pytest.importorskip("numpy")
    pv = pytest.importorskip("pyvista")
    pytest.importorskip("scipy")
    vertices = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=float)
    mesh = pv.UnstructuredGrid(np.array([4, 0, 1, 2, 3]), np.array([10]), vertices)
    heating = {"lower": [0, 0, 0], "upper": [1, 1, 1], "dimensions": [2, 1, 1], "watts": [0, 6]}
    metrics, density = map_tetra_heating(heating, mesh)
    assert metrics["mappedWatts"] == pytest.approx(0.25)
    assert metrics["unmappedWatts"] == pytest.approx(5.75)
    assert density == pytest.approx([1.5])


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_HEATED") != "1", reason="Requires buoyantPimpleFoam."
)
def test_heated_channel_maps_power_balances_and_restarts(tmp_path):
    pytest.importorskip("pyvista")
    thermal = {
        "density": 1000,
        "heatCapacity": 4200,
        "conductivity": 0.6,
        "initialTemperature": 300,
        "inletTemperature": 300,
        "inletK": 1e-5,
        "inletOmega": 1,
        "powerDensity": 0,
    }
    state = {
        **channel_state(),
        "solver": "buoyantPimpleFoam",
        "mesh": {"kind": "block", "size": [0.2, 0.05, 0.05], "cells": [10, 4, 4]},
        "heating": {
            "dimensions": [2, 1, 1],
            "lower": [0, 0, 0],
            "upper": [0.2, 0.05, 0.05],
            "watts": [20, 80],
        },
        "thermal": thermal,
        "viscosity": 1e-6,
        "initialPressure": 100000,
        "outletPressure": 100000,
        "initialVelocity": [0.1, 0, 0],
        "inletVelocity": [0.1, 0, 0],
        "endTime": 0.1,
        "writeInterval": 0.05,
    }
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"state": state}))
    result = run_case({"projectFile": str(project)})
    assert result["success"], result
    case = tmp_path / "case"
    fields = list_run_fields({"caseDirectory": str(case), "templateId": "custom"})["regions"][0][
        "times"
    ][0]
    assert fields["id"] == "0.1"
    assert {"T", "U", "p", "nut"} <= {field["name"] for field in fields["fields"]}
    producer = {"project": "channel.nuke-openfoam", "runId": "heated", "timeId": "0.1"}
    handoff = prepare_festim(
        case,
        {
            "region": "default",
            "timeId": "0.1",
            "fieldOutputDirectory": str(tmp_path / "handoff"),
            "producer": producer,
        },
    )
    assert Path(handoff["foamFile"]).is_file()
    assert handoff["producer"] | producer == handoff["producer"]
    assert len(handoff["producer"]["meshSha256"]) == 64
    row = sample_case(
        case,
        {
            "inlet": "feed",
            "outlet": "drain",
            "fieldOutputDirectory": str(tmp_path / "fields"),
            "thermalBalance": {**thermal, "mappedPower": 100},
        },
    )["series"][-1]["values"]
    assert row["Added heat (W)"] == pytest.approx(100, rel=1e-6)
    assert row["drain outward mass flow (kg/s)"] > 0
    from openfoam_thermal_benchmark import measure_heat_budget

    budget = measure_heat_budget(
        case,
        {
            "timeId": "0.1",
            "fromTimeId": "0.05",
            "referenceTemperature": thermal["inletTemperature"],
        },
    )["thermalBudget"]
    boundaries = {entry["patch"]: entry for entry in budget["boundaries"]}
    assert boundaries["feed"]["write"]["id"] == "0.1"
    assert boundaries["drain"]["valueW"] == pytest.approx(-row["drain outward sensible heat (W)"])
    assert boundaries["sides"]["role"] == "insulated"
    assert boundaries["sides"]["valueW"] == 0
    assert budget["inventoryGaps"] == []
    assert len(budget["inventories"]) == 1
    assert result["cfdMetrics"]["time"] == 0.1
    assert result["cfdMetrics"]["peakTemperature"] > 300
    assert row["Bulk temperature rise (K)"] > 0
    assert abs(row["Net outward mass flow (kg/s)"]) < 1e-7
    assert abs(row["Sensible heat balance residual (W)"]) < 4
    retry = tmp_path / "retry"
    restarted_case = retry / "case"
    restarted_case.mkdir(parents=True)
    for name in ("0", "system", "constant", "0.1"):
        shutil.copytree(case / name, restarted_case / name)
    restarted_project = retry / "input.json"
    shutil.copyfile(project, restarted_project)
    result = run_case(
        {"projectFile": str(restarted_project), "restart": {"timeId": "0.1", "endTime": 0.2}}
    )
    assert result["success"], result
    assert (restarted_case / "0.2/T").is_file()
    assert not (case / "0.2").exists()


def test_festim_overlay_is_refreshed_without_accumulating(tmp_path):
    """One named overlay is refreshed in place; stale links and leaks are gone."""
    case = tmp_path / "case"
    (case / "constant").mkdir(parents=True)
    (case / "0").mkdir()
    (case / "stray.txt").write_text("not a directory", encoding="utf-8")
    directory = tmp_path / "fields"
    directory.mkdir()

    marker = _prepare_festim_overlay(case, directory)
    overlay = directory / "festim-overlay"
    assert marker == overlay / "source.foam"
    assert marker.is_file()
    assert (overlay / "constant").is_symlink()
    assert (overlay / "constant").resolve() == case / "constant"
    assert not (overlay / "stray.txt").exists()

    (case / "0").rmdir()
    (case / "system").mkdir()
    refreshed = _prepare_festim_overlay(case, directory)
    assert refreshed == marker
    assert [entry.name for entry in directory.iterdir()] == ["festim-overlay"]
    assert not (overlay / "0").is_symlink()
    assert (overlay / "system").resolve() == case / "system"

    # Unexpected real content is refused before anything is unlinked.
    unexpected = overlay / "unexpected.txt"
    unexpected.write_text("keep me", encoding="utf-8")
    with pytest.raises(ValueError, match="unexpected files"):
        _prepare_festim_overlay(case, directory)
    assert unexpected.read_text(encoding="utf-8") == "keep me"


def _make_overlay(handoff: Path, case: Path, *, age_seconds: float = 0) -> Path:
    overlay = handoff / "festim-overlay"
    overlay.mkdir(parents=True)
    (overlay / "constant").symlink_to(case / "constant", target_is_directory=True)
    marker = overlay / "source.foam"
    marker.touch()
    if age_seconds:
        import time

        old = time.time() - age_seconds
        os.utime(marker, (old, old))
    return overlay


def test_stale_sibling_overlay_cleanup_keeps_fresh_and_foreign(tmp_path):
    """Prepare removes only stale owned sibling overlays older than 24h."""
    case = tmp_path / "case"
    (case / "constant").mkdir(parents=True)
    directory = tmp_path / "fields"
    directory.mkdir()

    stale = _make_overlay(tmp_path / "old-fields", case, age_seconds=25 * 3600)
    fresh = _make_overlay(tmp_path / "new-fields", case)
    foreign = _make_overlay(tmp_path / "foreign-fields", case, age_seconds=25 * 3600)
    (foreign / "real.txt").write_text("keep me", encoding="utf-8")
    no_marker = tmp_path / "markerless-fields" / "festim-overlay"
    no_marker.mkdir(parents=True)
    (no_marker / "constant").symlink_to(case / "constant", target_is_directory=True)

    marker = _prepare_festim_overlay(case, directory)

    assert marker.is_file()
    assert not stale.exists(), "stale symlink-only overlay should be removed"
    assert (fresh / "source.foam").is_file(), "fresh overlay must be kept"
    assert (fresh / "constant").is_symlink()
    assert (foreign / "real.txt").read_text(encoding="utf-8") == "keep me"
    assert (foreign / "source.foam").is_file(), "mixed-content overlay must be kept"
    assert no_marker.exists(), "overlay without a marker is foreign and kept"
    assert (case / "constant").is_dir(), "symlink targets must never be deleted"


def test_external_export_never_writes_a_case_marker(tmp_path):
    pytest.importorskip("pyvista")
    source = Path(__file__).parents[3] / "festim-studio/tests/e2e/assets/openfoam-channel"
    case = tmp_path / "external"
    shutil.copytree(source, case)
    (case / "openfoam-channel.foam").unlink()
    before = {entry.relative_to(case): entry.stat().st_mtime_ns for entry in case.rglob("*")}
    request = {
        "caseDirectory": str(case),
        "templateId": "external",
        "fieldOutputDirectory": str(tmp_path / "fields"),
        "timeId": "1",
        "region": "default",
        "name": "T",
    }
    inventory = inspect_external(case)
    assert inventory["success"]
    assert {field["name"] for field in inventory["regions"][0]["times"][0]["fields"]} == {
        "U",
        "T",
        "nut",
        "tritProd",
    }
    assert export_run_field(request)["success"]
    prefill = Path(prepare_festim(case, request)["foamFile"])
    assert prefill.is_file() and prefill.is_relative_to(tmp_path / "fields")
    assert (prefill.parent / "constant").resolve() == case / "constant"
    assert before == {
        entry.relative_to(case): entry.stat().st_mtime_ns for entry in case.rglob("*")
    }
    (case / "1/nut").unlink()
    with pytest.raises(ValueError, match="saved nut"):
        prepare_festim(case, request)


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_CUSTOM") != "1", reason="Requires real custom OpenFOAM tools."
)
def test_authored_channel_solves_and_samples_physical_outlet_flow(tmp_path):
    pytest.importorskip("pyvista")
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"version": "0.1.0", "state": channel_state()}))
    result = run_case_stream({"projectFile": str(project)})
    assert result["success"], result
    case = tmp_path / "case"
    request = {
        "caseDirectory": str(case),
        "templateId": "custom",
        "region": "default",
        "timeId": "0.1",
    }
    fields = list_run_fields(request)
    assert [step["id"] for step in fields["regions"][0]["times"]] == ["0.2", "0.1"]
    assert export_run_field({**request, "name": "U"})["success"]
    p = export_run_field({**request, "name": "p"})
    assert p["success"], p
    series = sample_case(
        case, {"inlet": "feed", "outlet": "drain", "fieldOutputDirectory": str(tmp_path / "fields")}
    )
    assert len(series["series"]) == 2
    for row in series["series"]:
        assert row["values"]["Outlet volumetric flow (m³/s)"] == pytest.approx(0.0005, rel=1e-4)
        assert row["values"]["Pressure inlet minus outlet (m²/s²)"] > 0
    measurement = measure_run_patch(
        {
            "caseDirectory": str(case),
            "templateId": "custom",
            "region": "default",
            "patch": "drain",
            "timeId": "0.2",
            "name": "U",
        }
    )
    assert measurement["success"], measurement
    assert measurement["fluxMethod"] == "velocity-estimate"
    assert measurement["flux"] == pytest.approx(
        next(row for row in series["series"] if row["time"] == 0.2)["values"][
            "Outlet volumetric flow (m³/s)"
        ]
    )
    assert Path(series["csv"]).is_file()


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_CUSTOM") != "1", reason="Requires real custom OpenFOAM tools."
)
def test_saved_point_and_plane_recover_known_pressure_without_mutating_case(tmp_path):
    pyvista = pytest.importorskip("pyvista")
    state = {
        **channel_state(),
        "inletVelocity": [0, 0, 0],
        "initialPressure": 2,
        "outletPressure": 2,
    }
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"state": state}))
    run = run_case({"projectFile": str(project)})
    assert run["success"], run
    case = tmp_path / "case"
    before = {item: item.stat().st_mtime_ns for item in case.rglob("*")}
    field = next(
        field
        for field in list_run_fields({"caseDirectory": str(case), "templateId": "custom"})[
            "regions"
        ][0]["times"][0]["fields"]
        if field["name"] == "p"
    )
    point = {
        "kind": "point",
        "id": "channel-center",
        "label": "Channel center",
        "region": "default",
        "position": [51, 4, 4],
        "units": "cm",
        "field": field,
    }
    request = {"caseDirectory": str(case), "templateId": "custom", "runId": "test-attempt"}
    history = sample_run({**request, "sample": point, "mode": "history"})
    assert history["success"], history
    assert [row["timeId"] for row in history["rows"]] == ["0.1", "0.2"]
    assert [row["values"][0] for row in history["rows"]] == pytest.approx([2, 2])
    with Path(history["csv"]).open() as handle:
        first = next(csv.DictReader(handle))
    assert first["X (m)"] == "0.51"
    assert first["Time unit"] == "s"
    assert first["Written time"] == "0.1"
    assert first["Attempt"] == "test-attempt"
    assert first["Method"] == "containing-cell"
    assert float(first[f"p ({field['unit']})"]) == pytest.approx(2)
    selected = sample_run({**request, "sample": point, "mode": "history", "timeId": "0.2"})
    assert [row["timeId"] for row in selected["rows"]] == ["0.2"]
    assert not sample_run({**request, "sample": point, "mode": "history", "timeId": "0.20"})[
        "success"
    ]
    preview = sample_run({**request, "sample": point, "mode": "preview", "timeId": "0.1"})
    assert preview["success"], preview
    assert pyvista.read(preview["artifact"]).n_lines == 15
    outside = sample_run(
        {**request, "sample": {**point, "position": [51, 40, 4]}, "mode": "history"}
    )
    assert all(row["status"] == "outside-region" and "values" not in row for row in outside["rows"])

    plane = {**point, "kind": "plane", "normal": [2, 0, 0]}
    section = sample_run({**request, "sample": plane, "mode": "section", "timeId": "0.2"})
    assert section["success"], section
    cut = pyvista.read(section["artifact"])
    assert cut.n_cells == section["cellCount"] == 32
    assert cut.bounds == pytest.approx([0.51, 0.51, 0, 0.1, 0, 0.1])
    assert cut.cell_data["p"] == pytest.approx([2] * 32)
    with Path(section["csv"]).open() as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 32
    assert float(rows[0]["Cell X (m)"]) == pytest.approx(0.51)
    assert rows[0]["Normal X"] == "1.0"
    assert not sample_run({**request, "sample": plane, "mode": "preview", "timeId": "0.20"})[
        "success"
    ]
    assert before == {item: item.stat().st_mtime_ns for item in case.rglob("*")}

    meshes = set((tmp_path / "samples").glob("*.vtk"))
    plane_history = measure_surface_history({**request, "surface": plane})
    assert [row["timeId"] for row in plane_history["rows"]] == ["0.1", "0.2"]
    assert [row["area"] for row in plane_history["rows"]] == pytest.approx([0.01, 0.01])
    assert [row["areaWeightedMean"] for row in plane_history["rows"]] == pytest.approx([2, 2])
    assert all(row["fluxUnit"] == "m³/s" for row in plane_history["rows"])
    with Path(plane_history["csv"]).open() as handle:
        assert [row["Written time"] for row in csv.DictReader(handle)] == ["0.1", "0.2"]
    patch_history = measure_surface_history(
        {
            **request,
            "surface": {"kind": "patch", "patch": "drain", "region": "default", "field": field},
        }
    )
    assert [row["areaWeightedMean"] for row in patch_history["rows"]] == pytest.approx([2, 2])
    assert set((tmp_path / "samples").glob("*.vtk")) == meshes

    # Exercise the actual reader and writer on the same mesh at the same write.
    pressure = case / "0.2/p"
    source = pressure.read_text()
    frame_request = {
        **request,
        "regions": ["default"],
        "timeId": "0.2",
        "name": "p",
        "components": 1,
        "dimensions": field["dimensions"],
    }
    frames = []
    for value in (300, 300.0001):
        pressure.write_text(
            re.sub(
                r"internalField\s+nonuniform.*?;",
                f"internalField uniform {value};",
                source,
                count=1,
                flags=re.S,
            )
        )
        frame = export_run_frame(frame_request)
        assert frame["success"], frame
        frames.append((frame["orderedMeshId"], pyvista.read(frame["artifact"]).cell_data["p"][0]))
    assert frames[0][0] == frames[1][0]
    assert frames[1][1] - frames[0][1] == pytest.approx(0.0001, abs=1e-12)

    (case / "0.1/p").unlink()
    unavailable = sample_run({**request, "sample": point, "mode": "history"})
    assert [row["status"] for row in unavailable["rows"]] == ["unavailable-field", "sampled"]
    incomplete = measure_surface_history({**request, "surface": plane})
    assert [row["status"] for row in incomplete["rows"]] == ["unavailable", "measured"]
    assert "unavailable" in incomplete["rows"][0]["detail"]


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_CUSTOM") != "1", reason="Requires real custom OpenFOAM tools."
)
def test_named_gmsh_41_roundtrip_preserves_patches_and_units(tmp_path):
    gmsh = pytest.importorskip("gmsh")
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        volume = gmsh.model.occ.addBox(0, 0, 0, 100, 50, 50)
        gmsh.model.occ.synchronize()
        names: dict[str, list[int]] = {"inletCAD": [], "outletCAD": [], "wallCAD": []}
        for _, tag in gmsh.model.getEntities(2):
            x, _, _ = gmsh.model.occ.getCenterOfMass(2, tag)
            names["inletCAD" if x == 0 else "outletCAD" if x == 100 else "wallCAD"].append(tag)
        for name, tags in names.items():
            gmsh.model.setPhysicalName(2, gmsh.model.addPhysicalGroup(2, tags), name)
        gmsh.model.setPhysicalName(3, gmsh.model.addPhysicalGroup(3, [volume]), "fluid")
        gmsh.model.mesh.generate(3)
        gmsh.option.setNumber("Mesh.MshFileVersion", 4.1)
        gmsh.write(str(tmp_path / "channel.msh"))
    finally:
        gmsh.finalize()
    state = channel_state()
    state["mesh"] = {"kind": "gmsh", "file": "channel.msh", "units": "mm"}
    state["patches"] = [
        {"name": name, "role": role}
        for name, role in zip(names, ("inlet", "outlet", "wall"), strict=True)
    ]
    pyvista = pytest.importorskip("pyvista")
    inspection = inspect_gmsh(state, tmp_path, tmp_path / "builds")
    catalog = {patch["name"]: patch for patch in inspection["boundaries"]}
    assert set(catalog) == set(names)
    assert inspection["boundarySourceUnits"] == "mm"
    preview = pyvista.read(inspection["boundaryArtifact"])
    assert preview.bounds[1] == pytest.approx(0.1)
    assert set(preview.cell_data["boundaryId"]) == {patch["tag"] for patch in catalog.values()}
    for name, x in (("inletCAD", 0.0), ("outletCAD", 0.1)):
        patch = catalog[name]
        mask = preview.cell_data["boundaryId"] == patch["tag"]
        assert mask.sum() == patch["faces"]
        assert preview.extract_cells(mask).points[:, 0] == pytest.approx(x)
    state["mesh"]["revision"] = inspection["meshRevision"]
    rechecked = inspect_gmsh(state, tmp_path, tmp_path / "builds")
    assert rechecked["boundaries"] == inspection["boundaries"]
    assert rechecked["boundaryArtifact"] == inspection["boundaryArtifact"]
    built = build_custom_case(state, tmp_path / "case", tmp_path)
    assert "bounding box (0 0 0) (0.1 0.05 0.05)" in Path(built["log"]).read_text()
    assert {patch["name"]: patch["type"] for patch in built["patches"]} == {
        "inletCAD": "patch",
        "outletCAD": "patch",
        "wallCAD": "wall",
    }
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"version": "0.1.0", "state": state}))
    (tmp_path / "case").rename(tmp_path / "mesh-check")
    result = run_case({"projectFile": str(project)})
    assert result["success"], result
    source = tmp_path / "channel.msh"
    source.write_bytes(source.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="Read its patches again"):
        build_custom_case(state, tmp_path / "stale", tmp_path)


def conjugate_channel_state(ranks=1):
    return {
        **channel_state(),
        "solver": "chtMultiRegionFoam",
        "mesh": {"kind": "block", "size": [0.2, 0.05, 0.05], "cells": [10, 4, 4]},
        "thermal": {
            "density": 1000,
            "heatCapacity": 4200,
            "conductivity": 0.6,
            "initialTemperature": 300,
            "inletTemperature": 300,
            "inletK": 1e-5,
            "inletOmega": 1,
            "powerDensity": 20000,
        },
        "solidLayer": {
            "thickness": 0.01,
            "cells": 3,
            "density": 8000,
            "heatCapacity": 450,
            "conductivity": 80,
            "initialTemperature": 330,
            "exteriorTemperature": 330,
        },
        "viscosity": 1e-6,
        "initialPressure": 100000,
        "outletPressure": 100000,
        "initialVelocity": [0.1, 0, 0],
        "inletVelocity": [0.1, 0, 0],
        "endTime": 0.1,
        "writeInterval": 0.05,
        "processes": ranks,
    }


def test_cht_decomposition_writes_one_dict_per_discovered_region(tmp_path):
    case = tmp_path / "case"
    for region in ("coolantMesh", "coverMesh"):
        (case / "constant" / region / "polyMesh").mkdir(parents=True)
    (case / "constant/regionProperties").write_text(
        "regions (fluid (coolantMesh) solid (coverMesh));"
    )
    assert cht_region_names(case) == ["coolantMesh", "coverMesh"]

    write_decomposition(case, "chtMultiRegionFoam", 3)

    for relative in (
        "system/decomposeParDict",
        "system/coolantMesh/decomposeParDict",
        "system/coverMesh/decomposeParDict",
    ):
        text = (case / relative).read_text()
        assert "numberOfSubdomains 3;" in text
        assert "method simple;" in text
        assert "n (3 1 1)" in text
    assert not (case / "system/fluid/decomposeParDict").exists()
    assert not (case / "system/solid/decomposeParDict").exists()


def test_cht_decomposition_falls_back_to_fluid_and_solid_without_region_properties(tmp_path):
    case = tmp_path / "case"
    case.mkdir()

    write_decomposition(case, "chtMultiRegionFoam", 2)

    for region in ("fluid", "solid"):
        text = (case / f"system/{region}/decomposeParDict").read_text()
        assert "numberOfSubdomains 2;" in text
        assert "n (2 1 1)" in text


def test_single_region_decomposition_writes_only_the_top_level_dict(tmp_path):
    case = tmp_path / "case"
    case.mkdir()

    write_decomposition(case, "icoFoam", 4)

    assert "numberOfSubdomains 4;" in (case / "system/decomposeParDict").read_text()
    assert not (case / "system/fluid").exists()


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_CHT") != "1",
    reason="Requires OpenFOAM with conjugate heat transfer and MPI.",
)
@pytest.mark.parametrize("ranks", [1, 2])
def test_conjugate_channel_balances_heat_and_continues(tmp_path, ranks):
    state = conjugate_channel_state(ranks)
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"state": state}))
    result = run_case({"projectFile": str(project)})
    assert result["success"], result
    case = tmp_path / "case"
    assert all(
        "Mesh OK." in (case / f"log.checkMesh.{region}").read_text()
        for region in ("fluid", "solid")
    )
    inventory = list_run_fields({"caseDirectory": str(case), "templateId": "custom"})
    regions = {region["id"]: region["times"] for region in inventory["regions"]}
    assert set(regions) == {"fluid", "solid"}
    assert all(any(time["id"] == "0.1" for time in times) for times in regions.values())
    pyvista = pytest.importorskip("pyvista")
    if ranks == 1:
        preview = build_preview(state, tmp_path / "layer-preview", tmp_path)
        patches = {item["name"]: item for item in preview["boundaries"]}
        assert patches["fluid_to_solid"]["locked"]
        assert patches["fluid_to_solid"]["pair"] == {"region": "solid", "name": "solid_to_fluid"}
        assert patches["solid_to_fluid"]["pair"] == {"region": "fluid", "name": "fluid_to_solid"}
        assert patches["solidExterior"]["locked"]
        assert not patches["feed"]["locked"]
        surface = pyvista.read(preview["boundaryArtifact"])
        for name in ("fluid_to_solid", "solid_to_fluid"):
            tag = patches[name]["tag"]
            paired_surface = surface.extract_cells(surface.cell_data["boundaryId"] == tag)
            assert paired_surface.n_cells == 2 * patches[name]["faces"]
            assert paired_surface.points[:, 2] == pytest.approx(0.05)

    frame = {
        "caseDirectory": str(case),
        "templateId": "custom",
        "processes": ranks,
        "regions": ["fluid", "solid"],
        "components": 1,
        "dimensions": [0, 0, 0, 1, 0, 0, 0],
        "name": "T",
    }
    mesh_ids = set()
    for time in ("0.05", "0.1"):
        response = export_run_frame({**frame, "timeId": time})
        assert response["success"], response
        assert response["orderedMeshId"] and len(response["orderedMeshId"]) == 64
        mesh_ids.add(response["orderedMeshId"])
        dataset = pyvista.read(response["artifact"])
        assert dataset.n_cells == 280
        assert len(dataset.cell_data["T"]) == 280
        assert min(dataset.cell_data["T"]) < 310
        assert max(dataset.cell_data["T"]) > 320
        assert export_run_frame({**frame, "timeId": time})["artifact"] == response["artifact"]
    assert len(mesh_ids) == 1
    fluid_only = export_run_frame({**frame, "timeId": "0.1", "regions": ["fluid"]})
    assert fluid_only["success"] and fluid_only["orderedMeshId"] not in mesh_ids
    assert not export_run_frame({**frame, "timeId": "0.10"})["success"]
    assert not export_run_frame({**frame, "timeId": "0.1", "components": 3})["success"]
    series = interface_history(case)
    assert [row["time"] for row in series] == [0.05, 0.1]
    assert series[-1]["fluidWatts"] > 10
    assert series[-1]["fluidWatts"] == pytest.approx(-series[-1]["solidWatts"])
    from openfoam_thermal_benchmark import measure_heat_budget

    budget = measure_heat_budget(
        case,
        {
            "timeId": "0.1",
            "fromTimeId": "0.05",
            "referenceTemperature": state["thermal"]["inletTemperature"],
        },
    )["thermalBudget"]
    boundaries = {(entry["region"], entry["patch"]): entry for entry in budget["boundaries"]}
    assert boundaries["solid", "solidExterior"]["valueW"] > 0
    assert boundaries["fluid", "drain"]["valueW"] < 0
    assert boundaries["fluid", "sides"]["valueW"] == 0
    assert boundaries["fluid", "fluid_to_solid"]["valueW"] == pytest.approx(
        series[-1]["fluidWatts"]
    )
    assert budget["inventoryGaps"] == []
    assert {entry["region"] for entry in budget["inventories"]} == {"fluid", "solid"}
    sources = {entry["region"]: entry for entry in budget["sources"]}
    assert sources["fluid"]["valueW"] == pytest.approx(10)
    assert sources["solid"]["state"] == "zero"

    # The remote download layout contains only the reconstructed selected write.
    checkpoint = tmp_path / "download" / "case"
    for folder in ("constant", "0.1"):
        shutil.copytree(case / folder, checkpoint / folder)
    download = {**frame, "caseDirectory": str(checkpoint), "timeId": "0.1"}
    downloaded_fields = list_run_fields(download)["regions"]
    assert all([step["id"] for step in region["times"]] == ["0.1"] for region in downloaded_fields)
    downloaded_frame = export_run_frame(download)
    assert downloaded_frame["success"], downloaded_frame
    assert pyvista.read(downloaded_frame["artifact"]).n_cells == 280

    for region, z, expected in (
        ("fluid", 49, "sampled"),
        ("solid", 49, "outside-region"),
        ("solid", 51, "sampled"),
    ):
        sample = {
            "id": "interface-probe",
            "kind": "point",
            "label": "Near coupled interface",
            "region": region,
            "position": [110, 25, z],
            "units": "mm",
            "field": {"name": "T", "components": 1, "unit": "K", "dimensions": frame["dimensions"]},
        }
        measured = sample_run(
            {**download, "runId": "downloaded", "mode": "history", "sample": sample}
        )
        assert measured["success"], measured
        assert [(row["timeId"], row["status"]) for row in measured["rows"]] == [("0.1", expected)]
        if expected == "sampled":
            assert 300 < measured["rows"][0]["values"][0] < 330

    restart = tmp_path / "restart"
    for folder in ("0", "0.1", "constant", "system"):
        shutil.copytree(case / folder, restart / "case" / folder)
    restarted = restart / project.name
    shutil.copyfile(project, restarted)
    result = run_case({"projectFile": str(restarted), "restart": {"timeId": "0.1", "endTime": 0.2}})
    assert result["success"], result
    assert not (case / "0.2").exists()
    assert (restart / "case/0.2/fluid/T").is_file()
    assert (restart / "case/0.2/solid/T").is_file()
    assert interface_history(restart / "case")[-1]["imbalanceWatts"] == pytest.approx(0, abs=1e-7)


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_CAD") != "1",
    reason="Requires CAD Gmsh export and the OpenFOAM conjugate solver.",
)
@pytest.mark.parametrize("ranks", [1, 2])
def test_cad_conjugate_mesh_solves_and_checks_groups(tmp_path, monkeypatch, ranks):
    repository = Path(__file__).resolve().parents[4]
    monkeypatch.syspath_prepend(str(repository / "extensions/nuke-cad/python"))
    pytest.importorskip("build123d")
    gmsh = pytest.importorskip("gmsh")
    pytest.importorskip("pyvista")
    from geometry_service import build_document

    for suffix in ("nuke-cad", "regions.json"):
        shutil.copyfile(
            repository / f"tests/ui/fixtures/cad-conjugate-channel.{suffix}",
            tmp_path / f"channel.{suffix}",
        )
    source = tmp_path / "channel.nuke-cad"
    cad = build_document(str(source), export_mesh=True, export_dagmc=False, export_xdmf=False)
    assert cad["success"] and cad["meshSuccess"], cad.get("meshError")
    state = conjugate_channel_state(ranks)
    mesh = state["mesh"] = {
        "kind": "gmsh",
        "file": cad["meshPath"],
        "units": "mm",
        "origin": {"source": str(source), "units": "mm"},
    }
    catalog = inspect_gmsh(state, tmp_path)
    assert catalog["regionalGroups"]["volumes"] == ["coverVolume", "waterVolume"]
    assert "patches" not in catalog
    mesh["regional"] = {"fluid": "waterVolume", "solid": "coverVolume", "interface": "topCover"}
    with pytest.raises(ValueError, match="every shared"):
        inspect_gmsh(state, tmp_path)
    mesh["regional"]["interface"] = "contact"
    mesh["units"] = "m"
    with pytest.raises(ValueError, match="units must agree"):
        inspect_gmsh(state, tmp_path)
    mesh["units"] = "mm"
    inspection = inspect_gmsh(state, tmp_path, tmp_path / "builds")
    boundary = {row["name"]: row for row in inspection["boundaries"]}
    assert boundary["fluid_to_solid"]["faces"] == boundary["solid_to_fluid"]["faces"] > 0
    assert boundary["topCover"]["locked"] and not boundary["feed"]["locked"]
    state["patches"] = [
        {"name": row["name"], "role": {"feed": "inlet", "exit": "outlet"}.get(row["name"], "wall")}
        for row in inspection["patches"]
    ]
    mesh["revision"] = inspection["meshRevision"]
    project = tmp_path / "input.json"
    project.write_text(json.dumps({"state": state}))
    case = tmp_path / "case"
    result = run_case({"projectFile": str(project)})
    assert result["success"], result
    if ranks > 1:
        for region in ("fluid", "solid"):
            text = (case / f"system/{region}/decomposeParDict").read_text()
            assert f"numberOfSubdomains {ranks};" in text
        assert (case / "log.decomposePar").is_file()
        assert (case / "log.reconstructPar").is_file()
        assert not list(case.glob("processor*"))
    heat = interface_history(case)
    assert [row["time"] for row in heat] == [0.05, 0.1]
    # Reference for this CAD geometry, material setup and 0.1 s write with v2606.
    assert heat[-1]["fluidWatts"] == pytest.approx(50.74, abs=2.5)
    assert heat[-1]["fluidWatts"] == pytest.approx(-heat[-1]["solidWatts"], abs=1e-6)
    assert all((case / "0.1" / region / "T").is_file() for region in ("fluid", "solid"))
    readback = list_run_fields({"caseDirectory": str(case), "templateId": "custom"})
    assert {region["id"] for region in readback["regions"]} == {"fluid", "solid"}

    changed = tmp_path / "changed.msh"
    changed.write_bytes(Path(mesh["file"]).read_bytes() + b"\n")
    with pytest.raises(ValueError, match="Read the named patches again"):
        build_custom_case(
            {**state, "mesh": {**mesh, "file": str(changed)}}, tmp_path / "stale", tmp_path
        )

    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.open(mesh["file"])
        gmsh.model.mesh.setOrder(2)
        high_order = tmp_path / "quadratic.msh"
        gmsh.write(str(high_order))
        gmsh.clear()
        gmsh.open(mesh["file"])
        gmsh.model.mesh.reverse(gmsh.model.getEntities(3)[:1])
        inverted = tmp_path / "inverted.msh"
        gmsh.write(str(inverted))
        gmsh.clear()
        gmsh.open(mesh["file"])
        gmsh.model.removePhysicalGroups(gmsh.model.getPhysicalGroups(3)[:1])
        missing = tmp_path / "missing-volume.msh"
        gmsh.write(str(missing))
    finally:
        gmsh.finalize()
    for invalid, message in (
        (high_order, "first-order tetrahedra"),
        (inverted, "inverted or degenerate"),
        (missing, "exactly two named volume"),
    ):
        with pytest.raises(ValueError, match=message):
            inspect_gmsh({**state, "mesh": {**mesh, "file": str(invalid)}}, tmp_path)
