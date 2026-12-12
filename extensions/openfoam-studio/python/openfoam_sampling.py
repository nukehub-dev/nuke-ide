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
"""Sample native cell values from exact writes in an owned OpenFOAM attempt."""

from __future__ import annotations

import csv
import hashlib
import json
import math
import re
import tempfile
from collections import Counter
from pathlib import Path

from ffn_fields import (
    GENERIC_CASES,
    MAX_FIELD_TIMES,
    FieldError,
    _failure,
    _field_sources,
    _fingerprint,
    _mesh_sources,
    _owned_directory,
    _read_grid,
    _read_grid_fields,
    _shards,
    cell_values,
    discover_field,
    field_definition,
    written_times,
)

_UNITS = {"m": 1.0, "cm": 0.01, "mm": 0.001}
_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,99}")
_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}")
_MAX_SECTION_CELLS = 50_000
_ATTEMPT_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}")
_MAX_BYTES = 64 * 1024 * 1024
_MIN_LINE_STATIONS = 2
_MAX_LINE_STATIONS = 500
_DEFAULT_LINE_STATIONS = 50


def _vector(value):
    if (
        not isinstance(value, list)
        or len(value) != 3
        or not all(
            type(item) in (int, float) and math.isfinite(item) and abs(item) <= 1e9
            for item in value
        )
    ):
        raise ValueError("Enter three finite coordinate or normal components.")
    return value


def _validate(sample):
    if not isinstance(sample, dict) or sample.get("kind") not in ("point", "plane"):
        raise ValueError("Select a point probe or cut plane.")
    region, label, units = (sample.get(key) for key in ("region", "label", "units"))
    if (
        not isinstance(region, str)
        or not _IDENTIFIER.fullmatch(region)
        or not isinstance(label, str)
        or not _LABEL.fullmatch(label)
        or not isinstance(units, str)
        or units not in _UNITS
    ):
        raise ValueError("Enter a probe name, an explicit region, and coordinate units.")
    quantity = sample.get("field")
    if (
        not isinstance(quantity, dict)
        or not isinstance(quantity.get("name"), str)
        or not _IDENTIFIER.fullmatch(quantity["name"])
        or type(quantity.get("components")) is not int
        or quantity["components"] not in (1, 3)
        or not isinstance(quantity.get("unit"), str)
        or not 0 < len(quantity["unit"]) <= 80
        or not isinstance(quantity.get("dimensions"), list)
        or len(quantity["dimensions"]) != 7
        or not all(type(item) is int for item in quantity["dimensions"])
    ):
        raise ValueError("Choose a supported scalar or vector cell field.")
    position = [item * _UNITS[units] for item in _vector(sample.get("position"))]
    return position


def _sampling_field(shards, template, sample, time_id):
    region, quantity = sample["region"], sample["field"]
    name = quantity["name"]
    field = (
        discover_field(shards[0], region, time_id, name)
        if template in GENERIC_CASES
        else field_definition(template, region, name)
    )
    if (
        field is None
        or field.components != quantity["components"]
        or list(field.dimensions) != quantity["dimensions"]
        or field.unit != quantity["unit"]
    ):
        return None, []
    return field, _field_sources(shards, region, time_id, field)


def _velocity_field(shards, template, region, time_id):
    field = (
        discover_field(shards[0], region, time_id, "U")
        if template in GENERIC_CASES
        else field_definition(template, region, "U")
    )
    if (
        field is None
        or field.components != 3
        or field.unit != "m/s"
        or tuple(field.dimensions) != (0, 1, -1, 0, 0, 0, 0)
    ):
        return None, []
    return field, _field_sources(shards, region, time_id, field)


def _point_value(grid, position, field):
    cell = int(grid.find_containing_cell(position))
    if cell < 0:
        return {"status": "outside-region"}
    value = grid.cell_data[field.name][cell]
    values = [float(value)] if field.components == 1 else [float(item) for item in value]
    return {"status": "sampled", "values": values}


