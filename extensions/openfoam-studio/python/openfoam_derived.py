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
"""Bounded derived geometry from one exact OpenFOAM written frame.

Both products read the selected region through :mod:`ffn_fields`, the same
reader used by ordinary field playback, and never mutate the saved case.

Temperature isosurfaces
    Cell values become point values with VTK's ``CellDataToPointData`` rule: a
    point receives the unweighted arithmetic mean of the values in its
    incident cells. Boundary points average only the incident cells that exist,
    so a reconstructed point field on a boundary is offset inward by half a
    cell for a linear cell field. Marching cubes then interpolates that point
    field linearly. The requested value stays in the source temperature unit.

Velocity streamlines
    Seeds are placed deterministically on a saved named inlet patch at the
    exact write. The patch must carry inward flow (area-weighted velocity
    points into the mesh), and each seed is moved inward by a fraction of the
    adjacent cell size until the internal mesh contains it. Velocity is sampled
    as the piecewise-constant value of the containing cell (no gradient
    reconstruction) and trajectories advance with midpoint integration in
    fixed arc-length steps. Lines finish at mesh exits, invalid or stagnant
    values, or the declared step, length, and point budgets.
"""

from __future__ import annotations

import hashlib
import json
import math
import numbers
import re
import tempfile
from pathlib import Path
from typing import Any

from ffn_fields import (
    _MESH_FILES,
    _SAFE_FIELD,
    _field_sources,
    _fingerprint,
    _mesh_sources,
    _owned_directory,
    _read_grid_fields,
    _shards,
    _time,
    discover_field,
    field_definition,
    read_case_blocks,
    written_times,
)

ALGORITHM_VERSION = "1"
TEMPERATURE_ISOSURFACE = "temperature-isosurface"
VELOCITY_STREAMLINES = "velocity-streamlines"
DERIVED_KINDS = (TEMPERATURE_ISOSURFACE, VELOCITY_STREAMLINES)

GENERIC_CASES = ("custom", "external")
_TEMPERATURE_DIMENSIONS = (0, 0, 0, 1, 0, 0, 0)
_VELOCITY_DIMENSIONS = (0, 1, -1, 0, 0, 0, 0)
_TEMPERATURE_UNIT = "K"
_VELOCITY_UNIT = "m/s"

_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024
_MAX_CACHE_BYTES = 256 * 1024 * 1024
_MAX_CACHE_ENTRIES = 16
_MAX_POINTS = 250_000
_MAX_CELLS = 250_000
_MAX_SEEDS = 64
_MAX_STEPS = 2000
_MAX_STEP_LENGTH = 1e6
_DEFAULT_SEEDS = 16
_DEFAULT_STEPS = 400
_SEED_OFFSET_FRACTIONS = (0.25, 0.1, 0.5, 0.75, 1.0, 1.5, 2.0)
_CACHE_NAME = re.compile(r"derived-[0-9a-f]{24}-[0-9a-f]{12}\.vtp")


class DerivedViewError(ValueError):
    """A coded derived-view failure that maps to one user-facing finding."""

    def __init__(self, code: str, message: str, suggestion: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.suggestion = suggestion


def _finding(error: Exception, fallback: str) -> dict[str, Any]:
    code = getattr(error, "code", None) or fallback
    finding = {"code": code, "severity": "error", "message": str(error)}
    suggestion = getattr(error, "suggestion", "")
    if suggestion:
        finding["suggestion"] = suggestion
    return finding


def _failure(error: Exception, fallback: str) -> dict[str, Any]:
    return {"success": False, "findings": [_finding(error, fallback)]}


def _warning(code: str, message: str) -> dict[str, Any]:
    return {"code": code, "severity": "warning", "message": message}


def _finite(value: Any) -> bool:
    return isinstance(value, numbers.Real) and math.isfinite(value)


def _positive(value: Any) -> bool:
    return _finite(value) and value > 0


def _bounded_int(value: Any, minimum: int, maximum: int) -> bool:
    return type(value) is int and minimum <= value <= maximum


def _safe_text(value: Any, limit: int = 100) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= limit
        and not re.search(r"[\u0000-\u001f\u007f]", value)
    )


def _normalized_request(request: dict[str, Any], kind: str) -> dict[str, Any]:
    """Return the cache-key input: algorithm version plus every geometry input."""
    source = request["source"]
    normalized = {
        "algorithmVersion": ALGORITHM_VERSION,
        "kind": kind,
        "region": request["region"],
        "timeId": request["timeId"],
        "source": {
            "association": source["association"],
            "components": source["components"],
            "dimensions": list(source["dimensions"]),
            "name": source["name"],
            "unit": source["unit"],
        },
    }
    if kind == TEMPERATURE_ISOSURFACE:
        normalized["isoValue"] = request.get("isoValue")
    else:
        for key in ("seedPatch", "seedCount", "stepLength", "maxSteps", "maxLength"):
            normalized[key] = request.get(key)
    return normalized


