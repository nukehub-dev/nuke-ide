# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Tests for the XDMF/VTKHDF/VTX time-series extractor and command.

``extract_xdmf_series`` mirrors the Exodus series JSON contract so the native
time slider can step field exports. These tests need only pytest + numpy:
``meshio``/``h5py``/``vtk`` are faked with ``sys.modules`` stubs and the
module-level ``HAS_*`` flags are forced per test, so the suite passes in the
minimal profile and never depends on ambient heavy packages.

Temporal XDMF is exercised through the manual XML reader with inline
``Format="XML"`` data items (the DOLFINx/FESTIM multi-grid layout), which
keeps a committed fixture small and companion-free.
"""

import argparse
import json
import sys
from types import ModuleType

import pytest

np = pytest.importorskip("numpy")

from nuke_viz.plugin import setup_parser_for_handler  # noqa: E402
from plugins.base.commands import xdmf as xdmf_cmds  # noqa: E402
from plugins.base.lib import xdmf  # noqa: E402


def _parse(handler, argv):
    """Build a real parser for the handler and parse argv with it."""
    parser = argparse.ArgumentParser()
    setup_parser_for_handler(handler, parser)
    return parser.parse_args(argv)


def _stderr_error(capsys):
    """Extract and JSON-decode the single {"error": ...} stderr line."""
    err = capsys.readouterr().err.strip()
    assert err.startswith('{"error"'), f"expected JSON error on stderr, got: {err!r}"
    return json.loads(err)["error"]


class _FakeCells:
    def __init__(self, cell_type, data):
        self.type = cell_type
        self.data = np.asarray(data, dtype=np.int64)


class _FakeMesh:
    pass


def _install_fake_meshio(monkeypatch, point_data=None):
    """Force meshio presence with a single-quad static mesh."""
    module = ModuleType("meshio")
    mesh = _FakeMesh()
    mesh.points = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]])
    mesh.cells = [_FakeCells("quad", [[0, 1, 2, 3]])]
    mesh.point_data = dict(point_data or {"H": np.array([1.0, 2.0, 3.0, 4.0])})
    mesh.cell_data = {}
    mesh.field_data = {}
    module.read = lambda path: mesh
    monkeypatch.setitem(sys.modules, "meshio", module)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", True)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    return mesh


def _install_no_h5py_access(monkeypatch):
    """Allow the manual reader path without touching an HDF5 companion."""
    module = ModuleType("h5py")

    def _no_hdf5(path, mode="r"):
        raise AssertionError("inline XDMF must not open an HDF5 companion")

    module.File = _no_hdf5
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)


def _temporal_xdmf_text():
    """DOLFINx-style geometry grid + out-of-order temporal collection."""
    return """<?xml version="1.0"?>
<Xdmf Version="3.0">
  <Domain>
    <Grid Name="mesh" GridType="Uniform">
      <Topology TopologyType="Quadrilateral" NumberOfElements="1">
        <DataItem Dimensions="1 4" NumberType="Int" Format="XML">0 1 2 3</DataItem>
      </Topology>
      <Geometry GeometryType="XY">
        <DataItem Dimensions="4 2" Format="XML">0 0 1 0 1 1 0 1</DataItem>
      </Geometry>
    </Grid>
    <Grid Name="H" GridType="Collection" CollectionType="Temporal">
      <Grid Name="H" GridType="Uniform">
        <Time Value="2.0" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="XML">40 30 20 10</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="H" GridType="Uniform">
        <Time Value="0.5" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="XML">1 2 3 4</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="H" GridType="Uniform">
        <Time Value="1.0" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="XML">10 20 30 40</DataItem>
        </Attribute>
      </Grid>
    </Grid>
  </Domain>
