# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Tests for the headless XDMF/VTKHDF/VTX reader.

``plugins.base.lib.xdmf`` reads XDMF/VTKHDF/VTX field exports via
``meshio`` or ``h5py`` and writes legacy ASCII ``.vtk`` for the native
viewer; ``extract_xdmf_series`` mirrors the Exodus series JSON shape.
These tests need only pytest + numpy: both reader backends and ``vtk``
are faked with ``sys.modules`` stubs, and dependency-absence guards force
the absence via the module-level ``HAS_*`` flags so they pass in both
dependency profiles. The ``base.convert-xdmf`` command handler reports
errors as JSON on stderr with exit code 1 (base-plugin contract).
"""

import argparse
import json
import os
import sys
from pathlib import Path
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


# ---------------------------------------------------------------------------
# Fake HDF5 tree (h5py-compatible surface used by the reader)
# ---------------------------------------------------------------------------


class _FakeDataset:
    """Minimal HDF5 dataset stub (slicing + shape only)."""

    def __init__(self, array):
        self._array = np.asarray(array)

    @property
    def shape(self):
        return self._array.shape

    def __getitem__(self, key):
        return self._array[key]


class _FakeGroup:
    """Minimal HDF5 group stub (children + attrs only)."""

    def __init__(self, children=None, attrs=None):
        self._children = dict(children or {})
        self.attrs = dict(attrs or {})

    def __getitem__(self, key):
        node = self
        for part in str(key).strip("/").split("/"):
            node = node._children[part]
        return node

    def __contains__(self, key):
        return key in self._children

    def keys(self):
        return list(self._children.keys())


class _FakeFile:
    """Minimal HDF5 file stub (root group + close)."""

    def __init__(self, children, attrs=None):
        self._group = _FakeGroup(children)
        self.attrs = dict(attrs or {})

    def __getitem__(self, key):
        return self._group[key]

    def __contains__(self, key):
        return key in self._group

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def close(self):
        pass


def _vtkhdf_block(points, types=(5,), point_h=None, times=None, cells=None):
    """One VTKHDF UnstructuredGrid block group (latest step by default)."""
    points = np.asarray(points, dtype=float)
    n_points = len(points)
    if cells is None:
        cells = [[0, 1, 2]]
    offsets = [0]
    connectivity: list[int] = []
    for cell in cells:
        connectivity.extend(int(value) for value in cell)
        offsets.append(len(connectivity))
    n_cells = len(cells)
    if times is None:
        times = [0.0]
    n_steps = len(times)
    if n_steps > 1:
        stacked_points = np.tile(points, (n_steps, 1))
        counts = [n_points] * n_steps
        point_offsets = [i * n_points for i in range(n_steps)]
    else:
        stacked_points = points
        counts = [n_points] * n_steps
        point_offsets = [0]
    if point_h is None:
        point_h = np.arange(n_points, dtype=float)
    point_h = np.asarray(point_h, dtype=float)
    if n_steps > 1 and point_h.shape[0] == n_points:
        point_h = (
            np.tile(point_h, n_steps)
            + np.arange(n_steps)[:, None].repeat(n_points, axis=1).ravel() * 0
        )
        # Tile values so step 1 differs from step 0 (series test).
        point_h = np.concatenate(
            [point_h[i * n_points : (i + 1) * n_points] + float(i) for i in range(n_steps)]
        )
    offsets_group = _FakeGroup(
        {
            "Values": _FakeDataset(np.asarray(times, dtype=float)),
            "PointOffsets": _FakeDataset(np.asarray(point_offsets, dtype=np.int64)),
            "CellOffsets": _FakeDataset(np.zeros(n_steps, dtype=np.int64)),
            "ConnectivityIdOffsets": _FakeDataset(np.zeros(n_steps, dtype=np.int64)),
            "PointDataOffsets": _FakeGroup(
                {"H": _FakeDataset(np.asarray(point_offsets, dtype=np.int64))}
            ),
            "CellDataOffsets": _FakeGroup({}),
        }
    )
    return _FakeGroup(
        {
            "NumberOfPoints": _FakeDataset(np.asarray(counts, dtype=np.int64)),
            "Points": _FakeDataset(stacked_points),
            "NumberOfCells": _FakeDataset(np.asarray([n_cells], dtype=np.int64)),
            "NumberOfConnectivityIds": _FakeDataset(
                np.asarray([len(connectivity)], dtype=np.int64)
            ),
            "Offsets": _FakeDataset(np.asarray(offsets, dtype=np.int64)),
            "Connectivity": _FakeDataset(np.asarray(connectivity, dtype=np.int64)),
            "Types": _FakeDataset(np.asarray(types, dtype=np.uint8)),
            "PointData": _FakeGroup({"H": _FakeDataset(point_h)}),
            "Steps": offsets_group,
        },
        attrs={"Type": "UnstructuredGrid"},
    )


def _install_fake_h5py(monkeypatch, blocks):
    """Force h5py presence with a canned VTKHDF layout."""
    root = _FakeGroup(blocks, attrs={"Type": "MultiBlockDataSet"})
    module = ModuleType("h5py")
    module.File = lambda path, mode="r": _FakeFile({"VTKHDF": root})
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    return module


def _install_fake_meshio(monkeypatch, points=None, cell_type="quad", point_data=None):
    """Force the meshio reader with a single-cell stub mesh."""
    module = ModuleType("meshio")
    if points is None:
        points = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]])

    class _Cells:
        def __init__(self, cell_type, data):
            self.type = cell_type
            self.data = data

    class _Mesh:
        pass

    mesh = _Mesh()
    mesh.points = points
    mesh.cells = [_Cells(cell_type, np.array([[0, 1, 2, 3]]))]
    mesh.point_data = dict(point_data or {"H": np.array([1.0, 2.0, 3.0, 4.0])})
    mesh.cell_data = {}
    mesh.field_data = {}
    if points.shape[0] != 4:
        mesh.cells = [_Cells("triangle", np.array([[0, 1, 2]]))]
    module.read = lambda path: mesh
    monkeypatch.setitem(sys.modules, "meshio", module)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", True)
    return module


class _FakeVtkArray:
    def __init__(self, values):
        self.values = values
        self._name = ""

    def SetName(self, name):
        self._name = str(name)

    def GetName(self):
        return self._name


class _FakeDataAttrs:
    def __init__(self):
        self.arrays = []

    def AddArray(self, array):
        self.arrays.append(array)

    def GetNumberOfArrays(self):
        return len(self.arrays)


class _FakePoints:
    def __init__(self):
        self.data = None

    def SetData(self, values):
        self.data = values


class _FakeCellArray:
    def __init__(self):
        self.cells = []

    def InsertNextCell(self, n, ids):
        self.cells.append(list(ids))

    def GetNumberOfCells(self):
        return len(self.cells)

    def SetCells(self, n, offsets, connectivity):
        self.cells = [("bulk", n)]

    def ImportLegacyFormat(self, legacy):
        values = [int(value) for value in np.asarray(legacy.values).ravel()]
        cells = []
        index = 0
        while index < len(values):
            width = values[index]
            index += 1
            cells.append(values[index : index + width])
            index += width
        self.cells = cells


class _FakePolyData:
    def __init__(self):
        self.points = None
        self.verts = None
        self.lines = None
        self.polys = None

    def SetPoints(self, points):
        self.points = points

    def SetVerts(self, cells):
        self.verts = cells

    def SetLines(self, cells):
        self.lines = cells

    def SetPolys(self, cells):
        self.polys = cells

    def GetPointData(self):
        return _FakeDataAttrs()

    def GetCellData(self):
        return _FakeDataAttrs()


class _FakeUnstructuredGrid:
    def __init__(self):
        self.points = None

    def SetPoints(self, points):
        self.points = points

    def SetCells(self, types, cells):
        self.types = types
        self.cells = cells

    def GetPointData(self):
        return _FakeDataAttrs()

    def GetCellData(self):
        return _FakeDataAttrs()


class _FakeWriter:
    instances = []

    def __init__(self):
        self.filename = None
        self.ascii = False
        self.dataset = None
        _FakeWriter.instances.append(self)

    def SetFileTypeToASCII(self):
        self.ascii = True

    def SetInputData(self, dataset):
        self.dataset = dataset

    def SetFileName(self, filename):
        self.filename = filename

    def Write(self):
        Path(self.filename).write_text(
            "# vtk DataFile Version 3.0\ntitle\nASCII\nDATASET POLYDATA\n"
        )


def _install_fake_vtk(monkeypatch):
    """Force vtk presence with recording writer stubs."""
    _FakeWriter.instances = []
    module = ModuleType("vtk")
    module.VTK_DOUBLE = 11
    module.VTK_ID_TYPE = 11
    module.VTK_UNSIGNED_CHAR = 3
    module.vtkPoints = _FakePoints
    module.vtkPolyData = _FakePolyData
    module.vtkUnstructuredGrid = _FakeUnstructuredGrid
    module.vtkCellArray = _FakeCellArray
    module.vtkDataSetWriter = _FakeWriter
    numpy_support = ModuleType("vtk.util.numpy_support")
    numpy_support.numpy_to_vtk = lambda values, deep=True, array_type=None: _FakeVtkArray(values)
    numpy_support.vtk_to_numpy = lambda array: np.asarray(array.values)
    util = ModuleType("vtk.util")
    util.numpy_support = numpy_support
    module.util = util
    monkeypatch.setitem(sys.modules, "vtk", module)
    monkeypatch.setitem(sys.modules, "vtk.util", util)
    monkeypatch.setitem(sys.modules, "vtk.util.numpy_support", numpy_support)
    monkeypatch.setattr(xdmf, "HAS_VTK", True)
    return module


def _write_vtkhdf_file(tmp_path, suffix=".vtkhdf"):
    path = tmp_path / f"out{suffix}"
    path.write_bytes(b"fake-vtkhdf")
    return str(path)


# ---------------------------------------------------------------------------
# Validators (no heavy dependency required — validated first)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["", None, 0, 123, True])
def test_require_xdmf_path_rejects_non_strings(bad):
    with pytest.raises(xdmf.XdmfError, match="invalid XDMF"):
        xdmf._require_xdmf_path(bad)


def test_require_xdmf_path_missing(tmp_path):
    with pytest.raises(xdmf.XdmfError, match="not found"):
        xdmf._require_xdmf_path(str(tmp_path / "nope.xdmf"))


def test_require_xdmf_path_rejects_checkpoint(tmp_path):
    other = tmp_path / "state.h5"
    other.write_bytes(b"fake")
    with pytest.raises(xdmf.XdmfError, match="restart input"):
        xdmf._require_xdmf_path(str(other))


def test_require_xdmf_path_rejects_unknown_suffix(tmp_path):
    other = tmp_path / "model.h5m"
    other.write_bytes(b"fake")
    with pytest.raises(xdmf.XdmfError, match="suffix"):
        xdmf._require_xdmf_path(str(other))


def test_require_xdmf_path_accepts_vtx_directory(tmp_path):
    vtx_dir = tmp_path / "out.bp"
    vtx_dir.mkdir()
    assert xdmf._require_xdmf_path(str(vtx_dir)) == vtx_dir


def test_detect_format():
    assert xdmf._detect_format(Path("a.xdmf")) == "xdmf"
    assert xdmf._detect_format(Path("a.xmf")) == "xdmf"
    assert xdmf._detect_format(Path("a.vtkhdf")) == "vtkhdf"
    assert xdmf._detect_format(Path("a.bp")) == "vtx"


@pytest.mark.parametrize("bad", [0, -2, True, "3", 2.5])
def test_require_max_steps_rejects(bad):
    with pytest.raises(xdmf.XdmfError, match="max_steps"):
        xdmf._require_max_steps(bad)


def test_require_max_steps_accepts():
    assert xdmf._require_max_steps(None) is None
    assert xdmf._require_max_steps(4) == 4


@pytest.mark.parametrize("bad", [0, -1, True, "8", 2.5, None])
def test_require_max_points_rejects(bad):
    with pytest.raises(xdmf.XdmfError, match="max_points"):
        xdmf._require_max_points(bad)


# ---------------------------------------------------------------------------
# Pure math helpers (numpy only)
# ---------------------------------------------------------------------------


def test_decimate_indices_keeps_endpoints():
    idx = xdmf.decimate_indices(101, 11)
    assert len(idx) <= 11
    assert idx[0] == 0
    assert idx[-1] == 100
    assert len(set(idx.tolist())) == len(idx)


def test_summarize_values_stats_and_samples():
    summary = xdmf.summarize_values(np.array([1.0, 2.0, 3.0, 4.0]), max_samples=2)
    assert summary["min"] == 1.0
    assert summary["max"] == 4.0
    assert summary["mean"] == pytest.approx(2.5)
    assert summary["count"] == 4
    assert summary["samples"] == [1.0, 4.0]


# ---------------------------------------------------------------------------
# Backend guards
# ---------------------------------------------------------------------------


def test_require_reader_names_missing_deps(monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    with pytest.raises(xdmf.XdmfError, match="meshio.*h5py"):
        xdmf._require_xdmf_reader("xdmf")
    with pytest.raises(xdmf.XdmfError, match="h5py.*vtk"):
        xdmf._require_xdmf_reader("vtkhdf")
    with pytest.raises(xdmf.XdmfError, match="vtk"):
        xdmf._require_xdmf_reader("vtx")


def test_extract_validates_before_backend(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    with pytest.raises(xdmf.XdmfError, match="not found"):
        xdmf.extract_xdmf_series(str(tmp_path / "nope.xdmf"))


def test_convert_missing_backend_names_deps(tmp_path, monkeypatch):
    path = tmp_path / "out.xdmf"
    path.write_text("<xdmf/>")
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    with pytest.raises(xdmf.XdmfError, match="meshio.*h5py"):
        xdmf.convert_xdmf_to_vtk(str(path))


# ---------------------------------------------------------------------------
# VTKHDF path (faked h5py)
# ---------------------------------------------------------------------------


def test_vtkhdf_single_block_keeps_species_names(tmp_path, monkeypatch):
    blocks = {
        "subdomain_1": _vtkhdf_block(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
            point_h=[10.0, 20.0, 30.0, 40.0],
        )
    }
    _install_fake_h5py(monkeypatch, blocks)
    _install_fake_vtk(monkeypatch)
    result = xdmf.convert_xdmf_to_vtk(
        _write_vtkhdf_file(tmp_path), output_dir=str(tmp_path / "out")
    )
    assert result["format"] == "vtkhdf"
    assert result["scalar_names"] == ["H"]
    assert result["blocks"] == [{"name": "subdomain_1", "count": 1}]
    assert result["num_nodes"] == 4
    assert result["num_elements"] == 1
    assert Path(result["vtk_path"]).read_text().startswith("# vtk DataFile")
    (writer,) = _FakeWriter.instances
    assert writer.ascii


def test_vtkhdf_lagrange_tetrahedron_maps_to_legacy_tetra(tmp_path, monkeypatch):
    """DOLFINx/io4dolfinx write VTK_LAGRANGE_TETRAHEDRON (71) for linear tets."""
    blocks = {
        "mesh": _vtkhdf_block(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            types=(71,),
            cells=[[0, 1, 2, 3]],
            point_h=[1.0, 2.0, 3.0, 4.0],
        )
    }
    _install_fake_h5py(monkeypatch, blocks)
    _install_fake_vtk(monkeypatch)
    result = xdmf.convert_xdmf_to_vtk(
        _write_vtkhdf_file(tmp_path), output_dir=str(tmp_path / "out")
    )
    assert result["num_elements"] == 1
    (writer,) = _FakeWriter.instances
    assert writer.dataset.types.values.tolist() == [10]
    assert writer.dataset.cells.cells == [[0, 1, 2, 3]]


def test_vtkhdf_multiblock_merges_blocks(tmp_path, monkeypatch):
    blocks = {
        "subdomain_1": _vtkhdf_block(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
            point_h=[1.0, 2.0, 3.0, 4.0],
        ),
        "subdomain_2": _vtkhdf_block(
            [[2.0, 0.0, 0.0], [3.0, 0.0, 0.0], [3.0, 1.0, 0.0], [2.0, 1.0, 0.0]],
            point_h=[5.0, 6.0, 7.0, 8.0],
        ),
    }
    _install_fake_h5py(monkeypatch, blocks)
    _install_fake_vtk(monkeypatch)
    result = xdmf.convert_xdmf_to_vtk(
        _write_vtkhdf_file(tmp_path), output_dir=str(tmp_path / "out")
    )
    assert [b["name"] for b in result["blocks"]] == ["subdomain_1", "subdomain_2"]
    assert result["num_nodes"] == 8
    assert result["num_elements"] == 2
    assert result["scalar_names"] == ["H"]


def test_vtkhdf_temporal_uses_latest_step(tmp_path, monkeypatch):
    blocks = {
        "mesh": _vtkhdf_block(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
            point_h=[1.0, 2.0, 3.0, 4.0],
            times=[0.0, 1.0],
        )
    }
    _install_fake_h5py(monkeypatch, blocks)
    series = xdmf.extract_xdmf_series(_write_vtkhdf_file(tmp_path))
    assert series["nSteps"] == 2
    assert [s["time"] for s in series["steps"]] == [0.0, 1.0]
    first_values = series["steps"][0]["values"]["H"]
    last_values = series["steps"][1]["values"]["H"]
    assert last_values["min"] > first_values["min"]
    assert series["arrays"][0]["name"] == "H"
    assert series["arrays"][0]["location"] == "node"
    assert series["steps"][0]["mesh"]["nNodes"] == 4
    json.loads(json.dumps(series, default=xdmf.json_default))


def test_vtkhdf_open_failure(tmp_path, monkeypatch):
    module = ModuleType("h5py")

    def _boom(path, mode="r"):
        raise OSError("not an HDF5 file")

    module.File = _boom
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    with pytest.raises(xdmf.XdmfError, match="Could not open"):
        xdmf.extract_xdmf_series(_write_vtkhdf_file(tmp_path))


# ---------------------------------------------------------------------------
# XDMF path (faked meshio)
# ---------------------------------------------------------------------------


def test_xdmf_meshio_keeps_species_names(tmp_path, monkeypatch):
    _install_fake_meshio(
        monkeypatch,
        point_data={"H": np.array([1.0, 2.0, 3.0, 4.0]), "T": np.array([5.0, 6.0, 7.0, 8.0])},
    )
    _install_fake_vtk(monkeypatch)
    path = tmp_path / "out.xdmf"
    path.write_text("<xdmf/>")
    result = xdmf.convert_xdmf_to_vtk(str(path), output_dir=str(tmp_path / "out"))
    assert result["format"] == "xdmf"
    assert sorted(result["scalar_names"]) == ["H", "T"]
    assert result["num_nodes"] == 4


def test_xdmf_falls_back_when_meshio_rejects_multigrid(tmp_path, monkeypatch):
    """DOLFINx/FESTIM write a geometry grid plus a temporal collection.

    meshio rejects that layout by raising ``SystemExit``; the reader must fall
    back to the manual XML+HDF5 path and keep the latest temporal step.
    """
    path = tmp_path / "temperature.xdmf"
    path.write_text(
        """<?xml version="1.0"?>