def _request_digest(normalized: dict[str, Any]) -> str:
    payload = json.dumps(normalized, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(payload).hexdigest()[:12]


def _field_identity(request: dict[str, Any], kind: str):
    source = request.get("source")
    if not isinstance(source, dict):
        raise DerivedViewError(
            "openfoam.derived-invalid-request",
            "Select the exact saved field that supplies the derived geometry.",
        )
    name = source.get("name")
    components = source.get("components")
    dimensions = source.get("dimensions")
    unit = source.get("unit")
    if (
        source.get("association") != "cell"
        or not isinstance(name, str)
        or not _SAFE_FIELD.fullmatch(name)
        or not isinstance(dimensions, list)
        or len(dimensions) != 7
        or not all(type(value) is int for value in dimensions)
        or not _safe_text(unit, 64)
    ):
        raise DerivedViewError(
            "openfoam.derived-invalid-field",
            "Select a listed cell field with its dimensions and units.",
        )
    if kind == TEMPERATURE_ISOSURFACE:
        expected = (1, _TEMPERATURE_DIMENSIONS, _TEMPERATURE_UNIT)
    else:
        expected = (3, _VELOCITY_DIMENSIONS, _VELOCITY_UNIT)
    expected_components, expected_dimensions, expected_unit = expected
    if (
        components != expected_components
        or tuple(dimensions) != expected_dimensions
        or unit != expected_unit
    ):
        label = "temperature" if kind == TEMPERATURE_ISOSURFACE else "velocity"
        raise DerivedViewError(
            "openfoam.derived-unsupported-field",
            f"{name} is not a saved {label} cell field in {unit or 'its declared units'}.",
            "Select the exact listed field and try again.",
        )
    return {"name": name, "components": components, "dimensions": list(dimensions), "unit": unit}


def _written_time(shards: list[Path], time_id: Any) -> float:
    time = _time(time_id)
    if time is None:
        raise DerivedViewError(
            "openfoam.derived-invalid-request", "Select an exact written time directory."
        )
    for shard in shards:
        matching = [folder for value, folder in written_times(shard) if value == time]
        if matching != [time_id]:
            raise DerivedViewError(
                "openfoam.derived-ambiguous-write",
                f"The reader cannot resolve the exact written time {time_id} in every processor.",
            )
    return time


def _read_region(request: dict[str, Any], kind: str):
    case = Path(request["caseDirectory"]).resolve(strict=True)
    template = request.get("templateId")
    if template == "external":
        raise DerivedViewError(
            "openfoam.derived-unsupported-source",
            "Select an owned saved attempt for derived views.",
        )
    region = request.get("region")
    time_id = request.get("timeId")
    if not isinstance(region, str) or not _SAFE_FIELD.fullmatch(region):
        raise DerivedViewError("openfoam.derived-invalid-request", "Select a listed saved region.")
    source = _field_identity(request, kind)
    shards = _shards(case, request.get("processes"))
    time = _written_time(shards, time_id)
    field = (
        discover_field(shards[0], region, time_id, source["name"])
        if template in GENERIC_CASES
        else field_definition(template, region, source["name"])
    )
    if (
        field is None
        or field.components != source["components"]
        or list(field.dimensions) != source["dimensions"]
        or field.unit != source["unit"]
    ):
        raise DerivedViewError(
            "openfoam.derived-field-unavailable",
            f"{source['name']} is missing or has changed in {region} at {time_id}.",
            "Select another exact write or region.",
        )
    inputs = _field_sources(shards, region, time_id, field)
    if not inputs:
        raise DerivedViewError(
            "openfoam.derived-field-unavailable",
            f"{source['name']} is unavailable or incomplete in {region} at {time_id}.",
            "Select another exact write or region.",
        )
    sources = list(inputs)
    for shard in shards:
        mesh = _mesh_sources(shard, region, time)
        if len(mesh) != len(_MESH_FILES):
            raise DerivedViewError(
                "openfoam.derived-unsupported-topology",
                f"The saved volume mesh is incomplete in {region} at {time_id}.",
            )
        sources.extend(mesh)
    fingerprint = _fingerprint(case, sources)
    grid = _read_grid_fields(case, shards, region, time, [field])
    if not grid.n_cells or not grid.n_points:
        raise DerivedViewError(
            "openfoam.derived-unsupported-topology",
            f"{region} has no readable three-dimensional volume mesh at {time_id}.",
        )
    import numpy as np

    points = np.asarray(grid.points, dtype=float)
    if points.ndim != 2 or points.shape[1] != 3 or not np.isfinite(points).all():
        raise DerivedViewError(
            "openfoam.derived-unsupported-topology",
            f"{region} has invalid mesh coordinates at {time_id}.",
        )
    if (np.ptp(points, axis=0) <= 0).any():
        raise DerivedViewError(
            "openfoam.derived-unsupported-topology",
            f"{region} has no three-dimensional extent at {time_id}.",
        )
    return case, shards, region, time, time_id, field, grid, fingerprint


def _cell_range(grid, field) -> tuple[float, float]:
    import numpy as np

    values = np.asarray(grid.cell_data[field.name], dtype=float)
    finite = values[np.isfinite(values)]
    if finite.size == 0 or float(values.min()) == float(values.max()):
        raise DerivedViewError(
            "openfoam.derived-empty-contour",
            f"{field.name} has no usable gradient at this write, so no isosurface exists.",
        )
    return float(finite.min()), float(finite.max())


def _isosurface_polydata(grid, field, iso: float):
    """Return (points, triangle faces, point values) for one linear isovalue."""
    import numpy as np

    point_grid = grid.cell_data_to_point_data(pass_cell_data=False)
    surface = point_grid.contour([float(iso)], scalars=field.name)
    points = np.asarray(surface.points, dtype=float)
    flat_faces = np.asarray(surface.faces, dtype=np.int64).ravel()
    if flat_faces.size % 4 != 0:
        raise DerivedViewError(
            "openfoam.derived-invalid-geometry",
            "The contour did not produce triangle connectivity.",
        )
    faces = flat_faces.reshape(-1, 4)
    values = np.asarray(surface.point_data[field.name], dtype=float)
    if surface.n_points < 3 or surface.n_cells < 1 or values.size != len(points):
        raise DerivedViewError(
            "openfoam.derived-empty-contour",
            f"The isosurface at {iso:g} {field.unit} is empty for this write.",
            "Choose a value inside the reported field range.",
        )
    if len(faces) % 4 != 0 or not np.isfinite(points).all() or not np.isfinite(values).all():
        raise DerivedViewError(
            "openfoam.derived-invalid-geometry",
            "The contour did not produce finite triangle geometry.",
        )
    cell_count = len(faces) // 4
    indices = faces.reshape(-1, 4)
    if (
        not (indices[:, 0] == 3).all()
        or indices[:, 1:].min() < 0
        or indices[:, 1:].max() >= len(points)
    ):
        raise DerivedViewError(
            "openfoam.derived-invalid-geometry",
            "The contour produced invalid triangle indices.",
        )
    if len(points) > _MAX_POINTS or cell_count > _MAX_CELLS:
        raise DerivedViewError(
            "openfoam.derived-over-budget",
            f"The isosurface has {len(points)} points and {cell_count} triangles, above the "
            f"{_MAX_POINTS} point and {_MAX_CELLS} triangle preview budget.",
            "Choose a value that produces a smaller surface.",
        )
    return points, faces, values, cell_count


def _patch_geometry(case, shards, region, time, patch_name, field):
    path = ("" if region == "default" else f"/{region}/") + f"patch/{patch_name}"
    blocks = read_case_blocks(case, shards, time, (path,), (field.name,))
    patches = blocks["boundary"] if region == "default" else blocks[region]["boundary"]
    surface = patches[patch_name]
    if surface is None or surface.n_cells < 1:
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            f"The saved inlet patch {patch_name} is empty in {region} at this write.",
        )
    surface = surface.triangulate()
    return surface


