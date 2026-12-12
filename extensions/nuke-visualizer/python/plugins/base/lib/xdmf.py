# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Headless XDMF / VTKHDF / VTX reader for native three.js viewing.

Reads FESTIM field exports — XDMF (``.xdmf`` + ``.h5`` companion), VTKHDF
(``.vtkhdf``, one ``MultiBlockDataSet`` block per subdomain) and VTX
(``.bp`` ADIOS2 directories) — and converts them to legacy ASCII ``.vtk``
for the native viewer. Geometry handling is numpy-only wherever the
container allows it (XDMF via ``meshio`` or manual XML + ``h5py``, VTKHDF
via ``h5py``); ``vtk`` is used only for the final legacy write, except for
VTX where the ADIOS2 directory cannot be parsed with numpy alone and the
VTK ADIOS2 reader does the read.

Outputs:

- :func:`convert_xdmf_to_vtk` writes one legacy ASCII ``.vtk`` file
  (``DATASET POLYDATA`` for surface/line meshes, ``UNSTRUCTURED_GRID``
  otherwise; binary is never written because the native parser is
  ASCII-only). Species names survive verbatim as ``PointData`` scalar
  names so ``Point: <species>`` colour-by works. Temporal files render
  their latest step; the remaining step times ride along as metadata.
- :func:`extract_xdmf_series` returns the JSON series shape consumed by
  the Exodus time-slider viewer (same contract as
  ``plugins.base.lib.exodus_series``): per-step decimated mesh nodes plus
  per-step variable summaries over the shared geometry.
- :func:`probe_xdmf_field` samples full-resolution point-data arrays at
  chosen 3D points (nearest node) for every exported time, so temporal
  probes are not limited to the decimated playback series.

Heavy dependencies (``meshio``, ``h5py``, ``netCDF4``, ``vtk``) are
imported lazily so a missing optional dependency surfaces as a clean
:class:`XdmfError` instead of a traceback; command handlers convert these
to the single-JSON-object contract. Validators run before any heavy
import so bad input fails fast in the minimal profile.
"""

import hashlib
import os
import shutil
import tempfile
from pathlib import Path

import numpy as np

try:
    import importlib.util as _importlib_util

    HAS_MESHIO = _importlib_util.find_spec("meshio") is not None
    HAS_NETCDF4 = _importlib_util.find_spec("netCDF4") is not None
    HAS_H5PY = _importlib_util.find_spec("h5py") is not None
    HAS_VTK = _importlib_util.find_spec("vtk") is not None
    HAS_NUMPY = _importlib_util.find_spec("numpy") is not None
except Exception:  # pragma: no cover - importlib is always available
    HAS_MESHIO = False
    HAS_NETCDF4 = False
    HAS_H5PY = False
    HAS_VTK = False
    HAS_NUMPY = False

#: Suffixes accepted as XDMF input (``.xmf`` is the common alias).
XDMF_SUFFIXES = (".xdmf", ".xmf")

#: Suffixes accepted as VTKHDF input.
VTKHDF_SUFFIXES = (".vtkhdf",)

#: Suffixes accepted as VTX input (ADIOS2 BP5 directories).
VTX_SUFFIXES = (".bp",)

#: Every suffix accepted by the reader.
SUPPORTED_SUFFIXES = XDMF_SUFFIXES + VTKHDF_SUFFIXES + VTX_SUFFIXES

#: Default cap for decimated mesh nodes stored per series step.
DEFAULT_MAX_POINTS = 5000

#: Default cap for decimated per-array samples stored per series step.
DEFAULT_MAX_SAMPLES = 128

#: Hard cap on probe points per request (nearest-node search runs once per point).
PROBE_MAX_POINTS = 256


class XdmfError(Exception):
    """Raised for all XDMF/VTKHDF/VTX reader failures (bad input, missing
    file, missing optional dependency, unexpected layout)."""


# ---------------------------------------------------------------------------
# JSON + small pure-numpy helpers (mirrors the Exodus series extractor)
# ---------------------------------------------------------------------------


def json_default(obj):
    """``json.dumps(default=...)`` hook for numpy scalar/array types."""
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        return float(obj)
    if isinstance(obj, np.bool_):
        return bool(obj)
    if isinstance(obj, bytes):
        return obj.decode("utf-8")
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def decimate_indices(n, max_points):
    """Indices into a sequence of length ``n`` with at most ``max_points`` entries.

    Evenly strided and always includes the first and last index. Returns
    every index when ``n`` fits or ``max_points`` is not positive.
    """
    n = int(n)
    if n <= 0:
        return np.zeros(0, dtype=int)
    if not max_points or max_points <= 0 or n <= int(max_points):
        return np.arange(n)
    max_points = int(max_points)
    if max_points == 1:
        return np.zeros(1, dtype=int)
    stride = max(1, int(np.ceil((n - 1) / (max_points - 1))))
    idx = np.arange(0, n - 1, stride)
    return np.append(idx, n - 1)


def summarize_values(values, max_samples=DEFAULT_MAX_SAMPLES):
    """Summarize one variable array as a JSON-safe stats dict."""
    flat = np.asarray(values, dtype=float).ravel()
    flat = flat[np.isfinite(flat)]
    if flat.size == 0:
        return {"min": 0.0, "max": 0.0, "mean": 0.0, "count": 0, "samples": []}
    idx = decimate_indices(flat.size, max_samples)
    return {
        "min": float(np.min(flat)),
        "max": float(np.max(flat)),
        "mean": float(np.mean(flat)),
        "count": int(flat.size),
        "samples": [float(v) for v in flat[idx]],
    }


def _pad_to_xyz(coords):
    """Pad 1D/2D coordinates out to xyz triples."""
    coords = np.asarray(coords, dtype=float)
    if coords.ndim == 1:
        coords = coords.reshape(-1, 1)
    n, width = coords.shape
    if width >= 3:
        return coords[:, :3]
    padded = np.zeros((n, 3))
    padded[:, :width] = coords
    return padded


def _global_range(steps, name):
    """Global [min, max] of one array across all steps."""
    lo = float("inf")
    hi = float("-inf")
    for step in steps:
        summary = step["values"].get(name)
        if not summary:
            continue
        lo = min(lo, summary["min"])
        hi = max(hi, summary["max"])
    if lo == float("inf"):
        return [0.0, 0.0]
    return [float(lo), float(hi)]


# ---------------------------------------------------------------------------
# Lazy heavy-import loaders + validators
# ---------------------------------------------------------------------------


def _load_meshio():
    """Lazily import ``meshio``; raise :class:`XdmfError` when absent."""
    if not HAS_MESHIO:
        raise XdmfError("meshio is not installed (required for XDMF reads)")
    try:
        import meshio
    except ImportError as exc:
        raise XdmfError(f"meshio is not installed: {exc}") from None
    return meshio


def _load_netcdf4():
    """Lazily import ``netCDF4``; raise :class:`XdmfError` when absent."""
    if not HAS_NETCDF4:
        raise XdmfError("netCDF4 is not installed (required for NetCDF-backed XDMF)")
    try:
        import netCDF4
    except ImportError as exc:
        raise XdmfError(f"netCDF4 is not installed: {exc}") from None
    return netCDF4


def _load_h5py():
    """Lazily import ``h5py``; raise :class:`XdmfError` when absent."""
    if not HAS_H5PY:
        raise XdmfError("h5py is not installed (required for XDMF/VTKHDF HDF5 reads)")
    try:
        import h5py
    except ImportError as exc:
        raise XdmfError(f"h5py is not installed: {exc}") from None
    return h5py


def _load_vtk():
    """Lazily import ``vtk`` and return ``(vtk, numpy_support)``."""
    if not HAS_VTK:
        raise XdmfError("vtk is not installed (required for legacy VTK output)")
    try:
        import vtk
        from vtk.util import numpy_support
    except ImportError as exc:
        raise XdmfError(f"vtk is not installed (required for legacy VTK output): {exc}") from None
    return vtk, numpy_support


def _require_max_steps(value):
    """Validate the optional max-steps cap (None means all steps)."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise XdmfError("max_steps must be a positive integer or omitted")
    return value


def _require_max_points(value):
    """Validate the per-step decimation budget."""
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise XdmfError("max_points must be a positive integer")
    return value


def _require_xdmf_path(xdmf_path) -> Path:
    """Validate an XDMF/VTKHDF/VTX input path.

    Input: ``xdmf_path`` (path to the ``.xdmf``/``.xmf``, ``.vtkhdf`` or
    ``.bp`` input). Output: the path as a :class:`pathlib.Path`. Raises
    :class:`XdmfError` for an empty/invalid path, a missing input, or an
    unsupported suffix. ``.bp`` VTX inputs are ADIOS2 directories, so a
    directory is accepted there (every other format must be a file).
    """
    if not xdmf_path or not isinstance(xdmf_path, (str, os.PathLike)):
        raise XdmfError(f"invalid XDMF file path: {xdmf_path!r}")
    path = Path(xdmf_path)
    suffix = path.suffix.lower()
    if suffix in VTX_SUFFIXES:
        if not path.is_dir() and not path.is_file():
            raise XdmfError(f"VTX file not found: {path}")
        return path
    if not path.is_file():
        raise XdmfError(f"XDMF file not found: {path}")
    if suffix not in SUPPORTED_SUFFIXES:
        expected = ", ".join(SUPPORTED_SUFFIXES)
        if suffix == ".h5":
            raise XdmfError(
                f"Unsupported suffix '.h5' (checkpoint HDF5 is a restart input, "
                f"not a visualization format; expected one of: {expected})"
            )
        raise XdmfError(
            f"Unsupported XDMF suffix '{suffix or '<none>'}' (expected one of: {expected})"
        )
    return path


def _detect_format(path: Path) -> str:
    """Return ``'xdmf'``, ``'vtkhdf'`` or ``'vtx'`` for a validated path."""
    suffix = Path(path).suffix.lower()
    if suffix in VTKHDF_SUFFIXES:
        return "vtkhdf"
    if suffix in VTX_SUFFIXES:
        return "vtx"
    return "xdmf"


