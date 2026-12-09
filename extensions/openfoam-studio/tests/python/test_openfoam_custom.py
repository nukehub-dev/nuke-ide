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

import json
import os
import shutil
from pathlib import Path

import pytest
from ffn_fields import export_run_field, list_run_fields
from ffn_service import run_case, run_case_stream
from openfoam_custom import (
    build_custom_case,
    inspect_external,
    inspect_gmsh,
    prepare_festim,
    sample_case,
)
from openfoam_heating import map_block_heating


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
    with pytest.raises(ValueError, match="Choose icoFoam or buoyantPimpleFoam"):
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
    assert Path(
        prepare_festim(
            case,
            {
                "region": "default",
                "timeId": "0.1",
                "fieldOutputDirectory": str(tmp_path / "handoff"),
            },
        )["foamFile"]
    ).is_file()
    row = sample_case(
        case,
        {
            "inlet": "feed",
            "outlet": "drain",
            "fieldOutputDirectory": str(tmp_path / "fields"),
            "thermalBalance": {**thermal, "mappedPower": 100},
        },
    )["series"][-1]["values"]
    assert row["Added heat (W)"] == 100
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
    assert Path(series["csv"]).is_file()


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
    assert {patch["name"] for patch in inspect_gmsh(state, tmp_path)["patches"]} == set(names)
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
