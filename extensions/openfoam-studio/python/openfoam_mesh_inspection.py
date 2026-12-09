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
"""Bounded quality evidence for one checked OpenFOAM mesh artifact."""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

VERSION = "1.0.0"
HISTOGRAM_BINS = 20
MAX_ARTIFACT_BYTES = 256 * 1024 * 1024
MAX_EVIDENCE_BYTES = 2 * 1024 * 1024
MAX_SETS = 64
EVIDENCE_FILE = "mesh-inspection.json"
ZONE_PREFIX = "nukeZone_"

METRICS = (
    {
        "id": "nonOrthoAngle",
        "label": "Non-orthogonality",
        "array": "nonOrthoAngle",
        "unit": "deg",
    },
    {
        "id": "skewness",
        "label": "Skewness",
        "array": "skewness",
        "unit": "-",
    },
    {
        "id": "cellVolume",
        "label": "Cell volume",
        "array": "cellVolume",
        "unit": "m³",
    },
    {
        "id": "cellVolumeRatio",
        "label": "Cell volume ratio",
        "array": "cellVolumeRatio",
        "unit": "-",
    },
)

CPU_SOLVER = "chtMultiRegionFoam"
FLUID_REGION = "fluid"
SOLID_REGION = "solid"


def _finite_values(values):
    import numpy as np

    array = np.asarray(values)
    if array.ndim != 1:
        raise ValueError("A mesh metric array must be one-dimensional.")
    return array, array[np.isfinite(array)]


def histogram(values, bins: int = HISTOGRAM_BINS) -> dict:
    """Return exact finite counts over a bounded, uniform histogram."""
    import numpy as np

    values, finite = _finite_values(values)
    if finite.size == 0:
        raise ValueError("A histogram requires at least one finite sample.")
    if not isinstance(bins, int) or isinstance(bins, bool) or not 1 <= bins <= HISTOGRAM_BINS:
        raise ValueError("Choose a bounded histogram bin count.")
    lower = float(finite.min())
    upper = float(finite.max())
    if lower == upper:
        return {
            "bins": [{"lower": lower, "upper": upper, "count": int(finite.size)}],
            "total": int(finite.size),
        }
    edges = np.linspace(lower, upper, bins + 1)
    counts, _ = np.histogram(finite, bins=edges)
    if int(counts.sum()) != int(finite.size):
        raise ValueError("The histogram did not account for every finite sample.")
    return {
        "bins": [
            {
                "lower": float(edges[index]),
                "upper": float(edges[index + 1]),
                "count": int(counts[index]),
            }
            for index in range(len(counts))
        ],
        "total": int(finite.size),
    }


def _unavailable(code: str, message: str) -> dict:
    return {"code": code, "message": message}


def _metric(spec: dict, values, analyzed: int) -> dict:
    import numpy as np

    base = {
        "id": spec["id"],
        "label": spec["label"],
        "arrayName": spec["array"],
        "association": "cell",
        "unit": spec["unit"],
        "analyzedCount": int(analyzed),
        "finiteCount": 0,
        "available": False,
    }
    if values is None:
        return {
            **base,
            "unavailable": _unavailable(
                "openfoam.mesh-metric-missing",
                f"checkMesh did not write the {spec['array']} cell array for this mesh.",
            ),
        }
    try:
        array = np.asarray(values)
    except (TypeError, ValueError) as error:
        return {
            **base,
            "unavailable": _unavailable("openfoam.mesh-metric-invalid", str(error)),
        }
    if array.ndim != 1 or array.size != analyzed:
        return {
            **base,
            "unavailable": _unavailable(
                "openfoam.mesh-metric-mismatch",
                f"The {spec['array']} array has {array.size} samples for {analyzed} mesh cells.",
            ),
        }
    finite = array[np.isfinite(array)]
    if finite.size == 0:
        return {
            **base,
            "unavailable": _unavailable(
                "openfoam.mesh-metric-nonfinite",
                f"Every {spec['array']} sample is non-finite.",
            ),
        }
    return {
        **base,
        "finiteCount": int(finite.size),
        "available": True,
        "bounds": {"min": float(finite.min()), "max": float(finite.max())},
        "histogram": histogram(array),
    }