def _point_preview(grid, position):
    import numpy as np
    import pyvista

    radius = max(grid.length * 0.02, 1e-9)
    axes = np.eye(3) * radius
    ends = np.stack([np.asarray(position) - axes, np.asarray(position) + axes], axis=1).reshape(
        6, 3
    )
    crosshair = pyvista.lines_from_points(ends[:2])
    crosshair = crosshair.append_polydata(
        pyvista.lines_from_points(ends[2:4]), pyvista.lines_from_points(ends[4:])
    )
    return grid.outline().append_polydata(crosshair)


def _write_export(directory, digest, suffix, write):
    directory.mkdir(exist_ok=True)
    if not _owned_directory(directory):
        raise ValueError("The sampling directory must belong to the saved attempt.")
    artifact = directory / f"sample-{digest}.{suffix}"
    with tempfile.TemporaryDirectory(prefix=".sample-", dir=directory) as staging:
        candidate = Path(staging) / artifact.name
        write(candidate)
        if candidate.stat().st_size > _MAX_BYTES:
            raise ValueError("The sample export exceeds the 64 MiB limit.")
        candidate.replace(artifact)
    return str(artifact)


def _write_csv(directory, digest, header, rows):
    def write(path):
        with path.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(header)
            writer.writerows(rows)

    return _write_export(directory, digest, "csv", write)


def _digest(*values):
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()[:24]


def _quantity_columns(field):
    base = f"{field['name']} ({field['unit']})"
    return [base] if field["components"] == 1 else [f"{axis} {base}" for axis in "XYZ"]


def _attempt_id(request):
    run_id = request.get("runId")
    if not isinstance(run_id, str) or not _ATTEMPT_ID.fullmatch(run_id):
        raise ValueError("Select a valid saved attempt.")
    return run_id


def sample_run(request: dict) -> dict:
    """Read point histories, cut planes and placement previews from saved data."""
    try:
        return _sample_run(request)
    except Exception as error:
        return _failure(error, "openfoam.sampling-failed")


def _plane_normal(sample):
    normal = _vector(sample.get("normal"))
    norm = math.hypot(*normal)
    if norm == 0:
        raise ValueError("Enter a nonzero plane normal.")
    return [item / norm for item in normal]


def _read_sample_grid(case, shards, template, sample, time, time_id, include_velocity=False):
    field, sources = _sampling_field(shards, template, sample, time_id)
    if not sources:
        raise FieldError(
            "openfoam.plane-field-unavailable",
            "The requested field is unavailable in this region at the written time.",
        )
    region = sample["region"]
    velocity = None
    if include_velocity:
        velocity, velocity_sources = _velocity_field(shards, template, region, time_id)
        if not velocity_sources:
            velocity = None
        elif velocity.name != field.name:
            sources.extend(velocity_sources)
    sources.extend(source for shard in shards for source in _mesh_sources(shard, region, time))
    fingerprint = _fingerprint(case, sources)
    fields = [field] if velocity is None or velocity.name == field.name else [field, velocity]
    grid = _read_grid_fields(
        case, shards, region, time, fields, read_only=True, double_precision=True
    )
    if _fingerprint(case, sources) != fingerprint:
        raise ValueError(
            "The written field or mesh changed during sampling. Refresh the fields and try again."
        )
    return grid, field, velocity, fingerprint


