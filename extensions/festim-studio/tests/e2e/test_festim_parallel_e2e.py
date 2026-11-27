#!/usr/bin/env python3
"""End-to-end: serial vs ``mpirun -np 2`` behaviour for a 1D permeation case.

Per the upstream "Running in parallel" guidance: interior manifolds refuse
parallel runs (``initialise()`` raises), ``Profile1DExport`` collects only
the local rank's portion (silent truncation hazard), and derived-quantity
filenames are written by every rank, so the CSV holds duplicated rows while
the ``value`` attribute stays correct. This suite runs one serial case,
runs the same script under ``mpirun -np N`` when the launcher is available,
folds the duplicated CSV rows back to one canonical file, and asserts the
data and the export value match the serial run.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import csv
import os
import shutil
import subprocess
import sys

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


def _test_python() -> str:
    """Full-profile Python used to launch the mpirun script."""
    env_python = os.environ.get("NUKE_TEST_PYTHON")
    if env_python:
        sibling = os.path.join(os.path.dirname(env_python), "python")
        if os.path.isfile(sibling):
            return sibling
    return sys.executable


def _mpi_healthy() -> bool:
    """Probe mpirun + festim health once; PMI-fabric breakage counts as unavailable.

    Bare ``mpi4py`` imports succeed even when ``import festim`` aborts under
    ``mpirun`` in this container (the festim import initializes dolfinx MPI
    in a way the local PRTE fabric rejects), so probe with ``festim``.
    """
    mpirun = shutil.which("mpirun")
    if mpirun is None:
        return False
    try:
        probe = subprocess.run(
            [mpirun, "-np", "2", _test_python(), "-c", "import festim"],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except subprocess.TimeoutExpired:
        return False
    return probe.returncode == 0


def _model_script(csv_name: str) -> str:
    """Steady 1D permeation script printing the TotalVolume value."""
    return (
        "import numpy as np\n"
        "import festim as F\n"
        "vertices = [float(v) for v in np.linspace(0.0, 1.0, 21)]\n"
        "mesh = F.Mesh1D(vertices=vertices)\n"
        "volume = F.VolumeSubdomain1D(id=1, borders=[0.0, 1.0], material=F.Material(D_0=1.0, E_D=0.0))\n"
        "left = F.SurfaceSubdomain1D(id=2, x=0.0)\n"
        "right = F.SurfaceSubdomain1D(id=3, x=1.0)\n"
        "H = F.Species('H')\n"
        f"inventory = F.TotalVolume(field=H, volume=volume, filename={csv_name!r})\n"
        "model = F.HydrogenTransportProblem(\n"
        "    mesh=mesh, subdomains=[volume, left, right], species=[H],\n"
        "    boundary_conditions=[\n"
        "        F.FixedConcentrationBC(subdomain=left, value=1.0, species=H),\n"
        "        F.FixedConcentrationBC(subdomain=right, value=0.0, species=H),\n"
        "    ],\n"
        "    exports=[inventory], temperature=500,\n"
        "    settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),\n"
        ")\n"
        "model.show_progress_bar = False\n"
        "model.initialise()\n"
        "model.run()\n"
        "print('PAR_VALUE', inventory.value)\n"
    )


def _run_serial_and_parallel(tmp_path) -> tuple[float, str, str, str | None]:
    """Run the permeation script serially (in-process) and under mpirun.

    Returns ``(serial_value, serial_csv, parallel_csv_folded, parallel_value)``;
    the parallel pair is ``(None, None)`` when no ``mpirun`` is available.
    """
    import runpy

    festim = pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    del festim
    import festim_service

    script = tmp_path / "model.py"
    script.write_text(_model_script("inventory.csv"), encoding="utf-8")

    serial_dir = tmp_path / "serial"
    serial_dir.mkdir()
    serial_script = serial_dir / "model.py"
    shutil.copyfile(script, serial_script)
    cwd = os.getcwd()
    os.chdir(serial_dir)
    try:
        executed = runpy.run_path(str(serial_script), run_name="__main__")
    finally:
        os.chdir(cwd)
    serial_csv = (serial_dir / "inventory.csv").read_text(encoding="utf-8")
    serial_value = float(executed["inventory"].value)

    mpirun = shutil.which("mpirun")
    if mpirun is None or not _mpi_healthy():
        return serial_value, serial_csv, None, None

    par_dir = tmp_path / "parallel"
    par_dir.mkdir()
    par_script = par_dir / "model.py"
    shutil.copyfile(script, par_script)
    completed = subprocess.run(
        [mpirun, "-np", "2", _test_python(), str(par_script)],
        cwd=par_dir,
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert completed.returncode == 0, completed.stderr
    raw_csv = (par_dir / "inventory.csv").read_text(encoding="utf-8")
    folded, _removed = festim_service.fold_duplicate_csv_rows(raw_csv)
    parallel_value = None
    for line in completed.stdout.splitlines():
        if line.startswith("PAR_VALUE"):
            parallel_value = float(line.split()[-1])
    return serial_value, serial_csv, folded, parallel_value


def test_serial_vs_mpirun_csv_dedup_e2e(tmp_path) -> None:
    """Serial and mpirun runs agree once duplicated CSV rows are folded."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("mpi4py", reason="mpi4py is not installed in this environment")

    serial_value, serial_csv, parallel_csv, parallel_value = _run_serial_and_parallel(tmp_path)
    assert serial_csv.splitlines()[0].startswith("t(s)")
    assert serial_value == pytest.approx(0.5, abs=1e-8)
    if parallel_csv is None:
        pytest.skip("mpirun not available — serial-only coverage of this test")
    # MPI reductions differ in the last bit; compare the folded profile
    # numerically and require the same row count (duplicates folded).
    serial_rows = list(csv.reader(serial_csv.splitlines()))
    parallel_rows = list(csv.reader(parallel_csv.splitlines()))
    assert parallel_rows[0] == serial_rows[0]
    assert len(parallel_rows) == len(serial_rows)
    for serial_row, parallel_row in zip(serial_rows[1:], parallel_rows[1:], strict=True):
        assert len(parallel_row) == len(serial_row)
        for serial_cell, parallel_cell in zip(serial_row, parallel_row, strict=True):
            assert float(parallel_cell) == pytest.approx(float(serial_cell), rel=1e-12, abs=1e-15)
    assert parallel_value == pytest.approx(serial_value, abs=1e-8)