</Xdmf>
"""


def _write_temporal_xdmf(tmp_path):
    path = tmp_path / "field.xdmf"
    path.write_text(_temporal_xdmf_text())
    return path


# ---------------------------------------------------------------------------
# Series payloads
# ---------------------------------------------------------------------------


def test_static_file_has_one_step(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")

    series = xdmf.extract_xdmf_series(str(path), max_points=10)

    assert series["nSteps"] == 1
    assert [step["time"] for step in series["steps"]] == [0.0]
    assert series["steps"][0]["mesh"]["nNodes"] == 4
    assert series["steps"][0]["mesh"]["nElements"] == 1
    assert series["arrays"] == [{"name": "H", "location": "node", "range": [1.0, 4.0]}]
    assert series["steps"][0]["values"]["H"]["mean"] == pytest.approx(2.5)
    json.loads(json.dumps(series, default=xdmf.json_default))


def test_temporal_file_sorts_steps_and_keeps_species_values(tmp_path, monkeypatch):
    _install_no_h5py_access(monkeypatch)

    series = xdmf.extract_xdmf_series(str(_write_temporal_xdmf(tmp_path)))

    assert series["nSteps"] == 3
    assert [step["time"] for step in series["steps"]] == [0.5, 1.0, 2.0]
    assert [step["index"] for step in series["steps"]] == [0, 1, 2]
    # Each step carries the values written for its own time, not the latest
    # overlay from the static read.
    assert series["steps"][0]["values"]["H"]["samples"][0] == 1.0
    assert series["steps"][1]["values"]["H"]["samples"][0] == 10.0
    assert series["steps"][2]["values"]["H"]["samples"][0] == 40.0
    assert series["arrays"][0]["name"] == "H"
    assert series["arrays"][0]["range"] == [1.0, 40.0]


def test_max_steps_and_max_points_cap_the_payload(tmp_path, monkeypatch):
    _install_no_h5py_access(monkeypatch)

    series = xdmf.extract_xdmf_series(
        str(_write_temporal_xdmf(tmp_path)), max_steps=2, max_points=2
    )

    assert series["nSteps"] == 2
    assert [step["time"] for step in series["steps"]] == [0.5, 1.0]
    assert len(series["steps"][0]["mesh"]["nodes"]) == 2


def test_series_surface_triangulates_a_tetra_boundary():
    mesh = {
        "points": np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]),
        "cells": [(10, np.array([[0, 1, 2, 3]], dtype=np.int64))],
    }

    surface = xdmf._series_surface(mesh)

    assert surface is not None
    assert len(surface["positions"]) == 4
    assert len(surface["triangles"]) == 4
    assert {tuple(sorted(triangle)) for triangle in surface["triangles"]} == {
        (0, 1, 2),
        (0, 1, 3),
        (0, 2, 3),
        (1, 2, 3),
    }


def _disjoint_tet_mesh(count):
    """``count`` isolated tetrahedra (every face is a boundary face)."""
    points = np.zeros((4 * count, 3))
    points[:, 0] = np.arange(4 * count, dtype=float)
    cells = np.arange(4 * count, dtype=np.int64).reshape(count, 4)
    return {"points": points, "cells": [(10, cells)]}


def test_series_surface_excludes_shared_faces():
    mesh = {
        "points": np.array(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.0, 0.0, -1.0]]
        ),
        "cells": [(10, np.array([[0, 1, 2, 3], [0, 1, 2, 4]], dtype=np.int64))],
    }

    surface = xdmf._series_surface(mesh)

    assert surface is not None
    assert len(surface["triangles"]) == 6
    assert (0, 1, 2) not in {tuple(sorted(triangle)) for triangle in surface["triangles"]}


def test_series_surface_returns_none_past_the_triangle_cap():
    # 30k isolated tetrahedra -> 120k boundary triangles > 100k cap.
    assert xdmf._series_surface(_disjoint_tet_mesh(30_000)) is None


def test_series_surface_returns_none_past_the_node_cap():
    # 20k isolated tetrahedra -> 80k boundary triangles (under the triangle
    # cap) but 80k boundary nodes > 50k cap.
    assert xdmf._series_surface(_disjoint_tet_mesh(20_000)) is None


def test_series_surface_keeps_an_under_cap_boundary():
    # 10k isolated tetrahedra -> 40k boundary triangles / nodes, both under cap.
    surface = xdmf._series_surface(_disjoint_tet_mesh(10_000))

    assert surface is not None
    assert len(surface["triangles"]) == 40_000
    assert len(surface["positions"]) == 40_000


def test_series_surface_skips_non_tetrahedral_cells():
    mesh = {
        "points": np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]),
        "cells": [(5, np.array([[0, 1, 2]], dtype=np.int64))],
    }

    assert xdmf._series_surface(mesh) is None


def test_malformed_xml_raises_xdmf_error(tmp_path, monkeypatch):
    _install_no_h5py_access(monkeypatch)
    path = tmp_path / "broken.xdmf"
    path.write_text("<Xdmf><Domain><Grid")

    with pytest.raises(xdmf.XdmfError, match="Could not parse XDMF XML"):
        xdmf.extract_xdmf_series(str(path))


def test_malformed_vtkhdf_raises_xdmf_error(tmp_path, monkeypatch):
    module = ModuleType("h5py")

    def _boom(path, mode="r"):
        raise OSError("not an HDF5 file")

    module.File = _boom
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)

    path = tmp_path / "broken.vtkhdf"
    path.write_bytes(b"not-hdf5")

    with pytest.raises(xdmf.XdmfError, match="Could not open VTKHDF"):
        xdmf.extract_xdmf_series(str(path))


@pytest.mark.parametrize("suffix", [".txt", ".vtk", ".xdmf.bak"])
def test_unsupported_suffixes_are_rejected(tmp_path, suffix):
    path = tmp_path / f"field{suffix}"
    path.write_text("data")

    with pytest.raises(xdmf.XdmfError, match="Unsupported XDMF suffix"):
        xdmf.extract_xdmf_series(str(path))


def test_h5_checkpoint_suffix_names_restart_input(tmp_path):
    path = tmp_path / "checkpoint.h5"
    path.write_bytes(b"fake")

    with pytest.raises(xdmf.XdmfError, match="restart input"):
        xdmf.extract_xdmf_series(str(path))


@pytest.mark.parametrize("bad", [0, -1, True, "3", 2.5])
def test_option_bounds_are_validated_before_heavy_imports(tmp_path, monkeypatch, bad):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="max_steps"):
        xdmf.extract_xdmf_series(str(path), max_steps=bad)
    with pytest.raises(xdmf.XdmfError, match="max_points"):
        xdmf.extract_xdmf_series(str(path), max_points=bad)


def test_missing_xdmf_reader_names_meshio_and_h5py(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="Neither meshio nor h5py is installed"):
        xdmf.extract_xdmf_series(str(path))


def test_missing_vtkhdf_reader_names_h5py_and_vtk(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    path = tmp_path / "field.vtkhdf"
    path.write_bytes(b"fake")

    with pytest.raises(xdmf.XdmfError, match="Neither h5py nor vtk is installed"):
        xdmf.extract_xdmf_series(str(path))


def test_missing_vtx_reader_names_vtk(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    path = tmp_path / "field.bp"
    path.mkdir()

    with pytest.raises(xdmf.XdmfError, match="vtk is not installed"):
        xdmf.extract_xdmf_series(str(path))


# ---------------------------------------------------------------------------
# base.xdmf-series command (stderr JSON contract)
# ---------------------------------------------------------------------------


def test_command_missing_file(capsys):
    args = _parse(xdmf_cmds.cmd_xdmf_series, ["--file", "/no/such/field.xdmf"])

    assert xdmf_cmds.cmd_xdmf_series(args) == 1
    assert "not found" in _stderr_error(capsys)


def test_command_missing_deps_names_meshio(tmp_path, monkeypatch, capsys):
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    args = _parse(xdmf_cmds.cmd_xdmf_series, ["--file", str(path)])

    assert xdmf_cmds.cmd_xdmf_series(args) == 1
    assert "meshio" in _stderr_error(capsys)


def test_command_rejects_bad_option_bounds(tmp_path, monkeypatch, capsys):
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    _install_fake_meshio(monkeypatch)
    args = _parse(
        xdmf_cmds.cmd_xdmf_series,
        ["--file", str(path), "--max-steps", "0"],
    )

    assert xdmf_cmds.cmd_xdmf_series(args) == 1
    assert "max_steps" in _stderr_error(capsys)


def test_command_unsupported_suffix(tmp_path, capsys):
    path = tmp_path / "field.txt"
    path.write_text("data")
    args = _parse(xdmf_cmds.cmd_xdmf_series, ["--file", str(path)])

    assert xdmf_cmds.cmd_xdmf_series(args) == 1
    assert "Unsupported XDMF suffix" in _stderr_error(capsys)


def test_command_success_prints_series_json(tmp_path, monkeypatch, capsys):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    args = _parse(
        xdmf_cmds.cmd_xdmf_series,
        ["--file", str(path), "--max-steps", "2", "--max-points", "8"],
    )

    assert xdmf_cmds.cmd_xdmf_series(args) == 0
    payload = json.loads(capsys.readouterr().out.strip())
    assert payload["nSteps"] == 1
    assert payload["sourceFile"].endswith("field.xdmf")
    assert payload["steps"][0]["values"]["H"]["count"] == 4
    assert "error" not in payload


def test_command_file_argument_required():
    """--file is required; argparse aborts with SystemExit when missing."""
    parser = argparse.ArgumentParser()
    setup_parser_for_handler(xdmf_cmds.cmd_xdmf_series, parser)
    with pytest.raises(SystemExit) as excinfo:
        parser.parse_args([])
    assert excinfo.value.code == 2
