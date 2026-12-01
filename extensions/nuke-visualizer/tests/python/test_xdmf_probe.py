# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Tests for the full-resolution XDMF/VTKHDF/VTX field probe.

``probe_xdmf_field`` maps each requested point to its nearest mesh node once
and samples the selected point-data arrays at every exported step. These
tests need only pytest + numpy: ``meshio``/``h5py``/``vtk`` are faked with
``sys.modules`` stubs and the module-level ``HAS_*`` flags are forced per
test, so the suite passes in the minimal profile and never depends on
ambient heavy packages.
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


def _install_fake_meshio(monkeypatch, point_data=None, cell_data=None, points=None, cells=None):
    """Force meshio presence with a single-quad static mesh."""
    module = ModuleType("meshio")
    mesh = _FakeMesh()
    mesh.points = (
        np.asarray(points, dtype=float)
        if points is not None
        else np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]])
    )
    mesh.cells = [_FakeCells("quad", cells if cells is not None else [[0, 1, 2, 3]])]
    mesh.point_data = dict(
        point_data
        if point_data is not None
        else {"H": np.array([1.0, 2.0, 3.0, 4.0]), "T": np.array([10.0, 20.0, 30.0, 40.0])}
    )
    mesh.cell_data = dict(cell_data or {})
    mesh.field_data = {}
    module.read = lambda path: mesh
    monkeypatch.setitem(sys.modules, "meshio", module)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", True)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    return mesh


def _install_fake_companion(monkeypatch, children):
    """Force h5py presence with a fake XDMF companion tree."""
    module = ModuleType("h5py")
    module.File = lambda path, mode="r": _FakeGroup(children)
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)


def _temporal_companion():
    """Fake HDF5 companion for the temporal XDMF fixture (4 nodes, 1 quad)."""
    return {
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
                                    [1.0, 1.0, 0.0],
                                    [0.0, 1.0, 0.0],
                                ]
                            )
                        ),
                    }
                )
            }
        ),
        "Function": _FakeGroup(
            {
                "H": _FakeGroup(
                    {
                        "0.5": _FakeDataset(np.array([1.0, 2.0, 3.0, 4.0])),
                        "1.0": _FakeDataset(np.array([10.0, 20.0, 30.0, 40.0])),
                        "2.0": _FakeDataset(np.array([40.0, 30.0, 20.0, 10.0])),
                    }
                ),
                "T": _FakeGroup(
                    {
                        "0.5": _FakeDataset(np.array([100.0, 200.0, 300.0, 400.0])),
                        "1.0": _FakeDataset(np.array([110.0, 220.0, 330.0, 440.0])),
                        "2.0": _FakeDataset(np.array([120.0, 240.0, 360.0, 480.0])),
                    }
                ),
            }
        ),
    }


def _temporal_xdmf_text():
    """DOLFINx-style geometry grid plus two out-of-order temporal collections."""
    return """<?xml version="1.0"?>
<Xdmf Version="3.0">
  <Domain>
    <Grid Name="mesh" GridType="Uniform">
      <Topology TopologyType="Quadrilateral" NumberOfElements="1">
        <DataItem Dimensions="1 4" NumberType="Int" Format="HDF">field-series.h5:/Mesh/mesh/topology</DataItem>
      </Topology>
      <Geometry GeometryType="XYZ">
        <DataItem Dimensions="4 3" Format="HDF">field-series.h5:/Mesh/mesh/geometry</DataItem>
      </Geometry>
    </Grid>
    <Grid Name="H" GridType="Collection" CollectionType="Temporal">
      <Grid Name="H" GridType="Uniform">
        <Time Value="2.0" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/H/2.0</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="H" GridType="Uniform">
        <Time Value="0.5" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/H/0.5</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="H" GridType="Uniform">
        <Time Value="1.0" />
        <Attribute Name="H" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/H/1.0</DataItem>
        </Attribute>
      </Grid>
    </Grid>
    <Grid Name="T" GridType="Collection" CollectionType="Temporal">
      <Grid Name="T" GridType="Uniform">
        <Time Value="2.0" />
        <Attribute Name="T" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/T/2.0</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="T" GridType="Uniform">
        <Time Value="0.5" />
        <Attribute Name="T" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/T/0.5</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="T" GridType="Uniform">
        <Time Value="1.0" />
        <Attribute Name="T" AttributeType="Scalar" Center="Node">
          <DataItem Dimensions="4 1" Format="HDF">field-series.h5:/Function/T/1.0</DataItem>
        </Attribute>
      </Grid>
    </Grid>
  </Domain>
</Xdmf>
"""


def _write_temporal_xdmf(tmp_path, monkeypatch):
    path = tmp_path / "field.xdmf"
    path.write_text(_temporal_xdmf_text())
    (tmp_path / "field-series.h5").write_bytes(b"fake companion")
    _install_fake_companion(monkeypatch, _temporal_companion())
    return path


