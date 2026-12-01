#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Deterministic 2D Voronoi grain / grain-boundary microstructure generator.

The generator builds a planar polycrystalline microstructure inside a square
domain, meshes it with gmsh, and writes the artifacts the CAD/FEM pipeline and
FESTIM Studio consume:

    <stem>.step                 planar STEP (faces, millimetre header)
    <stem>.msh                  gmsh 2.2 mesh (triangles + tagged boundary lines)
    <stem>.tess.json            display tessellation stream (nuke-cad shape)
    <stem>.xdmf + <stem>.h5     volume XDMF: triangles tagged grain / grain_boundary
    <stem>.facet.xdmf + .h5     facet XDMF: boundary lines tagged left / right
    <stem>.regions.json         region manifest (two volumes, named surfaces)
    <stem>.microstructure.json  full report: parameters, seed, areas, tags, grains
    <stem>.festim-mesh.json     neutral CAD -> FESTIM mesh handoff

Algorithm: ``N`` reproducible seeds in ``[0, size]^2``; scipy Voronoi cells
bounded by mirrored seed points and clipped to the square; each cell shrunk by
``gap / 2`` with shapely; the grain boundary is the domain minus the union of
the shrunken grains. Degenerate cells are filtered and reported, never emitted
silently. The workflow follows the FESTIM workshop microstructure example
(`festim-dev/FESTIM-workshop`, `04_applications/09_microstructure.md`,
Apache-2.0); this implementation is original NukeIDE code (BSD-2-Clause) and
does not copy the workshop source.

Heavy dependencies (scipy, shapely, gmsh, meshio, h5py) are guarded so the
module stays importable in the minimal pytest profile. Missing dependencies are
reported as a structured error on stdout, never as a traceback.

stdout carries one JSON result (prefixed with ``__NUKE_RESULT__`` for the
Node backend); progress and diagnostics go to stderr.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

# Optional heavy dependencies. The module must remain importable without them.
try:
    import numpy as np

    HAS_NUMPY = True
except ImportError:  # pragma: no cover - minimal profile
    np = None  # type: ignore
    HAS_NUMPY = False

try:
    from scipy.spatial import Voronoi

    HAS_SCIPY = True
except ImportError:  # pragma: no cover - minimal profile
    Voronoi = None  # type: ignore
    HAS_SCIPY = False

try:
    from shapely import union_all
    from shapely.geometry import Polygon, box

    HAS_SHAPELY = True
except ImportError:  # pragma: no cover - minimal profile
    union_all = None  # type: ignore
    Polygon = None  # type: ignore
    box = None  # type: ignore
    HAS_SHAPELY = False

try:
    import gmsh

    HAS_GMSH = True
except ImportError:  # pragma: no cover - minimal profile
    gmsh = None  # type: ignore
    HAS_GMSH = False

try:
    import meshio

    HAS_MESHIO = True
except ImportError:  # pragma: no cover - minimal profile
    meshio = None  # type: ignore
    HAS_MESHIO = False

try:
    import h5py

    HAS_H5PY = True
except ImportError:  # pragma: no cover - minimal profile
    h5py = None  # type: ignore
    HAS_H5PY = False

# Reuse the mesher's canonical sorted 1-based tag assignment so the
# microstructure XDMF tags follow the same contract as the FEM mesh pipeline.
try:
    from mesh_service import _rename_xdmf_names, _xdmf_tag_map
except ImportError:  # pragma: no cover - mesh_service is a sibling module
    _rename_xdmf_names = None  # type: ignore
    _xdmf_tag_map = None  # type: ignore

RESULT_MARKER = "__NUKE_RESULT__"

DEFAULT_DOMAIN_SIZE = 1.0
DEFAULT_GRAIN_COUNT = 12
DEFAULT_GAP_FRACTION = 0.01
DEFAULT_SEED = 1
MAX_GRAIN_COUNT = 500
MIN_GRAIN_COUNT = 2

#: Fraction of the domain area below which a grain is treated as degenerate.
AREA_EPSILON_FRACTION = 1e-9
#: STEP export scale: the model uses metres, STEP stores millimetres.
STEP_MILLIMETRES_PER_METRE = 1000.0
#: Relative tolerance when comparing shapely and gmsh grain-boundary areas.
AREA_MATCH_TOLERANCE = 1e-3


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _missing_dependencies(require_artifacts: bool = True) -> list[str]:
    """Return the missing dependency names, in stable install order."""
    missing: list[str] = []
    if not HAS_NUMPY:
        missing.append("numpy")
    if not HAS_SCIPY:
        missing.append("scipy")
    if not HAS_SHAPELY:
        missing.append("shapely")
    if require_artifacts:
        if not HAS_GMSH:
            missing.append("gmsh")
        if not HAS_MESHIO:
            missing.append("meshio")
        if not HAS_H5PY:
            missing.append("h5py")
    return missing


def _dependency_error(missing: list[str]) -> str:
    """Build the actionable missing-dependency message."""
    return (
        "Microstructure generation requires: "
        + ", ".join(missing)
        + ". Install them in the selected Python environment, e.g. "
        + "`conda install -c conda-forge shapely scipy python-gmsh meshio h5py` "
        + "or `pip install 'shapely>=2.0,<3' 'scipy>=1.9,<2' gmsh meshio h5py`."
    )


@dataclass(frozen=True)
class MicrostructureParameters:
    """Validated generator parameters (lengths in metres)."""

    output_directory: Path
    name: str
    domain_size: float
    grain_count: int
    grain_boundary_thickness: float
    mesh_size: float
    seed: int
    include_top_bottom: bool = False


