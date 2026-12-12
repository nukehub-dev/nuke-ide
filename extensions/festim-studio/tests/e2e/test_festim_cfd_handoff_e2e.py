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
"""End-to-end: OpenFOAM fields -> same-mesh FESTIM case -> generated run.

Full-profile path: the committed 2 x 2 x 2 channel case is copied to a
temporary directory, the CFD handoff preview reads U/T/nut/tritProd at
``t = 1 s``, apply writes the XDMF volume/facet pair and one HDF5 checkpoint,
and the returned state carries the mesh, volume/surface subdomains, advection
term, temperature checkpoint, particle-source checkpoint, material diffusivity
override, and ``cfd`` provenance. The generated ``model.py`` is executed and
must write ``hydrogen.vtkhdf`` plus the inventory/flux CSVs with finite values.
Re-import reuses the mesh id and replaces the CFD mappings.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import csv
import json
import math
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)

_FIXTURE_DIR = Path(__file__).parent / "assets" / "openfoam-channel"
_RUN_TIMEOUT_SECONDS = 300


def _require_profile() -> None:
    """Run the shared e2e gate (direct import with a local fallback)."""
    try:
        from conftest import require_e2e_profile

        require_e2e_profile()
        return
    except ImportError:
        pass
    if not os.environ.get("NUKE_TEST_PYTHON"):
        pytest.skip(
            "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment"
        )
    if os.environ.get("NUKE_E2E_FESTIM") != "1":
        pytest.skip("NUKE_E2E_FESTIM not set to 1 — FESTIM e2e is opt-in")


def _full_python() -> str:
    """Interpreter used to execute the generated model (the full FESTIM profile)."""
    return os.environ.get("NUKE_TEST_PYTHON") or sys.executable


def _copy_case(tmp_path: Path) -> Path:
    """Copy the committed case so the fixture is never written."""
    destination = tmp_path / "openfoam-channel"
    shutil.copytree(_FIXTURE_DIR, destination)
    return destination / "openfoam-channel.foam"


def _state() -> dict:
    """A target case with a mobile species and an Arrhenius material, no mesh."""
    return {
        "metadata": {"version": "0.1.0", "name": "CFD channel e2e"},
        "mesh": [],
        "subdomains": [],
        "materials": [{"id": 1, "name": "Channel material", "d0": 1e-7, "eD": 0.3}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "implicitSpecies": [],
        "traps": [],
        "reactions": [],
        "sources": [],
        "initialConditions": [],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 1,
                "speciesId": 1,
                "value": 1.0,
            },
            {"id": 2, "kind": "outflow", "subdomainId": 2, "speciesId": 1},
            {
                "id": 3,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "speciesId": 1,
                "value": 0.0,
            },
        ],
        "temperature": [],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 50,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "filename": "hydrogen.vtkhdf",
                "format": "vtkhdf",
            },
            {
                "id": 2,
                "kind": "TotalVolume",
                "speciesId": 1,
                "volumeId": 1,
                "filename": "inventory.csv",
            },
            {
                "id": 3,
                "kind": "SurfaceFlux",
                "speciesId": 1,
                "surfaceId": 2,
                "filename": "outlet_flux.csv",
            },
        ],
        "enclosures": [],
        "interfaces": [],
        "driftTerms": [],
        "heatProblem": [],
        "coupledProblem": [],
        "run": {"processes": 1},
    }


def _request(state: dict, case: Path, project_path: Path) -> dict:
    """The dialog's preview/apply request shape for the committed channel case."""
    return {
        "state": state,
        "projectPath": str(project_path),
        "foamFile": str(case),
        "sourceTime": 1.0,
        "fields": {
            "velocity": "U",
            "temperature": "T",
            "turbulentViscosity": "nut",
            "source": {
                "field": "tritProd",
                "kind": "particle",
                "name": "tritium_production",
                "unit": "1/m^3/s",
                # Keep the synthetic 1e17-1e18 source in an O(1) concentration range.
                "scale": 1e-18,
                "speciesId": 1,
                "volumeId": 1,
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


def _field_summary(result: dict, role: str) -> dict:
    summaries = {summary["role"]: summary for summary in result["fields"]}
    assert role in summaries, sorted(summaries)
    return summaries[role]


def _assert_finite_non_negative(summary: dict) -> None:
    for key in ("min", "max", "mean"):
        value = summary[key]
        assert value is not None and math.isfinite(value), (key, summary)
    assert summary["min"] >= 0, summary


def _read_csv_column(path: Path) -> list[float]:
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.reader(handle))
    assert len(rows) >= 2, rows
    assert rows[0][0] == "t(s)", rows[0]
    values = [float(row[1]) for row in rows[1:] if row]
    assert values, rows
    assert all(math.isfinite(value) for value in values), values
    return values


def _apply(cfd_handoff, case: Path, project_path: Path, state: dict | None = None) -> dict:
    result = cfd_handoff.apply_cfd_handoff(_request(state or _state(), case, project_path))
    assert result["success"] is True, result.get("error")
    return result


def _assert_imported_state(result: dict) -> None:
    """The returned state wires every imported field into the FESTIM case."""
    state = result["state"]
    mesh_file = result["meshFile"]
    facet_file = result["facetFile"]
    checkpoint_file = result["checkpointFile"]

    assert len(state["mesh"]) == 1
    mesh = state["mesh"][0]
    assert mesh["id"] == 1
    assert mesh["kind"] == "xdmf"
    assert mesh["coordinateSystem"] == "cartesian"
    assert mesh["meshDimension"] == 3
    assert mesh["meshName"] == "mesh"
    assert mesh["volumeMeshtagsName"] == "mesh_tags"
    assert mesh["surfaceMeshtagsName"] == "mesh_tags"
    assert mesh["volumeFile"] == mesh_file
    assert mesh["facetFile"] == facet_file
    assert not Path(mesh_file).is_absolute()
    assert not Path(facet_file).is_absolute()
    assert not Path(checkpoint_file).is_absolute()

    volume = next(entry for entry in state["subdomains"] if entry["kind"] == "volume")
    assert volume == {"id": 1, "kind": "volume", "name": "CFD volume", "materialId": 1}
    surfaces = {
        entry["id"]: entry["name"] for entry in state["subdomains"] if entry["kind"] == "surface"
    }
    assert surfaces == {1: "inlet", 2: "outlet", 3: "walls"}

    assert len(state["driftTerms"]) == 1
    term = state["driftTerms"][0]
    assert term["kind"] == "advection"
    assert term["speciesId"] == 1
    assert term["subdomainId"] == 1
    assert term["velocity"]["kind"] == "fem-function"
    assert term["velocity"]["checkpoint"] == {
        "filename": checkpoint_file,
        "name": "U",
        "timestamp": 0.0,
        "backend": "h5py",
        "meshId": 1,
    }

    assert state["temperature"] == [
        {
            "id": 1,
            "kind": "checkpoint",
            "file": checkpoint_file,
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
    assert source["scale"] == 1e-18
    assert source["checkpoint"] == {
        "filename": checkpoint_file,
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
        "filename": checkpoint_file,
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
    assert cfd["meshFile"] == mesh_file
    assert cfd["facetFile"] == facet_file
    assert cfd["checkpointFile"] == checkpoint_file
    assert cfd["fields"] == {
        "velocity": "U",
        "temperature": "T",
        "turbulentViscosity": "nut",
        "source": "tritium_production",
        "diffusivity": "D_eff",
    }
    assert cfd["source"]["kind"] == "particle"
    assert cfd["source"]["volumeId"] == 1
    assert cfd["diffusivity"] == {
        "materialId": 1,
        "speciesId": 1,
        "turbulentSchmidtNumber": 0.9,
        "stabilizationDelta": 0.5,
        "includeStabilization": True,
    }
    assert [patch["tag"] for patch in cfd["patches"]] == [1, 2, 3]
    assert [patch["name"] for patch in cfd["patches"]] == ["inlet", "outlet", "walls"]
    assert datetime.fromisoformat(cfd["importedAt"].replace("Z", "+00:00")).tzinfo is not None


def test_cfd_handoff_imports_fields_and_runs(tmp_path: Path) -> None:
    """Preview, apply, generate, and run the imported channel case end to end."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("foam2dolfinx", reason="foam2dolfinx is not installed in this environment")
    import cfd_handoff
    import festim_service
    import h5py
    import numpy as np

    case = _copy_case(tmp_path)
    project = tmp_path / "project"
    project_path = project / "cfd-channel.nuke-festim"
    request = _request(_state(), case, project_path)

    preview = cfd_handoff.preview_cfd_handoff(request)
    assert preview["success"] is True, preview.get("error")
    assert not project.exists(), "preview must not create the project directory"
    inspection = preview["inspection"]
    assert inspection["cellCount"] == 8
    assert inspection["cellType"] == "hexahedron"
    assert [patch["tag"] for patch in inspection["patches"]] == [1, 2, 3]
    assert "cfd.same-mesh" in {finding["code"] for finding in preview["findings"]}
    changed = {change["path"] for change in preview["changes"]}
    assert {"mesh.0", "subdomains", "driftTerms", "temperature.0", "sources", "cfd.0"} <= changed
    assert "materials.1.diffusivity" in changed
    for role in ("velocity", "temperature", "turbulentViscosity", "source"):
        summary = _field_summary(preview, role)
        assert summary["min"] is not None and math.isfinite(summary["min"]), summary
        assert summary["max"] is not None and math.isfinite(summary["max"]), summary
    _assert_finite_non_negative(_field_summary(preview, "diffusivity"))

    applied = _apply(cfd_handoff, case, project_path)
    mesh_file = project / applied["meshFile"]
    facet_file = project / applied["facetFile"]
    checkpoint_file = project / applied["checkpointFile"]
    assert mesh_file.is_file()
    assert facet_file.is_file()
    assert checkpoint_file.is_file()
    assert mesh_file.with_suffix(".h5").is_file()
    assert facet_file.with_suffix(".h5").is_file()
    assert not (project / "model.py").exists()
    assert not project_path.exists(), "apply must not save the project"
    _assert_imported_state(applied)
    _assert_finite_non_negative(_field_summary(applied, "diffusivity"))

    validated = festim_service.validate_case({"state": applied["state"]})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    generated = festim_service.generate_model_py({"state": applied["state"]})
    assert generated["success"] is True, generated.get("error")
    model_py = str(generated["modelPy"])
    assert "F.MeshFromXDMF(volume_file=" in model_py
    assert applied["meshFile"] in model_py
    assert applied["facetFile"] in model_py
    assert f"filename={applied['checkpointFile']!r}" in model_py
    assert (
        f"_festim_velocity_from_checkpoint(mesh.mesh, {applied['checkpointFile']!r}, 'U', 0.0"
        in model_py
    )
    assert "name='T'" in model_py
    assert "name='D_eff'" in model_py
    assert "name='tritium_production'" in model_py
    assert "F.read_function_from_file(" in model_py
    assert "cfd_D_eff = F.read_function_from_file(" in model_py
    assert "F.Material(D=cfd_D_eff" in model_py
    assert "F.AdvectionTerm(velocity=_festim_velocity_from_checkpoint(" in model_py
    assert "F.ParticleSource(value=F.read_function_from_file(" in model_py
    assert "F.OutflowBC(" in model_py
    assert "OpenFOAM" not in model_py
    assert "foam2dolfinx" not in model_py

    script_path = project / "model.py"
    script_path.write_text(model_py, encoding="utf-8")
    try:
        subprocess.run(
            [_full_python(), "model.py"],
            cwd=project,
            capture_output=True,
            text=True,
            timeout=_RUN_TIMEOUT_SECONDS,
            check=True,
        )
    except subprocess.CalledProcessError as failure:
        raise AssertionError(
            "The generated CFD case failed to run.\n"
            f"stdout:\n{failure.stdout[-4000:]}\nstderr:\n{failure.stderr[-4000:]}"
        ) from failure

    field_path = project / "hydrogen.vtkhdf"
    assert field_path.is_file(), "hydrogen.vtkhdf must be written"
    with h5py.File(field_path, "r") as handle:
        values = np.asarray(handle["VTKHDF/mesh/PointData/H"]).ravel()
    assert values.size > 0
    assert np.isfinite(values).all(), "concentration field must be finite"
    assert float(np.min(values)) > -1e-6, "concentration must stay non-negative"
    assert float(np.max(values)) > 0, "the source/inlet must reach the field"

    inventory = _read_csv_column(project / "inventory.csv")
    flux = _read_csv_column(project / "outlet_flux.csv")
    assert all(value >= 0 for value in inventory), inventory
    assert all(value >= 0 for value in flux), flux


def test_cfd_handoff_reimport_reuses_the_mesh(tmp_path: Path) -> None:
    """Re-import keeps the mesh id and replaces the CFD-owned mappings."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("foam2dolfinx", reason="foam2dolfinx is not installed in this environment")
    import cfd_handoff

    case = _copy_case(tmp_path)
    project = tmp_path / "project"
    project_path = project / "cfd-channel.nuke-festim"
    first = _apply(cfd_handoff, case, project_path)
    mesh_id = first["state"]["mesh"][0]["id"]

    request = _request(first["state"], case, project_path)
    request["sourceTime"] = 0.0
    request["fields"].pop("source")
    request["diffusivity"] = dict(
        request["diffusivity"],
        turbulentSchmidtNumber=1.2,
        includeStabilization=False,
    )
    second = cfd_handoff.apply_cfd_handoff(request)
    assert second["success"] is True, second.get("error")
    state = second["state"]

    assert len(state["mesh"]) == 1
    assert state["mesh"][0]["id"] == mesh_id
    assert len(state["cfd"]) == 1
    assert state["cfd"][0]["id"] == first["state"]["cfd"][0]["id"]
    assert state["cfd"][0]["sourceTime"] == 0.0
    assert "source" not in state["cfd"][0]
    assert "source" not in state["cfd"][0]["fields"]
    assert state["cfd"][0]["diffusivity"]["turbulentSchmidtNumber"] == 1.2
    assert state["cfd"][0]["diffusivity"]["includeStabilization"] is False
    assert state["sources"] == []
    assert len(state["driftTerms"]) == 1
    assert len(state["temperature"]) == 1
    assert (
        state["materials"][0]["diffusivity"]["checkpoint"]["filename"] == second["checkpointFile"]
    )
    assert "sources" in second["changedPaths"]
    assert (project / second["meshFile"]).is_file()
    assert (project / second["checkpointFile"]).is_file()
    assert json.loads(json.dumps(state))["cfd"][0]["fields"]["velocity"] == "U"