def _require_xdmf_reader(fmt: str):
    """Raise unless the reader backend for ``fmt`` is importable."""
    if fmt == "xdmf" and not HAS_MESHIO and not HAS_H5PY:
        raise XdmfError(
            "Neither meshio nor h5py is installed "
            "(required for XDMF reads; conda install -c conda-forge meshio h5py)"
        )
    if fmt == "vtkhdf" and not HAS_H5PY and not HAS_VTK:
        raise XdmfError(
            "Neither h5py nor vtk is installed "
            "(required for VTKHDF reads; conda install -c conda-forge h5py vtk)"
        )
    if fmt == "vtx" and not HAS_VTK:
        raise XdmfError(
            "vtk is not installed (required for VTX .bp reads; conda install -c conda-forge vtk)"
        )


# ---------------------------------------------------------------------------
# Cell-type tables
# ---------------------------------------------------------------------------

# meshio cell-type name -> VTK legacy type id.
_MESHIO_TO_VTK = {
    "vertex": 1,
    "line": 3,
    "line3": 21,
    "triangle": 5,
    "triangle6": 22,
    "quad": 9,
    "quad8": 23,
    "tetra": 10,
    "tetra10": 24,
    "tetrahedron": 10,
    "tetrahedron10": 24,
    "hexahedron": 12,
    "hexahedron20": 25,
    "wedge": 13,
    "pyramid": 14,
}

# VTK legacy type ids rendered as POLYDATA primitives.
_POLY_VTK_TYPES = {1, 3, 5, 6, 7, 9}

# XDMF topology type name -> nodes per cell (fixed-cell manual reader).
_XDMF_NODES_PER_CELL = {
    "Vertex": 1,
    "Line": 2,
    "Triangle": 3,
    "Quadrilateral": 4,
    "Hexahedron": 8,
    "Tetrahedron": 4,
    "Polyline": 2,
    "Polygon": 3,
}

# XDMF topology type name -> VTK legacy type id.
_XDMF_TO_VTK = {
    "Vertex": 1,
    "Line": 3,
    "Triangle": 5,
    "Quadrilateral": 9,
    "Hexahedron": 12,
    "Tetrahedron": 10,
    "Polyline": 3,
    "Polygon": 7,
}


# VTKHDF stores DOLFINx cells as "arbitrary Lagrange" types (68-74) even when
# the mesh is first order. Legacy VTK only understands the fixed-cell ids, so
# map by node count before writing.
_VTKHDF_LAGRANGE_TO_LEGACY = {
    68: {2: 3, 3: 21},
    69: {3: 5, 6: 22},
    70: {4: 9, 9: 28},
    71: {4: 10, 10: 24},
    72: {8: 12, 27: 29},
    73: {6: 13, 15: 26},
    74: {5: 14, 13: 27},
}


def _normalize_vtkhdf_cell_type(vtk_id: int, width: int) -> int:
    """Map a VTKHDF Lagrange cell type to its legacy VTK fixed-cell id."""
    mapping = _VTKHDF_LAGRANGE_TO_LEGACY.get(int(vtk_id))
    if mapping is None:
        return int(vtk_id)
    legacy = mapping.get(int(width))
    if legacy is None:
        raise XdmfError(f"Unsupported VTKHDF Lagrange cell type {vtk_id} with {width} nodes")
    return int(legacy)


def _meshio_cell_type_to_vtk(cell_type: str) -> int:
    """Map a meshio cell-type name to a VTK legacy type id."""
    key = str(cell_type).lower()
    if key in _MESHIO_TO_VTK:
        return _MESHIO_TO_VTK[key]
    raise XdmfError(f"Unsupported meshio cell type '{cell_type}' for VTK conversion")


def _ensure_float(values, label: str):
    """Coerce a stored array to float, rejecting complex/string payloads."""
    arr = np.asarray(values)
    if np.issubdtype(arr.dtype, np.complexfloating):
        raise XdmfError(f"Complex data in '{label}' is not supported for native viewing")
    if not (np.issubdtype(arr.dtype, np.number) or arr.dtype.kind in "biuf"):
        raise XdmfError(f"Non-numeric data in '{label}' is not supported for native viewing")
    return np.asarray(values, dtype=float)


# ---------------------------------------------------------------------------
# XDMF readers
# ---------------------------------------------------------------------------


def _meshio_to_mesh_data(mesh, source: Path) -> dict:
    """Normalize a meshio mesh into the internal MeshData dict."""
    points = _pad_to_xyz(np.asarray(mesh.points, dtype=float))
    cells: list[tuple[int, np.ndarray]] = []
    blocks: list[dict] = []
    for cell_block in mesh.cells or []:
        cell_type = getattr(cell_block, "type", "")
        vtk_id = _meshio_cell_type_to_vtk(str(cell_type))
        conn = np.asarray(cell_block.data, dtype=np.int64)
        if conn.size == 0:
            continue
        cells.append((vtk_id, conn))
        blocks.append({"name": str(cell_type) or "block", "count": int(len(conn))})
    point_data = {
        str(name): _ensure_float(data, str(name))
        for name, data in (getattr(mesh, "point_data", None) or {}).items()
    }
    cell_data = {}
    for name, groups in (getattr(mesh, "cell_data", None) or {}).items():
        per_group = list(groups or [])
        if not per_group:
            continue
        stacked = [_ensure_float(group, str(name)).ravel() for group in per_group]
        # meshio cell_data is one array per cell block, in mesh.cells order.
        if len(stacked) == len(cells):
            cell_data[str(name)] = {
                "per_block": stacked,
            }
        else:
            cell_data[str(name)] = np.concatenate(stacked) if stacked else np.zeros(0)
    field_data = getattr(mesh, "field_data", None) or {}
    block_names = [str(name) for name in field_data] if field_data else None
    return {
        "points": points,
        "cells": cells,
        "point_data": point_data,
        "cell_data": cell_data,
        "blocks": blocks or [{"name": "mesh", "count": sum(len(c) for _, c in cells)}],
        "field_data": {str(k): v for k, v in field_data.items()},
        "source": str(source),
        "block_names": block_names,
    }


def _read_xdmf_meshio(path: Path) -> dict:
    """Read an XDMF file with meshio (single/static snapshot)."""
    meshio = _load_meshio()
    try:
        mesh = meshio.read(str(path))
    except XdmfError:
        raise
    except SystemExit as exc:
        # meshio's XDMF ReadError derives from SystemExit; a multi-grid
        # DOLFINx file must fall back to the manual reader instead of
        # terminating the conversion process.
        raise XdmfError(f"Could not read XDMF file '{path}' with meshio: {exc}") from None
    except Exception as exc:
        raise XdmfError(f"Could not read XDMF file '{path}' with meshio: {exc}") from None
    if len(np.asarray(mesh.points)) == 0:
        raise XdmfError(f"XDMF file '{path}' has no points")
    return _meshio_to_mesh_data(mesh, path)


def _parse_xdmf_xml(path: Path):
    """Parse an XDMF XML document with the stdlib parser."""
    import xml.etree.ElementTree as element_tree

    try:
        return element_tree.parse(str(path)).getroot()
    except Exception as exc:
        raise XdmfError(f"Could not parse XDMF XML '{path}': {exc}") from None


def _xdmf_temporal_functions(path: Path) -> dict[str, list[tuple[float, object]]]:
    """Map temporal attribute name -> sorted [(time, Attribute element)].

    XDMF temporal data groups functions into ``<Grid CollectionType=
    "Temporal" Name="<name>">`` collections whose child grids carry a
    ``<Time Value="..."/>`` and an ``<Attribute Name="<name>">``. Files
    without temporal collections return an empty dict.
    """
    root = _parse_xdmf_xml(path)
    by_name: dict[str, list[tuple[float, object]]] = {}
    for collection in root.findall(".//Grid[@CollectionType='Temporal']"):
        name = collection.attrib.get("Name")
        if not name:
            continue
        entries: list[tuple[float, object]] = []
        for grid in collection.findall("./Grid"):
            time_node = grid.find("./Time")
            if time_node is None:
                continue
            try:
                time_value = float(time_node.attrib.get("Value", ""))
            except (TypeError, ValueError):
                continue
            attribute = grid.find(f"./Attribute[@Name='{name}']")
            if attribute is None:
                # Complex functions store real_<name>/imag_<name> pairs.
                attribute = grid.find(f"./Attribute[@Name='real_{name}']")
            entries.append((time_value, grid))
        entries.sort(key=lambda item: item[0])
        if entries:
            by_name[name] = entries
    return by_name


def _xdmf_data_item_dataset(xdmf_path: Path, data_item):
    """Load one XDMF ``DataItem`` payload (HDF5 datasets, else inline numbers).

    Returns the array as stored in the companion file. NetCDF-backed items
    (``file.nc:/path``) route through ``netCDF4``. Non-HDF inline items
    parse their XML text as floats.
    """
    fmt = data_item.attrib.get("Format", "")
    text = (data_item.text or "").strip()
    if fmt == "HDF":
        data_file, sep, data_loc = text.partition(":")
        if not sep:
            raise XdmfError(f"Expected an HDF5 DataItem 'file.h5:/path', got '{text}'")
        h5py = _load_h5py()
        h5_path = Path(xdmf_path).parent / data_file
        if not h5_path.is_file():
            raise XdmfError(f"XDMF HDF5 companion not found: {h5_path}")
        try:
            with h5py.File(str(h5_path), "r") as h5file:
                try:
                    node = h5file[data_loc]
                except (KeyError, ValueError):
                    raise XdmfError(f"HDF5 dataset '{data_loc}' not found in '{h5_path}'") from None
                return np.asarray(node[:])
        except XdmfError:
            raise
        except Exception as exc:
            raise XdmfError(f"Could not read HDF5 dataset '{data_loc}': {exc}") from None
    if text.endswith((".nc", ".netcdf")) or ":/" not in text:
        # NetCDF locator ("file.nc:/var") or bare file name.
        data_file, sep, data_loc = text.partition(":")
        data_loc = data_loc.lstrip("/") if sep else ""
        if data_file.endswith((".nc", ".netcdf", ".cdf")) or ".nc:" in text:
            netcdf4 = _load_netcdf4()
            nc_path = Path(xdmf_path).parent / data_file
            if not nc_path.is_file():
                raise XdmfError(f"XDMF NetCDF companion not found: {nc_path}")
            try:
                dataset = netcdf4.Dataset(str(nc_path), "r")
            except Exception as exc:
                raise XdmfError(f"Could not open NetCDF companion '{nc_path}': {exc}") from None
            try:
                variables = dataset.variables
                if data_loc and data_loc in variables:
                    return np.asarray(variables[data_loc][:])
                if variables:
                    return np.asarray(next(iter(variables.values()))[:])
                raise XdmfError(f"No variables found in NetCDF companion '{nc_path}'")
            except XdmfError:
                raise
            except Exception as exc:
                raise XdmfError(f"Could not read NetCDF variable '{data_loc}': {exc}") from None
            finally:
                try:
                    dataset.close()
                except Exception:
                    pass
    if not text:
        raise XdmfError("XDMF DataItem has no payload")
    try:
        values = np.fromstring(text, sep=" ")
    except ValueError as exc:
        raise XdmfError(f"Could not parse inline XDMF DataItem: {exc}") from None
    return values