def _cut_measurements(grid, field, velocity, position, normal):
    from openfoam_analysis import plane_measurements, surface_on_mesh_points

    findings = []
    measurements = None
    surface = grid.slice(normal=normal, origin=position, generate_triangles=True)
    if surface.n_cells == 0:
        raise FieldError(
            "openfoam.plane-empty",
            "The plane does not intersect the selected region at this time.",
        )
    if surface.n_cells > _MAX_SECTION_CELLS:
        raise ValueError("The cut plane contains more than 50,000 output cells.")
    values = cell_values(surface, field).reshape(surface.n_cells, field.components)
    velocity_values = None
    if velocity is not None:
        velocity_values = cell_values(surface, velocity).reshape(surface.n_cells, 3)
    if surface_on_mesh_points(grid, surface):
        measured = None
        findings.append(
            {
                "code": "openfoam.plane-ambiguous",
                "severity": "error",
                "message": (
                    "The saved plane lies on mesh faces, so coincident triangles make the "
                    "integral ambiguous. Move the origin off the face."
                ),
            }
        )
    else:
        measured, plane_findings = plane_measurements(
            surface.points, surface.faces, values, normal, velocity_values
        )
        findings.extend(plane_findings)
    if measured is not None:
        measurements = {
            "area": measured["area"],
            "fieldName": field.name,
            "unit": field.unit,
            "normal": [float(value) for value in normal],
            "signConvention": "Positive volumetric flow follows the saved plane normal.",
        }
        if field.components == 1:
            measurements["areaWeightedMean"] = measured["means"][0]
        else:
            measurements["componentMeans"] = measured["means"]
        if velocity_values is not None:
            measurements["volumetricFlow"] = measured["flow"]
            measurements["flowMethod"] = "cell-velocity"
        else:
            findings.append(
                {
                    "code": "openfoam.flow-unavailable",
                    "severity": "info",
                    "message": (
                        "Volumetric flow is unavailable because no compatible cell velocity "
                        "U (m/s) exists at this write. Area and means are still reported."
                    ),
                }
            )
    return surface, values, measurements, findings


def _sample_run(request):
    sample = request.get("sample")
    position = _validate(sample)
    case = Path(request["caseDirectory"]).resolve(strict=True)
    template = request["templateId"]
    if template == "external":
        raise ValueError("Select an owned saved attempt to sample.")
    mode = request.get("mode")
    if (
        mode not in ("history", "preview", "section")
        or (mode == "history" and sample["kind"] != "point")
        or (mode == "section" and sample["kind"] != "plane")
    ):
        raise ValueError("Choose a sampling action for this definition.")
    normal = _plane_normal(sample) if sample["kind"] == "plane" else None

    shards = _shards(case, request.get("processes"))
    writes, *peer_writes = [written_times(shard) for shard in shards]
    native_unit = "h" if template == "generic-pwr" else "s"
    folder = case.parent / "samples"
    method = "containing-cell" if sample["kind"] == "point" else "cut-cell"
    run_id = _attempt_id(request)
    provenance = (run_id, sample["label"], sample["region"], method, native_unit)
    prefix = ["Attempt", "Sample", "Region", "Method", "Time unit", "Written time", "Time"]
    fields = _quantity_columns(sample["field"])
    result = {"success": True, "findings": [], "timeUnit": native_unit, "rows": []}
    counts = Counter(time for time, _ in writes)
    peer_times = [(Counter(time for time, _ in entries), dict(entries)) for entries in peer_writes]

    def exact(time, time_id):
        return counts[time] == 1 and all(
            aliases[time] == 1 and shard.get(time) == time_id for aliases, shard in peer_times
        )

    if mode == "history":
        rows = result["rows"]
        requested = request.get("timeId")
        if requested is None:
            selected_writes = writes[:MAX_FIELD_TIMES]
        else:
            selected_writes = [(time, time_id) for time, time_id in writes if time_id == requested]
        for time, time_id in reversed(selected_writes):
            datum = {"timeId": time_id, "time": time}
            if not exact(time, time_id):
                rows.append({**datum, "status": "unavailable-write"})
                continue
            field, sources = _sampling_field(shards, template, sample, time_id)
            if not sources:
                rows.append({**datum, "status": "unavailable-field"})
                continue
            grid = _read_grid(
                case, shards, sample["region"], time, field, read_only=True, double_precision=True
            )
            rows.append({**datum, **_point_value(grid, position, field)})
        if not rows:
            raise ValueError("This attempt has no requested written times available locally.")
        csv_rows = (
            (
                *provenance,
                row["timeId"],
                row["time"],
                *position,
                row["status"],
                *row.get("values", [None] * len(fields)),
            )
            for row in rows
        )
        result["csv"] = _write_csv(
            folder,
            _digest(provenance, sample, rows),
            [*prefix, "X (m)", "Y (m)", "Z (m)", "Status", *fields],
            csv_rows,
        )
        return result

    requested_time = request.get("timeId")
    time = next((time for time, time_id in writes if time_id == requested_time), None)
    if time is None or not exact(time, requested_time):
        raise ValueError("Choose an exact written time available in every saved processor.")
    grid, field, velocity, fingerprint = _read_sample_grid(
        case, shards, template, sample, time, requested_time, include_velocity=normal is not None
    )
    digest = _digest(sample, requested_time, fingerprint)
    if normal is None:
        result["rows"] = [
            {"timeId": requested_time, "time": time, **_point_value(grid, position, field)}
        ]
        surface = _point_preview(grid, position)
    else:
        surface, values, measurements, findings = _cut_measurements(
            grid, field, velocity, position, normal
        )
        result["cellCount"] = surface.n_cells
        result["findings"].extend(findings)
        if measurements is not None:
            result["measurements"] = measurements
        if mode == "section":
            centers = surface.cell_centers().points
            rows = (
                (*provenance, requested_time, time, *position, *normal, *center, *value)
                for center, value in zip(centers.tolist(), values.tolist(), strict=True)
            )
            result["csv"] = _write_csv(
                folder,
                digest,
                [
                    *prefix,
                    "Origin X (m)",
                    "Origin Y (m)",
                    "Origin Z (m)",
                    "Normal X",
                    "Normal Y",
                    "Normal Z",
                    "Cell X (m)",
                    "Cell Y (m)",
                    "Cell Z (m)",
                    *fields,
                ],
                rows,
            )
    result["artifact"] = _write_export(
        folder, digest, "vtk", lambda output: surface.save(output, binary=False)
    )
    return result


