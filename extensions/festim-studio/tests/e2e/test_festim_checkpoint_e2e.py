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
"""End-to-end: checkpoint restart and visualisation-format refusal.

Shapes:
    * codegen shape: a state whose initial condition and temperature import a
      checkpoint emits ``F.read_function_from_file`` with ``filename``, ``name``,
      ``timestamp``, ``mesh``, and ``backend``;
    * checkpoint-restart equality: a steady 1D solution is written with
      ``format="checkpoint"`` (h5py backend), read back with
      ``read_function_from_file(mesh=new_mesh.mesh)`` onto a *different*
      (refined) mesh, and the restarted solution matches the original profile;
    * visualisation refusal: a checkpoint import whose source format is a
      visualisation format (VTX / VTKHDF / XDMF) is refused with the dofmap
      explanation, both by the validator and at read time.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import csv
import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)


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


def _checkpoint_state(tmp_path: Path) -> dict:
    """A permeation state that restarts its concentration from a checkpoint."""
    vertices = [float(value) for value in [i / 50 for i in range(51)]]
    return {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": vertices}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1.0, "eD": 0.0}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "initialConditions": [
            {
                "id": 1,
                "kind": "concentration",
                "volumeId": 1,
                "speciesId": 1,
                "checkpoint": {
                    "filename": str(tmp_path / "state.h5"),
                    "name": "H",
                    "timestamp": 0,
                    "backend": "h5py",
                    "family": "P",
                    "order": 1,
                    "meshId": 1,
                },
            }
        ],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 2,
                "value": 1.0,
                "speciesId": 1,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 0.0,
                "speciesId": 1,
            },
        ],
        "temperature": [
            {
                "id": 2,
                "kind": "checkpoint",
                "file": str(tmp_path / "heat.bp"),
                "checkpointName": "f",
                "checkpointTimestamp": 0,
                "checkpointBackend": "adios2",
                "checkpointFamily": "P",
                "checkpointOrder": 1,
                "checkpointMeshId": 1,
            }
        ],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [],
    }


def test_checkpoint_codegen_shape() -> None:
    """Generation emits read_function_from_file with filename, name, mesh, and backend."""
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    del festim
    import festim_service

    state = _checkpoint_state(Path("/tmp"))
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "read_function_from_file" in model_py
    assert "filename=" in model_py
    assert "backend='h5py'" in model_py
    assert "backend='adios2'" in model_py
    assert "mesh=mesh.mesh" in model_py
    assert 'name="H"' in model_py or "name='H'" in model_py
    assert model_py.index("read_function_from_file") < model_py.index("HydrogenTransportProblem")


def _solve_steady(tmp_path: Path, n_vertices: int, filename: str):
    """Solve the linear steady permeation problem and return (solution x, c)."""
    import festim as F
    import numpy as np

    mesh = F.Mesh1D(vertices=np.linspace(0, 1, n_vertices))
    mat = F.Material(D_0=1.0, E_D=0.0)
    vol = F.VolumeSubdomain1D(id=1, borders=[0, 1], material=mat)
    left = F.SurfaceSubdomain1D(id=1, x=0)
    right = F.SurfaceSubdomain1D(id=2, x=1)
    hydrogen = F.Species("H", mobile=True)
    model = F.HydrogenTransportProblem(
        mesh=mesh,
        subdomains=[vol, left, right],
        species=[hydrogen],
        boundary_conditions=[
            F.FixedConcentrationBC(subdomain=left, value=1.0, species=hydrogen),
            F.FixedConcentrationBC(subdomain=right, value=0.0, species=hydrogen),
        ],
        temperature=500,
        settings=F.Settings(atol=1e-11, rtol=1e-11, transient=False),
        exports=[
            F.SpeciesExport(
                filename=str(tmp_path / filename),
                field=[hydrogen],
                subdomain=vol,
                format="checkpoint",
                backend="h5py",
            ),
        ],
    )
    model.initialise()
    model.run()
    assert hydrogen.post_processing_solution is not None
    return mesh


def test_checkpoint_restart_on_new_mesh_e2e(tmp_path: Path) -> None:
    """Restart on a refined mesh reproduces the exact linear profile.

    The checkpoint is written on a coarse mesh (51 nodes) and read back with
    ``mesh=new_mesh.mesh`` onto a refined mesh (101 nodes); the interpolated
    function must match ``1 - x`` nodewise within the P1 interpolation error.
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")

    import festim as F
    import numpy as np

    mesh = _solve_steady(tmp_path, 51, "state.h5")
    assert (tmp_path / "state.h5").is_file()
    del mesh

    refined_mesh = F.Mesh1D(vertices=np.linspace(0, 1, 101))
    restarted = F.read_function_from_file(
        filename=str(tmp_path / "state.h5"),
        name="H",
        timestamp=0,
        family="P",
        order=1,
        mesh=refined_mesh.mesh,
        backend="h5py",
    )
    assert restarted is not None
    refined_x = np.array(refined_mesh.mesh.geometry.x).copy()
    refined_c = np.array(restarted.x.array)
    pairs = list(zip(refined_x[:, 0].tolist(), refined_c.tolist(), strict=True))
    assert pairs
    for x_value, c_value in pairs:
        exact = 1.0 - x_value
        assert abs(c_value - exact) < 5e-3, (x_value, c_value, exact)