<Xdmf Version="3.0">
  <Domain>
    <Grid Name="mesh" GridType="Uniform">
      <Topology TopologyType="Tetrahedron" NumberOfElements="1" NodesPerElement="4">
        <DataItem Dimensions="1 4" NumberType="Int" Format="HDF">temperature.h5:/Mesh/mesh/topology</DataItem>
      </Topology>
      <Geometry GeometryType="XYZ">
        <DataItem Dimensions="4 3" Format="HDF">temperature.h5:/Mesh/mesh/geometry</DataItem>
      </Geometry>
    </Grid>
    <Grid Name="f" GridType="Collection" CollectionType="Temporal">
      <Grid Name="f" GridType="Uniform">
        <Time Value="1.0" />
        <Attribute Name="f" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">temperature.h5:/Function/f/1</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="f" GridType="Uniform">
        <Time Value="2.0" />
        <Attribute Name="f" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">temperature.h5:/Function/f/2</DataItem>
        </Attribute>
      </Grid>
    </Grid>
  </Domain>
</Xdmf>
"""
    )
    (tmp_path / "temperature.h5").write_bytes(b"fake companion")
    companion = _FakeFile(
        {
            "Mesh": _FakeGroup(
                {
                    "mesh": _FakeGroup(
                        {
                            "topology": _FakeDataset(np.array([[0, 1, 2, 3]], dtype=np.int64)),
                            "geometry": _FakeDataset(
                                np.array(
                                    [
                                        [0.0, 0.0, 0.0],
                                        [1.0, 0.0, 0.0],
                                        [0.0, 1.0, 0.0],
                                        [0.0, 0.0, 1.0],
                                    ]
                                )
                            ),
                        }
                    )
                }
            ),
            "Function": _FakeGroup(
                {
                    "f": _FakeGroup(
                        {
                            "0": _FakeDataset(np.array([1.0, 2.0, 3.0, 4.0])),
                            "1": _FakeDataset(np.array([5.0, 6.0, 7.0, 8.0])),
                            "2": _FakeDataset(np.array([9.0, 10.0, 11.0, 12.0])),
                        }
                    )
                }
            ),
        }
    )
    h5py = ModuleType("h5py")
    h5py.File = lambda source, mode="r": companion
    monkeypatch.setitem(sys.modules, "h5py", h5py)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    meshio = ModuleType("meshio")

    def _reject(source):
        raise SystemExit(1)

    meshio.read = _reject
    monkeypatch.setitem(sys.modules, "meshio", meshio)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", True)

    data = xdmf._read_xdmf(path)
    assert data["points"].shape == (4, 3)
    assert data["cells"][0][0] == 10
    assert data["point_data"]["f"].tolist() == [9.0, 10.0, 11.0, 12.0]
    assert data["times"] == [1.0, 2.0]

    _install_fake_vtk(monkeypatch)
    result = xdmf.convert_xdmf_to_vtk(str(path), output_dir=str(tmp_path / "out"))
    assert result["num_nodes"] == 4
    assert result["num_elements"] == 1
    assert result["scalar_names"] == ["f"]
    assert result["times"] == [1.0, 2.0]


# ---------------------------------------------------------------------------
# Cache + writer selection (fake vtk)
# ---------------------------------------------------------------------------


def test_get_cache_path_key_changes(tmp_path):
    path = tmp_path / "mesh.xdmf"
    path.write_text("<xdmf/>")
    cache_dir = str(tmp_path / "cache")
    first, exists = xdmf.get_cache_path(str(path), cache_dir)
    assert not exists
    same, _ = xdmf.get_cache_path(str(path), cache_dir)
    assert same == first
    path.write_text("<xdmf/> bigger")
    grown, _ = xdmf.get_cache_path(str(path), cache_dir)
    assert grown != first
    stat = path.stat()
    os.utime(path, (stat.st_atime, stat.st_mtime + 10))
    touched, _ = xdmf.get_cache_path(str(path), cache_dir)
    assert touched != grown


def test_convert_cached_hit_skips_conversion(tmp_path, monkeypatch):
    path = tmp_path / "mesh.xdmf"
    path.write_text("<xdmf/>")
    cache_dir = str(tmp_path / "cache")
    cache_path, _ = xdmf.get_cache_path(str(path), cache_dir)
    Path(cache_path).write_text("cached vtk")

    def _boom(*args, **kwargs):
        raise AssertionError("conversion must not run on a cache hit")

    monkeypatch.setattr(xdmf, "convert_xdmf_to_vtk", _boom)
    result = xdmf.convert_xdmf_to_vtk_cached(str(path), cache_dir=cache_dir)
    assert result["vtk_path"] == cache_path
    assert result["from_cache"] is True
    assert result["num_nodes"] == 0


def test_writer_forces_ascii_and_polydata(tmp_path, monkeypatch):
    _install_fake_vtk(monkeypatch)
    mesh = {
        "points": np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]),
        "cells": [(5, np.array([[0, 1, 2]]))],
        "point_data": {"H": np.array([1.0, 2.0, 3.0])},
        "cell_data": {},
    }
    out = xdmf._write_legacy_vtk(mesh, tmp_path / "out.vtk")
    (writer,) = _FakeWriter.instances
    assert writer.ascii
    assert isinstance(writer.dataset, _FakePolyData)
    assert out.read_text().startswith("# vtk DataFile")


def test_writer_uses_unstructured_for_volumes(tmp_path, monkeypatch):
    _install_fake_vtk(monkeypatch)
    mesh = {
        "points": np.zeros((4, 3)),
        "cells": [(10, np.array([[0, 1, 2, 3]]))],
        "point_data": {},
        "cell_data": {},
    }
    xdmf._write_legacy_vtk(mesh, tmp_path / "out.vtk")
    (writer,) = _FakeWriter.instances
    assert isinstance(writer.dataset, _FakeUnstructuredGrid)
    assert writer.dataset.types.values.tolist() == [10]
    assert writer.dataset.cells.cells == [[0, 1, 2, 3]]


# ---------------------------------------------------------------------------
# base.convert-xdmf command (stderr JSON contract)
# ---------------------------------------------------------------------------


def test_command_missing_file(capsys):
    args = _parse(xdmf_cmds.cmd_convert_xdmf, ["--file", "/no/such/out.xdmf"])
    assert xdmf_cmds.cmd_convert_xdmf(args) == 1
    assert _stderr_error(capsys)


def test_command_missing_deps(tmp_path, monkeypatch, capsys):
    path = tmp_path / "out.xdmf"
    path.write_text("<xdmf/>")
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    args = _parse(xdmf_cmds.cmd_convert_xdmf, ["--file", str(path)])
    assert xdmf_cmds.cmd_convert_xdmf(args) == 1
    assert "meshio" in _stderr_error(capsys)


def test_command_success_stdout_json(tmp_path, monkeypatch, capsys):
    path = tmp_path / "out.xdmf"
    path.write_text("<xdmf/>")
    monkeypatch.setattr(
        xdmf,
        "convert_xdmf_to_vtk_cached",
        lambda file_path, use_cache=True: {
            "vtk_path": "/tmp/out.vtk",
            "from_cache": False,
            "num_nodes": 4,
            "num_elements": 1,
            "format": "xdmf",
            "blocks": [{"name": "mesh", "count": 1}],
            "scalar_names": ["H"],
            "times": [0.0],
            "n_steps": 1,
        },
    )
    args = _parse(xdmf_cmds.cmd_convert_xdmf, ["--file", str(path)])
    assert xdmf_cmds.cmd_convert_xdmf(args) == 0
    payload = json.loads(capsys.readouterr().out.strip())
    assert payload["vtk_path"] == "/tmp/out.vtk"
    assert payload["scalar_names"] == ["H"]
    assert "error" not in payload


def test_command_file_argument_required():
    """--file is required; argparse aborts with SystemExit when missing."""
    parser = argparse.ArgumentParser()
    setup_parser_for_handler(xdmf_cmds.cmd_convert_xdmf, parser)
    with pytest.raises(SystemExit) as excinfo:
        parser.parse_args([])
    assert excinfo.value.code == 2