def _seed_patch(case, shards, region, time, patch_name, field, grid, requested):
    """Place deterministic seeds on an inflow patch and validate them inside the mesh."""
    import numpy as np

    surface = _patch_geometry(case, shards, region, time, patch_name, field)
    centers = np.asarray(surface.cell_centers().points, dtype=float)
    if not np.isfinite(centers).all():
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            f"The saved inlet patch {patch_name} has invalid face coordinates.",
        )
    sized = surface.compute_cell_sizes(length=False, area=True, volume=False)
    areas = np.asarray(sized.cell_data["Area"], dtype=float)
    normals = np.asarray(surface.cell_normals, dtype=float)
    velocity = np.asarray(surface.cell_data[field.name], dtype=float)
    if (
        velocity.shape != (surface.n_cells, 3)
        or normals.shape != velocity.shape
        or areas.shape != (surface.n_cells,)
        or not np.isfinite(velocity).all()
        or not np.isfinite(normals).all()
        or not np.isfinite(areas).all()
        or not (areas > 0).all()
    ):
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            f"The saved inlet patch {patch_name} has incomplete boundary values.",
        )
    area_total = float(areas.sum())
    outward = float(np.sum(areas * np.sum(normals * velocity, axis=1)) / area_total)
    if not math.isfinite(outward) or outward >= -1e-12:
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            f"The saved patch {patch_name} does not point into the mesh at this write.",
            "Choose a saved inlet patch with nonzero inflow.",
        )
    # OpenFOAM boundary normals point out of the domain; an inlet has a
    # negative area-weighted velocity projection. Flip if a reader hands back
    # the opposite winding so the seeds still start inside the fluid.
    inward = -normals

    diagonal = float(np.linalg.norm(np.ptp(np.asarray(grid.points, dtype=float), axis=0)))
    probe = max(1e-9, diagonal * 1e-9)
    volumes = np.asarray(
        grid.compute_cell_sizes(length=False, area=False, volume=True).cell_data["Volume"],
        dtype=float,
    )
    order = np.lexsort((centers[:, 2], centers[:, 1], centers[:, 0]))
    accepted = min(requested, len(order))
    chosen = []
    seen = set()
    for index in range(accepted):
        face = int(order[min(len(order) - 1, int((index + 0.5) * len(order) / accepted))])
        if face in seen:
            continue
        seen.add(face)
        chosen.append(face)

    seeds = []
    skipped: dict[str, int] = {}
    if requested > accepted:
        skipped["patch-faces"] = requested - accepted
    for face in chosen:
        center = centers[face]
        normal = inward[face]
        length = math.sqrt(max(areas[face], 0.0))
        adjacent = int(grid.find_containing_cell(center + normal * probe))
        if adjacent < 0 or adjacent >= len(volumes) or not _positive(volumes[adjacent]):
            adjacent = int(grid.find_containing_cell(center - normal * probe))
        if adjacent < 0 or adjacent >= len(volumes) or not _positive(volumes[adjacent]):
            skipped["outside-region"] = skipped.get("outside-region", 0) + 1
            continue
        local = volumes[adjacent] ** (1.0 / 3.0)
        offset = None
        position = None
        for fraction in _SEED_OFFSET_FRACTIONS:
            candidate = center + normal * (local * fraction)
            cell = int(grid.find_containing_cell(candidate))
            if cell >= 0 and np.isfinite(candidate).all():
                offset = local * fraction
                position = candidate
                break
        if position is None or offset is None or offset > max(length * 4.0, local * 2.0):
            skipped["invalid-offset"] = skipped.get("invalid-offset", 0) + 1
            continue
        seeds.append((position, offset, face))
    if not seeds:
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            f"No requested seed on {patch_name} could be placed inside the saved mesh.",
            "Choose a larger inlet patch or another exact write.",
        )
    positions = np.asarray([seed[0] for seed in seeds], dtype=float)
    return {
        "positions": positions,
        "offsets": [seed[1] for seed in seeds],
        "faces": [seed[2] for seed in seeds],
        "requested": requested,
        "accepted": len(seeds),
        "skipped": requested - len(seeds),
        "skipReasons": skipped,
        "density": len(seeds) / area_total if area_total > 0 else 0.0,
        "patchArea": area_total,
        "patchFaces": surface.n_cells,
        "patch": patch_name,
    }