# ---------------------------------------------------------------------------
# Fake HDF5 tree for the VTKHDF path (single-step UnstructuredGrid)
# ---------------------------------------------------------------------------


class _FakeDataset:
    def __init__(self, array):
        self._array = np.asarray(array)

    @property
    def shape(self):
        return self._array.shape

    def __getitem__(self, key):
        return self._array[key]


class _FakeGroup:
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

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def close(self):
        pass


def _vtkhdf_block(points, point_h):
    points = np.asarray(points, dtype=float)
    n_points = len(points)
    steps = _FakeGroup(
        {
            "Values": _FakeDataset([0.0]),
            "PointOffsets": _FakeDataset([0]),
            "PointDataOffsets": _FakeGroup({"H": _FakeDataset([0])}),
        }
    )
    return _FakeGroup(
        {
            "NumberOfPoints": _FakeDataset([n_points]),
            "Points": _FakeDataset(points),
            "NumberOfCells": _FakeDataset([1]),
            "NumberOfConnectivityIds": _FakeDataset([3]),
            "Offsets": _FakeDataset([0, 3]),
            "Connectivity": _FakeDataset([0, 1, 2]),
            "Types": _FakeDataset([5]),
            "PointData": _FakeGroup({"H": _FakeDataset(point_h)}),
            "Steps": steps,
        },
        attrs={"Type": "UnstructuredGrid"},
    )


def _install_fake_h5py(monkeypatch, blocks):
    root = _FakeGroup(blocks, attrs={"Type": "MultiBlockDataSet"})
    module = ModuleType("h5py")
    module.File = lambda path, mode="r": _FakeGroup({"VTKHDF": root})
    monkeypatch.setitem(sys.modules, "h5py", module)
    monkeypatch.setattr(xdmf, "HAS_H5PY", True)
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    return module


def _write_vtkhdf_file(tmp_path):
    path = tmp_path / "field.vtkhdf"
    path.write_bytes(b"fake-vtkhdf")
    return path


# ---------------------------------------------------------------------------
# Probe payloads
# ---------------------------------------------------------------------------


def test_static_probe_samples_nearest_node_and_skips_cell_arrays(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch, cell_data={"flux": [np.array([5.0])]})
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    payload = xdmf.probe_xdmf_field(str(path), [[0.9, 0.1, 0.0]])

    assert payload["sourceFile"] == str(path)
    assert payload["points"] == [[0.9, 0.1, 0.0]]
    assert payload["arrays"] == ["H", "T"]
    assert payload["steps"] == [{"time": 0.0, "values": {"H": [2.0], "T": [20.0]}}]
    assert any("flux" in finding and "cell-centered" in finding for finding in payload["findings"])
    json.loads(json.dumps(payload, default=xdmf.json_default))


def test_temporal_probe_reads_every_step(tmp_path, monkeypatch):
    payload = xdmf.probe_xdmf_field(
        str(_write_temporal_xdmf(tmp_path, monkeypatch)), [[1.0, 0.0, 0.0]]
    )

    assert [step["time"] for step in payload["steps"]] == [0.5, 1.0, 2.0]
    assert payload["arrays"] == ["H", "T"]
    assert [step["values"]["H"][0] for step in payload["steps"]] == [2.0, 20.0, 30.0]
    assert [step["values"]["T"][0] for step in payload["steps"]] == [200.0, 220.0, 240.0]
    assert payload["findings"] == []


def test_line_probe_maps_each_point_to_its_nearest_node(tmp_path, monkeypatch):
    points = [[0.0, 0.0, 0.0], [0.5, 0.0, 0.0], [1.0, 0.0, 0.0]]

    payload = xdmf.probe_xdmf_field(
        str(_write_temporal_xdmf(tmp_path, monkeypatch)), points, arrays=["H"]
    )

    assert payload["arrays"] == ["H"]
    # 0.5,0,0 is equidistant from nodes 0 and 1; the first nearest wins.
    assert payload["steps"][0]["values"]["H"] == [1.0, 1.0, 2.0]
    assert payload["points"] == points


def test_nearest_node_is_not_snapped_to_the_query_coordinate(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    payload = xdmf.probe_xdmf_field(str(path), [[0.79, 0.0, 0.0], [0.21, 0.0, 0.0]], arrays=["H"])

    assert payload["steps"][0]["values"]["H"] == [2.0, 1.0]


def test_requested_arrays_keep_request_order_and_skip_cell_arrays(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch, cell_data={"flux": [np.array([5.0])]})
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    payload = xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]], arrays=["T", "flux", "H"])

    assert payload["arrays"] == ["T", "H"]
    assert payload["steps"][0]["values"] == {"T": [10.0], "H": [1.0]}
    assert len([finding for finding in payload["findings"] if "flux" in finding]) == 1