def _xdmf_topology_cells(path: Path, grid) -> list[tuple[int, np.ndarray]]:
    """Read fixed-cell topology from one XDMF ``<Grid>`` element."""
    topology = grid.find("./Topology")
    if topology is None:
        return []
    # XDMF 3 writes TopologyType; older hand-written files use Type. Reading
    # only Type silently downgrades a tetrahedral mesh to triangles.
    topo_type = topology.attrib.get("TopologyType", topology.attrib.get("Type", "Triangle"))
    vtk_id = _XDMF_TO_VTK.get(topo_type)
    if vtk_id is None:
        raise XdmfError(f"Unsupported XDMF topology type '{topo_type}'")
    nodes_per_cell = _XDMF_NODES_PER_CELL[topo_type]
    data_item = topology.find("./DataItem")
    if data_item is None:
        return []
    raw = np.asarray(_xdmf_data_item_dataset(path, data_item), dtype=np.int64).ravel()
    if raw.size == 0:
        return []
    dimensions = [int(d) for d in data_item.attrib.get("Dimensions", "").split()]
    if len(dimensions) == 2 and dimensions[0] > 0 and dimensions[1] > 0:
        n_cells, width = dimensions
        if raw.size < n_cells * width:
            raise XdmfError("XDMF topology payload is shorter than its Dimensions")
        conn = raw[: n_cells * width].reshape(n_cells, width)
    elif nodes_per_cell > 0 and raw.size % nodes_per_cell == 0:
        conn = raw.reshape(-1, nodes_per_cell)
    elif raw.size % nodes_per_cell == 0:
        conn = raw.reshape(-1, nodes_per_cell)
    else:
        raise XdmfError(
            f"XDMF topology payload size {raw.size} is not a multiple of "
            f"{nodes_per_cell} nodes per cell"
        )
    return [(vtk_id, conn)] if len(conn) else []


def _xdmf_attribute_grid(path: Path, grid, name: str):
    """Load one XDMF attribute at a grid (``name`` or ``real_<name>``)."""
    attribute = grid.find(f"./Attribute[@Name='{name}']")
    if attribute is None:
        attribute = grid.find(f"./Attribute[@Name='real_{name}']")
    if attribute is None:
        return None
    data_item = attribute.find("./DataItem")
    if data_item is not None:
        return _xdmf_data_item_dataset(path, data_item)
    if attribute.text and attribute.text.strip():
        try:
            return np.fromstring(attribute.text.strip(), sep=" ")
        except ValueError as exc:
            raise XdmfError(f"Could not parse XDMF attribute '{name}': {exc}") from None
    return np.zeros(0)


def _read_xdmf_manual(path: Path) -> dict:
    """Read a single-grid XDMF file with manual XML + HDF5 parsing (no meshio).

    Supports DOLFINx and meshio single-grid layouts (``<Topology>`` +
    ``<Geometry>`` + ``<Attribute>`` under one ``<Grid>``) plus temporal
    collections (latest step wins). Fixed-cell topologies only.
    """
    root = _parse_xdmf_xml(path)
    grids = root.findall(".//Grid")
    if not grids:
        raise XdmfError(f"XDMF file '{path}' has no Grid element")
    # The mesh grid is the first grid that carries a Topology; temporal
    # collections hold per-step attribute grids without one.
    mesh_grid = None
    for grid in grids:
        if grid.find("./Topology") is not None:
            mesh_grid = grid
            break
    if mesh_grid is None:
        mesh_grid = grids[0]
    geometry = mesh_grid.find("./Geometry")
    points = None
    if geometry is not None:
        data_item = geometry.find("./DataItem")
        if data_item is not None:
            points = _pad_to_xyz(np.asarray(_xdmf_data_item_dataset(path, data_item), dtype=float))
    if points is None:
        raise XdmfError(f"XDMF file '{path}' has no readable Geometry points")
    cells = _xdmf_topology_cells(path, mesh_grid)
    if not cells:
        raise XdmfError(f"XDMF file '{path}' has no readable Topology cells")
    point_data: dict[str, np.ndarray] = {}
    cell_data: dict[str, np.ndarray] = {}
    for attribute in mesh_grid.findall("./Attribute"):
        name = attribute.attrib.get("Name")
        if not name or name.startswith("real_") or name.startswith("imag_"):
            continue
        data_item = attribute.find("./DataItem")
        if data_item is None:
            continue
        values = _ensure_float(_xdmf_data_item_dataset(path, data_item), name)
        assoc = attribute.attrib.get("AttributeType", "Point")
        if assoc.lower().startswith("cell"):
            cell_data[name] = values
        else:
            point_data[name] = values
    # Temporal overlay: the latest step's attributes win.
    temporal = _xdmf_temporal_functions(path)
    times: list[float] = []
    for name, entries in temporal.items():
        _time, latest_grid = entries[-1]
        loaded_grid = latest_grid if latest_grid is not mesh_grid else None
        source_grid = loaded_grid if loaded_grid is not None else mesh_grid
        values = _xdmf_attribute_grid(path, source_grid, name)
        if values is None:
            continue
        point_data[name] = _ensure_float(values, name)
        times = sorted({entry[0] for entry in entries} | set(times))
    blocks = [{"name": "mesh", "count": sum(len(c) for _, c in cells)}]
    return {
        "points": points,
        "cells": cells,
        "point_data": point_data,
        "cell_data": cell_data,
        "blocks": blocks,
        "times": times or [0.0],
        "source": str(path),
        "block_names": None,
    }


def _xdmf_is_multigrid(path: Path) -> bool:
    """Return True when the document has more than one top-level Grid.

    DOLFINx (FESTIM) writes a geometry grid plus a temporal collection, a
    layout meshio rejects outright. Detecting it before calling meshio keeps
    its ``print``+``sys.exit`` failure out of the conversion log.
    """
    try:
        root = _parse_xdmf_xml(path)
    except XdmfError:
        return False
    domain = root.find("./Domain")
    if domain is None:
        return False
    return sum(1 for child in domain if child.tag == "Grid") > 1


def _read_xdmf(path: Path) -> dict:
    """Read an XDMF file: meshio first, manual XML+HDF5 as fallback."""
    if HAS_H5PY and _xdmf_is_multigrid(path):
        return _read_xdmf_manual(path)
    if HAS_MESHIO:
        try:
            data = _read_xdmf_meshio(path)
        except XdmfError:
            # DOLFINx (and therefore FESTIM) writes a separate geometry grid
            # plus a temporal collection; meshio rejects that multi-grid
            # layout ("Only supports one grid right now"). The manual reader
            # understands it, so fall back instead of failing the viewer.
            if not HAS_H5PY:
                raise
            return _read_xdmf_manual(path)
        # meshio snapshots a single step; overlay the latest temporal
        # values so transient exports render their final state.
        temporal = _xdmf_temporal_functions(path)
        if temporal and HAS_H5PY:
            times: list[float] = []
            for name, entries in temporal.items():
                _time, latest_grid = entries[-1]
                values = _xdmf_attribute_grid(path, latest_grid, name)
                if values is None:
                    continue
                try:
                    data["point_data"][name] = _ensure_float(values, name)
                except XdmfError:
                    continue
                times = sorted({entry[0] for entry in entries} | set(times))
            if times:
                data["times"] = times
        return data
    if HAS_H5PY:
        return _read_xdmf_manual(path)
    raise XdmfError(
        "Neither meshio nor h5py is installed "
        "(required for XDMF reads; conda install -c conda-forge meshio h5py)"
    )


# ---------------------------------------------------------------------------
# VTKHDF readers (h5py against the VTKHDF MultiBlockDataSet layout)
# ---------------------------------------------------------------------------


def _decode_attr(value):
    """Decode an HDF5 attribute value to a string when possible."""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def _vtkhdf_group_times(group) -> list[float]:
    """Per-block step times from ``Steps/Values`` (``[0.0]`` when absent)."""
    try:
        if "Steps" in group and "Values" in group["Steps"]:
            values = np.asarray(group["Steps"]["Values"][:], dtype=float).ravel()
            if values.size:
                return [float(v) for v in values]
    except XdmfError:
        raise
    except Exception:
        pass
    return [0.0]


def _vtkhdf_step_slice(group, times: list[float], kind: str, name: str | None):
    """Row slice of ``Points``/``PointData``/``CellData`` for the last step.

    Returns ``(start, count)`` or ``None`` when the group carries a single
    unstacked array (read it whole).
    """
    n_steps = len(times)
    if n_steps <= 1:
        return None
    try:
        steps = group["Steps"]
        if kind == "points":
            if "PointOffsets" in steps:
                offsets = np.asarray(steps["PointOffsets"][:], dtype=np.int64).ravel()
                counts = np.asarray(group["NumberOfPoints"][:], dtype=np.int64).ravel()
                if offsets.size == n_steps:
                    count = int(counts[-1]) if counts.size == n_steps else int(counts[0])
                    return int(offsets[-1]), count
        if kind in ("point_data", "cell_data") and name is not None:
            offset_key = "PointDataOffsets" if kind == "point_data" else "CellDataOffsets"
            if offset_key in steps and name in steps[offset_key]:
                offsets = np.asarray(steps[offset_key][name][:], dtype=np.int64).ravel()
                if offsets.size == n_steps:
                    # Without the per-step counts the last step runs to the
                    # dataset end (append layout: steps tile the array).
                    dataset = (
                        group["PointData"][name]
                        if kind == "point_data"
                        else group["CellData"][name]
                    )
                    return int(offsets[-1]), int(dataset.shape[0] - offsets[-1])
    except XdmfError:
        raise
    except Exception:
        pass
    return None