def _sampler(grid, field):
    """Containing-cell velocity samples with a single static VTK locator."""
    import numpy as np

    velocity = np.asarray(grid.cell_data[field.name], dtype=float)
    locator = None
    try:
        from vtkmodules.vtkCommonDataModel import vtkStaticCellLocator

        locator = vtkStaticCellLocator()
        locator.SetDataSet(grid)
        locator.BuildLocator()
    except ImportError:
        locator = None

    def sample(point):
        point = np.asarray(point, dtype=float)
        if point.shape != (3,) or not np.isfinite(point).all():
            return None
        cell = (
            int(locator.FindCell(point.tolist()))
            if locator is not None
            else int(grid.find_containing_cell(point))
        )
        if cell < 0 or cell >= len(velocity):
            return None
        value = velocity[cell]
        if value.shape != (3,) or not np.isfinite(value).all() or not np.linalg.norm(value):
            return None
        return value

    return sample


def _integrate(sample, seed, step_length, max_steps, max_length, max_points):
    """Midpoint integration in fixed arc-length steps; returns (line, termination)."""
    import numpy as np

    start = sample(seed)
    if start is None:
        return None, "invalid-seed"
    points = [np.asarray(seed, dtype=float)]
    speeds = [float(np.linalg.norm(start))]
    distance = 0.0
    termination = "step-budget"
    for _ in range(max_steps):
        if len(points) >= max_points:
            termination = "point-budget"
            break
        current = points[-1]
        first = sample(current)
        if first is None:
            termination = "invalid-value"
            break
        speed = float(np.linalg.norm(first))
        if not math.isfinite(speed) or speed <= 1e-15:
            termination = "invalid-seed" if len(points) == 1 else "invalid-value"
            break
        remaining = max_length - distance
        if remaining <= step_length * 1e-9:
            termination = "length-budget"
            break
        step = min(step_length, remaining)
        dt = step / speed
        midpoint = current + first * (dt * 0.5)
        middle = sample(midpoint)
        candidate = current + (middle if middle is not None else first) * dt
        if not np.isfinite(candidate).all():
            termination = "invalid-value"
            break
        advanced = float(np.linalg.norm(candidate - current))
        if advanced <= 1e-12 * (1.0 + float(np.linalg.norm(current))):
            termination = "invalid-value"
            break
        final = sample(candidate)
        if final is None:
            termination = "mesh-exit"
            break
        points.append(candidate)
        speeds.append(float(np.linalg.norm(final)))
        distance += advanced
        if distance >= max_length - step_length * 1e-9:
            termination = "length-budget"
            break
    if len(points) < 2:
        return None, termination
    return (np.asarray(points, dtype=float), np.asarray(speeds, dtype=float)), termination