def _interior_manifold_script() -> str:
    """Interior-manifold script whose mpirun launch must refuse."""
    return (
        "import dolfinx\nimport numpy as np\nfrom mpi4py import MPI\n"
        "import festim as F\n"
        "mesh = dolfinx.mesh.create_unit_square(MPI.COMM_WORLD, 8, 8)\n"
        "bulk = F.VolumeSubdomain(id=1, material=F.Material(D_0=1.5, E_D=0.0), "
        "locator=lambda x: np.full_like(x[0], True, dtype=bool))\n"
        "gamma = F.VolumeSubdomain(id=3, material=F.Material(D_0=0.7, E_D=0.0), "
        "dim=1, locator=lambda x: np.isclose(x[0], 0.5))\n"
        "H_b = F.Species('H_b', subdomains=[bulk])\n"
        "H_g = F.Species('H_g', subdomains=[gamma])\n"
        "model = F.HydrogenTransportProblemDiscontinuous(mesh=F.Mesh(mesh), "
        "species=[H_b, H_g], subdomains=[bulk, gamma], temperature=500, "
        "settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False))\n"
        "model.initialise()\n"
    )


def _interior_manifold_state() -> dict:
    return {
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "vertices": [0, 0.5, 1],
                "meshDimension": 1,
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "volume", "dim": 0, "material": "W", "placement": "interior"},
            {"id": 3, "kind": "surface", "x": 0},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True, "subdomains": [1]}],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 1e20,
                "speciesId": 1,
            }
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [],
        "problemKind": "discontinuous",
    }


def test_interior_manifold_parallel_refusal_e2e(tmp_path) -> None:
    """Interior manifolds refuse serial-vs-mpirun launches (validator + solver)."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim_service

    refused = festim_service.run_case(
        {"state": _interior_manifold_state(), "mpi": {"processes": 2}}
    )
    assert refused["success"] is False
    assert "parallel" in str(refused["error"]).lower()

    mpirun = shutil.which("mpirun")
    if mpirun is None or not _mpi_healthy():
        pytest.skip("mpirun not available — validator-level refusal coverage only")
    script = tmp_path / "interior_manifold.py"
    script.write_text(_interior_manifold_script(), encoding="utf-8")
    completed = subprocess.run(
        [mpirun, "-np", "2", _test_python(), str(script)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert completed.returncode != 0
    assert (
        "interior" in (completed.stderr + completed.stdout).lower()
        or "parallel" in (completed.stderr + completed.stdout).lower()
    )


def test_profile1d_parallel_warning_e2e(tmp_path) -> None:
    """Serial profiles are full-length; parallel runs warn of truncation."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    import festim_service

    # Validator/rank-level gate: the parallel request warns about truncation.
    state = _interior_manifold_state()
    state["exports"] = [{"id": 1, "kind": "profile1d", "speciesId": 1, "subdomainId": 1}]
    del state["subdomains"][1]  # drop the manifold; keep the stage valid
    staged = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert staged["success"] is True
    assert any(
        finding.get("severity") == "warning" and "truncated" in finding.get("message", "")
        for finding in staged["findings"]
    )

    # In-process serial run: the profile spans every vertex of the mesh.
    script = tmp_path / "profile.py"
    script.write_text(
        "import numpy as np\n"
        "import festim as F\n"
        "vertices = [float(v) for v in np.linspace(0.0, 1.0, 21)]\n"
        "mesh = F.Mesh1D(vertices=vertices)\n"
        "volume = F.VolumeSubdomain1D(id=1, borders=[0.0, 1.0], material=F.Material(D_0=1.0, E_D=0.0))\n"
        "left = F.SurfaceSubdomain1D(id=2, x=0.0)\n"
        "right = F.SurfaceSubdomain1D(id=3, x=1.0)\n"
        "H = F.Species('H')\n"
        "profile = F.Profile1DExport(field=H)\n"
        "model = F.HydrogenTransportProblem(\n"
        "    mesh=mesh, subdomains=[volume, left, right], species=[H],\n"
        "    boundary_conditions=[\n"
        "        F.FixedConcentrationBC(subdomain=left, value=1.0, species=H),\n"
        "        F.FixedConcentrationBC(subdomain=right, value=0.0, species=H),\n"
        "    ],\n"
        "    exports=[profile], temperature=500,\n"
        "    settings=F.Settings(atol=1e-12, rtol=1e-12, transient=False),\n"
        ")\n"
        "model.show_progress_bar = False\n"
        "model.initialise()\n"
        "model.run()\n"
        "print('PAR_PROFILE_POINTS', len(profile.x))\n",
        encoding="utf-8",
    )
    import runpy

    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        executed = runpy.run_path(str(script), run_name="__main__")
    finally:
        os.chdir(cwd)
    assert len(executed["profile"].x) == 21