@dataclass
class Grain:
    """One emitted grain: its Voronoi seed index and shrunken polygon."""

    seed_index: int
    seed: tuple[float, float]
    polygon: Any
    gmsh_surface_tag: int | None = None
    xdmf_tag: int | None = None


@dataclass
class MicrostructureGeometry:
    """Polygon-level result before any gmsh work."""

    grains: list[Grain] = field(default_factory=list)
    grain_boundary: Any = None
    grain_boundary_parts: int = 0
    skipped: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _finite_positive(value: object) -> float | None:
    """Return ``value`` as a finite positive float, else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        return None
    return number


def _integer(value: object) -> int | None:
    """Return ``value`` as a plain integer (rejecting bools/floats), else None."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def sanitize_name(value: object) -> str:
    """Return a safe artifact stem (letters, digits, dash, underscore, dot)."""
    raw = str(value).strip() if value is not None else ""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", raw).strip(".-_")
    return cleaned or "microstructure"


def default_name(parameters: dict[str, Any]) -> str:
    """Stable default artifact stem for the given parameters."""
    grains = parameters.get("grainCount", DEFAULT_GRAIN_COUNT)
    seed = parameters.get("seed", DEFAULT_SEED)
    return f"microstructure-{grains}g-seed{seed}"


def normalize_parameters(
    request: dict[str, Any],
) -> tuple[MicrostructureParameters | None, str | None]:
    """Validate a raw request dictionary and return normalized parameters.

    Returns ``(parameters, None)`` or ``(None, error)``. The TypeScript command
    validates before calling the backend; this second pass is a defense-in-depth
    guard for direct CLI use and future callers.
    """
    output_dir_raw = request.get("outputDirectory")
    if not isinstance(output_dir_raw, str) or not output_dir_raw.strip():
        return None, "outputDirectory must be a non-empty path."
    output_directory = Path(output_dir_raw).expanduser().resolve()

    size = _finite_positive(request.get("domainSize", DEFAULT_DOMAIN_SIZE))
    if size is None:
        return None, "domainSize must be a finite number greater than 0 (metres)."

    grain_count = _integer(request.get("grainCount", DEFAULT_GRAIN_COUNT))
    if grain_count is None or not (MIN_GRAIN_COUNT <= grain_count <= MAX_GRAIN_COUNT):
        return (
            None,
            f"grainCount must be an integer between {MIN_GRAIN_COUNT} and {MAX_GRAIN_COUNT}.",
        )

    default_gap = DEFAULT_GAP_FRACTION * size
    gap = _finite_positive(request.get("grainBoundaryThickness", default_gap))
    if gap is None:
        return None, "grainBoundaryThickness must be a finite number greater than 0 (metres)."
    if gap >= size / 2:
        return None, "grainBoundaryThickness must be smaller than half the domain size."

    default_mesh = min(size / 100.0, gap)
    mesh_size = _finite_positive(request.get("meshSize", default_mesh))
    if mesh_size is None:
        return None, "meshSize must be a finite number greater than 0 (metres)."

    seed = _integer(request.get("seed", DEFAULT_SEED))
    if seed is None or seed < 0 or seed > 2**32 - 1:
        return None, "seed must be an integer between 0 and 4294967295."

    include_top_bottom = request.get("includeTopBottom", False)
    if not isinstance(include_top_bottom, bool):
        return None, "includeTopBottom must be a boolean."

    name_raw = request.get("name")
    if name_raw is None:
        name = default_name({"grainCount": grain_count, "seed": seed})
    elif not isinstance(name_raw, str):
        return None, "name must be a string."
    elif not name_raw.strip():
        return None, "name must be a non-empty string."
    else:
        name = sanitize_name(name_raw)

    return (
        MicrostructureParameters(
            output_directory=output_directory,
            name=name,
            domain_size=size,
            grain_count=grain_count,
            grain_boundary_thickness=gap,
            mesh_size=mesh_size,
            seed=seed,
            include_top_bottom=include_top_bottom,
        ),
        None,
    )


def _ring_coordinates(ring: Any) -> list[tuple[float, float]]:
    """Return a polygon ring as ordered points without the closing duplicate."""
    points = [(float(x), float(y)) for x, y in ring.coords]
    if len(points) > 1 and points[0] == points[-1]:
        points = points[:-1]
    return points


def _signed_area(points: list[tuple[float, float]]) -> float:
    """Twice-signed shoelace area (positive for counter-clockwise rings)."""
    total = 0.0
    for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1], strict=True):
        total += x0 * y1 - x1 * y0
    return total