def _vtkhdf_read_block(group, block_name: str) -> dict:
    """Read one VTKHDF ``UnstructuredGrid`` block group (latest step)."""
    times = _vtkhdf_group_times(group)
    n_steps = len(times)
    points_dataset = group["Points"]
    points_all = np.asarray(points_dataset[:], dtype=float)
    points_slice = _vtkhdf_step_slice(group, times, "points", None)
    if points_slice is not None:
        start, count = points_slice
        points = points_all[start : start + count]
    else:
        counts = np.asarray(group["NumberOfPoints"][:], dtype=np.int64).ravel()
        if n_steps > 1 and counts.size == n_steps and points_all.shape[0] != int(counts[-1]):
            points = points_all[-int(counts[-1]) :]
        else:
            points = points_all
    points = _pad_to_xyz(points)
    types = np.asarray(group["Types"][:], dtype=np.int64).ravel()
    offsets = np.asarray(group["Offsets"][:], dtype=np.int64).ravel()
    connectivity = np.asarray(group["Connectivity"][:], dtype=np.int64).ravel()
    n_cells = int(types.shape[0])
    if offsets.size != n_cells + 1 or connectivity.size < 0:
        raise XdmfError(f"VTKHDF block '{block_name}' has inconsistent cell offsets")
    grouped: dict[int, list[np.ndarray]] = {}
    for cell_id in range(n_cells):
        start = int(offsets[cell_id])
        end = int(offsets[cell_id + 1])
        if start < 0 or end < start or end > connectivity.size:
            raise XdmfError(f"VTKHDF block '{block_name}' has out-of-range cell offsets")
        conn = connectivity[start:end]
        if conn.size == 0:
            continue
        grouped.setdefault(
            _normalize_vtkhdf_cell_type(int(types[cell_id]), int(conn.size)), []
        ).append(conn)
    cells: list[tuple[int, np.ndarray]] = []
    for vtk_id, conn_list in sorted(grouped.items()):
        if len({len(c) for c in conn_list}) != 1:
            raise XdmfError(f"VTKHDF block '{block_name}' mixes cell widths for type {vtk_id}")
        cells.append((vtk_id, np.stack(conn_list)))
    point_data: dict[str, np.ndarray] = {}
    if "PointData" in group:
        for name in group["PointData"].keys():
            dataset = group["PointData"][name]
            arr = np.asarray(dataset[:])
            data_slice = _vtkhdf_step_slice(group, times, "point_data", name)
            if data_slice is not None:
                start, count = data_slice
                arr = arr[start : start + count]
            elif n_steps > 1 and arr.ndim >= 1 and arr.shape[0] != points.shape[0]:
                arr = arr[-points.shape[0] :]
            point_data[str(name)] = _ensure_float(arr, str(name))
    cell_data: dict[str, np.ndarray] = {}
    if "CellData" in group:
        for name in group["CellData"].keys():
            dataset = group["CellData"][name]
            arr = np.asarray(dataset[:])
            data_slice = _vtkhdf_step_slice(group, times, "cell_data", name)
            if data_slice is not None:
                start, count = data_slice
                arr = arr[start : start + count]
            elif n_steps > 1 and arr.ndim >= 1 and arr.shape[0] != n_cells:
                arr = arr[-n_cells:] if n_cells else arr[:0]
            cell_data[str(name)] = _ensure_float(arr, str(name))
    return {
        "name": block_name,
        "times": times,
        "points": points,
        "cells": cells,
        "point_data": point_data,
        "cell_data": cell_data,
    }


def _vtkhdf_discover_blocks(root) -> list[tuple[str, object]]:
    """List ``(name, group)`` block groups under a ``VTKHDF`` root group."""
    root_type = ""
    try:
        root_type = _decode_attr(root.attrs.get("Type", ""))
    except Exception:
        root_type = ""
    if root_type == "UnstructuredGrid":
        return [("mesh", root)]
    blocks: list[tuple[str, object]] = []
    for key in root.keys():
        if key == "Assembly":
            # Assembly holds SoftLinks back at each block; not a block.
            continue
        try:
            child = root[key]
        except (KeyError, ValueError):
            continue
        if not hasattr(child, "keys"):
            continue
        child_type = ""
        try:
            child_type = _decode_attr(child.attrs.get("Type", ""))
        except Exception:
            child_type = ""
        if child_type == "UnstructuredGrid" or ("Points" in child and "Types" in child):
            blocks.append((str(key), child))
    blocks.sort(key=lambda item: item[0])
    return blocks


def _merge_blocks(block_meshes: list[dict], source: Path) -> dict:
    """Merge per-block grids into one MeshData dict (latest step each)."""
    if not block_meshes:
        raise XdmfError(f"VTKHDF file '{source}' has no UnstructuredGrid blocks")
    if len(block_meshes) == 1:
        only = block_meshes[0]
        n_cells = sum(len(c) for _, c in only["cells"])
        return {
            "points": only["points"],
            "cells": only["cells"],
            "point_data": dict(only["point_data"]),
            "cell_data": dict(only["cell_data"]),
            "blocks": [{"name": only["name"], "count": int(n_cells)}],
            "times": list(only["times"]),
            "source": str(source),
            "block_names": [only["name"]],
        }
    total_points = sum(len(block["points"]) for block in block_meshes)
    point_names: list[str] = []
    for block in block_meshes:
        for name in block["point_data"]:
            if name not in point_names:
                point_names.append(name)
    total_cells = sum(sum(len(c) for _, c in block["cells"]) for block in block_meshes)
    cell_names: list[str] = []
    for block in block_meshes:
        for name in block["cell_data"]:
            if name not in cell_names:
                cell_names.append(name)
    merged_points = np.zeros((total_points, 3))
    merged_point_data: dict[str, np.ndarray] = {}
    for name in point_names:
        width = 0
        for block in block_meshes:
            arr = block["point_data"].get(name)
            if arr is not None:
                width = max(
                    width, int(np.asarray(arr).shape[1] if np.asarray(arr).ndim == 2 else 1)
                )
        merged_point_data[name] = np.full((total_points, max(width, 1)), np.nan)
    merged_cells: list[tuple[int, np.ndarray]] = []
    merged_cell_data: dict[str, np.ndarray] = {}
    for name in cell_names:
        merged_cell_data[name] = np.full((total_cells,), np.nan)
    blocks: list[dict] = []
    point_cursor = 0
    cell_cursor = 0
    for block in block_meshes:
        n_points = len(block["points"])
        merged_points[point_cursor : point_cursor + n_points] = block["points"]
        for name, values in block["point_data"].items():
            arr = _ensure_float(values, name)
            target = merged_point_data[name]
            if arr.ndim == 1:
                target[point_cursor : point_cursor + n_points, 0] = arr
            else:
                target[point_cursor : point_cursor + n_points, : arr.shape[1]] = arr
        block_cell_count = 0
        for vtk_id, conn in block["cells"]:
            merged_cells.append((vtk_id, np.asarray(conn, dtype=np.int64) + point_cursor))
            block_cell_count += len(conn)
        for name, values in block["cell_data"].items():
            arr = _ensure_float(values, name).ravel()
            merged_cell_data[name][cell_cursor : cell_cursor + len(arr)] = arr
        blocks.append({"name": block["name"], "count": int(block_cell_count)})
        point_cursor += n_points
        cell_cursor += block_cell_count
    times = sorted({float(t) for block in block_meshes for t in block["times"]})
    return {
        "points": merged_points,
        "cells": merged_cells,
        "point_data": merged_point_data,
        "cell_data": merged_cell_data,
        "blocks": blocks,
        "times": times,
        "source": str(source),
        "block_names": [block["name"] for block in block_meshes],
    }


def _read_vtkhdf(path: Path) -> dict:
    """Read a VTKHDF file with h5py (latest step, blocks merged)."""
    h5py = _load_h5py()
    try:
        h5file = h5py.File(str(path), "r")
    except Exception as exc:
        raise XdmfError(f"Could not open VTKHDF file '{path}': {exc}") from None
    try:
        if "VTKHDF" not in h5file:
            raise XdmfError(f"VTKHDF file '{path}' has no VTKHDF group")
        root = h5file["VTKHDF"]
        blocks = _vtkhdf_discover_blocks(root)
        if not blocks:
            raise XdmfError(f"VTKHDF file '{path}' has no UnstructuredGrid blocks")
        block_meshes = [_vtkhdf_read_block(group, name) for name, group in blocks]
        return _merge_blocks(block_meshes, path)
    except XdmfError:
        raise
    except Exception as exc:
        raise XdmfError(f"Could not read VTKHDF file '{path}': {exc}") from None
    finally:
        try:
            h5file.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# VTX reader (VTK ADIOS2)
# ---------------------------------------------------------------------------


def _vtx_reader_class(vtk):
    """Return the VTK ADIOS2 VTX reader class, or None when unavailable."""
    for name in ("vtkADIOS2VTXReader", "vtkVTXReader"):
        klass = getattr(vtk, name, None)
        if klass is not None:
            return klass
    return None


def _read_vtx_dataset(path: Path):
    """Read a VTX ``.bp`` directory into a VTK dataset via VTK."""
    vtk, _numpy_support = _load_vtk()
    reader_cls = _vtx_reader_class(vtk)
    if reader_cls is None:
        raise XdmfError(
            "VTX (.bp) reading requires an ADIOS2-capable VTK "
            "(vtkADIOS2VTXReader); the installed vtk has no VTX reader"
        )
    reader = reader_cls()
    try:
        reader.SetFileName(str(path))
        reader.Update()
    except Exception as exc:
        raise XdmfError(f"Could not read VTX file '{path}': {exc}") from None
    output = reader.GetOutput() if hasattr(reader, "GetOutput") else None
    if output is None:
        raise XdmfError(f"VTX file '{path}' produced no dataset")
    return vtk, output