def _sets(cell_arrays: dict, analyzed: int) -> list[dict]:
    import numpy as np

    sets = []
    for name in sorted(cell_arrays):
        if not name.startswith(ZONE_PREFIX):
            continue
        label = name[len(ZONE_PREFIX) :]
        if not label:
            continue
        try:
            values = np.asarray(cell_arrays[name])
        except Exception:
            continue
        if values.ndim != 1 or values.size != analyzed:
            continue
        if not np.isfinite(values).all() or not np.isin(values, (0, 1)).all():
            continue
        count = int(np.count_nonzero(values))
        if count == 0:
            continue
        sets.append(
            {
                "id": f"zone:{label}",
                "label": label,
                "arrayName": name,
                "association": "cell",
                "count": count,
            }
        )
        if len(sets) >= MAX_SETS:
            break
    return sets


def _region_metrics(cell_arrays: dict, analyzed: int) -> list[dict]:
    return [_metric(spec, cell_arrays.get(spec["array"]), analyzed) for spec in METRICS]


def _available_region(region_id: str, label: str, cell_arrays: dict, analyzed: int) -> dict:
    return {
        "id": region_id,
        "label": label,
        "available": True,
        "analyzedCells": int(analyzed),
        "metrics": _region_metrics(cell_arrays, analyzed),
        "sets": _sets(cell_arrays, analyzed),
    }


def _solid_region(state: dict) -> dict:
    layer = state.get("solidLayer")
    cells = 0
    if isinstance(layer, dict) and isinstance(layer.get("cells"), int):
        mesh = state.get("mesh")
        if (
            isinstance(mesh, dict)
            and isinstance(mesh.get("cells"), list)
            and len(mesh["cells"]) == 3
        ):
            counts = mesh["cells"]
            if all(isinstance(value, int) for value in counts):
                cells = int(counts[0] * counts[1] * layer["cells"])
    return {
        "id": SOLID_REGION,
        "label": "Solid",
        "available": False,
        "analyzedCells": cells,
        "metrics": [],
        "sets": [],
        "unavailable": _unavailable(
            "openfoam.mesh-region-not-exported",
            "This fluid–solid build exports the checked fluid mesh only. The solid checkMesh log stays available.",
        ),
    }


def input_revision(state: dict) -> str:
    """Hash the build inputs that determine the checked mesh."""
    subset = {
        "solver": state.get("solver"),
        "mesh": state.get("mesh"),
        "patches": state.get("patches"),
    }
    if state.get("solver") == CPU_SOLVER:
        subset["solidLayer"] = state.get("solidLayer")
    encoded = json.dumps(subset, sort_keys=True, separators=(",", ":"), default=str).encode()
    return hashlib.sha256(encoded).hexdigest()


