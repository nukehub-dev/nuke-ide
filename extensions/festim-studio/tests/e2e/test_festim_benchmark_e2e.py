#!/usr/bin/env python3
"""End-to-end: first-wall tile benchmark matches its committed reference curve.

The fixture is the committed ``first-wall-benchmark`` template state
(``assets/first-wall-benchmark.nuke-festim``); the TypeScript template test
keeps it in sync with ``buildFestimProjectTemplate``. This test copies the
bundled XDMF pair, emits ``model.py`` through the same Python run-path
generator the dashboard uses, runs it, and compares the armour inventory CSV
with ``assets/first-wall-benchmark-inventory.csv``.

Reference environment: FESTIM 2.2 (``festim-dev/FESTIM@01f90bb2``), DOLFINx
0.11, P1 elements, ``atol = 100``, ``rtol = 1e-10``, a fixed 0.5 s step, and a
serial run. Tolerance: 2% relative per inventory sample with an absolute floor
of ``1e3`` atoms.

Gates:
    NUKE_TEST_PYTHON              Full-dependency Python environment.
    NUKE_E2E_FESTIM=1             Opt in to real FESTIM runs.
    NUKE_FESTIM_BENCHMARK_UPDATE=1 Rewrite the reference from this run.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import csv
import json
import math
import os
import shutil
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)

_ASSET_DIR = Path(__file__).resolve().parent / "assets"
_PROJECT_PATH = _ASSET_DIR / "first-wall-benchmark.nuke-festim"
_REFERENCE_PATH = _ASSET_DIR / "first-wall-benchmark-inventory.csv"
_MESH_SOURCE = Path(__file__).resolve().parents[2] / "resources" / "cad-component-3d"

_RELATIVE_TOLERANCE = 0.02
_ABSOLUTE_FLOOR = 1e3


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


def _read_csv(path: Path) -> tuple[list[str], list[list[float]]]:
    """Read a FESTIM derived-quantity CSV (one header row, numeric cells)."""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.reader(handle))
    return rows[0], [[float(cell) for cell in row] for row in rows[1:] if row]


def test_first_wall_benchmark_matches_reference(tmp_path: Path) -> None:
    """The benchmark runs and stays inside the documented inventory tolerance."""
    _require_profile()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")
    pytest.importorskip("dolfinx", reason="DOLFINx is not installed in this environment")
    pytest.importorskip("h5py", reason="h5py is not installed in this environment")
    import festim_service

    project = json.loads(_PROJECT_PATH.read_text(encoding="utf-8"))
    state = project["state"]

    mesh_directory = tmp_path / "mesh"
    mesh_directory.mkdir()
    for name in ("volume.xdmf", "volume.h5", "facet.xdmf", "facet.h5"):
        shutil.copy2(_MESH_SOURCE / name, mesh_directory / name)
    mesh = state["mesh"][0]
    mesh["volumeFile"] = str((mesh_directory / "volume.xdmf").resolve())
    mesh["facetFile"] = str((mesh_directory / "facet.xdmf").resolve())

    inventory_path = (tmp_path / "benchmark_armour_inventory.csv").resolve()
    flux_path = (tmp_path / "benchmark_front_flux.csv").resolve()
    for export in state["exports"]:
        export["filename"] = str(inventory_path if export["kind"] == "TotalVolume" else flux_path)

    generated = festim_service.generate_model_py({"state": state})
    assert generated["success"] is True
    model_py = str(generated["modelPy"])
    assert "F.MeshFromXDMF" in model_py
    assert "F.InitialConcentration" in model_py
    assert "F.TotalVolume" in model_py
    assert "F.SurfaceFlux" in model_py

    script_path = tmp_path / "model.py"
    script_path.write_text(model_py, encoding="utf-8")

    import runpy

    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        runpy.run_path(str(script_path), run_name="__main__")
    finally:
        os.chdir(cwd)

    assert inventory_path.is_file()
    assert flux_path.is_file()

    actual_header, actual_rows = _read_csv(inventory_path)
    if os.environ.get("NUKE_FESTIM_BENCHMARK_UPDATE") == "1":
        shutil.copyfile(inventory_path, _REFERENCE_PATH)

    reference_header, reference_rows = _read_csv(_REFERENCE_PATH)
    assert actual_header == reference_header
    assert len(actual_rows) == len(reference_rows)
    for reference, actual in zip(reference_rows, actual_rows, strict=True):
        assert actual[0] == pytest.approx(reference[0], abs=1e-9)
        allowed = _RELATIVE_TOLERANCE * max(abs(reference[1]), _ABSOLUTE_FLOOR)
        assert abs(actual[1] - reference[1]) <= allowed, f"inventory at t={reference[0]} s"

    flux_header, flux_rows = _read_csv(flux_path)
    assert flux_header[0] == "t(s)"
    assert len(flux_rows) == len(actual_rows)
    assert all(math.isfinite(value) and value >= 0 for _, value in flux_rows)
    assert max(value for _, value in flux_rows) > 0
