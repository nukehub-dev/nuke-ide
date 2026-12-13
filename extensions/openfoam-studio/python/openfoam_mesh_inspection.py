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
"""Bounded quality evidence for checked OpenFOAM mesh artifacts by region."""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path

VERSION = "1.0.0"
HISTOGRAM_BINS = 20
MAX_ARTIFACT_BYTES = 256 * 1024 * 1024
MAX_EVIDENCE_BYTES = 2 * 1024 * 1024
MAX_SETS = 64
MAX_SET_FILE_BYTES = 4 * 1024 * 1024
MAX_CHECK_ERRORS = 32
EVIDENCE_FILE = "mesh-inspection.json"
ZONE_PREFIX = "nukeZone_"
CHECKER_SET_PREFIX = "nukeCheck_"
CELL_ID_ARRAY = "nukeCellId"
REGION_LABELS = {"default": "Mesh", "fluid": "Fluid", "solid": "Solid"}
REGION_ORDER = ("default", "fluid", "solid")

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
                "source": "gmsh-zone",
            }
        )
        if len(sets) >= MAX_SETS:
            break
    return sets


def region_artifact_name(region_id: str) -> str:
    """Return the owned export filename for one region."""
    if region_id in ("default", "fluid"):
        return "mesh.vtk"
    return f"mesh.{region_id}.vtk"


def region_label(region_id: str) -> str:
    return REGION_LABELS.get(region_id, region_id.capitalize())


def _set_directory(case: Path, region: str) -> Path:
    root = case / "constant"
    if region not in ("default",):
        root = root / region
    return root / "polyMesh" / "sets"


def _set_problem(name: str, reason: str) -> dict:
    return {"name": name, "reason": reason}


def _problem_reason(problems: list[dict]) -> dict | None:
    if not problems:
        return None
    text = "; ".join(f"{item['name']}: {item['reason']}" for item in problems[:8])
    if len(problems) > 8:
        text += f"; and {len(problems) - 8} more"
    if len(text) > 1800:
        text = text[:1797] + "..."
    return {
        "code": "openfoam.mesh-checker-set-unavailable",
        "message": text,
    }


_SET_CLASS = re.compile(r"\bclass\s+([A-Za-z][A-Za-z0-9_]*)\s*;")
_SET_PAYLOAD = re.compile(r"(\d+)\s*\(([^)]*)\)")


def _parse_cell_set(text: str) -> tuple[str | None, list[int] | None]:
    match = _SET_CLASS.search(text)
    if match is None:
        return None, None
    set_class = match.group(1)
    if set_class != "cellSet":
        return set_class, None
    for payload in _SET_PAYLOAD.finditer(text):
        count = int(payload.group(1))
        tokens = payload.group(2).split()
        if len(tokens) != count or any(not token.isdigit() for token in tokens):
            continue
        return set_class, [int(token) for token in tokens]
    return set_class, None


def read_cell_sets(case: Path, region: str) -> tuple[list[dict], list[dict]]:
    """Read bounded checkMesh cellSet files for one region.

    v2606 writes a failed-check membership file as ``cellSet`` under
    ``constant[/<region>]/polyMesh/sets``. Face and point sets are not cell
    selections and stay out of the inspector.
    """
    folder = _set_directory(case, region)
    if not folder.is_dir() or folder.is_symlink():
        return [], []
    sets: list[dict] = []
    skipped: list[dict] = []
    for path in sorted(folder.iterdir(), key=lambda entry: entry.name):
        if len(sets) + len(skipped) >= MAX_SETS:
            break
        if not path.is_file() or path.is_symlink():
            continue
        name = path.name
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,63}", name):
            skipped.append(_set_problem(name, "The set name is not supported."))
            continue
        try:
            if path.stat().st_size > MAX_SET_FILE_BYTES:
                skipped.append(_set_problem(name, "The set file exceeds its size budget."))
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as error:
            skipped.append(_set_problem(name, f"The set file could not be read: {error}"))
            continue
        set_class, labels = _parse_cell_set(text)
        if set_class is None:
            skipped.append(_set_problem(name, "The set file has no OpenFOAM set class."))
            continue
        if set_class != "cellSet":
            skipped.append(
                _set_problem(name, f"OpenFOAM {set_class} membership is not a cell selection.")
            )
            continue
        if labels is None:
            skipped.append(_set_problem(name, "The cell labels are partial or malformed."))
            continue
        if not labels:
            continue
        if len(labels) != len(set(labels)):
            skipped.append(_set_problem(name, "The cell labels contain duplicates."))
            continue
        sets.append({"name": name, "labels": labels})
    return sets, skipped