def _vtx_dataset_points_scalars(vtk, numpy_support, dataset) -> dict:
    """Extract points + point scalars from one VTK dataset (VTX path).

    The legacy write goes through VTK directly (the ADIOS2 directory cannot
    be parsed with numpy alone); the point geometry extracted here backs the
    series metadata and the conversion JSON.
    """
    points_obj = dataset.GetPoints() if hasattr(dataset, "GetPoints") else None
    if points_obj is None:
        raise XdmfError("VTX dataset has no points")
    points = _pad_to_xyz(np.asarray(numpy_support.vtk_to_numpy(points_obj.GetData()), dtype=float))
    point_data: dict[str, np.ndarray] = {}
    point_attrs = dataset.GetPointData() if hasattr(dataset, "GetPointData") else None
    if point_attrs is not None:
        for index in range(point_attrs.GetNumberOfArrays()):
            array = point_attrs.GetArray(index)
            if array is None or not array.GetName():
                continue
            try:
                values = np.asarray(numpy_support.vtk_to_numpy(array), dtype=float)
            except Exception:
                continue
            point_data[str(array.GetName())] = values
    try:
        n_cells = int(dataset.GetNumberOfCells())
    except Exception:
        n_cells = 0
    return {"points": points, "point_data": point_data, "n_cells": n_cells}


def _read_vtx(path: Path) -> dict:
    """Read a VTX ``.bp`` directory into a one-block MeshData dict.

    Geometry points and point scalars come out of the VTK dataset (the
    ADIOS2 container has no numpy-friendly layout); connectivity is
    recovered by writing the dataset to a temporary legacy file and
    parsing it back, so the shared legacy writer stays the only VTK
    write path. The round-trip is skipped when VTK only reports points
    (single-step geometry is still viewable).
    """
    vtk, numpy_support = _load_vtk()
    _vtk, dataset = _read_vtx_dataset(path)
    # MultiBlockDataSet (parallel VTX): fold every leaf into one list of
    # converters. Composite outputs write out block-by-block below.
    datasets: list = []
    if hasattr(dataset, "GetNumberOfBlocks") and hasattr(dataset, "GetBlock"):
        try:
            n_blocks = int(dataset.GetNumberOfBlocks())
        except Exception:
            n_blocks = 0
        for index in range(n_blocks):
            try:
                leaf = dataset.GetBlock(index)
            except Exception:
                leaf = None
            if leaf is not None and hasattr(leaf, "GetPoints"):
                datasets.append(leaf)
    if not datasets:
        datasets = [dataset]
    if len(datasets) == 1:
        info = _vtx_dataset_points_scalars(vtk, numpy_support, datasets[0])
        cells = _legacy_cells_from_vtk(vtk, numpy_support, datasets[0])
        n_cells = info["n_cells"]
        if n_cells == 0 and cells:
            n_cells = sum(len(c) for _, c in cells)
        return {
            "points": info["points"],
            "cells": cells,
            "point_data": info["point_data"],
            "cell_data": {},
            "blocks": [{"name": "mesh", "count": int(n_cells)}],
            "times": [0.0],
            "source": str(path),
            "block_names": None,
        }
    merged = _merge_vtx_datasets(vtk, numpy_support, datasets, path)
    return merged


def _legacy_cells_from_vtk(vtk, numpy_support, dataset) -> list[tuple[int, np.ndarray]]:
    """Recover cells from a vtkPolyData/vtkUnstructuredGrid as (type, conn).

    PolyData: verts/lines/polys are unpacked with ``vtkCellArray``. For
    UnstructuredGrid the offsets/connectivity/types arrays are read through
    the cells array. Higher-order cell ids pass through unchanged.
    """
    try:
        n_cells = int(dataset.GetNumberOfCells())
    except Exception:
        n_cells = 0
    if n_cells == 0:
        return []
    # UnstructuredGrid: read Offsets + Connectivity + Types.
    if hasattr(dataset, "GetCells") and hasattr(dataset, "GetCellTypes"):
        try:
            cell_array = dataset.GetCells()
            n_ids = int(cell_array.GetNumberOfCells())
            offsets = np.asarray(
                numpy_support.vtk_to_numpy(cell_array.GetOffsets()), dtype=np.int64
            )
            connectivity = np.asarray(
                numpy_support.vtk_to_numpy(cell_array.GetConnectivity()), dtype=np.int64
            )
            types = np.asarray(
                numpy_support.vtk_to_numpy(dataset.GetCellTypes()), dtype=np.int64
            ).ravel()
            _ = n_ids
        except Exception:
            offsets = np.zeros(0, dtype=np.int64)
            connectivity = np.zeros(0, dtype=np.int64)
            types = np.zeros(0, dtype=np.int64)
        if offsets.size == n_cells + 1 and types.size == n_cells:
            grouped: dict[int, list[np.ndarray]] = {}
            for cell_id in range(n_cells):
                start, end = int(offsets[cell_id]), int(offsets[cell_id + 1])
                if 0 <= start <= end <= connectivity.size:
                    grouped.setdefault(int(types[cell_id]), []).append(connectivity[start:end])
            cells = []
            for vtk_id, conn_list in sorted(grouped.items()):
                cells.append((vtk_id, np.stack(conn_list)))
            return cells
    # PolyData: unpack Verts/Lines/Polys.
    cells = []
    specs = (
        (1, "GetVerts"),
        (3, "GetLines"),
        (7, "GetPolys"),
    )
    for vtk_id, getter in specs:
        if not hasattr(dataset, getter):
            continue
        try:
            cell_array = getattr(dataset, getter)()
            if cell_array is None:
                continue
            offsets = np.asarray(
                numpy_support.vtk_to_numpy(cell_array.GetOffsets()), dtype=np.int64
            )
            connectivity = np.asarray(
                numpy_support.vtk_to_numpy(cell_array.GetConnectivity()), dtype=np.int64
            )
        except Exception:
            continue
        if offsets.size <= 1:
            continue
        group = []
        for cell_id in range(offsets.size - 1):
            start, end = int(offsets[cell_id]), int(offsets[cell_id + 1])
            if 0 <= start <= end <= connectivity.size:
                group.append(connectivity[start:end])
        if group and len({len(c) for c in group}) == 1:
            cells.append((vtk_id, np.stack(group)))
    return cells


def _merge_vtx_datasets(vtk, numpy_support, datasets: list, path: Path) -> dict:
    """Merge several VTX leaf datasets into one MeshData dict."""
    infos = [_vtx_dataset_points_scalars(vtk, numpy_support, ds) for ds in datasets]
    cell_lists = [_legacy_cells_from_vtk(vtk, numpy_support, ds) for ds in datasets]
    total_points = sum(len(info["points"]) for info in infos)
    point_names: list[str] = []
    for info in infos:
        for name in info["point_data"]:
            if name not in point_names:
                point_names.append(name)
    merged_points = np.zeros((total_points, 3))
    merged_point_data: dict[str, np.ndarray] = {}
    for name in point_names:
        width = 1
        for info in infos:
            arr = info["point_data"].get(name)
            if arr is not None:
                width = max(width, int(arr.shape[1] if arr.ndim == 2 else 1))
        merged_point_data[name] = np.full((total_points, max(width, 1)), np.nan)
    merged_cells: list[tuple[int, np.ndarray]] = []
    blocks: list[dict] = []
    point_cursor = 0
    for info, cells in zip(infos, cell_lists, strict=False):
        n_points = len(info["points"])
        merged_points[point_cursor : point_cursor + n_points] = info["points"]
        for name, values in info["point_data"].items():
            target = merged_point_data[name]
            if values.ndim == 1:
                target[point_cursor : point_cursor + n_points, 0] = values
            else:
                target[point_cursor : point_cursor + n_points, : values.shape[1]] = values
        block_count = 0
        for vtk_id, conn in cells:
            merged_cells.append((vtk_id, np.asarray(conn, dtype=np.int64) + point_cursor))
            block_count += len(conn)
        blocks.append({"name": f"block_{len(blocks) + 1}", "count": int(block_count)})
        point_cursor += n_points
    return {
        "points": merged_points,
        "cells": merged_cells,
        "point_data": merged_point_data,
        "cell_data": {},
        "blocks": blocks,
        "times": [0.0],
        "source": str(path),
        "block_names": None,
    }


# ---------------------------------------------------------------------------
# Mesh dispatch + series extraction + legacy writer
# ---------------------------------------------------------------------------


def _read_mesh_data(path: Path) -> dict:
    """Read the latest step of a supported file into a MeshData dict."""
    fmt = _detect_format(path)
    _require_xdmf_reader(fmt)
    if fmt == "xdmf":
        return _read_xdmf(path)
    if fmt == "vtkhdf":
        return _read_vtkhdf(path)
    return _read_vtx(path)


def _series_steps_for_vtkhdf(path: Path) -> tuple[dict, list[float], list[dict]]:
    """Return ``(mesh, times, per-step point/cell arrays)`` for a VTKHDF file.

    Each step dict holds ``point_data``/``cell_data`` merged across blocks
    with NaN padding where a block lacks an array, so every step shares the
    latest-step geometry.
    """
    h5py = _load_h5py()
    try:
        h5file = h5py.File(str(path), "r")
    except Exception as exc:
        raise XdmfError(f"Could not open VTKHDF file '{path}': {exc}") from None
    try:
        if "VTKHDF" not in h5file:
            raise XdmfError(f"VTKHDF file '{path}' has no VTKHDF group")
        root = h5file["VTKHDF"]
        blocks = _vtkhdf_discover_blocks(root)
        if not blocks:
            raise XdmfError(f"VTKHDF file '{path}' has no UnstructuredGrid blocks")
        block_meshes = [_vtkhdf_read_block(group, name) for name, group in blocks]
    except XdmfError:
        raise
    except Exception as exc:
        raise XdmfError(f"Could not read VTKHDF file '{path}': {exc}") from None
    finally:
        try:
            h5file.close()
        except Exception:
            pass
    times = sorted({float(t) for block in block_meshes for t in block["times"]})
    if len(block_meshes) == 1:
        block = block_meshes[0]
        # Re-read every step's arrays for this block (geometry is static).
        steps = _vtkhdf_series_steps_single(path, block)
        mesh = _merge_blocks([block], path)
        return mesh, times, steps
    # Multi-block: latest geometry merged; per-step arrays re-derived by
    # re-reading each block step. Geometry offsets stay constant because
    # every step merges in the same block order (verified in tests).
    merged = _merge_blocks(block_meshes, path)
    steps = []
    for step_index, time_value in enumerate(times):
        point_data: dict[str, list[np.ndarray]] = {}
        cell_data: dict[str, list[np.ndarray]] = {}
        for block in block_meshes:
            per_step_points = _vtkhdf_block_arrays_at_time(path, block["name"], time_value)
            for name, values in per_step_points["point"].items():
                point_data.setdefault(name, []).append(_ensure_float(values, name))
            for name, values in per_step_points["cell"].items():
                cell_data.setdefault(name, []).append(_ensure_float(values, name))
        step_points: dict[str, np.ndarray] = {}
        for name, arrays in point_data.items():
            step_points[name] = arrays[0] if len(arrays) == 1 else np.concatenate(arrays)
        step_cells: dict[str, np.ndarray] = {}
        for name, arrays in cell_data.items():
            step_cells[name] = arrays[0] if len(arrays) == 1 else np.concatenate(arrays)
        steps.append(
            {"time": float(time_value), "point_data": step_points, "cell_data": step_cells}
        )
        _ = step_index
    return merged, times, steps


