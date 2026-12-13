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
"""Measure cut-plane intersections and named patch surfaces from exact writes."""

from __future__ import annotations

import gzip
import math
import re
from collections import Counter
from pathlib import Path

from ffn_fields import (
    GENERIC_CASES,
    MAX_FIELD_TIMES,
    FieldError,
    _failure,
    _field_path,
    _field_sources,
    _owned_directory,
    _region_path,
    _shards,
    _time,
    cell_values,
    discover_field,
    field_definition,
    written_times,
)
from openfoam_custom import _scalar_report, _selected_patches, read_boundary

_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,99}")
_PHI_UNITS = {
    (0, 3, -1, 0, 0, 0, 0): "m³/s",
    (1, 0, -1, 0, 0, 0, 0): "kg/s",
}
_PATCH_SIGN = "Positive flux is outward from the patch along its face normals."


def _finding(code: str, severity: str, message: str) -> dict:
    return {"code": code, "severity": severity, "message": message}


def _unit(template: str) -> str:
    return "h" if template == "generic-pwr" else "s"


def _written_time(shards, time_id):
    """Resolve one exact write directory present and unique on every shard."""
    if not isinstance(time_id, str):
        raise FieldError("openfoam.patch-time-unavailable", "Select an exact written time.")
    time = _time(time_id)
    if time is None:
        raise FieldError("openfoam.patch-time-unavailable", "Select an exact written time.")
    for shard in shards:
        matches = [entry for entry in written_times(shard) if entry[0] == time]
        if matches != [(time, time_id)]:
            raise FieldError(
                "openfoam.patch-time-unavailable",
                f"Choose an exact written time available in every saved processor ({time_id}).",
            )
    return time


def _field(template, shards, region, time_id, name):
    field = (
        discover_field(shards[0], region, time_id, name)
        if template in GENERIC_CASES
        else field_definition(template, region, name)
    )
    if field is None or not _field_sources(shards, region, time_id, field):
        return None
    return field


def _velocity_field(template, shards, region, time_id):
    field = _field(template, shards, region, time_id, "U")
    if (
        field is None
        or field.components != 3
        or field.unit != "m/s"
        or tuple(field.dimensions) != (0, 1, -1, 0, 0, 0, 0)
    ):
        return None
    return field


def _phi_unit(shards, region, time_id):
    """Return the solver phi unit when every shard writes a compatible surface field."""
    unit = None
    for shard in shards:
        directory = _region_path(shard / time_id, region)
        file = _field_path(directory, "phi") if _owned_directory(directory) else None
        if file is None:
            return None
        try:
            opener = gzip.open if file.suffix == ".gz" else open
            with opener(file, "rb") as handle:
                header = handle.read(32 * 1024)
        except (OSError, EOFError, ValueError):
            return None
        if re.search(rb"(?m)^\s*class\s+surfaceScalarField\s*;", header) is None:
            return None
        dims = re.search(rb"(?m)^\s*dimensions\s*\[([^\]]+)\]\s*;", header)
        if dims is None:
            return None
        try:
            dimensions = tuple(int(value) for value in dims[1].split())
        except ValueError:
            return None
        current = _PHI_UNITS.get(dimensions)
        if current is None or (unit is not None and current != unit):
            return None
        unit = current
    return unit