def test_multi_component_array_samples_the_first_component(tmp_path, monkeypatch):
    displacement = np.array([[1.0, 9.0, 9.0], [2.0, 9.0, 9.0], [3.0, 9.0, 9.0], [4.0, 9.0, 9.0]])
    _install_fake_meshio(monkeypatch, point_data={"disp": displacement})
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    payload = xdmf.probe_xdmf_field(str(path), [[1.0, 0.0, 0.0]])

    assert payload["arrays"] == ["disp"]
    assert payload["steps"][0]["values"]["disp"] == [2.0]
    assert any("components" in finding for finding in payload["findings"])


def test_probe_sampling_handles_missing_and_non_finite_values():
    sampled = xdmf._probe_sample_values(np.array([1.0, np.nan]), np.array([0, 1, 2]))

    assert sampled == [1.0, None, None]


def test_probe_array_width_defaults_for_absent_arrays():
    assert xdmf._probe_array_width([{"point_data": {}}], "H") == 1
    assert (
        xdmf._probe_array_width([{"point_data": {}}, {"point_data": {"H": np.array([1.0])}}], "H")
        == 1
    )
    assert xdmf._probe_array_width([{"point_data": {"H": np.zeros((2, 3))}}], "H") == 3


def test_vtkhdf_probe_reads_the_single_step(tmp_path, monkeypatch):
    blocks = {
        "mesh": _vtkhdf_block(
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
            point_h=[7.0, 8.0, 9.0],
        )
    }
    _install_fake_h5py(monkeypatch, blocks)

    payload = xdmf.probe_xdmf_field(str(_write_vtkhdf_file(tmp_path)), [[0.9, 0.1, 0.0]])

    assert payload["arrays"] == ["H"]
    assert payload["steps"] == [{"time": 0.0, "values": {"H": [8.0]}}]


def test_vtx_probe_reports_one_latest_step_without_inventing_times(tmp_path, monkeypatch):
    path = tmp_path / "field.bp"
    path.mkdir()
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", True)
    monkeypatch.setattr(
        xdmf,
        "_read_vtx",
        lambda source: {
            "points": np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]),
            "point_data": {"H": np.array([3.0, 4.0])},
            "cells": [],
            "cell_data": {},
            "times": [0.0],
        },
    )

    payload = xdmf.probe_xdmf_field(str(path), [[1.0, 0.0, 0.0]])

    assert payload["steps"] == [{"time": 0.0, "values": {"H": [4.0]}}]
    assert any("latest step" in finding for finding in payload["findings"])


def test_unknown_requested_array_names_the_available_arrays(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="Unknown point-data array 'nope'"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]], arrays=["nope"])


def test_all_cell_arrays_request_is_rejected(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch, cell_data={"flux": [np.array([5.0])]})
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="cell-centered arrays are not supported"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]], arrays=["flux"])


def test_file_without_point_arrays_is_rejected(tmp_path, monkeypatch):
    _install_fake_meshio(monkeypatch, point_data={})
    path = tmp_path / "static.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="no point-data arrays"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


# ---------------------------------------------------------------------------
# Validation (no heavy dependency needed — validated first)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "points",
    [
        None,
        "1, 2, 3",
        [],
        [[0.0, 0.0, 0.0, 1.0]],
        [[0.0, 0.0, "0"]],
        [[0.0, 0.0, True]],
        [[0.0, 0.0, float("nan")]],
        [[0.0, 0.0, float("inf")]],
        [[0.0, 0.0, 0.0], "nope"],
    ],
)
def test_malformed_points_are_rejected(points):
    with pytest.raises(xdmf.XdmfError):
        xdmf._require_probe_points(points)


def test_point_budget_is_capped():
    with pytest.raises(xdmf.XdmfError, match="1-256"):
        xdmf._require_probe_points([[0.0, 0.0, 0.0]] * (xdmf.PROBE_MAX_POINTS + 1))

    accepted = xdmf._require_probe_points([[0.0, 0.0, 0.0]] * xdmf.PROBE_MAX_POINTS)
    assert accepted.shape == (xdmf.PROBE_MAX_POINTS, 3)


def test_numpy_points_are_accepted():
    points = xdmf._require_probe_points(np.array([[0.0, 1.0, 2.0]]))
    assert points.tolist() == [[0.0, 1.0, 2.0]]


@pytest.mark.parametrize("arrays", [123, 2.5, ["H", 1], [""], ["  "]])
def test_malformed_arrays_are_rejected(arrays):
    with pytest.raises(xdmf.XdmfError):
        xdmf._require_probe_arrays(arrays)


def test_array_names_are_trimmed_deduplicated_and_empty_means_all():
    assert xdmf._require_probe_arrays(" H ") == ["H"]
    assert xdmf._require_probe_arrays(["H", " T ", "H"]) == ["H", "T"]
    assert xdmf._require_probe_arrays([]) is None