def cell_labels(mesh):
    """Return original OpenFOAM cell labels carried by the exported artifact."""
    import numpy as np

    values = mesh.cell_data.get(CELL_ID_ARRAY)
    if values is None:
        return None, _unavailable(
            "openfoam.mesh-cell-mapping-unavailable",
            "The exported mesh does not carry original OpenFOAM cell labels.",
        )
    array = np.asarray(values)
    if array.ndim != 1 or array.size != mesh.n_cells:
        return None, _unavailable(
            "openfoam.mesh-cell-mapping-invalid",
            "The exported cell labels do not cover every mesh cell.",
        )
    if not np.isfinite(array).all() or not np.equal(array, np.floor(array)).all():
        return None, _unavailable(
            "openfoam.mesh-cell-mapping-invalid",
            "The exported cell labels are not finite integers.",
        )
    labels = array.astype(np.int64)
    if labels.min() < 0 or labels.max() >= labels.size or np.unique(labels).size != labels.size:
        return None, _unavailable(
            "openfoam.mesh-cell-mapping-invalid",
            "The exported cell labels are duplicated or outside the region cell range.",
        )
    if not np.array_equal(np.sort(labels), np.arange(labels.size)):
        return None, _unavailable(
            "openfoam.mesh-cell-mapping-unavailable",
            "The exported cell labels are incomplete for this region.",
        )
    return labels, None


def expected_checker_masks(mesh, case: Path, region: str):
    """Return exact 0/1 masks for every supported checker cell set.

    Membership is indexed by the original OpenFOAM cell labels attached to the
    artifact, so an arbitrary VTK cell order still produces the same cells.
    """
    import numpy as np

    labels, mapping_reason = cell_labels(mesh)
    sets, skipped = read_cell_sets(case, region)
    if mapping_reason is not None:
        return [], {}, skipped, mapping_reason
    metas: list[dict] = []
    masks: dict[str, object] = {}
    for item in sets:
        membership = np.asarray(item["labels"], dtype=np.int64)
        if membership.size and (membership.min() < 0 or membership.max() >= mesh.n_cells):
            skipped.append(
                _set_problem(item["name"], "The cell labels are outside the exported region.")
            )
            continue
        selected = np.zeros(mesh.n_cells, dtype=bool)
        selected[membership] = True
        mask = selected[labels].astype(np.uint8)
        array_name = f"{CHECKER_SET_PREFIX}{item['name']}"
        count = int(mask.sum())
        if count == 0:
            continue
        metas.append(
            {
                "id": f"checker:{item['name']}",
                "label": item["name"],
                "arrayName": array_name,
                "association": "cell",
                "count": count,
                "source": "checker",
            }
        )
        masks[array_name] = mask
    return metas, masks, skipped, None


def checker_sets_for_artifact(mesh, case: Path, region: str) -> tuple[list[dict], dict | None]:
    """Read checker cell sets only when the artifact mask matches the labels."""
    import numpy as np

    metas, masks, skipped, mapping_reason = expected_checker_masks(mesh, case, region)
    if mapping_reason is not None:
        return [], mapping_reason
    accepted: list[dict] = []
    for meta in metas:
        array_name = meta["arrayName"]
        values = mesh.cell_data.get(array_name)
        if values is None:
            skipped.append(
                _set_problem(meta["label"], "The exported mesh has no mask for this set.")
            )
            continue
        array = np.asarray(values)
        if array.ndim != 1 or array.size != mesh.n_cells:
            skipped.append(
                _set_problem(meta["label"], "The set mask does not cover every exported cell.")
            )
            continue
        if not np.isfinite(array).all() or not np.isin(array, (0, 1)).all():
            skipped.append(_set_problem(meta["label"], "The set mask is not a finite 0/1 array."))
            continue
        if not np.array_equal(array.astype(np.uint8), masks[array_name]):
            skipped.append(
                _set_problem(meta["label"], "The set mask does not match the current cell labels.")
            )
            continue
        accepted.append(meta)
    return accepted, _problem_reason(skipped)


def write_cell_id_field(case: Path, region: str, count: int, boundary_names=()) -> Path:
    """Write the original OpenFOAM cell labels as a temporary volume field."""
    if type(count) is not int or count < 1:
        raise ValueError("The region needs a positive cell count for cell labels.")
    folder = case / "0" / ("" if region in ("default",) else region)
    folder.mkdir(parents=True, exist_ok=True)
    patches = [
        name
        for name in boundary_names
        if isinstance(name, str) and re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]*", name)
    ]
    boundary = (
        "\n".join(f"    {name} {{ type calculated; value uniform 0; }}" for name in patches)
        if patches
        else ""
    )
    values = " ".join(str(label) for label in range(count))
    text = f"""FoamFile
{{
    version     2.0;
    format      ascii;
    class       volScalarField;
    location    "0/{"" if region in ("default",) else region}";
    object      {CELL_ID_ARRAY};
}}
dimensions      [0 0 0 0 0 0 0];
internalField   nonuniform List<scalar> {count}
(
{values}
)
;
boundaryField
{{
{boundary}
}}
"""
    target = folder / CELL_ID_ARRAY
    if target.exists() or target.is_symlink():
        target.unlink()
    target.write_text(text, encoding="utf-8")
    return target