def _vtkhdf_series_steps_single(path: Path, block: dict) -> list[dict]:
    """Per-step arrays for a single-block VTKHDF file (all steps)."""
    times = list(block["times"])
    steps: list[dict] = []
    for time_value in times:
        arrays = _vtkhdf_block_arrays_at_time(path, block["name"], time_value, block_hint=block)
        steps.append(
            {"time": float(time_value), "point_data": arrays["point"], "cell_data": arrays["cell"]}
        )
    return steps


def _vtkhdf_block_arrays_at_time(
    path: Path, block_name: str, time_value: float, block_hint=None
) -> dict:
    """Point/cell arrays of one block at one time (``times`` must match)."""
    h5py = _load_h5py()
    try:
        h5file = h5py.File(str(path), "r")
    except Exception as exc:
        raise XdmfError(f"Could not open VTKHDF file '{path}': {exc}") from None
    try:
        root = h5file["VTKHDF"]
        blocks = dict(_vtkhdf_discover_blocks(root))
        if block_name not in blocks:
            raise XdmfError(f"VTKHDF block '{block_name}' not found in '{path}'")
        group = blocks[block_name]
        times = _vtkhdf_group_times(group)
        index = None
        for candidate, value in enumerate(times):
            if abs(value - float(time_value)) < 1e-9:
                index = candidate
                break
        if index is None:
            raise XdmfError(f"VTKHDF block '{block_name}' has no step at t={time_value}")
        point_data: dict[str, np.ndarray] = {}
        if "PointData" in group:
            for name in group["PointData"].keys():
                arr = np.asarray(group["PointData"][name][:])
                offsets = None
                try:
                    steps = group["Steps"]["PointDataOffsets"]
                    if name in steps:
                        offsets = np.asarray(steps[name][:], dtype=np.int64).ravel()
                except Exception:
                    offsets = None
                if offsets is not None and offsets.size == len(times):
                    start = int(offsets[index])
                    end = int(offsets[index + 1]) if index + 1 < offsets.size else int(arr.shape[0])
                    arr = arr[start:end]
                elif len(times) > 1 and arr.ndim >= 1:
                    # Unstacked fallback: times tile the array in equal
                    # chunks when no explicit offsets exist.
                    chunk = arr.shape[0] // len(times)
                    if chunk > 0 and arr.shape[0] % len(times) == 0:
                        arr = arr[index * chunk : (index + 1) * chunk]
                point_data[str(name)] = _ensure_float(arr, str(name))
        cell_data: dict[str, np.ndarray] = {}
        if "CellData" in group:
            for name in group["CellData"].keys():
                arr = np.asarray(group["CellData"][name][:])
                offsets = None
                try:
                    steps = group["Steps"]["CellDataOffsets"]
                    if name in steps:
                        offsets = np.asarray(steps[name][:], dtype=np.int64).ravel()
                except Exception:
                    offsets = None
                if offsets is not None and offsets.size == len(times):
                    start = int(offsets[index])
                    end = int(offsets[index + 1]) if index + 1 < offsets.size else int(arr.shape[0])
                    arr = arr[start:end]
                cell_data[str(name)] = _ensure_float(arr, str(name))
        return {"point": point_data, "cell": cell_data}
    finally:
        try:
            h5file.close()
        except Exception:
            pass


def _series_steps_for_xdmf(path: Path) -> tuple[dict, list[float], list[dict]]:
    """Per-step arrays for a temporal XDMF file (latest geometry)."""
    mesh = _read_xdmf(path)
    temporal = _xdmf_temporal_functions(path)
    if not temporal:
        steps = [{"time": 0.0, "point_data": dict(mesh["point_data"]), "cell_data": {}}]
        # Cell data from the static read stays on the single step.
        for name, values in (mesh.get("cell_data") or {}).items():
            if isinstance(values, dict):
                stacked = values.get("per_block") or []
                steps[0]["cell_data"][name] = np.concatenate(stacked) if stacked else np.zeros(0)
            else:
                steps[0]["cell_data"][name] = np.asarray(values)
        return mesh, [0.0], steps
    times = sorted({float(t) for entries in temporal.values() for t, _grid in entries})
    # The mesh is shared across steps; only the functions change.
    steps = []
    for time_value in times:
        point_data: dict[str, np.ndarray] = {}
        for name, entries in temporal.items():
            chosen = next((grid for t, grid in entries if abs(t - time_value) < 1e-9), None)
            if chosen is None:
                continue
            values = _xdmf_attribute_grid(path, chosen, name)
            if values is not None:
                point_data[name] = _ensure_float(values, name)
        steps.append({"time": float(time_value), "point_data": point_data, "cell_data": {}})
    return mesh, times, steps


#: Boundary-surface caps for the shared time-series payload.
MAX_SERIES_SURFACE_TRIANGLES = 100_000
MAX_SERIES_SURFACE_NODES = 50_000


def _series_surface(mesh):
    """Boundary triangles for tetrahedral mesh data, or ``None``.

    The native time-series viewer renders a translucent shell behind its
    point cloud when this is present. Node indices are remapped to the
    surface-only position list so the payload stays bounded; other cell
    types (hexa/wedge/pyramid) fall back to the point cloud.

    Face counting streams over the tetrahedra and aborts as soon as the
    boundary is provably over the triangle cap: with ``singles`` faces seen
    once so far and ``remaining`` tetrahedra unprocessed, each remaining
    tetrahedron contributes at most four face mentions and each mention
    retires at most one single, so the final boundary has at least
    ``singles - 4 * remaining`` triangles. Output is unchanged whenever the
    boundary fits the caps; the node cap is checked on the (already
    triangle-bounded) boundary below.
    """
    points = np.asarray(mesh.get("points"), dtype=float)
    if points.ndim != 2 or points.shape[1] < 3:
        return None
    tet_blocks = []
    tet_total = 0
    for vtk_id, conn in mesh.get("cells") or []:
        if int(vtk_id) != 10:  # VTK_TETRA
            continue
        try:
            blocks = np.asarray(conn, dtype=np.int64)
        except (TypeError, ValueError):
            continue
        if blocks.ndim != 2 or blocks.shape[1] < 4:
            continue
        tet_blocks.append(blocks)
        tet_total += int(blocks.shape[0])
    if tet_total == 0:
        return None
    faces: dict[tuple[int, int, int], int] = {}
    singles = 0
    seen = 0
    for blocks in tet_blocks:
        for row in blocks:
            seen += 1
            for a, b, c in ((0, 1, 2), (0, 1, 3), (0, 2, 3), (1, 2, 3)):
                tri = tuple(sorted((int(row[a]), int(row[b]), int(row[c]))))
                if len(set(tri)) != 3:
                    continue
                count = faces.get(tri)
                if count is None:
                    faces[tri] = 1
                    singles += 1
                elif count == 1:
                    faces[tri] = 2
                    singles -= 1
                else:
                    faces[tri] = count + 1
            if singles - 4 * (tet_total - seen) > MAX_SERIES_SURFACE_TRIANGLES:
                return None
    boundary = [tri for tri, count in faces.items() if count == 1]
    if not boundary or len(boundary) > MAX_SERIES_SURFACE_TRIANGLES:
        return None
    used = sorted({index for tri in boundary for index in tri})
    if not used or len(used) > MAX_SERIES_SURFACE_NODES:
        return None
    remap = {index: at for at, index in enumerate(used)}
    return {
        "positions": [
            [float(points[index, 0]), float(points[index, 1]), float(points[index, 2])]
            for index in used
        ],
        "triangles": [[remap[index] for index in tri] for tri in boundary],
    }


def extract_xdmf_series(path, max_steps=None, max_points=DEFAULT_MAX_POINTS):
    """Extract an XDMF/VTKHDF/VTX time series to a JSON-safe dict.

    Validators run before any heavy import. The payload mirrors
    ``plugins.base.lib.exodus_series`` (decimated nodes, per-step value
    summaries, global ranges) so the native time-slider viewer can drive
    it. Geometry is shared across steps; only the scalars change.
    """
    source = _require_xdmf_path(path)
    cap = _require_max_steps(max_steps)
    budget = _require_max_points(max_points)
    fmt = _detect_format(source)
    _require_xdmf_reader(fmt)
    if fmt == "xdmf":
        mesh, times, steps_data = _series_steps_for_xdmf(source)
    elif fmt == "vtkhdf":
        if not HAS_H5PY:
            raise XdmfError("h5py is not installed (required for VTKHDF series)")
        mesh, times, steps_data = _series_steps_for_vtkhdf(source)
    else:
        mesh = _read_vtx(source)
        times = list(mesh.get("times") or [0.0])
        steps_data = [
            {"time": float(times[-1]), "point_data": dict(mesh["point_data"]), "cell_data": {}}
        ]
        times = [float(times[-1])]
    points = np.asarray(mesh["points"], dtype=float)
    n_nodes = int(points.shape[0])
    n_elements = int(sum(len(c) for _, c in mesh["cells"]))
    node_idx = decimate_indices(n_nodes, budget)
    decimated_nodes = [[float(x), float(y), float(z)] for x, y, z in points[node_idx]]
    blocks = mesh.get("blocks") or [{"name": "mesh", "count": n_elements}]
    if cap is not None:
        steps_data = steps_data[:cap]
        times = times[:cap]
    steps = []
    for index, step in enumerate(steps_data):
        values: dict[str, dict] = {}
        for name, arrays in step["point_data"].items():
            values[str(name)] = summarize_values(np.asarray(arrays))
        for name, arrays in step["cell_data"].items():
            values[str(name)] = summarize_values(np.asarray(arrays))
        steps.append(
            {
                "index": int(index),
                "time": float(step["time"]),
                "mesh": {
                    "nNodes": int(n_nodes),
                    "nElements": int(n_elements),
                    "nodes": decimated_nodes,
                    "blocks": blocks,
                },
                "values": values,
            }
        )
    point_names: list[str] = []
    cell_names: list[str] = []
    for step in steps_data:
        for name in step["point_data"]:
            if name not in point_names:
                point_names.append(name)
        for name in step["cell_data"]:
            if name not in cell_names:
                cell_names.append(name)
    arrays = [
        {"name": name, "location": "node", "range": _global_range(steps, name)}
        for name in point_names
    ]
    arrays += [
        {"name": name, "location": "cell", "range": _global_range(steps, name)}
        for name in cell_names
    ]
    payload = {
        "sourceFile": str(source),
        "nSteps": int(len(steps)),
        "arrays": arrays,
        "steps": steps,
    }
    surface = _series_surface(mesh)
    if surface is not None:
        payload["surface"] = surface
    return payload