def _counter_clockwise(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Return the ring in counter-clockwise order."""
    return points if _signed_area(points) >= 0 else list(reversed(points))


def _clip_voronoi_cell(
    vor: Any,
    seed_index: int,
    domain: Any,
) -> tuple[Any | None, str | None]:
    """Return the clipped Voronoi polygon for ``seed_index`` or an error reason."""
    region_index = vor.point_region[seed_index]
    region = vor.regions[region_index]
    if not region or -1 in region:
        return None, "Voronoi cell is unbounded after mirroring; skipped."
    cell = Polygon(vor.vertices[region])
    if not cell.is_valid:
        cell = cell.buffer(0)
    if cell.is_empty:
        return None, "Voronoi cell has zero area; skipped."
    clipped = cell.intersection(domain)
    if clipped.is_empty:
        return None, "Voronoi cell does not intersect the domain; skipped."
    if clipped.geom_type != "Polygon":
        return None, f"Voronoi cell clipped to {clipped.geom_type}; skipped as degenerate."
    if not clipped.is_valid:
        return None, "Clipped Voronoi cell is invalid; skipped."
    return clipped, None


def build_geometry(
    parameters: MicrostructureParameters,
) -> tuple[MicrostructureGeometry | None, str | None]:
    """Build the deterministic grain polygons and grain-boundary region.

    Returns ``(geometry, None)`` or ``(None, error)``. The seed sequence is a
    NumPy ``default_rng(seed)`` stream, so the same seed and grain count always
    produce the same cells independent of scipy's Voronoi vertex ordering.
    """
    if np is None or Voronoi is None or Polygon is None or box is None or union_all is None:
        return None, _dependency_error(_missing_dependencies(require_artifacts=False))

    size = parameters.domain_size
    seed = parameters.seed
    grain_count = parameters.grain_count
    gap = parameters.grain_boundary_thickness

    rng = np.random.default_rng(seed)
    seeds = rng.random((grain_count, 2)) * size

    # Reflecting each seed across the four square edges bounds every cell that
    # intersects the domain. A reflected point is never closer to a point inside
    # the square than its original seed, so the cell inside the square is
    # unchanged by the extra points.
    reflected = np.concatenate(
        [
            np.column_stack([-seeds[:, 0], seeds[:, 1]]),
            np.column_stack([2.0 * size - seeds[:, 0], seeds[:, 1]]),
            np.column_stack([seeds[:, 0], -seeds[:, 1]]),
            np.column_stack([seeds[:, 0], 2.0 * size - seeds[:, 1]]),
        ]
    )
    vor = Voronoi(np.vstack([seeds, reflected]))

    domain = box(0.0, 0.0, size, size)
    geometry = MicrostructureGeometry()
    min_area = AREA_EPSILON_FRACTION * size * size

    for seed_index in range(grain_count):
        clipped, reason = _clip_voronoi_cell(vor, seed_index, domain)
        if clipped is None:
            geometry.skipped.append(
                {
                    "index": seed_index,
                    "id": f"grain_{seed_index}",
                    "reason": reason,
                }
            )
            continue
        shrunk = clipped.buffer(
            -gap / 2.0,
            join_style=2,  # mitre joins keep straight grain edges straight
            mitre_limit=5.0,
        )
        if shrunk.is_empty:
            geometry.skipped.append(
                {
                    "index": seed_index,
                    "id": f"grain_{seed_index}",
                    "reason": (
                        "Grain vanished after shrinking by half the grain-boundary "
                        "thickness; lower the thickness or increase the domain size."
                    ),
                }
            )
            continue
        if shrunk.geom_type != "Polygon":
            geometry.skipped.append(
                {
                    "index": seed_index,
                    "id": f"grain_{seed_index}",
                    "reason": f"Grain shrunk to {shrunk.geom_type}; skipped as degenerate.",
                }
            )
            continue
        if not shrunk.is_valid:
            geometry.skipped.append(
                {
                    "index": seed_index,
                    "id": f"grain_{seed_index}",
                    "reason": "Grain polygon is invalid after shrinking; skipped.",
                }
            )
            continue
        if shrunk.area <= min_area:
            geometry.skipped.append(
                {
                    "index": seed_index,
                    "id": f"grain_{seed_index}",
                    "reason": f"Grain area {shrunk.area:.3g} is below the degeneracy threshold.",
                }
            )
            continue
        geometry.grains.append(
            Grain(
                seed_index=seed_index,
                seed=(float(seeds[seed_index][0]), float(seeds[seed_index][1])),
                polygon=shrunk,
            )
        )

    if not geometry.grains:
        return None, (
            "No valid grains were generated. Lower grainBoundaryThickness, increase "
            "domainSize, or try another seed."
        )

    grain_union = union_all([grain.polygon for grain in geometry.grains])
    grain_boundary = domain.difference(grain_union)
    if grain_boundary.is_empty:
        return None, "The grain-boundary region is empty; none of the grains can be meshed."
    if geometry.skipped:
        geometry.warnings.append(
            f"Skipped {len(geometry.skipped)} degenerate grain(s); see skippedGrains in the report."
        )
    if grain_boundary.geom_type == "Polygon":
        geometry.grain_boundary_parts = 1
    elif grain_boundary.geom_type == "MultiPolygon":
        geometry.grain_boundary_parts = len(grain_boundary.geoms)
    else:
        geometry.grain_boundary_parts = sum(
            1 for part in getattr(grain_boundary, "geoms", []) if part.geom_type == "Polygon"
        )
        if geometry.grain_boundary_parts == 0:
            return None, (
                "The grain-boundary region is not a polygon set "
                f"({grain_boundary.geom_type}); generation aborted."
            )
    geometry.grain_boundary = grain_boundary
    return geometry, None


def _add_ring(
    occ: Any,
    points: list[tuple[float, float]],
    scale: float,
) -> tuple[list[int], list[int]]:
    """Add a closed ring of OCC points and lines; return (point tags, line tags)."""
    point_tags = [occ.addPoint(x * scale, y * scale, 0.0) for x, y in points]
    line_tags = [
        occ.addLine(point_tags[index], point_tags[(index + 1) % len(point_tags)])
        for index in range(len(point_tags))
    ]
    return point_tags, line_tags


def _add_planar_partition(
    occ: Any,
    grains: list[Grain],
    size: float,
    scale: float = 1.0,
) -> tuple[int, list[int]]:
    """Add the domain-with-grain-holes face and one face per grain.

    The grain-boundary face uses the shared grain loops as holes, so the faces
    share edges with the grain faces and the mesh is conforming without an
    imprint/fragment pass. Returns ``(grain_boundary_surface, grain_surfaces)``
    in ``grains`` order.
    """
    corners = [(0.0, 0.0), (size, 0.0), (size, size), (0.0, size)]
    _, outer_lines = _add_ring(occ, corners, scale)
    outer_loop = occ.addCurveLoop(outer_lines)

    grain_loops: list[int] = []
    for grain in grains:
        ring = _counter_clockwise(_ring_coordinates(grain.polygon.exterior))
        _, lines = _add_ring(occ, ring, scale)
        grain_loops.append(occ.addCurveLoop(lines))

    grain_boundary_surface = occ.addPlaneSurface([outer_loop, *grain_loops])
    grain_surfaces = [occ.addPlaneSurface([loop]) for loop in grain_loops]
    return grain_boundary_surface, grain_surfaces


def _curve_midpoint(tag: int) -> tuple[float, float]:
    """Return the midpoint of a model curve in the XY plane."""
    x, y, _z = gmsh.model.getValue(1, tag, [0.5])
    return float(x), float(y)


def _classify_boundary_curves(
    boundary_tags: list[int],
    size: float,
) -> dict[str, list[int]]:
    """Split the domain boundary curves into named sides."""
    tolerance = max(1e-9, size * 1e-12)
    sides: dict[str, list[int]] = {"left": [], "right": [], "bottom": [], "top": []}
    for tag in boundary_tags:
        x, y = _curve_midpoint(tag)
        if abs(x) <= tolerance:
            sides["left"].append(tag)
        elif abs(x - size) <= tolerance:
            sides["right"].append(tag)
        elif abs(y) <= tolerance:
            sides["bottom"].append(tag)
        elif abs(y - size) <= tolerance:
            sides["top"].append(tag)
    return sides


def _build_mesh(
    parameters: MicrostructureParameters,
    geometry: MicrostructureGeometry,
) -> tuple[dict[str, Any] | None, str | None]:
    """Build the gmsh model, mesh it, and write the .msh artifact."""
    if gmsh is None:
        return None, _dependency_error(_missing_dependencies())

    output_directory = parameters.output_directory
    output_directory.mkdir(parents=True, exist_ok=True)
    msh_path = output_directory / f"{parameters.name}.msh"
    size = parameters.domain_size
    initialized = False
    try:
        gmsh.initialize()
        initialized = True
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.option.setNumber("General.Verbosity", 2)
        gmsh.option.setNumber("Mesh.ElementOrder", 1)
        gmsh.option.setNumber("Mesh.SaveAll", 0)
        gmsh.model.add("microstructure")
        occ = gmsh.model.occ

        grain_boundary_surface, grain_surfaces = _add_planar_partition(occ, geometry.grains, size)
        occ.synchronize()

        gmsh_grain_area = float(occ.getMass(2, grain_boundary_surface))
        expected_grain_area = float(geometry.grain_boundary.area)
        if gmsh_grain_area <= 0:
            return None, "gmsh produced an empty grain-boundary face."
        relative_error = abs(gmsh_grain_area - expected_grain_area) / expected_grain_area
        if relative_error > AREA_MATCH_TOLERANCE:
            return None, (
                "gmsh grain-boundary area "
                f"{gmsh_grain_area:.6g} does not match the polygon area "
                f"{expected_grain_area:.6g} (relative error {relative_error:.3g})."
            )

        for grain, surface_tag in zip(geometry.grains, grain_surfaces, strict=True):
            grain.gmsh_surface_tag = int(surface_tag)
        grain_physical = gmsh.model.addPhysicalGroup(2, grain_surfaces, tag=1, name="grain")
        boundary_physical = gmsh.model.addPhysicalGroup(
            2, [grain_boundary_surface], tag=2, name="grain_boundary"
        )

        boundary_tags = [
            abs(int(tag))
            for _dim, tag in gmsh.model.getBoundary([(2, grain_boundary_surface)], oriented=False)
        ]
        sides = _classify_boundary_curves(boundary_tags, size)
        if not sides["left"] or not sides["right"]:
            return None, (
                "Could not identify the left/right domain boundary curves in the gmsh model."
            )
        side_tags = {"left": 1, "right": 2}
        gmsh.model.addPhysicalGroup(1, sides["left"], tag=side_tags["left"], name="left")
        gmsh.model.addPhysicalGroup(1, sides["right"], tag=side_tags["right"], name="right")
        added_side_tags = {"left": side_tags["left"], "right": side_tags["right"]}
        if parameters.include_top_bottom:
            side_tags.update({"bottom": 3, "top": 4})
            if sides["bottom"]:
                gmsh.model.addPhysicalGroup(
                    1, sides["bottom"], tag=side_tags["bottom"], name="bottom"
                )
                added_side_tags["bottom"] = side_tags["bottom"]
            else:
                geometry.warnings.append("No bottom domain boundary was found; bottom tag skipped.")
            if sides["top"]:
                gmsh.model.addPhysicalGroup(1, sides["top"], tag=side_tags["top"], name="top")
                added_side_tags["top"] = side_tags["top"]
            else:
                geometry.warnings.append("No top domain boundary was found; top tag skipped.")

        # Thin grain boundaries need at least one element across the gap.
        gmsh.option.setNumber("Mesh.MeshSizeMax", parameters.mesh_size)
        gmsh.option.setNumber(
            "Mesh.MeshSizeMin",
            min(parameters.mesh_size, parameters.grain_boundary_thickness) * 0.1,
        )
        gmsh.model.mesh.generate(2)
        gmsh.write(str(msh_path))

        gmsh_tags = {
            "volumes": {"grain": int(grain_physical), "grain_boundary": int(boundary_physical)},
            "facets": added_side_tags,
        }
        return {
            "mshPath": str(msh_path),
            "gmshTags": gmsh_tags,
            "grainBoundaryGmshArea": gmsh_grain_area,
            "sides": sides,
        }, None
    finally:
        if initialized:
            gmsh.finalize()


def _write_step(
    parameters: MicrostructureParameters,
    geometry: MicrostructureGeometry,
) -> tuple[Path | None, str | None]:
    """Write a planar STEP file in millimetre units (model coordinates are metres)."""
    if gmsh is None:
        return None, _dependency_error(_missing_dependencies())
    step_path = parameters.output_directory / f"{parameters.name}.step"
    initialized = False
    try:
        gmsh.initialize()
        initialized = True
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.model.add("microstructure-step")
        occ = gmsh.model.occ
        _add_planar_partition(
            occ,
            geometry.grains,
            parameters.domain_size,
            scale=STEP_MILLIMETRES_PER_METRE,
        )
        occ.synchronize()
        gmsh.write(str(step_path))
        return step_path, None
    finally:
        if initialized:
            gmsh.finalize()


def _read_meshio_mesh(msh_path: Path) -> tuple[Any | None, str | None]:
    """Read the gmsh mesh and return a meshio mesh with its geometry tags."""
    if meshio is None:
        return None, _dependency_error(_missing_dependencies())
    try:
        mesh = meshio.read(str(msh_path))
    except Exception as exc:  # pragma: no cover - exercised through the CLI
        return None, f"Could not read the gmsh mesh: {exc}"
    if "gmsh:physical" not in mesh.cell_data or "gmsh:geometrical" not in mesh.cell_data:
        return None, "The gmsh mesh carries no physical/geometrical group data."
    return mesh, None


def _positive_triangle_orientation(triangles: Any, points_2d: Any) -> Any:
    """Flip clockwise triangles so every cell has a positive signed area."""
    if np is None:
        return triangles
    tri = np.asarray(triangles, dtype=np.int32)
    x = points_2d[:, 0]
    y = points_2d[:, 1]
    signed = (x[tri[:, 1]] - x[tri[:, 0]]) * (y[tri[:, 2]] - y[tri[:, 0]]) - (
        x[tri[:, 2]] - x[tri[:, 0]]
    ) * (y[tri[:, 1]] - y[tri[:, 0]])
    # A counter-clockwise triangle has a positive determinant; flip the rest so
    # dolfinx's 2D cell Jacobian is positive for every cell.
    negative = signed < 0
    tri[negative] = tri[negative][:, [0, 2, 1]]
    return tri


def _collect_cells(
    mesh: Any,
    cell_family: str,
) -> tuple[Any, Any, Any]:
    """Combine one meshio cell family; return (cells, physical, geometrical)."""
    cells: list[Any] = []
    physical: list[Any] = []
    geometrical: list[Any] = []
    for block, phys, geom in zip(
        mesh.cells,
        mesh.cell_data["gmsh:physical"],
        mesh.cell_data["gmsh:geometrical"],
        strict=True,
    ):
        if cell_family == "triangle" and block.type.startswith("triangle"):
            cells.append(np.asarray(block.data, dtype=np.int32))
        elif cell_family == "line" and block.type.startswith("line"):
            cells.append(np.asarray(block.data, dtype=np.int32))
        else:
            continue
        physical.append(np.asarray(phys, dtype=np.int32))
        geometrical.append(np.asarray(geom, dtype=np.int32))
    if not cells:
        return (
            np.zeros((0, 0), dtype=np.int32),
            np.zeros(0, dtype=np.int32),
            np.zeros(0, dtype=np.int32),
        )
    return np.vstack(cells), np.concatenate(physical), np.concatenate(geometrical)


def _triangles_for_surface(mesh: Any, surface_tag: int) -> list[Any]:
    """Return triangle blocks whose geometrical group is ``surface_tag``."""
    blocks: list[Any] = []
    for block, geom in zip(mesh.cells, mesh.cell_data["gmsh:geometrical"], strict=True):
        if not block.type.startswith("triangle"):
            continue
        data = np.asarray(block.data, dtype=np.int32)
        groups = np.asarray(geom)
        if groups.size:
            selected = data[groups == surface_tag]
            if len(selected) > 0:
                blocks.append(selected)
    return blocks


def _build_tessellation(
    mesh: Any,
    geometry: MicrostructureGeometry,
    parameters: MicrostructureParameters,
) -> dict[str, Any]:
    """Build a nuke-cad display tessellation stream from the 2D surface mesh."""
    raw_points = np.asarray(mesh.points)
    points_2d = raw_points[:, :2]
    size = parameters.domain_size
    solids: list[dict[str, Any]] = []
    entries: list[tuple[str, int | None]] = [
        *[(f"grain_{grain.seed_index}", grain.gmsh_surface_tag) for grain in geometry.grains],
        ("grain_boundary", _grain_boundary_surface_tag(mesh, geometry.grains, points_2d, size)),
    ]
    solid_id = 1
    for body_id, surface_tag in entries:
        if surface_tag is None:
            continue
        blocks = _triangles_for_surface(mesh, int(surface_tag))
        if not blocks:
            continue
        local: list[list[int]] = []
        nodes: list[list[float]] = []
        node_map: dict[int, int] = {}
        for block in blocks:
            for triangle in block:
                mapped: list[int] = []
                for node_index in triangle:
                    index = int(node_index)
                    if index not in node_map:
                        node_map[index] = len(nodes)
                        x, y = points_2d[index]
                        nodes.append([float(x), float(y), 0.0])
                    mapped.append(node_map[index])
                local.append(mapped)
        solids.append(
            {
                "solidId": solid_id,
                "bodyId": body_id,
                "faces": [
                    {
                        "faceId": 1,
                        "nodes": nodes,
                        "triangles": local,
                    }
                ],
                "edges": [],
            }
        )
        solid_id += 1
    return {
        "version": 1,
        "tolerance": parameters.mesh_size,
        "boundingBox": {
            "min": [0.0, 0.0, 0.0],
            "max": [float(size), float(size), 0.0],
        },
        "solids": solids,
    }


def _grain_boundary_surface_tag(
    mesh: Any,
    grains: list[Grain],
    points_2d: Any,
    size: float,
) -> int | None:
    """Find the gmsh surface tag of the grain-boundary face.

    The grain surfaces are known from :class:`Grain`; the remaining surface
    group in the mesh is the grain boundary. This avoids relying on the gmsh
    surface tag assignment order, which is stable but not part of the contract.
    """
    known = {grain.gmsh_surface_tag for grain in grains if grain.gmsh_surface_tag is not None}
    tags: set[int] = set()
    for block, geom in zip(mesh.cells, mesh.cell_data["gmsh:geometrical"], strict=True):
        if block.type.startswith("triangle"):
            tags.update(int(value) for value in np.unique(geom))
    remaining = tags - known
    return min(remaining) if len(remaining) == 1 else None


def _write_xdmf(
    mesh: Any,
    parameters: MicrostructureParameters,
    geometry: MicrostructureGeometry,
) -> tuple[dict[str, Any] | None, str | None]:
    """Write the 2D volume (triangle) and facet (line) XDMF pairs."""
    if meshio is None or np is None or h5py is None:
        return None, _dependency_error(_missing_dependencies())
    if _xdmf_tag_map is None:
        return None, "The mesh-service XDMF tag helper is unavailable."

    raw_points = np.asarray(mesh.points)
    points_2d = np.ascontiguousarray(raw_points[:, :2], dtype=np.float64)
    triangles, tri_physical, _tri_geom = _collect_cells(mesh, "triangle")
    lines, line_physical, _line_geom = _collect_cells(mesh, "line")
    if len(triangles) == 0:
        return None, "The gmsh mesh contains no triangle cells."
    if len(lines) == 0:
        return None, "The gmsh mesh contains no tagged boundary lines (left/right)."

    triangle_names = {1: "grain", 2: "grain_boundary"}
    known_facet_names = {1: "left", 2: "right"}
    if parameters.include_top_bottom:
        known_facet_names.update({3: "bottom", 4: "top"})
    present_facet_tags = {int(value) for value in np.unique(line_physical)}
    facet_names = {
        physical_tag: name
        for physical_tag, name in known_facet_names.items()
        if physical_tag in present_facet_tags
    }
    volume_tags, facet_tags = _xdmf_tag_map(
        dict.fromkeys(triangle_names.values()),
        dict.fromkeys(facet_names.values()),
    )

    unknown_triangle_tags = sorted(set(np.unique(tri_physical)) - set(triangle_names))
    if unknown_triangle_tags:
        return None, f"Unknown gmsh triangle physical groups: {unknown_triangle_tags}."
    unknown_line_tags = sorted(present_facet_tags - set(known_facet_names))
    if unknown_line_tags:
        return None, f"Unknown gmsh line physical groups: {unknown_line_tags}."

    tri = _positive_triangle_orientation(triangles, points_2d)
    volume_tag_values = np.zeros(len(tri), dtype=np.int32)
    for physical_tag, name in triangle_names.items():
        volume_tag_values[tri_physical == physical_tag] = volume_tags[name]

    facet_tag_values = np.zeros(len(lines), dtype=np.int32)
    for physical_tag, name in facet_names.items():
        facet_tag_values[line_physical == physical_tag] = facet_tags[name]

    output_directory = parameters.output_directory
    volume_xdmf = output_directory / f"{parameters.name}.xdmf"
    facet_xdmf = output_directory / f"{parameters.name}.facet.xdmf"
    volume_xdmf.parent.mkdir(parents=True, exist_ok=True)

    volume_mesh = meshio.Mesh(
        points=points_2d,
        cells=[("triangle", tri)],
        cell_data={"Grid": [volume_tag_values]},
    )
    meshio.write(str(volume_xdmf), volume_mesh, file_format="xdmf")
    _rename_xdmf_names(volume_xdmf, "Grid", "Grid")

    facet_mesh = meshio.Mesh(
        points=points_2d,
        cells=[("line", lines)],
        cell_data={"Grid": [facet_tag_values]},
    )
    meshio.write(str(facet_xdmf), facet_mesh, file_format="xdmf")
    _rename_xdmf_names(facet_xdmf, "Grid", "Grid")

    for path in (
        volume_xdmf,
        volume_xdmf.with_suffix(".h5"),
        facet_xdmf,
        facet_xdmf.with_suffix(".h5"),
    ):
        if not path.exists():
            return None, f"XDMF writer did not create {path}."

    # Positive orientation is required by dolfinx's 2D cell Jacobians.
    return {
        "volumeXdmfPath": str(volume_xdmf),
        "volumeH5Path": str(volume_xdmf.with_suffix(".h5")),
        "facetXdmfPath": str(facet_xdmf),
        "facetH5Path": str(facet_xdmf.with_suffix(".h5")),
        "volumeTags": volume_tags,
        "facetTags": facet_tags,
        "triangleCount": int(len(tri)),
        "facetCount": int(len(lines)),
        "nodeCount": int(len(points_2d)),
        "elementType": "triangle",
        "facetElementType": "line",
    }, None


def _grain_report(
    geometry: MicrostructureGeometry,
    volume_tags: dict[str, int],
) -> list[dict[str, Any]]:
    """Per-grain report entries, including polygon coordinates for editing."""
    entries: list[dict[str, Any]] = []
    for grain in geometry.grains:
        ring = _counter_clockwise(_ring_coordinates(grain.polygon.exterior))
        entries.append(
            {
                "id": f"grain_{grain.seed_index}",
                "selector": f"grain_{grain.seed_index}",
                "seedIndex": grain.seed_index,
                "seed": [float(grain.seed[0]), float(grain.seed[1])],
                "area": float(grain.polygon.area),
                "polygon": [[float(x), float(y)] for x, y in ring],
                "gmshSurfaceTag": grain.gmsh_surface_tag,
                "tag": volume_tags["grain"],
                "material": "grain",
            }
        )
    return entries


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write deterministic, human-readable JSON."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _region_manifest(
    facet_tags: dict[str, int],
) -> dict[str, Any]:
    """Build the version-1 region manifest for the two-volume planar model."""
    surfaces = [{"selector": name, "name": name, "role": "boundary"} for name in sorted(facet_tags)]
    return {
        "version": 1,
        "volumes": [
            {
                "selector": "grain",
                "name": "grain",
                "material": "grain",
                "tags": ["grain"],
            },
            {
                "selector": "grain_boundary",
                "name": "grain_boundary",
                "material": "grain_boundary",
                "tags": ["grain_boundary"],
            },
        ],
        "surfaces": surfaces,
    }


def _handoff(
    paths: dict[str, str],
    volume_tags: dict[str, int],
    facet_tags: dict[str, int],
    warnings: list[str],
) -> dict[str, Any]:
    """Build the neutral nuke-core CAD -> FESTIM mesh handoff payload."""
    return {
        "version": 1,
        "sourceDocument": paths["stepPath"],
        "volumeFile": paths["volumeXdmfPath"],
        "facetFile": paths["facetXdmfPath"],
        "meshName": "Grid",
        "volumeMeshtagsName": "Grid",
        "surfaceMeshtagsName": "Grid",
        "volumeTags": volume_tags,
        "facetTags": facet_tags,
        "meshDimension": 2,
        "coordinateSystem": "cartesian",
        "regionMaterials": {
            "grain": "grain",
            "grain_boundary": "grain_boundary",
        },
        "surfaceRoles": dict.fromkeys(facet_tags, "boundary"),
        "warnings": warnings,
    }


def generate_microstructure(request: dict[str, Any]) -> dict[str, Any]:
    """Generate the microstructure artifacts and return a structured result.

    Args:
        request: ``outputDirectory`` (required), optional ``name``,
            ``domainSize``, ``grainCount``, ``grainBoundaryThickness``,
            ``meshSize``, ``seed``, and ``includeTopBottom``.

    Returns:
        A JSON-serializable result with ``success``, artifact ``paths``,
        ``tags``, counts, and warnings on success. Errors are structured
        (``success: false`` + ``error``), never raised.
    """
    parameters, error = normalize_parameters(request)
    if parameters is None:
        return {"success": False, "error": error, "warnings": [], "paths": {}}

    missing = _missing_dependencies(require_artifacts=True)
    if missing:
        return {
            "success": False,
            "error": _dependency_error(missing),
            "missingDependencies": missing,
            "warnings": [],
            "paths": {},
        }

    warnings: list[str] = []
    if parameters.mesh_size > parameters.grain_boundary_thickness:
        warnings.append(
            "meshSize is larger than grainBoundaryThickness; the grain boundary may be "
            "only one element wide or poorly shaped. Use meshSize <= grainBoundaryThickness."
        )

    _print_progress(
        f"Generating {parameters.grain_count}-grain Voronoi microstructure "
        f"(size={parameters.domain_size:g} m, gap={parameters.grain_boundary_thickness:g} m, "
        f"seed={parameters.seed})"
    )
    geometry, error = build_geometry(parameters)
    if geometry is None:
        return {
            "success": False,
            "error": error,
            "warnings": warnings,
            "paths": {},
        }
    warnings.extend(geometry.warnings)
    _print_progress(
        f"Built {len(geometry.grains)} grain polygon(s) and "
        f"{geometry.grain_boundary_parts} grain-boundary region(s)"
    )

    try:
        mesh_info, error = _build_mesh(parameters, geometry)
        if mesh_info is None:
            return {
                "success": False,
                "error": error,
                "warnings": warnings,
                "paths": {},
                "skippedGrains": geometry.skipped,
            }
        step_path, error = _write_step(parameters, geometry)
        if step_path is None:
            return {
                "success": False,
                "error": error,
                "warnings": warnings,
                "paths": {"mshPath": mesh_info["mshPath"]},
                "skippedGrains": geometry.skipped,
            }

        mesh, error = _read_meshio_mesh(Path(mesh_info["mshPath"]))
        if mesh is None:
            return {
                "success": False,
                "error": error,
                "warnings": warnings,
                "paths": {"mshPath": mesh_info["mshPath"], "stepPath": str(step_path)},
                "skippedGrains": geometry.skipped,
            }

        xdmf_info, error = _write_xdmf(mesh, parameters, geometry)
        if xdmf_info is None:
            return {
                "success": False,
                "error": error,
                "warnings": warnings,
                "paths": {
                    "mshPath": mesh_info["mshPath"],
                    "stepPath": str(step_path),
                },
                "skippedGrains": geometry.skipped,
            }

        volume_tags = xdmf_info["volumeTags"]
        facet_tags = xdmf_info["facetTags"]
        regions_payload = _region_manifest(facet_tags)
        regions_path = parameters.output_directory / f"{parameters.name}.regions.json"
        _write_json(regions_path, regions_payload)

        tess_payload = _build_tessellation(mesh, geometry, parameters)
        tess_path = parameters.output_directory / f"{parameters.name}.tess.json"
        _write_json(tess_path, tess_payload)

        report_path = parameters.output_directory / f"{parameters.name}.microstructure.json"
        handoff_path = parameters.output_directory / f"{parameters.name}.festim-mesh.json"
        paths = {
            "stepPath": str(step_path),
            "mshPath": mesh_info["mshPath"],
            "tessPath": str(tess_path),
            "volumeXdmfPath": xdmf_info["volumeXdmfPath"],
            "volumeH5Path": xdmf_info["volumeH5Path"],
            "facetXdmfPath": xdmf_info["facetXdmfPath"],
            "facetH5Path": xdmf_info["facetH5Path"],
            "regionsPath": str(regions_path),
            "reportPath": str(report_path),
            "handoffPath": str(handoff_path),
        }
        report = {
            "version": 1,
            "kind": "voronoi-microstructure",
            "parameters": {
                "domainSize": parameters.domain_size,
                "grainCount": parameters.grain_count,
                "grainBoundaryThickness": parameters.grain_boundary_thickness,
                "meshSize": parameters.mesh_size,
                "seed": parameters.seed,
                "includeTopBottom": parameters.include_top_bottom,
                "units": "m",
            },
            "domainArea": float(parameters.domain_size**2),
            "grainCount": len(geometry.grains),
            "requestedGrainCount": parameters.grain_count,
            "grainBoundaryCount": geometry.grain_boundary_parts,
            "grainArea": float(sum(grain.polygon.area for grain in geometry.grains)),
            "grainBoundaryArea": float(geometry.grain_boundary.area),
            "gmshGrainBoundaryArea": mesh_info["grainBoundaryGmshArea"],
            "skippedGrains": geometry.skipped,
            "grains": _grain_report(geometry, volume_tags),
            "tags": {
                "volumes": volume_tags,
                "facets": facet_tags,
                "gmshPhysical": mesh_info["gmshTags"],
            },
            "mesh": {
                "elementType": xdmf_info["elementType"],
                "facetElementType": xdmf_info["facetElementType"],
                "triangleCount": xdmf_info["triangleCount"],
                "facetCount": xdmf_info["facetCount"],
                "nodeCount": xdmf_info["nodeCount"],
                "meshSize": parameters.mesh_size,
            },
            "step": {
                "units": "mm",
                "lengthScaleFromModel": STEP_MILLIMETRES_PER_METRE,
                "modelUnits": "m",
            },
            "files": {key: str(value) for key, value in paths.items()},
            "warnings": warnings,
        }
        _write_json(report_path, report)
        handoff = _handoff(paths, volume_tags, facet_tags, warnings)
        _write_json(handoff_path, handoff)

        _print_progress(
            f"Wrote {xdmf_info['triangleCount']} triangles, {xdmf_info['facetCount']} "
            f"boundary facets, volume tags {volume_tags}, facet tags {facet_tags}"
        )
        return {
            "success": True,
            "name": parameters.name,
            "outputDirectory": str(parameters.output_directory),
            "paths": paths,
            "grainCount": len(geometry.grains),
            "requestedGrainCount": parameters.grain_count,
            "grainBoundaryCount": geometry.grain_boundary_parts,
            "grainArea": report["grainArea"],
            "grainBoundaryArea": report["grainBoundaryArea"],
            "skippedGrains": geometry.skipped,
            "warnings": warnings,
            "volumeTags": volume_tags,
            "facetTags": facet_tags,
            "mesh": report["mesh"],
            "step": report["step"],
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Microstructure generation failed: {exc}",
            "traceback": traceback.format_exc(),
            "warnings": warnings,
            "paths": {},
            "skippedGrains": geometry.skipped,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description="nuke-cad 2D Voronoi microstructure generator")
    parser.add_argument("--request", default=None, help="JSON request file path")
    parser.add_argument("--output-dir", default=None, help="Output directory")
    parser.add_argument("--name", default=None, help="Artifact stem")
    parser.add_argument("--domain-size", type=float, default=None, help="Domain size in metres")
    parser.add_argument("--grain-count", type=int, default=None, help="Number of grains")
    parser.add_argument(
        "--grain-boundary-thickness",
        type=float,
        default=None,
        help="Grain-boundary thickness in metres",
    )
    parser.add_argument(
        "--mesh-size", type=float, default=None, help="Target element size in metres"
    )
    parser.add_argument("--seed", type=int, default=None, help="Random seed")
    parser.add_argument(
        "--include-top-bottom",
        action="store_true",
        help="Also tag the top/bottom domain boundaries",
    )
    args = parser.parse_args()

    if args.request:
        try:
            request = json.loads(Path(args.request).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            result = {
                "success": False,
                "error": f"Invalid request file: {exc}",
                "warnings": [],
                "paths": {},
            }
            print(f"{RESULT_MARKER}{json.dumps(result)}")
            sys.stdout.flush()
            sys.exit(1)
        if not isinstance(request, dict):
            result = {
                "success": False,
                "error": "Request JSON must be an object.",
                "warnings": [],
                "paths": {},
            }
            print(f"{RESULT_MARKER}{json.dumps(result)}")
            sys.stdout.flush()
            sys.exit(1)
    else:
        if not args.output_dir:
            parser.error("--output-dir is required when --request is omitted")
        request = {"outputDirectory": args.output_dir}
        if args.name is not None:
            request["name"] = args.name
        if args.domain_size is not None:
            request["domainSize"] = args.domain_size
        if args.grain_count is not None:
            request["grainCount"] = args.grain_count
        if args.grain_boundary_thickness is not None:
            request["grainBoundaryThickness"] = args.grain_boundary_thickness
        if args.mesh_size is not None:
            request["meshSize"] = args.mesh_size
        if args.seed is not None:
            request["seed"] = args.seed
        if args.include_top_bottom:
            request["includeTopBottom"] = True

    result = generate_microstructure(request)
    print(f"{RESULT_MARKER}{json.dumps(result)}")
    sys.stdout.flush()
    sys.exit(0 if result.get("success") else 1)


if __name__ == "__main__":
    main()