def _integrate_lines(grid, field, seed_info, step_length, max_steps, max_length):
    import numpy as np

    sample = _sampler(grid, field)
    point_budget = min(_MAX_POINTS, max_steps * len(seed_info["positions"]) + _MAX_SEEDS)
    lines = []
    terminations: dict[str, int] = {}
    truncated = False
    total = 0
    for seed in seed_info["positions"]:
        remaining = point_budget - total
        if remaining < 2:
            break
        line, termination = _integrate(sample, seed, step_length, max_steps, max_length, remaining)
        terminations[termination] = terminations.get(termination, 0) + 1
        if termination in ("step-budget", "length-budget", "point-budget"):
            truncated = True
        if line is None:
            continue
        points, speeds = line
        lines.append((points, speeds))
        total += len(points)
        if total >= point_budget:
            break
    completed = len(lines)
    if completed == 0:
        raise DerivedViewError(
            "openfoam.derived-empty-streamlines",
            "Every seeded trajectory left the saved mesh or met an invalid value before one step.",
            "Choose a saved inlet with steady inward flow, or another exact write.",
        )
    all_points = np.concatenate([line[0] for line in lines], axis=0)
    all_speeds = np.concatenate([line[1] for line in lines], axis=0)
    if len(all_points) > _MAX_POINTS or not np.isfinite(all_points).all():
        raise DerivedViewError(
            "openfoam.derived-over-budget",
            "The streamline preview exceeds its point budget.",
        )
    speed_range = (float(np.min(all_speeds)), float(np.max(all_speeds)))
    return {
        "lines": lines,
        "points": all_points,
        "speeds": all_speeds,
        "completed": completed,
        "terminations": terminations,
        "truncated": truncated,
        "speedRange": speed_range,
        "pointBudget": point_budget,
    }


def _points_array(values, name, components=1):
    from vtkmodules.vtkCommonCore import vtkDoubleArray

    array = vtkDoubleArray()
    array.SetName(name)
    array.SetNumberOfComponents(components)
    array.SetNumberOfTuples(len(values))
    for index, value in enumerate(values):
        if components == 1:
            array.SetValue(index, float(value))
        else:
            array.SetTuple(index, *(float(item) for item in value))
    return array


def _field_array(name, values):
    from vtkmodules.vtkCommonCore import vtkStringArray

    array = vtkStringArray()
    array.SetName(name)
    for value in values:
        array.InsertNextValue(str(value))
    return array


def _cell_array(cells):
    from vtkmodules.vtkCommonDataModel import vtkCellArray

    array = vtkCellArray()
    for ids in cells:
        array.InsertNextCell(len(ids))
        for value in ids:
            array.InsertCellPoint(int(value))
    return array


def _validate_polydata(points, lines, faces):
    import numpy as np

    points = np.asarray(points, dtype=float)
    if points.ndim != 2 or points.shape[1] != 3 or len(points) < 1:
        raise DerivedViewError(
            "openfoam.derived-invalid-geometry", "The derived geometry has no valid points."
        )
    if len(points) > _MAX_POINTS or not np.isfinite(points).all():
        raise DerivedViewError(
            "openfoam.derived-over-budget", "The derived geometry exceeds its point budget."
        )
    cells = 0
    for ids in lines or []:
        if len(ids) < 2 or min(ids) < 0 or max(ids) >= len(points):
            raise DerivedViewError(
                "openfoam.derived-invalid-geometry", "The derived lines have invalid indices."
            )
        cells += 1
    for ids in faces or []:
        if len(ids) < 3 or min(ids) < 0 or max(ids) >= len(points):
            raise DerivedViewError(
                "openfoam.derived-invalid-geometry", "The derived faces have invalid indices."
            )
        cells += 1
    if cells > _MAX_CELLS:
        raise DerivedViewError(
            "openfoam.derived-over-budget",
            f"The derived geometry has {cells} cells, above the {_MAX_CELLS} cell budget.",
        )
    return points, cells