def mesh_fingerprint(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def write_evidence(artifact: Path, evidence: dict) -> Path:
    """Persist one small evidence sidecar beside its owned mesh artifact."""
    folder = artifact.parent
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError("The mesh evidence directory must belong to the project.")
    target = folder / EVIDENCE_FILE
    if target.is_symlink():
        raise ValueError("The mesh evidence file must be a regular file.")
    encoded = json.dumps(evidence, sort_keys=True, separators=(",", ":")).encode()
    if len(encoded) > MAX_EVIDENCE_BYTES:
        raise ValueError("The mesh evidence exceeds its sidecar budget.")
    pending = folder / f".{EVIDENCE_FILE}.tmp"
    try:
        pending.write_bytes(encoded)
        pending.replace(target)
    finally:
        pending.unlink(missing_ok=True)
    return target


def read_evidence(artifact: Path) -> dict | None:
    """Read retained evidence only when it describes this exact artifact."""
    target = artifact.parent / EVIDENCE_FILE
    if not target.is_file() or target.is_symlink():
        return None
    try:
        if target.stat().st_size > MAX_EVIDENCE_BYTES:
            return None
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("version") != VERSION:
        return None
    if payload.get("meshFingerprint") != mesh_fingerprint(artifact):
        return None
    payload["artifact"] = str(artifact)
    return payload


def _status(regions: list[dict], failure: dict | None) -> str:
    if failure is not None:
        return "failed"
    available = [region for region in regions if region["available"]]
    if any(not metric["available"] for region in available for metric in region["metrics"]):
        return "partial"
    if any(not region["available"] for region in regions):
        return "partial"
    return "succeeded"


def inspect_arrays(
    cell_arrays: dict,
    analyzed_cells: int,
    *,
    build_id: str,
    revision: str,
    fingerprint: str,
    artifact: str | None = None,
    artifact_bytes: int | None = None,
    failure: dict | None = None,
) -> dict:
    """Build bounded evidence from already-read cell arrays."""
    if not isinstance(analyzed_cells, int) or analyzed_cells < 0:
        raise ValueError("The inspected mesh has no cell count.")
    if not isinstance(build_id, str) or not build_id or len(build_id) > 200:
        raise ValueError("The inspected mesh needs a stable build id.")
    if (
        not isinstance(revision, str)
        or not revision
        or not isinstance(fingerprint, str)
        or not fingerprint
    ):
        raise ValueError("The inspected mesh needs a build revision and fingerprint.")
    regions = [_available_region("default", "Mesh", cell_arrays, analyzed_cells)]
    return {
        "version": VERSION,
        "status": _status(regions, failure),
        "buildId": build_id,
        "inputRevision": revision,
        "meshFingerprint": fingerprint,
        **({"artifact": artifact} if artifact is not None else {}),
        **({"artifactBytes": int(artifact_bytes)} if artifact_bytes is not None else {}),
        "regions": regions,
        **({"failure": failure} if failure is not None else {}),
    }


def inspect_regional_arrays(
    cell_arrays: dict,
    analyzed_cells: int,
    state: dict,
    *,
    build_id: str,
    revision: str,
    fingerprint: str,
    artifact: str | None = None,
    artifact_bytes: int | None = None,
    failure: dict | None = None,
) -> dict:
    """Build fluid evidence and an explicit solid-unavailable row for CHT."""
    evidence = inspect_arrays(
        cell_arrays,
        analyzed_cells,
        build_id=build_id,
        revision=revision,
        fingerprint=fingerprint,
        artifact=artifact,
        artifact_bytes=artifact_bytes,
        failure=failure,
    )
    evidence["regions"] = [
        {**evidence["regions"][0], "id": FLUID_REGION, "label": "Fluid"},
        _solid_region(state),
    ]
    evidence["status"] = _status(evidence["regions"], failure)
    return evidence


def unavailable_evidence(
    state: dict,
    *,
    build_id: str,
    revision: str,
    fingerprint: str,
    artifact: str | None = None,
    artifact_bytes: int | None = None,
    failure: dict | None = None,
    message: str = "The mesh reader is unavailable.",
) -> dict:
    """Explicit unavailable evidence that keeps identity and the owned artifact."""
    region = {
        "id": "default",
        "label": "Mesh",
        "available": False,
        "analyzedCells": 0,
        "metrics": [],
        "sets": [],
        "unavailable": _unavailable("openfoam.mesh-inspection-unavailable", message),
    }
    regions = [region]
    if state.get("solver") == CPU_SOLVER:
        regions = [
            {
                **region,
                "id": FLUID_REGION,
                "label": "Fluid",
                "unavailable": _unavailable("openfoam.mesh-inspection-unavailable", message),
            },
            _solid_region(state),
        ]
    evidence = {
        "version": VERSION,
        "status": "failed" if failure is not None else "partial",
        "buildId": build_id,
        "inputRevision": revision,
        "meshFingerprint": fingerprint,
        "regions": regions,
        **({"artifact": artifact} if artifact is not None else {}),
        **({"artifactBytes": int(artifact_bytes)} if artifact_bytes is not None else {}),
        **({"failure": failure} if failure is not None else {}),
    }
    return evidence


def load_artifact(path: Path):
    """Read one bounded VTK artifact with PyVista."""
    import pyvista

    resolved = path.resolve(strict=True)
    if not resolved.is_file() or resolved.is_symlink():
        raise ValueError("The inspected mesh artifact must be a regular file.")
    size = resolved.stat().st_size
    if size <= 0 or size > MAX_ARTIFACT_BYTES:
        raise ValueError("The inspected mesh artifact is empty or exceeds the 256 MiB limit.")
    mesh = pyvista.read(str(resolved))
    if getattr(mesh, "n_cells", 0) < 1:
        raise ValueError("The inspected mesh artifact contains no cells.")
    return resolved, mesh, size


def _cell_arrays(mesh) -> dict:
    arrays = {}
    for name in mesh.cell_data.keys():
        if name in {spec["array"] for spec in METRICS} or name.startswith(ZONE_PREFIX):
            values = mesh.cell_data[name]
            if getattr(values, "ndim", None) == 1:
                arrays[name] = values
    return arrays


def inspect_artifact(
    path: Path,
    state: dict,
    *,
    status: str,
    failure: dict | None = None,
    build_id: str | None = None,
    selection: dict | None = None,
) -> dict:
    """Read one owned mesh artifact and return bounded evidence and selection count."""
    if status == "failed" and failure is None:
        failure = {
            "code": "openfoam.mesh-check-failed",
            "message": "The retained checkMesh log did not report a successful mesh.",
            "stage": "check",
        }
    resolved, mesh, size = load_artifact(path)
    analyzed = int(mesh.n_cells)
    revision = input_revision(state)
    fingerprint = mesh_fingerprint(resolved)
    region_id = "default"
    if state.get("solver") == CPU_SOLVER:
        region_id = FLUID_REGION
    build = build_id or resolved.parent.name
    cell_arrays = _cell_arrays(mesh)
    if region_id == FLUID_REGION:
        evidence = inspect_regional_arrays(
            cell_arrays,
            analyzed,
            state,
            build_id=build,
            revision=revision,
            fingerprint=fingerprint,
            artifact=str(resolved),
            artifact_bytes=size,
            failure=failure,
        )
    else:
        evidence = inspect_arrays(
            cell_arrays,
            analyzed,
            build_id=build,
            revision=revision,
            fingerprint=fingerprint,
            artifact=str(resolved),
            artifact_bytes=size,
            failure=failure,
        )
    if failure is not None:
        evidence["status"] = "failed"
    result = {"meshInspection": evidence}
    if selection is not None:
        result["selectedCount"] = count_selection(evidence, cell_arrays, selection)
    return result


def _find_region(evidence: dict, region_id: str) -> dict:
    region = next((item for item in evidence["regions"] if item["id"] == region_id), None)
    if region is None:
        raise ValueError("Select an inspected region.")
    if not region["available"]:
        raise ValueError(region.get("unavailable", {}).get("message", "The region is unavailable."))
    return region


def _find_metric(region: dict, metric_id: str) -> dict:
    metric = next((item for item in region["metrics"] if item["id"] == metric_id), None)
    if metric is None or not metric["available"]:
        raise ValueError("Select an available mesh metric.")
    return metric


def count_artifact_selection(artifact: Path, evidence: dict, selection: dict) -> int:
    """Re-read one owned artifact only to count a retained-evidence selection."""
    _, mesh, _ = load_artifact(artifact)
    return count_selection(evidence, _cell_arrays(mesh), selection)


def count_selection(evidence: dict, cell_arrays: dict, selection: dict) -> int:
    """Count the finite cells matched by one validated selection."""
    import numpy as np

    if not isinstance(selection, dict):
        raise ValueError("Select a mesh region and metric.")
    region = _find_region(evidence, selection.get("region"))
    kind = selection.get("kind")
    if kind == "buckets":
        metric = _find_metric(region, selection.get("metric"))
        start, end = selection.get("from"), selection.get("to")
        if (
            type(start) is not int
            or type(end) is not int
            or start < 0
            or end < start
            or end >= len(metric["histogram"]["bins"])
        ):
            raise ValueError("Select an available histogram bucket range.")
        return int(sum(bin["count"] for bin in metric["histogram"]["bins"][start : end + 1]))
    if kind == "set":
        set_id = selection.get("setId")
        named = next((item for item in region.get("sets", []) if item["id"] == set_id), None)
        if named is None:
            raise ValueError("Select an available named mesh set.")
        values = cell_arrays.get(named["arrayName"])
        if values is None:
            raise ValueError("The named mesh set is not in this artifact.")
        return int(np.count_nonzero(np.asarray(values)))
    if kind == "predicate":
        predicate = selection.get("predicate")
        if not isinstance(predicate, dict):
            raise ValueError("Select a metric range.")
        metric = _find_metric(region, predicate.get("metric"))
        lower, upper = predicate.get("lower"), predicate.get("upper")
        lower_inclusive, upper_inclusive = (
            predicate.get("lowerInclusive"),
            predicate.get("upperInclusive"),
        )
        if (
            type(lower) not in (int, float)
            or type(upper) not in (int, float)
            or not math.isfinite(lower)
            or not math.isfinite(upper)
            or lower > upper
            or type(lower_inclusive) is not bool
            or type(upper_inclusive) is not bool
        ):
            raise ValueError("Enter finite metric bounds with explicit inclusivity.")
        values = cell_arrays.get(metric["arrayName"])
        if values is None:
            raise ValueError("The selected metric is not in this artifact.")
        array = np.asarray(values)
        finite = array[np.isfinite(array)]
        above = finite >= lower if lower_inclusive else finite > lower
        below = finite <= upper if upper_inclusive else finite < upper
        return int(np.count_nonzero(above & below))
    raise ValueError("Choose a supported mesh selection.")