def check_report_path(case: Path, region: str) -> Path:
    suffix = "" if region in ("default",) else f"_{region}"
    return case / f"checkMesh{suffix}.json"


def read_check_report(case: Path, region: str) -> dict | None:
    """Read the bounded v2606 ``-writeChecks json`` output for one region."""
    path = check_report_path(case, region)
    if not path.is_file() or path.is_symlink():
        return None
    try:
        if path.stat().st_size > MAX_SET_FILE_BYTES:
            return None
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    geometry = payload.get("geometry")
    summary = payload.get("summary")
    if not isinstance(geometry, dict) or not isinstance(summary, dict):
        return None
    cell_count = geometry.get("cellCount")
    state = summary.get("state")
    if type(cell_count) is not int or cell_count < 1 or state not in ("pass", "fail"):
        return None
    errors = []
    raw_errors = summary.get("errorCounts")
    if isinstance(raw_errors, list):
        for entry in raw_errors[:MAX_CHECK_ERRORS]:
            if (
                isinstance(entry, list)
                and len(entry) == 2
                and isinstance(entry[0], str)
                and type(entry[1]) is int
                and entry[1] >= 0
            ):
                errors.append({"label": entry[0][:200], "count": entry[1]})
    return {
        "path": str(path),
        "cellCount": cell_count,
        "state": state,
        "errorCounts": errors,
    }


def check_status_from_report(report: dict | None) -> str | None:
    if report is None:
        return None
    return "passed" if report["state"] == "pass" else "failed"


def check_status_from_log(text: str) -> str:
    if not text.strip():
        return "not-checked"
    return "passed" if "Mesh OK." in text else "failed"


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
            "This build did not retain the solid region mesh artifact. The solid checkMesh log stays available.",
        ),
    }


def _unavailable_region(
    region_id: str,
    *,
    cells: int = 0,
    reason: dict,
    log_file: str | None = None,
    check_status: str | None = None,
) -> dict:
    return {
        "id": region_id,
        "label": region_label(region_id),
        "available": False,
        "analyzedCells": int(cells),
        "metrics": [],
        "sets": [],
        "unavailable": reason,
        **({"logFile": log_file} if log_file is not None else {}),
        **({"checkStatus": check_status} if check_status is not None else {}),
    }


def _region_from_artifact(
    artifact: Path,
    region_id: str,
    *,
    check_status: str | None = None,
    check_report: dict | None = None,
    log_file: str | None = None,
    check_failure: dict | None = None,
):
    resolved, mesh, size = load_artifact(artifact)
    cell_arrays = _cell_arrays(mesh)
    region = _available_region(region_id, region_label(region_id), cell_arrays, int(mesh.n_cells))
    region["artifact"] = str(resolved)
    region["artifactBytes"] = int(size)
    region["meshFingerprint"] = mesh_fingerprint(resolved)
    if check_status is not None:
        region["checkStatus"] = check_status
    if log_file is not None:
        region["logFile"] = str(log_file)
    if check_report is not None and check_report.get("errorCounts"):
        region["checkErrors"] = check_report["errorCounts"]
    if check_failure is not None:
        region["checkFailure"] = check_failure
    checker_sets, checker_reason = checker_sets_for_artifact(mesh, resolved.parent, region_id)
    if checker_sets:
        region["checkerSets"] = checker_sets
    if checker_reason is not None:
        region["checkerSetsUnavailable"] = checker_reason
    return region, cell_arrays, resolved, size


def _inspection_status(regions: list[dict], failure: dict | None) -> str:
    if failure is not None:
        return "failed"
    available = [region for region in regions if region["available"]]
    if not available:
        return "partial"
    if any(not region["available"] for region in regions):
        return "partial"
    if any(region.get("checkStatus") != "passed" for region in available):
        return "partial"
    if any(not metric["available"] for region in available for metric in region["metrics"]):
        return "partial"
    return "succeeded"