def test_probe_validates_before_backend(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")

    with pytest.raises(xdmf.XdmfError, match="not found"):
        xdmf.probe_xdmf_field(str(tmp_path / "nope.xdmf"), [[0.0, 0.0, 0.0]])
    with pytest.raises(xdmf.XdmfError, match="probe point 0"):
        xdmf.probe_xdmf_field(str(path), [["bad", 0.0, 0.0]])
    with pytest.raises(xdmf.XdmfError, match="Neither meshio nor h5py"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


@pytest.mark.parametrize("suffix", [".txt", ".vtk", ".xdmf.bak"])
def test_unsupported_suffixes_are_rejected(tmp_path, suffix):
    path = tmp_path / f"field{suffix}"
    path.write_text("data")

    with pytest.raises(xdmf.XdmfError, match="Unsupported XDMF suffix"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


def test_missing_vtkhdf_h5py_names_the_dependency(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", True)
    path = _write_vtkhdf_file(tmp_path)

    with pytest.raises(xdmf.XdmfError, match="h5py is not installed.*VTKHDF probe"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


def test_missing_vtx_vtk_names_the_dependency(tmp_path, monkeypatch):
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    path = tmp_path / "field.bp"
    path.mkdir()

    with pytest.raises(xdmf.XdmfError, match="vtk is not installed"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


def test_malformed_temporal_xml_raises_xdmf_error(tmp_path, monkeypatch):
    _install_fake_companion(monkeypatch, {})
    path = tmp_path / "broken.xdmf"
    path.write_text("<Xdmf><Domain><Grid")

    with pytest.raises(xdmf.XdmfError, match="Could not parse XDMF XML"):
        xdmf.probe_xdmf_field(str(path), [[0.0, 0.0, 0.0]])


# ---------------------------------------------------------------------------
# base.xdmf-probe command (stderr JSON contract)
# ---------------------------------------------------------------------------


def test_command_success_prints_probe_json(tmp_path, monkeypatch, capsys):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    args = _parse(
        xdmf_cmds.cmd_xdmf_probe,
        [
            "--file",
            str(path),
            "--points",
            json.dumps([[1.0, 0.0, 0.0]]),
            "--arrays",
            " H , T ",
        ],
    )

    assert xdmf_cmds.cmd_xdmf_probe(args) == 0
    payload = json.loads(capsys.readouterr().out.strip())
    assert payload["arrays"] == ["H", "T"]
    assert payload["steps"][0]["values"]["H"] == [2.0]
    assert "error" not in payload


def test_command_empty_arrays_means_all(tmp_path, monkeypatch, capsys):
    _install_fake_meshio(monkeypatch)
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    args = _parse(
        xdmf_cmds.cmd_xdmf_probe,
        ["--file", str(path), "--points", "[[0, 0, 0]]", "--arrays", " , "],
    )

    assert xdmf_cmds.cmd_xdmf_probe(args) == 0
    payload = json.loads(capsys.readouterr().out.strip())
    assert payload["arrays"] == ["H", "T"]


def test_command_rejects_non_json_points(tmp_path, capsys):
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    args = _parse(
        xdmf_cmds.cmd_xdmf_probe,
        ["--file", str(path), "--points", "not-json"],
    )

    assert xdmf_cmds.cmd_xdmf_probe(args) == 1
    assert "--points must be a JSON array" in _stderr_error(capsys)


def test_command_missing_file(capsys):
    args = _parse(
        xdmf_cmds.cmd_xdmf_probe,
        ["--file", "/no/such/field.xdmf", "--points", "[[0, 0, 0]]"],
    )

    assert xdmf_cmds.cmd_xdmf_probe(args) == 1
    assert "not found" in _stderr_error(capsys)


def test_command_missing_deps_names_meshio(tmp_path, monkeypatch, capsys):
    path = tmp_path / "field.xdmf"
    path.write_text("<xdmf/>")
    monkeypatch.setattr(xdmf, "HAS_MESHIO", False)
    monkeypatch.setattr(xdmf, "HAS_H5PY", False)
    monkeypatch.setattr(xdmf, "HAS_VTK", False)
    args = _parse(
        xdmf_cmds.cmd_xdmf_probe,
        ["--file", str(path), "--points", "[[0, 0, 0]]"],
    )

    assert xdmf_cmds.cmd_xdmf_probe(args) == 1
    assert "meshio" in _stderr_error(capsys)


def test_command_points_argument_required():
    parser = argparse.ArgumentParser()
    setup_parser_for_handler(xdmf_cmds.cmd_xdmf_probe, parser)
    with pytest.raises(SystemExit) as excinfo:
        parser.parse_args(["--file", "field.xdmf"])
    assert excinfo.value.code == 2