def triangle_geometry(points, faces):
    """Return triangle vertices, areas, and centroids from a sliced surface."""
    import numpy as np

    coordinates = np.asarray(points, dtype=float)
    connectivity = np.asarray(faces)
    if coordinates.ndim != 2 or coordinates.shape[1] != 3:
        raise ValueError("The cut plane has invalid triangle coordinates.")
    if connectivity.size == 0:
        return np.empty((0, 3)), np.empty(0), np.empty((0, 3))
    if connectivity.ndim != 1 or connectivity.size % 4:
        raise ValueError("The cut plane did not produce triangles.")
    if not np.all(connectivity.reshape(-1, 4)[:, 0] == 3):
        raise ValueError("The cut plane did not produce triangles.")
    corners = connectivity.reshape(-1, 4)[:, 1:].astype(int)
    if corners.min() < 0 or corners.max() >= coordinates.shape[0]:
        raise ValueError("The cut plane has invalid triangle connectivity.")
    vertices = coordinates[corners]
    if not np.isfinite(vertices).all():
        raise ValueError("The cut plane has invalid triangle coordinates.")
    cross = np.cross(vertices[:, 1] - vertices[:, 0], vertices[:, 2] - vertices[:, 0])
    areas = 0.5 * np.linalg.norm(cross, axis=1)
    return vertices, areas, vertices.mean(axis=1)


def duplicate_triangles(vertices) -> int:
    """Count triangles that repeat the same three corners within mesh tolerance."""
    import numpy as np

    if len(vertices) == 0:
        return 0
    scale = max(float(np.max(np.abs(vertices))), 1e-30)
    keys = {
        tuple(sorted(tuple(np.round(corner / scale, 9)) for corner in triangle))
        for triangle in vertices
    }
    return len(vertices) - len(keys)


def surface_on_mesh_points(grid, surface, max_points=500_000) -> bool:
    """True when every cut vertex is an existing mesh point, as on a shared face."""
    import numpy as np

    points = np.asarray(surface.points, dtype=float)
    if not points.size or grid.n_points > max_points:
        return False
    try:
        from vtkmodules.vtkCommonDataModel import vtkStaticPointLocator
    except ImportError:
        return False
    locator = vtkStaticPointLocator()
    locator.SetDataSet(grid)
    locator.BuildLocator()
    tolerance = max(float(grid.length) * 1e-9, 1e-12)
    mesh_points = np.asarray(grid.points, dtype=float)
    for point in points:
        closest = mesh_points[locator.FindClosestPoint(point)]
        if float(np.linalg.norm(closest - point)) > tolerance:
            return False
    return True


def plane_measurements(points, faces, values, normal, velocity=None):
    """Integrate area, area-weighted means, and signed normal flow over cut triangles."""
    import numpy as np

    findings = []
    vertices, areas, _ = triangle_geometry(points, faces)
    total = float(areas.sum())
    if not len(areas) or not math.isfinite(total) or total <= 0:
        findings.append(
            _finding(
                "openfoam.plane-empty",
                "error",
                "The saved plane has no measurable intersection area at this write.",
            )
        )
        return None, findings
    largest = float(areas.max())
    if not np.isfinite(areas).all() or bool(np.any(areas <= largest * 1e-12)):
        findings.append(
            _finding(
                "openfoam.plane-degenerate",
                "error",
                "The saved plane intersects zero-area or degenerate triangles.",
            )
        )
        return None, findings
    if duplicate_triangles(vertices):
        findings.append(
            _finding(
                "openfoam.plane-ambiguous",
                "error",
                "The saved plane lies on mesh faces, so coincident triangles make the integral ambiguous. Move the origin off the face.",
            )
        )
        return None, findings
    samples = np.asarray(values, dtype=float)
    if samples.ndim == 1:
        samples = samples[:, None]
    if samples.shape[0] != len(areas) or not np.isfinite(samples).all():
        raise ValueError("The cut plane field is incomplete.")
    means = np.average(samples, axis=0, weights=areas)
    result = {"area": total, "means": [float(value) for value in means]}
    if velocity is not None:
        samples = np.asarray(velocity, dtype=float)
        if samples.shape != (len(areas), 3) or not np.isfinite(samples).all():
            raise ValueError("The cut plane velocity is incomplete.")
        direction = np.asarray(normal, dtype=float)
        result["flow"] = float(np.einsum("i,ij,j->", areas, samples, direction))
    return result, findings