def _write_polydata(
    directory: Path, cache_key: str, points, lines, faces, point_arrays, field_data
):
    points, cell_count = _validate_polydata(points, lines, faces)
    artifact = directory / f"derived-{cache_key}.vtp"
    with tempfile.TemporaryDirectory(prefix=".derived-", dir=directory) as staging:
        temporary = Path(staging) / artifact.name
        from vtkmodules.vtkCommonCore import vtkPoints
        from vtkmodules.vtkCommonDataModel import vtkPolyData
        from vtkmodules.vtkIOXML import vtkXMLPolyDataWriter

        mesh = vtkPolyData()
        vtk_points = vtkPoints()
        vtk_points.SetDataTypeToDouble()
        vtk_points.SetNumberOfPoints(len(points))
        for index, (x, y, z) in enumerate(points):
            vtk_points.SetPoint(index, float(x), float(y), float(z))
        mesh.SetPoints(vtk_points)
        if lines:
            mesh.SetLines(_cell_array(lines))
        if faces:
            mesh.SetPolys(_cell_array(faces))
        for name, values, components in point_arrays:
            mesh.GetPointData().AddArray(_points_array(values, name, components))
        for name, values in field_data:
            mesh.GetFieldData().AddArray(_field_array(name, values))
        writer = vtkXMLPolyDataWriter()
        writer.SetFileName(str(temporary))
        writer.SetInputData(mesh)
        writer.SetDataModeToAscii()
        set_header = getattr(writer, "SetHeaderTypeToUInt32", None)
        if set_header is not None:
            set_header()
        set_compressor = getattr(writer, "SetCompressorTypeToNone", None)
        if set_compressor is not None:
            set_compressor()
        if not writer.Write() or writer.GetErrorCode():
            raise DerivedViewError(
                "openfoam.derived-write-failed", "The derived geometry could not be written."
            )
        size = temporary.stat().st_size
        if not 0 < size <= _MAX_ARTIFACT_BYTES:
            raise DerivedViewError(
                "openfoam.derived-over-budget",
                "The derived geometry exceeds the 64 MiB preview budget.",
            )
        temporary.replace(artifact)
    return artifact, cell_count