def test_generated_model_restart_on_new_mesh_e2e(tmp_path: Path) -> None:
    """The state/codegen path restarts a checkpoint written on a coarse mesh.

    The checkpoint is written on 51 nodes, then a generated ``model.py`` with a
    101-node mesh and the checkpoint initial condition is executed as a short
    transient (FESTIM refuses initial conditions in a steady solve); the
    inventory CSV must reproduce the linear profile integral (0.5).
    """
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim_service

    _solve_steady(tmp_path, 51, "state.h5")
    assert (tmp_path / "state.h5").is_file()

    state = _checkpoint_state(tmp_path)
    state["mesh"][0]["vertices"] = [i / 100 for i in range(101)]
    state["temperature"] = [{"id": 1, "kind": "constant", "value": 500}]
    state["initialConditions"][0]["checkpoint"]["filename"] = str(tmp_path / "state.h5")
    # The checkpoint is the exact steady profile, so one short transient step
    # preserves the profile while exercising the restart path.
    state["settings"] = {
        "atol": 1e-10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 1e-3,
        "elementDegree": 1,
        "stepsize": {"initialValue": 1e-3},
    }
    state["exports"] = [
        {"id": 1, "kind": "TotalVolume", "speciesId": 1, "filename": "restart_inventory.csv"}
    ]
    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    script = tmp_path / "model.py"
    script.write_text(str(generated["modelPy"]), encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, str(script)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    with (tmp_path / "restart_inventory.csv").open(encoding="utf-8") as handle:
        rows = list(csv.reader(handle))
    assert len(rows) >= 2
    value = float(rows[-1][1])
    assert abs(value - 0.5) < 5e-3, value


def test_viz_format_read_back_refused_e2e(tmp_path: Path) -> None:
    """Visualisation files cannot be read back; validators refuse them first.

    The validator rejects a checkpoint source in a visualisation format with
    the dofmap explanation, and ``read_function_from_file`` itself refuses an
    unknown (visualisation) backend at read time.
    """
    _require_profile()
    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("io4dolfinx", reason="io4dolfinx is not installed in this environment")
    import festim_service

    state = _checkpoint_state(tmp_path)
    state["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {"filename": str(tmp_path / "field.vtkhdf"), "backend": "adios2"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    messages = [str(finding.get("message", "")) for finding in result.get("findings", [])]
    assert any("interpolated onto mesh nodes" in message for message in messages)

    with pytest.raises(ValueError, match="Unknown backend"):
        festim.read_function_from_file(
            filename=str(tmp_path / "field.vtkhdf"),
            name="H",
            timestamp=0,
            backend="vtx",
        )