# ---------------------------------------------------------------------------
# Full-resolution field probes (nearest-node sampling over every step)
# ---------------------------------------------------------------------------


def _require_probe_points(points) -> np.ndarray:
    """Validate probe points: 1-256 finite ``[x, y, z]`` triples."""
    if isinstance(points, np.ndarray):
        raw = points.tolist()
    elif isinstance(points, (list, tuple)):
        raw = list(points)
    else:
        raise XdmfError("probe points must be a JSON array of 1-256 [x, y, z] triples")
    if not 1 <= len(raw) <= PROBE_MAX_POINTS:
        raise XdmfError(
            f"probe points must contain 1-{PROBE_MAX_POINTS} [x, y, z] triples (got {len(raw)})"
        )
    validated: list[list[float]] = []
    for index, item in enumerate(raw):
        if isinstance(item, (str, bytes)) or not isinstance(item, (list, tuple)):
            raise XdmfError(f"probe point {index} is not an [x, y, z] triple")
        if len(item) != 3:
            raise XdmfError(f"probe point {index} is not an [x, y, z] triple")
        coordinates: list[float] = []
        for value in item:
            if isinstance(value, bool) or not isinstance(
                value, (int, float, np.integer, np.floating)
            ):
                raise XdmfError(f"probe point {index} has a non-numeric coordinate")
            number = float(value)
            if not np.isfinite(number):
                raise XdmfError(f"probe point {index} has a non-finite coordinate")
            coordinates.append(number)
        validated.append(coordinates)
    return np.asarray(validated, dtype=float)


def _require_probe_arrays(arrays):
    """Validate the optional point-data array name list (None means all)."""
    if arrays is None:
        return None
    if isinstance(arrays, (str, bytes)):
        arrays = [arrays]
    if not isinstance(arrays, (list, tuple)):
        raise XdmfError("arrays must be a list of point-data array names")
    validated: list[str] = []
    for name in arrays:
        if not isinstance(name, str) or not name.strip():
            raise XdmfError("array names must be non-empty strings")
        stripped = name.strip()
        if stripped not in validated:
            validated.append(stripped)
    return validated or None