def line_stations(start, end, stations):
    """Return evenly spaced stations, including both endpoints, in metres."""
    if type(stations) is not int or not _MIN_LINE_STATIONS <= stations <= _MAX_LINE_STATIONS:
        raise FieldError(
            "openfoam.invalid-line-stations",
            f"Enter between {_MIN_LINE_STATIONS} and {_MAX_LINE_STATIONS} line stations.",
        )
    first, last = _vector(start), _vector(end)
    length = math.dist(first, last)
    if length == 0:
        raise FieldError("openfoam.invalid-line", "Line endpoints must be distinct.")
    steps = stations - 1
    return [
        (
            length * index / steps,
            [first[axis] + (last[axis] - first[axis]) * index / steps for axis in range(3)],
        )
        for index in range(stations)
    ]


def _line_field(shards, template, region, time_id, name, components, dimensions):
    field = (
        discover_field(shards[0], region, time_id, name)
        if template in GENERIC_CASES
        else field_definition(template, region, name)
    )
    if (
        field is None
        or (components is not None and field.components != components)
        or (dimensions is not None and list(field.dimensions) != dimensions)
    ):
        return None, False
    return field, bool(_field_sources(shards, region, time_id, field))


def _line_time(shards, time_id):
    if not isinstance(time_id, str):
        raise FieldError("openfoam.line-write-unavailable", "Choose an exact written time.")
    time = next((value for value, folder in written_times(shards[0]) if folder == time_id), None)
    if time is None or not all(
        [entry for entry in written_times(shard) if entry[0] == time] == [(time, time_id)]
        for shard in shards
    ):
        raise FieldError(
            "openfoam.line-write-unavailable",
            f"Choose an exact written time available in every saved processor ({time_id}).",
        )
    return time