def patch_measurements(areas, values, normals=None, velocity=None):
    """Integrate a patch face area, area-weighted mean, and outward velocity flow."""
    import numpy as np

    sizes = np.asarray(areas, dtype=float)
    samples = np.asarray(values, dtype=float)
    if samples.ndim == 1:
        samples = samples[:, None]
    if (
        not sizes.size
        or not np.isfinite(sizes).all()
        or bool(np.any(sizes <= 0))
        or samples.shape[0] != sizes.size
        or not np.isfinite(samples).all()
    ):
        raise ValueError("The selected patch has incomplete or zero-area faces.")
    weighted = np.average(samples, axis=0, weights=sizes)
    result = {"area": float(sizes.sum()), "means": [float(value) for value in weighted]}
    if velocity is not None and normals is not None:
        vectors = np.asarray(velocity, dtype=float)
        directions = np.asarray(normals, dtype=float)
        if (
            vectors.shape != (sizes.size, 3)
            or directions.shape != (sizes.size, 3)
            or not np.isfinite(vectors).all()
            or not np.isfinite(directions).all()
        ):
            raise ValueError("The selected patch velocity or normals are incomplete.")
        result["flow"] = float(np.einsum("i,ij,ij->", sizes, vectors, directions))
    return result


def _patch_surface(case, shards, region, time, patch, names):
    blocks = _selected_patches(case, shards, region, time, (patch,), names)
    try:
        surface = blocks[patch]
    except (KeyError, TypeError) as error:
        raise FieldError(
            "openfoam.patch-unavailable",
            f"The patch {patch} has no readable surface at the selected time.",
        ) from error
    if surface is None or not surface.n_cells:
        raise FieldError(
            "openfoam.patch-unavailable",
            f"The patch {patch} has no readable surface at the selected time.",
        )
    return surface


def _surface_arrays(surface, field, velocity):
    import numpy as np

    areas = surface.compute_cell_sizes(length=False, volume=False).cell_data["Area"]
    normals = surface.compute_normals(
        cell_normals=True, point_normals=False, consistent_normals=False
    ).cell_data["Normals"]
    values = cell_values(surface, field).reshape(surface.n_cells, field.components)
    velocity_values = (
        None
        if velocity is None or velocity.name not in surface.cell_data
        else np.asarray(cell_values(surface, velocity), dtype=float).reshape(surface.n_cells, 3)
    )
    return np.asarray(areas, dtype=float), np.asarray(normals, dtype=float), values, velocity_values