def _valid_cached(directory: Path, cache_key: str, fingerprint: str, kind: str):
    artifact = directory / f"derived-{cache_key}.vtp"
    sidecar = directory / f"derived-{cache_key}.json"
    try:
        info = artifact.lstat()
        metadata_info = sidecar.lstat()
    except FileNotFoundError:
        return None
    if (
        artifact.is_symlink()
        or sidecar.is_symlink()
        or not artifact.is_file()
        or not sidecar.is_file()
        or not 0 < info.st_size <= _MAX_ARTIFACT_BYTES
        or not 0 < metadata_info.st_size <= 65536
    ):
        return None
    with artifact.open("rb") as handle:
        head = handle.read(512)
    if re.search(rb'<VTKFile[^>]*type="PolyData"', head) is None:
        return None
    try:
        metadata = json.loads(sidecar.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if (
        not isinstance(metadata, dict)
        or metadata.get("cacheKey") != cache_key
        or metadata.get("sourceFingerprint") != fingerprint
        or metadata.get("kind") != kind
        or not isinstance(metadata.get("result"), dict)
    ):
        return None
    return metadata["result"]


def _stamp_cache(
    directory: Path, artifact: Path, cache_key: str, kind: str, fingerprint: str, result
):
    sidecar = directory / f"derived-{cache_key}.json"
    with tempfile.TemporaryDirectory(prefix=".derived-meta-", dir=directory) as staging:
        temporary = Path(staging) / sidecar.name
        temporary.write_text(
            json.dumps(
                {
                    "cacheKey": cache_key,
                    "kind": kind,
                    "sourceFingerprint": fingerprint,
                    "result": result,
                },
                separators=(",", ":"),
            ),
            encoding="utf-8",
        )
        temporary.replace(sidecar)
    artifact.touch()


def _prune(directory: Path, current: Path) -> None:
    entries = []
    for artifact in directory.glob("derived-*.vtp"):
        if not _CACHE_NAME.fullmatch(artifact.name) or artifact == current:
            continue
        try:
            info = artifact.lstat()
        except FileNotFoundError:
            continue
        if artifact.is_symlink() or not artifact.is_file():
            continue
        sidecar = artifact.with_suffix(".json")
        size = info.st_size
        if sidecar.is_file() and not sidecar.is_symlink():
            size += sidecar.stat().st_size
        entries.append((info.st_mtime_ns, artifact, size))
    total = current.stat().st_size
    sidecar = current.with_suffix(".json")
    if sidecar.is_file():
        total += sidecar.stat().st_size
    for index, (_, artifact, size) in enumerate(sorted(entries, reverse=True), start=1):
        if index >= _MAX_CACHE_ENTRIES or total + size > _MAX_CACHE_BYTES:
            artifact.unlink(missing_ok=True)
            artifact.with_suffix(".json").unlink(missing_ok=True)
        else:
            total += size
    for sidecar in directory.glob("derived-*.json"):
        artifact = sidecar.with_suffix(".vtp")
        if _CACHE_NAME.fullmatch(artifact.name) and not artifact.exists():
            sidecar.unlink(missing_ok=True)


def _output_directory(case: Path, request: dict[str, Any]) -> Path:
    directory = Path(request.get("outputDirectory") or (case.parent / "derived"))
    directory.mkdir(exist_ok=True)
    if not _owned_directory(directory):
        raise DerivedViewError(
            "openfoam.derived-invalid-output",
            "The derived view directory must be owned by the saved run.",
        )
    return directory


def _bounds(points) -> list[float]:
    import numpy as np

    low = np.min(points, axis=0).tolist()
    high = np.max(points, axis=0).tolist()
    return [float(value) for value in [low[0], high[0], low[1], high[1], low[2], high[2]]]


def _isosurface(request: dict[str, Any], case, grid, field, fingerprint) -> dict[str, Any]:
    low, high = _cell_range(grid, field)
    iso = request.get("isoValue")
    if iso is None:
        import numpy as np

        normalized = _normalized_request(request, TEMPERATURE_ISOSURFACE)
        return {
            "success": True,
            "kind": TEMPERATURE_ISOSURFACE,
            "algorithmVersion": ALGORITHM_VERSION,
            "format": "vtp",
            "arrays": [field.name],
            "units": {"field": field.unit, "derived": field.unit},
            "sourceFingerprint": fingerprint,
            "cacheKey": f"{fingerprint}-{_request_digest(normalized)}",
            "fieldRange": [low, high],
            "bounds": _bounds(np.asarray(grid.points, dtype=float)),
            "findings": [],
        }
    if not _finite(iso):
        raise DerivedViewError(
            "openfoam.derived-invalid-request", "Enter a finite isosurface value."
        )
    if iso < low or iso > high:
        raise DerivedViewError(
            "openfoam.derived-iso-out-of-range",
            f"{iso:g} {field.unit} is outside the available {field.name} range "
            f"({low:g} to {high:g} {field.unit}).",
            "Enter a value inside the reported field range.",
        )
    points, faces, values, _ = _isosurface_polydata(grid, field, float(iso))
    normalized = _normalized_request(request, TEMPERATURE_ISOSURFACE)
    digest = _request_digest(normalized)
    cache_key = f"{fingerprint}-{digest}"
    directory = _output_directory(case, request)
    cached = _valid_cached(directory, cache_key, fingerprint, TEMPERATURE_ISOSURFACE)
    if cached is not None:
        return cached
    lines = None
    point_arrays = [(field.name, values, 1)]
    field_data = [
        ("units", [field.unit]),
        ("kind", [TEMPERATURE_ISOSURFACE]),
        ("algorithmVersion", [ALGORITHM_VERSION]),
        ("sourceField", [field.name]),
        ("isoValue", [f"{float(iso):.17g}"]),
        ("interpolation", ["cell-to-point-average"]),
    ]
    artifact, written_cells = _write_polydata(
        directory, cache_key, points, lines, [row[1:] for row in faces], point_arrays, field_data
    )
    result = {
        "success": True,
        "kind": TEMPERATURE_ISOSURFACE,
        "algorithmVersion": ALGORITHM_VERSION,
        "format": "vtp",
        "artifact": str(artifact),
        "artifactBytes": artifact.stat().st_size,
        "arrays": [field.name],
        "units": {"field": field.unit, "derived": field.unit},
        "sourceFingerprint": fingerprint,
        "cacheKey": cache_key,
        "isoValue": float(iso),
        "fieldRange": [low, high],
        "pointCount": len(points),
        "cellCount": written_cells,
        "bounds": _bounds(points),
        "interpolation": "cell-to-point-average",
        "contour": "marching-cubes",
        "findings": [],
    }
    _stamp_cache(directory, artifact, cache_key, TEMPERATURE_ISOSURFACE, fingerprint, result)
    _prune(directory, artifact)
    return result


def _write_streamlines(
    request: dict[str, Any], case, shards, region, time, field, grid, fingerprint
):
    seed_patch = request.get("seedPatch")
    if not isinstance(seed_patch, str) or not _SAFE_FIELD.fullmatch(seed_patch):
        raise DerivedViewError(
            "openfoam.derived-invalid-seeds",
            "Choose a saved named inlet patch for the streamlines.",
        )
    seed_count = request.get("seedCount", _DEFAULT_SEEDS)
    if not _bounded_int(seed_count, 1, _MAX_SEEDS):
        raise DerivedViewError(
            "openfoam.derived-invalid-request",
            f"Enter between 1 and {_MAX_SEEDS} seeds.",
        )
    import numpy as np

    mesh = np.asarray(grid.points, dtype=float)
    diagonal = float(np.linalg.norm(np.ptp(mesh, axis=0)))
    step_length = request.get("stepLength", diagonal / 200.0)
    max_steps = request.get("maxSteps", _DEFAULT_STEPS)
    max_length = request.get("maxLength", diagonal * 5.0)
    if not _positive(step_length) or step_length > _MAX_STEP_LENGTH:
        raise DerivedViewError(
            "openfoam.derived-invalid-request", "Enter a positive streamline step length."
        )
    if not _bounded_int(max_steps, 2, _MAX_STEPS):
        raise DerivedViewError(
            "openfoam.derived-invalid-request",
            f"Enter between 2 and {_MAX_STEPS} integration steps.",
        )
    if not _positive(max_length) or max_length > diagonal * 100.0:
        raise DerivedViewError(
            "openfoam.derived-invalid-request",
            "Enter a positive maximum streamline length inside the saved mesh.",
        )
    normalized = _normalized_request(request, VELOCITY_STREAMLINES)
    digest = _request_digest(normalized)
    cache_key = f"{fingerprint}-{digest}"
    directory = _output_directory(case, request)
    cached = _valid_cached(directory, cache_key, fingerprint, VELOCITY_STREAMLINES)
    if cached is not None:
        return cached
    seed_info = _seed_patch(case, shards, region, time, seed_patch, field, grid, seed_count)
    integrated = _integrate_lines(grid, field, seed_info, step_length, max_steps, max_length)
    lines = [line[0] for line in integrated["lines"]]
    speeds = integrated["speeds"]
    line_cells = [list(range(len(line))) for line in lines]
    point_arrays = [("speed", speeds, 1)]
    field_data = [
        ("units", [field.unit]),
        ("kind", [VELOCITY_STREAMLINES]),
        ("algorithmVersion", [ALGORITHM_VERSION]),
        ("sourceField", [field.name]),
        ("seedPatch", [seed_patch]),
        ("integration", ["midpoint-containing-cell"]),
        ("stepLength", [f"{step_length:.17g}"]),
    ]
    artifact, written_cells = _write_polydata(
        directory, cache_key, integrated["points"], line_cells, None, point_arrays, field_data
    )
    findings = []
    if integrated["truncated"]:
        findings.append(
            _warning(
                "openfoam.derived-truncated",
                "One or more streamlines stopped at the step, length, or point budget.",
            )
        )
    if seed_info["skipped"] > 0:
        findings.append(
            _warning(
                "openfoam.derived-seeds-skipped",
                f"{seed_info['skipped']} requested seeds were skipped ({seed_info['skipReasons']}).",
            )
        )
    low, high = integrated["speedRange"]
    result = {
        "success": True,
        "kind": VELOCITY_STREAMLINES,
        "algorithmVersion": ALGORITHM_VERSION,
        "format": "vtp",
        "artifact": str(artifact),
        "artifactBytes": artifact.stat().st_size,
        "arrays": ["speed"],
        "units": {"field": field.unit, "derived": field.unit},
        "sourceFingerprint": fingerprint,
        "cacheKey": cache_key,
        "pointCount": len(integrated["points"]),
        "cellCount": written_cells,
        "bounds": _bounds(integrated["points"]),
        "maxSpeed": high,
        "speedRange": [low, high],
        "seeds": {
            "requested": seed_info["requested"],
            "accepted": seed_info["accepted"],
            "completed": integrated["completed"],
            "skipped": seed_info["skipped"],
            "patch": seed_patch,
            "density": seed_info["density"],
            "patchArea": seed_info["patchArea"],
            "patchFaces": seed_info["patchFaces"],
            "skipReasons": seed_info["skipReasons"],
            "positions": [[float(value) for value in point] for point in seed_info["positions"]],
            "offsets": [float(value) for value in seed_info["offsets"]],
        },
        "integration": {
            "method": "rk2-midpoint",
            "sampling": "containing-cell",
            "stepLength": float(step_length),
            "maxSteps": max_steps,
            "maxLength": float(max_length),
            "pointBudget": integrated["pointBudget"],
        },
        "terminations": integrated["terminations"],
        "truncated": integrated["truncated"],
        "findings": findings,
    }
    _stamp_cache(directory, artifact, cache_key, VELOCITY_STREAMLINES, fingerprint, result)
    _prune(directory, artifact)
    return result


def export_derived_view(request: dict[str, Any]) -> dict[str, Any]:
    """Generate or reuse one bounded derived-geometry artifact at an exact write."""
    try:
        kind = request.get("kind") if isinstance(request, dict) else None
        if kind not in DERIVED_KINDS:
            raise DerivedViewError(
                "openfoam.derived-invalid-request",
                "Choose a temperature isosurface or velocity streamline view.",
            )
        case, shards, region, time, time_id, field, grid, fingerprint = _read_region(request, kind)
        if kind == TEMPERATURE_ISOSURFACE:
            return _isosurface(request, case, grid, field, fingerprint)
        return _write_streamlines(request, case, shards, region, time, field, grid, fingerprint)
    except (KeyError, OSError, RuntimeError, TypeError, ValueError) as error:
        return _failure(error, "openfoam.derived-view-failed")