def inspect_mesh_artifacts(
    artifacts: dict[str, Path],
    *,
    build_id: str,
    revision: str,
    failure: dict | None = None,
    statuses: dict[str, str | None] | None = None,
    logs: dict[str, str | None] | None = None,
    reports: dict[str, dict | None] | None = None,
    check_failures: dict[str, dict | None] | None = None,
    unavailable: dict[str, dict] | None = None,
    selection: dict | None = None,
) -> dict:
    """Compose bounded evidence for every exported region of one build."""
    if not isinstance(build_id, str) or not build_id or len(build_id) > 200:
        raise ValueError("The inspected mesh needs a stable build id.")
    if not isinstance(revision, str) or not revision:
        raise ValueError("The inspected mesh needs an input revision.")
    statuses = statuses or {}
    logs = logs or {}
    reports = reports or {}
    check_failures = check_failures or {}
    unavailable = unavailable or {}
    ordered = [region for region in REGION_ORDER if region in artifacts or region in unavailable]
    ordered += sorted((set(artifacts) | set(unavailable)) - set(ordered))
    regions: list[dict] = []
    arrays: dict[str, dict] = {}
    for region_id in ordered:
        path = artifacts.get(region_id)
        if path is None:
            reason = unavailable.get(region_id) or _unavailable(
                "openfoam.mesh-region-unavailable",
                "The region mesh was not exported by this build.",
            )
            regions.append(
                _unavailable_region(
                    region_id,
                    reason=reason,
                    log_file=logs.get(region_id),
                    check_status=statuses.get(region_id),
                )
            )
            continue
        try:
            region, cell_arrays, _, _ = _region_from_artifact(
                path,
                region_id,
                check_status=statuses.get(region_id),
                check_report=reports.get(region_id),
                log_file=logs.get(region_id),
                check_failure=check_failures.get(region_id),
            )
        except Exception as error:
            regions.append(
                _unavailable_region(
                    region_id,
                    reason=_unavailable("openfoam.mesh-region-unreadable", str(error)),
                    log_file=logs.get(region_id),
                    check_status=statuses.get(region_id),
                )
            )
            continue
        regions.append(region)
        arrays[region_id] = cell_arrays
    if not regions:
        regions = [
            _unavailable_region(
                "default",
                reason=_unavailable(
                    "openfoam.mesh-inspection-unavailable", "No mesh artifact was readable."
                ),
            )
        ]
    status = _inspection_status(regions, failure)
    primary = next(
        (
            region
            for region in regions
            if region["available"] and region["id"] in ("default", "fluid")
        ),
        next((region for region in regions if region["available"]), None),
    )
    evidence = {
        "version": VERSION,
        "status": status,
        "buildId": build_id,
        "inputRevision": revision,
        "meshFingerprint": primary["meshFingerprint"]
        if primary is not None
        else hashlib.sha256(b"").hexdigest(),
        "regions": regions,
        **({"artifact": primary["artifact"]} if primary is not None else {}),
        **({"artifactBytes": primary["artifactBytes"]} if primary is not None else {}),
        **({"failure": failure} if failure is not None else {}),
    }
    result = {"meshInspection": evidence}
    if selection is not None:
        if not isinstance(selection, dict):
            raise ValueError("Select a mesh region and metric.")
        region_id = selection.get("region")
        if region_id not in arrays:
            reason = next(
                (
                    item.get("unavailable", {}).get("message")
                    for item in regions
                    if item["id"] == region_id
                ),
                "Select an available inspected region.",
            )
            raise ValueError(reason)
        result["selectedCount"] = count_selection(evidence, arrays[region_id], selection)
    return result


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
    digest = mesh_fingerprint(artifact)
    regions = payload.get("regions")
    if isinstance(regions, list):
        for region in regions:
            if (
                isinstance(region, dict)
                and region.get("artifact") == str(artifact)
                and region.get("meshFingerprint") == digest
            ):
                return payload
    if payload.get("meshFingerprint") != digest:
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
        if (
            name in {spec["array"] for spec in METRICS}
            or name.startswith(ZONE_PREFIX)
            or name.startswith(CHECKER_SET_PREFIX)
        ):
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
    log_file: str | None = None,
    check_status: str | None = None,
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
    region = evidence["regions"][0]
    region["artifact"] = str(resolved)
    region["artifactBytes"] = int(size)
    region["meshFingerprint"] = fingerprint
    report = read_check_report(resolved.parent, region_id)
    reported = check_status or check_status_from_report(report)
    if reported is None and status in ("succeeded", "failed"):
        reported = "passed" if status == "succeeded" else "failed"
    if reported is not None:
        region["checkStatus"] = reported
    if log_file is not None:
        region["logFile"] = str(log_file)
    if report is not None and report.get("errorCounts"):
        region["checkErrors"] = report["errorCounts"]
    checker_sets, checker_reason = checker_sets_for_artifact(mesh, resolved.parent, region_id)
    if checker_sets:
        region["checkerSets"] = checker_sets
    if checker_reason is not None:
        region["checkerSetsUnavailable"] = checker_reason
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
        named = next(
            (
                item
                for item in [*region.get("sets", []), *region.get("checkerSets", [])]
                if item["id"] == set_id
            ),
            None,
        )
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