def _measure_run_patch(request, context=None, signature=None):
    region = request.get("region")
    patch = request.get("patch")
    time_id = request.get("timeId")
    name = request.get("name")
    if not isinstance(region, str) or not _IDENTIFIER.fullmatch(region):
        raise FieldError("openfoam.invalid-patch-measurement", "Enter an explicit region.")
    if not isinstance(patch, str) or not _IDENTIFIER.fullmatch(patch):
        raise FieldError("openfoam.invalid-patch-measurement", "Select a named boundary patch.")
    if not isinstance(name, str) or not _IDENTIFIER.fullmatch(name):
        raise FieldError("openfoam.invalid-patch-measurement", "Select a supported cell field.")
    if context is None:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        template = request["templateId"]
        shards = _shards(case, request.get("processes"))
        time = _written_time(shards, time_id)
    else:
        case, template, shards, time = context
    try:
        patches = {entry["name"] for entry in read_boundary(case, region)}
    except (OSError, ValueError) as error:
        raise FieldError(
            "openfoam.patch-unavailable",
            f"The region {region} has no readable boundary patches.",
        ) from error
    if patch not in patches:
        raise FieldError(
            "openfoam.patch-unavailable",
            f"The patch {patch} is unavailable in {region}.",
        )
    field = _field(template, shards, region, time_id, name)
    if field is None or (
        signature is not None
        and (
            field.components != signature["components"]
            or list(field.dimensions) != signature["dimensions"]
            or field.unit != signature["unit"]
        )
    ):
        raise FieldError(
            "openfoam.patch-field-unavailable",
            f"{name} is unavailable or incomplete on {patch} at {time_id}.",
        )
    velocity = _velocity_field(template, shards, region, time_id)
    names = tuple(dict.fromkeys((field.name, *(("U",) if velocity is not None else ()))))
    surface = _patch_surface(case, shards, region, time, patch, names)
    areas, normals, values, velocity_values = _surface_arrays(surface, field, velocity)
    measured = patch_measurements(areas, values, normals, velocity_values)
    findings = []
    phi_unit = _phi_unit(shards, region, time_id)
    solver_flux = _scalar_report(case, f"nukeMass_{patch}", "surfaceFieldValue.dat").get(time)
    result = {
        "success": True,
        "findings": findings,
        "timeUnit": _unit(template),
        "timeId": time_id,
        "time": time,
        "area": measured["area"],
        "unit": field.unit,
        "signConvention": _PATCH_SIGN,
    }
    if field.components == 1:
        result["areaWeightedMean"] = measured["means"][0]
    else:
        result["componentMeans"] = measured["means"]
    if phi_unit is not None and solver_flux is not None and math.isfinite(solver_flux):
        result["flux"] = float(solver_flux)
        result["fluxUnit"] = phi_unit
        result["fluxMethod"] = "solver-face-flux"
        result["signConvention"] = f"{_PATCH_SIGN} Solver phi is integrated in {phi_unit}."
        findings.append(
            _finding(
                "openfoam.patch-flux-source",
                "info",
                f"Flux comes from the solver-written phi sum for {patch} in {phi_unit}.",
            )
        )
    elif "flow" in measured:
        result["flux"] = measured["flow"]
        result["fluxUnit"] = "m³/s"
        result["fluxMethod"] = "velocity-estimate"
        result["signConvention"] = f"{_PATCH_SIGN} Flux is integrated from cell velocity in m³/s."
        if phi_unit is None:
            findings.append(
                _finding(
                    "openfoam.patch-flux-estimated",
                    "info",
                    "Flux is estimated in m³/s from written velocity and face areas because no compatible solver phi is available.",
                )
            )
        else:
            findings.append(
                _finding(
                    "openfoam.patch-flux-estimated",
                    "info",
                    "Flux is estimated in m³/s from written velocity and face areas because the solver flux report is missing for this write.",
                )
            )
    else:
        findings.append(
            _finding(
                "openfoam.flow-unavailable",
                "warning",
                "Flux is unavailable because the patch has no compatible velocity U (m/s) at this write.",
            )
        )
    return result


def measure_run_patch(request: dict) -> dict:
    """Measure one named patch at one exact written time."""
    try:
        return _measure_run_patch(request)
    except Exception as error:
        result = _failure(error, "openfoam.patch-measurement-failed")
        template = request.get("templateId") if isinstance(request, dict) else None
        time_id = request.get("timeId") if isinstance(request, dict) else None
        return {
            **result,
            "timeUnit": _unit(template),
            "timeId": time_id if isinstance(time_id, str) else "",
            "time": 0.0,
        }