def _probe_nearest_nodes(nodes: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Nearest node index per probe point (Euclidean, ties keep the first)."""
    nearest = np.empty(points.shape[0], dtype=int)
    for index, point in enumerate(points):
        deltas = nodes[:, :3] - point
        nearest[index] = int(np.argmin(np.einsum("ij,ij->i", deltas, deltas)))
    return nearest


def _probe_array_width(steps_data: list[dict], name: str) -> int:
    """Component count of one point array (1 for scalars or when absent)."""
    for step in steps_data:
        values = (step.get("point_data") or {}).get(name)
        if values is None:
            continue
        shape = np.asarray(values).shape
        return int(shape[1]) if len(shape) > 1 else 1
    return 1


def _probe_sample_values(values, nearest: np.ndarray) -> list[float | None]:
    """Sample one step's point array at the nearest nodes (component 0).

    Non-finite samples become ``None`` so the payload stays valid JSON.
    """
    array = np.asarray(values)
    if array.ndim > 1:
        array = array[:, 0]
    flat = np.asarray(array, dtype=float).ravel()
    sampled: list[float | None] = []
    for node in nearest:
        index = int(node)
        if index >= flat.size:
            sampled.append(None)
            continue
        value = float(flat[index])
        sampled.append(value if np.isfinite(value) else None)
    return sampled


def probe_xdmf_field(path, points, arrays=None):
    """Sample full-resolution node fields at 3D points for every exported time.

    Inputs: ``path`` (``.xdmf``/``.xmf``, ``.vtkhdf`` or ``.bp``), ``points``
    (1-256 finite ``[x, y, z]`` triples) and optional ``arrays`` (point-data
    array names; omitted means every point-data array). Validators run before
    any heavy import. Each point maps to its nearest mesh node once and keeps
    that node for every step, so a probe reads the same location even when the
    playback series is decimated. Cell-centered arrays are skipped with a
    finding (this pass samples nodes only). VTX exposes a single latest step;
    the payload reports one step instead of inventing times.

    Output: ``{"sourceFile", "points", "arrays", "findings", "steps"}`` where
    each step holds ``{"time", "values": {array: [value per point]}}`` and
    missing/non-finite values are ``None``.
    """
    source = _require_xdmf_path(path)
    probe_points = _require_probe_points(points)
    requested = _require_probe_arrays(arrays)
    fmt = _detect_format(source)
    _require_xdmf_reader(fmt)
    if fmt == "xdmf":
        mesh, _times, steps_data = _series_steps_for_xdmf(source)
    elif fmt == "vtkhdf":
        if not HAS_H5PY:
            raise XdmfError("h5py is not installed (required for VTKHDF probe)")
        mesh, _times, steps_data = _series_steps_for_vtkhdf(source)
    else:
        mesh = _read_vtx(source)
        steps_data = [
            {
                "time": float((mesh.get("times") or [0.0])[-1]),
                "point_data": dict(mesh["point_data"]),
                "cell_data": {},
            }
        ]
    if not steps_data:
        raise XdmfError(f"XDMF file '{source}' has no readable time steps")
    nodes = _pad_to_xyz(mesh["points"])
    if nodes.shape[0] == 0:
        raise XdmfError(f"XDMF file '{source}' has no node geometry to probe")
    nearest = _probe_nearest_nodes(nodes, probe_points)
    point_names: list[str] = []
    cell_names: list[str] = []
    for step in steps_data:
        for name in step.get("point_data") or {}:
            if str(name) not in point_names:
                point_names.append(str(name))
        for name in step.get("cell_data") or {}:
            if str(name) not in cell_names:
                cell_names.append(str(name))
    # Static XDMF carries its cell attributes on the mesh grid, not the
    # temporal steps; still report them as unsupported instead of ignoring.
    for name in mesh.get("cell_data") or {}:
        if str(name) not in cell_names:
            cell_names.append(str(name))
    findings: list[str] = []
    if fmt == "vtx":
        findings.append("VTX (.bp) exposes only the latest step; values reflect that single step.")
    selected: list[str] = []
    if requested is None:
        selected = list(point_names)
        for name in cell_names:
            findings.append(f"Array '{name}' is cell-centered; point probes sample node data only.")
    else:
        for name in requested:
            if name in point_names:
                selected.append(name)
            elif name in cell_names:
                findings.append(
                    f"Array '{name}' is cell-centered; point probes sample node data only."
                )
            else:
                available = ", ".join(point_names) or "none"
                raise XdmfError(
                    f"Unknown point-data array '{name}' in '{source}' (available: {available})"
                )
    if not selected:
        if requested:
            raise XdmfError(
                "None of the requested arrays can be probed at nodes "
                "(cell-centered arrays are not supported)"
            )
        raise XdmfError(f"XDMF file '{source}' has no point-data arrays to probe")
    for name in selected:
        width = _probe_array_width(steps_data, name)
        if width > 1:
            findings.append(f"Array '{name}' has {width} components; probing component 0.")
    steps = []
    for step in steps_data:
        point_data = step.get("point_data") or {}
        values: dict[str, list[float | None]] = {}
        for name in selected:
            step_values = point_data.get(name)
            if step_values is None:
                values[name] = [None] * len(probe_points)
            else:
                values[name] = _probe_sample_values(step_values, nearest)
        steps.append({"time": float(step.get("time", 0.0)), "values": values})
    return {
        "sourceFile": str(source),
        "points": [[float(value) for value in point] for point in probe_points],
        "arrays": selected,
        "findings": findings,
        "steps": steps,
    }


# ---------------------------------------------------------------------------
# Legacy ASCII VTK writer (vtk is used only here, besides the VTX read)
# ---------------------------------------------------------------------------


def _build_polydata(vtk, numpy_support, mesh: dict):
    """Build a vtkPolyData from surface/line MeshData cells."""
    points = vtk.vtkPoints()
    points.SetData(
        numpy_support.numpy_to_vtk(
            np.ascontiguousarray(mesh["points"], dtype=float), deep=True, array_type=vtk.VTK_DOUBLE
        )
    )
    polydata = vtk.vtkPolyData()
    polydata.SetPoints(points)
    verts = vtk.vtkCellArray()
    lines = vtk.vtkCellArray()
    polys = vtk.vtkCellArray()
    for vtk_id, conn in mesh["cells"]:
        cells = np.asarray(conn, dtype=np.int64)
        for row in cells:
            ids = [int(v) for v in row]
            if vtk_id == 1:
                verts.InsertNextCell(len(ids), ids)
            elif vtk_id == 3:
                lines.InsertNextCell(len(ids), ids)
            else:
                polys.InsertNextCell(len(ids), ids)
    if verts.GetNumberOfCells() > 0:
        polydata.SetVerts(verts)
    if lines.GetNumberOfCells() > 0:
        polydata.SetLines(lines)
    if polys.GetNumberOfCells() > 0:
        polydata.SetPolys(polys)
    return polydata


def _build_unstructured(vtk, numpy_support, mesh: dict):
    """Build a vtkUnstructuredGrid from volumetric/mixed MeshData cells."""
    points = vtk.vtkPoints()
    points.SetData(
        numpy_support.numpy_to_vtk(
            np.ascontiguousarray(mesh["points"], dtype=float), deep=True, array_type=vtk.VTK_DOUBLE
        )
    )
    grid = vtk.vtkUnstructuredGrid()
    grid.SetPoints(points)
    legacy_ids: list[int] = []
    flat_types: list[int] = []
    for vtk_id, conn in mesh["cells"]:
        cells = np.asarray(conn, dtype=np.int64)
        for row in cells:
            ids = [int(v) for v in row]
            legacy_ids.append(len(ids))
            legacy_ids.extend(ids)
            flat_types.append(int(vtk_id))
    if flat_types:
        # Legacy cell format is [n_ids, id0, ..., id(n-1)] per cell. VTK 9.6
        # removed the 3-argument vtkCellArray.SetCells overload, so import the
        # legacy format instead of relying on the deprecated fast path.
        legacy = numpy_support.numpy_to_vtk(
            np.asarray(legacy_ids, dtype=np.int64), deep=True, array_type=vtk.VTK_ID_TYPE
        )
        types = numpy_support.numpy_to_vtk(
            np.asarray(flat_types, dtype=np.uint8), deep=True, array_type=vtk.VTK_UNSIGNED_CHAR
        )
        cell_array = vtk.vtkCellArray()
        cell_array.ImportLegacyFormat(legacy)
        # vtkUnstructuredGrid.SetCells takes (types, cells): the reverse order
        # has no matching overload in the VTK Python bindings.
        grid.SetCells(types, cell_array)
    return grid


def _attach_arrays(vtk, numpy_support, dataset, mesh: dict):
    """Attach point/cell arrays with their species names verbatim."""
    point_attrs = dataset.GetPointData()
    for name, values in (mesh.get("point_data") or {}).items():
        arr = _ensure_float(values, str(name))
        if arr.ndim == 1:
            arr = arr.reshape(-1, 1)
        if arr.shape[0] != len(mesh["points"]):
            raise XdmfError(
                f"Point array '{name}' has {arr.shape[0]} values for {len(mesh['points'])} points"
            )
        vtk_array = numpy_support.numpy_to_vtk(
            np.ascontiguousarray(arr, dtype=float), deep=True, array_type=vtk.VTK_DOUBLE
        )
        vtk_array.SetName(str(name))
        point_attrs.AddArray(vtk_array)
    cell_attrs = dataset.GetCellData()
    n_cells = sum(len(c) for _, c in mesh["cells"])
    for name, values in (mesh.get("cell_data") or {}).items():
        if isinstance(values, dict):
            stacked = values.get("per_block") or []
            arr = np.concatenate(stacked) if stacked else np.zeros(0)
        else:
            arr = _ensure_float(values, str(name)).ravel()
        if arr.shape[0] != n_cells:
            raise XdmfError(f"Cell array '{name}' has {arr.shape[0]} values for {n_cells} cells")
        vtk_array = numpy_support.numpy_to_vtk(
            np.ascontiguousarray(arr.reshape(-1, 1), dtype=float),
            deep=True,
            array_type=vtk.VTK_DOUBLE,
        )
        vtk_array.SetName(str(name))
        cell_attrs.AddArray(vtk_array)


def _write_legacy_vtk(mesh: dict, output_path) -> Path:
    """Write MeshData as legacy ASCII ``.vtk`` (POLYDATA or UNSTRUCTURED_GRID).

    The native parser accepts legacy ASCII ``DATASET POLYDATA`` and
    ``DATASET UNSTRUCTURED_GRID`` only, so the writer forces ASCII output
    via ``vtkDataSetWriter`` (``SetFileTypeToASCII``) and never binary.
    """
    vtk, numpy_support = _load_vtk()
    output_path = Path(output_path)
    cells = mesh.get("cells") or []
    if not cells:
        raise XdmfError("XDMF mesh has no cells to write")
    only_poly = all(int(vtk_id) in _POLY_VTK_TYPES for vtk_id, _conn in cells)
    if only_poly:
        dataset = _build_polydata(vtk, numpy_support, mesh)
    else:
        dataset = _build_unstructured(vtk, numpy_support, mesh)
    _attach_arrays(vtk, numpy_support, dataset, mesh)
    writer = vtk.vtkDataSetWriter()
    writer.SetFileTypeToASCII()
    writer.SetInputData(dataset)
    writer.SetFileName(str(output_path))
    writer.Write()
    return output_path


def convert_xdmf_to_vtk(xdmf_path: str, output_dir: str = None) -> dict:
    """Convert XDMF/VTKHDF/VTX to legacy ASCII VTK for the native viewer.

    Temporal files render their latest step; every step time is reported
    in ``times`` and the species list in ``scalar_names`` (verbatim
    ``PointData`` names, so ``Point: <species>`` colour-by works).
    Per-subdomain VTKHDF blocks merge into one grid with the block names
    listed in ``blocks``.

    Inputs: ``xdmf_path`` (path to the input), optional ``output_dir``
    (destination directory, default: beside the input).
    Output: dict with ``vtk_path``, ``num_nodes``, ``num_elements``,
    ``format``, ``blocks``, ``scalar_names`` and ``times``.
    Raises :class:`XdmfError` for a bad path, a missing file, missing
    dependencies, or a mesh with no elements.
    """
    path = _require_xdmf_path(xdmf_path)
    fmt = _detect_format(path)
    _require_xdmf_reader(fmt)
    mesh = _read_mesh_data(path)
    points = np.asarray(mesh["points"], dtype=float)
    num_nodes = int(points.shape[0])
    num_elements = int(sum(len(c) for _, c in mesh["cells"]))
    if num_elements == 0:
        raise XdmfError(f"XDMF file has no elements: {path}")
    if output_dir is None:
        output_dir = path.parent if path.is_file() else Path(tempfile.gettempdir())
    else:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
    stem = path.stem if path.is_file() else path.name.replace(".bp", "")
    output_path = output_dir / f"{stem}.vtk"
    print(f"[XDMF] Converting {path.name} to legacy ASCII VTK...")
    _write_legacy_vtk(mesh, output_path)
    print(f"[XDMF] Created: {output_path}")
    times = [float(t) for t in (mesh.get("times") or [0.0])]
    return {
        "vtk_path": str(output_path),
        "num_nodes": num_nodes,
        "num_elements": num_elements,
        "format": fmt,
        "blocks": mesh.get("blocks") or [],
        "scalar_names": [str(name) for name in (mesh.get("point_data") or {})],
        "times": times,
        "n_steps": int(len(times)),
    }


def _cache_stat(path: Path) -> tuple[int, float]:
    """Return ``(size, mtime)`` for a file or a ``.bp`` directory tree."""
    if path.is_dir():
        size = 0
        mtime = 0.0
        for child in sorted(path.rglob("*")):
            if child.is_file():
                stat = child.stat()
                size += stat.st_size
                mtime = max(mtime, stat.st_mtime)
        return size, mtime
    stat = path.stat()
    return stat.st_size, stat.st_mtime


def get_cache_path(xdmf_path: str, cache_dir: str = None) -> tuple[str, bool]:
    """Get the cached VTK path for an XDMF/VTKHDF/VTX input.

    Inputs: ``xdmf_path`` (path to the input), optional ``cache_dir``
    (defaults to a ``nuke-visualizer/xdmf`` directory in the system temp
    dir). Output: tuple of ``(cache_vtk_path, exists)``. The cache key
    includes the file name, size, and modification time (the XDMF ``.h5``
    companion contributes to the key when present).
    Raises :class:`XdmfError` for a bad path or a missing input.
    """
    path = _require_xdmf_path(xdmf_path)
    if cache_dir is None:
        cache_dir = Path(tempfile.gettempdir()) / "nuke-visualizer" / "xdmf"
    else:
        cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    size, mtime = _cache_stat(path)
    companion = ""
    if _detect_format(path) == "xdmf":
        h5 = path.with_suffix(".h5")
        if h5.is_file():
            stat = h5.stat()
            companion = f":{h5.name}:{stat.st_size}:{stat.st_mtime}"
    hash_input = f"{path.name}:{size}:{mtime}{companion}"
    file_hash = hashlib.md5(hash_input.encode()).hexdigest()[:12]
    stem = path.stem if path.is_file() else path.name.replace(".bp", "")
    cache_path = cache_dir / f"{stem}_{file_hash}.vtk"
    return str(cache_path), cache_path.exists()


def convert_xdmf_to_vtk_cached(
    xdmf_path: str, use_cache: bool = True, cache_dir: str = None
) -> dict:
    """Convert XDMF/VTKHDF/VTX to VTK with hash caching.

    Inputs: ``xdmf_path`` (path to the input), ``use_cache`` (default
    True), optional ``cache_dir`` (defaults to a temp cache directory).
    Output: dict with ``vtk_path``, ``from_cache``, ``num_nodes``,
    ``num_elements``, ``format``, ``blocks``, ``scalar_names`` and
    ``times``. The node/element stats on a cache hit are best-effort and
    stay 0 because the cached file is not re-read.
    Raises :class:`XdmfError` for a bad path, a missing file, or missing
    dependencies.
    """
    path = _require_xdmf_path(xdmf_path)
    result = {
        "vtk_path": None,
        "from_cache": False,
        "num_nodes": 0,
        "num_elements": 0,
        "format": _detect_format(path),
        "blocks": [],
        "scalar_names": [],
        "times": [0.0],
        "n_steps": 1,
    }
    if use_cache:
        cache_path, exists = get_cache_path(str(path), cache_dir)
        if exists:
            print(f"[XDMF] Using cached VTK: {cache_path}")
            result["vtk_path"] = cache_path
            result["from_cache"] = True
            return result
    else:
        cache_path = None
    conv = convert_xdmf_to_vtk(
        str(path),
        output_dir=Path(cache_path).parent if cache_path else None,
    )
    vtk_path = conv["vtk_path"]
    result["num_nodes"] = conv["num_nodes"]
    result["num_elements"] = conv["num_elements"]
    result["format"] = conv["format"]
    result["blocks"] = conv["blocks"]
    result["scalar_names"] = conv["scalar_names"]
    result["times"] = conv["times"]
    result["n_steps"] = conv["n_steps"]
    if cache_path and Path(vtk_path) != Path(cache_path):
        shutil.move(vtk_path, cache_path)
        result["vtk_path"] = cache_path
    else:
        result["vtk_path"] = vtk_path
    return result