def _line_column_names(field):
    return [field.name] if field.components == 1 else ["X", "Y", "Z"]


def _profile_run(request):
    case = Path(request["caseDirectory"]).resolve(strict=True)
    template = request["templateId"]
    if template == "external":
        raise FieldError(
            "openfoam.line-unavailable", "Select an owned saved attempt to profile a line."
        )
    run_id = _attempt_id(request)
    region, name = request.get("region"), request.get("name")
    if (
        not isinstance(region, str)
        or not _IDENTIFIER.fullmatch(region)
        or not isinstance(name, str)
        or not _IDENTIFIER.fullmatch(name)
    ):
        raise FieldError("openfoam.invalid-line", "Enter an explicit region and cell field.")
    components, dimensions = request.get("components"), request.get("dimensions")
    if (components is not None and components not in (1, 3)) or (
        dimensions is not None
        and (
            not isinstance(dimensions, list)
            or len(dimensions) != 7
            or not all(type(item) is int for item in dimensions)
        )
    ):
        raise FieldError("openfoam.invalid-line", "Select a supported scalar or vector cell field.")
    stations = request.get("stations")
    if stations is None:
        stations = _DEFAULT_LINE_STATIONS
    points = line_stations(request.get("start"), request.get("end"), stations)
    shards = _shards(case, request.get("processes"))
    time = _line_time(shards, request.get("timeId"))
    time_id = request["timeId"]
    native_unit = "h" if template == "generic-pwr" else "s"
    field, available = _line_field(shards, template, region, time_id, name, components, dimensions)
    findings = []
    if field is None or not available:
        findings.append(
            {
                "code": "openfoam.line-field-unavailable",
                "severity": "error",
                "message": f"{name} is unavailable or incomplete in {region} at {time_id}.",
            }
        )
        rows = [
            {
                "distance": distance,
                "position": [float(value) for value in position],
                "status": "unavailable-field",
            }
            for distance, position in points
        ]
    else:
        grid = _read_grid(case, shards, region, time, field, read_only=True, double_precision=True)
        rows = []
        for distance, position in points:
            sample = _point_value(grid, position, field)
            rows.append(
                {
                    "distance": distance,
                    "position": [float(value) for value in position],
                    **sample,
                }
            )
    columns = [] if field is None else _line_column_names(field)
    unit = "" if field is None else field.unit
    provenance = (run_id, region, time_id, native_unit, name, unit, "containing-cell")
    csv_rows = (
        (
            row["distance"],
            *row["position"],
            row["status"],
            *row.get("values", [None] * len(columns)),
            *provenance,
        )
        for row in rows
    )
    csv_path = _write_csv(
        case.parent / "samples",
        _digest(
            "line",
            run_id,
            region,
            name,
            time_id,
            request.get("start"),
            request.get("end"),
            stations,
        ),
        [
            "distance_m",
            "x_m",
            "y_m",
            "z_m",
            "status",
            *columns,
            "attempt",
            "region",
            "written_time",
            "time_unit",
            "field",
            "field_unit",
            "method",
        ],
        csv_rows,
    )
    return {
        "success": field is not None and available,
        "findings": findings,
        "timeUnit": native_unit,
        "timeId": time_id,
        "time": time,
        "unit": unit,
        "rows": rows,
        "csv": csv_path,
    }


def profile_run(request: dict) -> dict:
    """Sample evenly spaced stations on a line at one exact written time."""
    try:
        return _profile_run(request)
    except Exception as error:
        failed = _failure(error, "openfoam.sampling-failed")
        template = request.get("templateId") if isinstance(request, dict) else None
        time_id = request.get("timeId") if isinstance(request, dict) else None
        return {
            **failed,
            "timeUnit": "h" if template == "generic-pwr" else "s",
            "timeId": time_id if isinstance(time_id, str) else "",
            "time": 0.0,
            "unit": "",
            "rows": [],
        }