def measure_surface_history(request):
    """Sample an owned plane or patch across exact writes without exporting a mesh for each time."""
    from openfoam_sampling import (
        _attempt_id,
        _cut_measurements,
        _digest,
        _plane_normal,
        _read_sample_grid,
        _validate,
        _write_csv,
    )

    run_id = _attempt_id(request)
    case = Path(request["caseDirectory"]).resolve(strict=True)
    template = request["templateId"]
    if template == "external":
        raise ValueError("Select an owned saved attempt to measure a surface history.")
    sample = request["surface"]
    if not isinstance(sample, dict):
        raise ValueError("Choose a saved plane or a named boundary patch.")
    # The same signature and region requirements apply to both surface types.
    plane = sample.get("kind") == "plane"
    patch = sample.get("patch")
    if plane:
        position = _validate(sample)
        normal = _plane_normal(sample)
        label = sample["label"]
    elif sample.get("kind") == "patch" and isinstance(patch, str) and _IDENTIFIER.fullmatch(patch):
        _validate(
            {**sample, "kind": "point", "units": "m", "position": [0, 0, 0], "label": "Patch"}
        )
        position, normal, label = None, None, patch
    else:
        raise ValueError("Choose a saved plane or a named boundary patch.")
    quantity = sample["field"]
    shards = _shards(case, request.get("processes"))
    writes, *peers = [written_times(shard) for shard in shards]
    if not writes:
        raise ValueError("This attempt has no locally available written times.")
    counts = [Counter(time for time, _ in shard) for shard in [writes, *peers]]
    names = [dict(shard) for shard in peers]
    rows = []
    for time, time_id in reversed(writes[:MAX_FIELD_TIMES]):
        row = {"timeId": time_id, "time": time}
        try:
            if any(count[time] != 1 for count in counts) or any(
                peer.get(time) != time_id for peer in names
            ):
                raise ValueError("The exact write is ambiguous or missing on a processor.")
            if plane:
                grid, field, velocity, _ = _read_sample_grid(
                    case, shards, template, sample, time, time_id, include_velocity=True
                )
                _, _, measured, findings = _cut_measurements(
                    grid, field, velocity, position, normal
                )
                if measured is not None and "volumetricFlow" in measured:
                    measured = {
                        **measured,
                        "flux": measured["volumetricFlow"],
                        "fluxUnit": "m³/s",
                        "fluxMethod": "cell-velocity",
                    }
            else:
                measured = _measure_run_patch(
                    {
                        "region": sample["region"],
                        "patch": label,
                        "name": quantity["name"],
                        "timeId": time_id,
                    },
                    (case, template, shards, time),
                    signature=quantity,
                )
                findings = measured["findings"]
        except (KeyError, OSError, RuntimeError, ValueError) as error:
            rows.append({**row, "status": "unavailable", "detail": str(error)})
            continue
        detail = " ".join(
            finding["message"]
            for finding in findings
            if finding["code"] != "openfoam.patch-flux-source"
        )
        if measured is None:
            rows.append({**row, "status": "unavailable", "detail": detail})
            continue
        values = {
            key: measured[key]
            for key in (
                "area",
                "areaWeightedMean",
                "componentMeans",
                "flux",
                "fluxUnit",
                "fluxMethod",
            )
            if key in measured
        }
        rows.append({**row, **values, "status": "measured", "detail": detail})

    unit = _unit(template)
    sign = "Positive volumetric flow follows the saved plane normal." if plane else _PATCH_SIGN
    csv_path = _write_csv(
        case.parent / "samples",
        _digest("surface-history", run_id, sample, rows),
        [
            "Attempt",
            "Surface",
            "Region",
            "Field",
            "Field unit",
            "Written time",
            "Time",
            "Time unit",
            "Status",
            "Area (m²)",
            "Mean",
            "Mean X",
            "Mean Y",
            "Mean Z",
            "Flow",
            "Flow unit",
            "Flow method",
            "Sign convention",
            "Origin X (m)",
            "Origin Y (m)",
            "Origin Z (m)",
            "Normal X",
            "Normal Y",
            "Normal Z",
            "Finding",
        ],
        (
            (
                run_id,
                label,
                sample["region"],
                quantity["name"],
                quantity["unit"],
                row["timeId"],
                row["time"],
                unit,
                row["status"],
                row.get("area"),
                row.get("areaWeightedMean"),
                *row.get("componentMeans", [None] * 3),
                row.get("flux"),
                row.get("fluxUnit"),
                row.get("fluxMethod"),
                sign,
                *(position or [None] * 3),
                *(normal or [None] * 3),
                row["detail"],
            )
            for row in rows
        ),
    )
    return {
        "success": True,
        "findings": [],
        "timeUnit": unit,
        "unit": quantity["unit"],
        "rows": rows,
        "csv": csv_path,
    }
