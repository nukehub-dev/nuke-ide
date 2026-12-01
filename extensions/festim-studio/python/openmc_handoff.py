#!/usr/bin/env python3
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
"""OpenMC orchestration driver for festim-studio.

Maps OpenMC tally results onto FESTIM source-field value descriptors. The
default uniform mode keeps the per-volume tally mean. Spatial mode maps one
unstructured mesh tally onto a same-mesh DG0 function checkpoint when the
tally cell coordinates match the case XDMF mesh; a mismatch, a structured
tally mesh, a missing dolfinx environment, or an invalid normalization falls
back to the uniform plan with an explicit finding. The driver also plans a
checkpoint temperature import into ``model.temperature`` and applies the plan
declare-only (text writes, never solver execution).

Progress and diagnostics are emitted on stderr; exactly one JSON object is
printed on stdout. Heavy OpenMC/dolfinx imports are probed lazily so the
module stays importable and structurally testable without them. Cheap
validation (``state`` presence) runs before any dependency gate so
minimal-profile errors are profile-independent. This driver never imports
``festim_service`` and is never imported by it; it is a separate driver like
``run_r2s.py``.
"""

from __future__ import annotations

import argparse
import copy
import json
import keyword
import re
import sys
import traceback
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

# Optional heavy dependency. The module must remain importable without it;
# only reading statepoint results gates on it via ``_require_deps``.
try:
    import openmc  # noqa: F401

    HAS_OPENMC = True
except ImportError:
    HAS_OPENMC = False

try:
    import numpy as np

    HAS_NUMPY = True
except ImportError:
    np = None  # type: ignore[assignment]
    HAS_NUMPY = False

# dolfinx/io4dolfinx are only needed to write a same-mesh spatial checkpoint.
try:
    import io4dolfinx
    from dolfinx import fem, geometry
    from dolfinx import mesh as dolfinx_mesh
    from dolfinx.io import XDMFFile
    from mpi4py import MPI

    HAS_DOLFINX = True
except ImportError:
    HAS_DOLFINX = False

PATCH_MARKER = "# --- OpenMC handoff patch (festim-studio) ---"
TRITIUM_PRESET_RATE_ATOMS_M3_S = 1.0e18
TRITIUM_PRESET_NAME = "tritium_generation_preset"

MODE_UNIFORM = "uniform"
MODE_SPATIAL = "spatial"
SPATIAL_CHECKPOINT_FAMILY = "DG"
SPATIAL_CHECKPOINT_ORDER = 0
# OpenMC stores mesh coordinates in centimetres and volumes in cubic
# centimetres; FESTIM meshes and source values use metres.
OPENMC_LENGTH_TO_METRES = 1.0e-2
OPENMC_VOLUME_TO_M3 = 1.0e-6
DEFAULT_MESH_TOLERANCE = 1.0e-6


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _require_deps() -> None:
    """Raise a clear error if OpenMC is not available."""
    if not HAS_OPENMC:
        raise RuntimeError(
            "OpenMC is not installed in the active Python environment. "
            "Reading OpenMC statepoint results requires the openmc package."
        )


def _entry_get(entry: Any, *keys: str, default: Any = None) -> Any:
    if not isinstance(entry, dict):
        return default
    for key in keys:
        if key in entry and entry[key] is not None:
            return entry[key]
    return default


def _entries(state: Any, *keys: str) -> list[dict[str, Any]]:
    collected: list[dict[str, Any]] = []
    if not isinstance(state, dict):
        return collected
    for key in keys:
        value = state.get(key)
        if value is None:
            continue
        if isinstance(value, dict):
            collected.append(value)
        elif isinstance(value, list):
            for entry in value:
                if isinstance(entry, dict):
                    collected.append(entry)
    return collected


def _finding(
    finding_id: str,
    severity: str,
    message: str,
    fix: str,
    path: str | None = None,
    category: str | None = None,
) -> dict[str, Any]:
    finding: dict[str, Any] = {
        "id": finding_id,
        "code": finding_id,
        "severity": severity,
        "message": message,
        "fix": fix,
        "suggestion": fix,
        "path": path if path is not None else finding_id,
    }
    if category is not None:
        finding["category"] = category
    return finding


def _resolve_state(request: dict[str, Any]) -> tuple[Any, str | None]:
    """Resolve ``state`` from the request without touching heavy deps."""
    if "state" in request:
        return request.get("state"), None
    raw_path = request.get("projectPath") or request.get("stateFile")
    if isinstance(raw_path, str) and raw_path:
        candidate = Path(raw_path).expanduser()
        if not candidate.is_file():
            return None, f"Project file not found: {raw_path}"
        try:
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            return None, f"Could not read project file: {exc}"
        if isinstance(data, dict) and isinstance(data.get("state"), dict):
            return data["state"], None
        return data, None
    return None, "Request must include a 'state' object."


def _volume_ids(state: dict[str, Any]) -> list[int]:
    ids: list[int] = []
    for entry in _entries(state, "subdomains"):
        kind = str(_entry_get(entry, "kind", "type", "class", default="") or "").lower()
        if "surface" in kind:
            continue
        raw = entry.get("id")
        if isinstance(raw, int) and not isinstance(raw, bool):
            ids.append(raw)
    return ids


def _first_species_id(state: dict[str, Any]) -> int | None:
    for entry in _entries(state, "species"):
        raw = entry.get("id")
        if isinstance(raw, int) and not isinstance(raw, bool):
            return raw
    return None


def _mesh_id(state: dict[str, Any]) -> int | None:
    for entry in _entries(state, "mesh", "meshes"):
        raw = entry.get("id")
        if isinstance(raw, int) and not isinstance(raw, bool):
            return raw
    return None


def _sanitize_var(name: str, fallback: str) -> str:
    candidate = name.strip()
    if candidate and candidate.isidentifier() and not keyword.iskeyword(candidate):
        return candidate
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", candidate or "")
    if cleaned and cleaned.isidentifier() and not keyword.iskeyword(cleaned):
        return cleaned
    return fallback


def _species_var(state: dict[str, Any], species_id: int | None) -> str:
    if species_id is not None:
        for entry in _entries(state, "species"):
            if entry.get("id") == species_id:
                name = _entry_get(entry, "name")
                if isinstance(name, str):
                    return _sanitize_var(name, f"species_{species_id}")
        return f"species_{species_id}"
    first = _first_species_id(state)
    if first is not None:
        return _species_var(state, first)
    return "None"


def _score_kind(score: str) -> str | None:
    lowered = score.strip().lower()
    if "heating" in lowered:
        return "heat"
    if lowered in ("flux", "absorption", "fission", "total-fission"):
        return "particle"
    if lowered.startswith("(n,") or lowered.startswith("mt"):
        return "particle"
    return None


def _tally_mean(tally: Any) -> float | None:
    raw = _entry_get(tally, "mean", "meanValues", "values", "value", "rate")
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    if HAS_NUMPY and raw is not None and not isinstance(raw, int | float | bool):
        try:
            values = np.asarray(raw, dtype=float).reshape(-1)
        except (TypeError, ValueError):
            return None
        finite = values[np.isfinite(values)]
        if finite.size:
            return float(finite.mean())
        return None
    if isinstance(raw, list) and raw:
        numbers = [
            float(item)
            for item in raw
            if isinstance(item, (int, float)) and not isinstance(item, bool)
        ]
        if numbers:
            return sum(numbers) / len(numbers)
    return None


def _tally_scores(tally: Any) -> list[str]:
    if not isinstance(tally, dict):
        return []
    raw = tally.get("scores")
    if not isinstance(raw, list):
        return []
    return [str(score) for score in raw]


def _tally_filter_types(tally: Any) -> list[str]:
    filters = tally.get("filters") if isinstance(tally, dict) else None
    if not isinstance(filters, list):
        return []
    names: list[str] = []
    for entry in filters:
        if isinstance(entry, dict):
            raw = _entry_get(entry, "type", "kind", "class", "name")
            if isinstance(raw, str) and raw.strip():
                names.append(raw.strip().lower())
        elif isinstance(entry, str) and entry.strip():
            names.append(entry.strip().lower())
    return names


def _tally_to_descriptors(
    tally: Any,
    state: dict[str, Any],
    volume_ids: list[int],
    species_id: int | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Map one tally dict onto uniform-per-volume source descriptors."""
    descriptors: list[dict[str, Any]] = []
    findings: list[dict[str, Any]] = []
    if not isinstance(tally, dict):
        return descriptors, findings
    raw_id = tally.get("id")
    tally_id = raw_id if isinstance(raw_id, int) and not isinstance(raw_id, bool) else None
    name = str(_entry_get(tally, "name", default=f"tally_{tally_id or 0}"))
    scores = tally.get("scores") if isinstance(tally.get("scores"), list) else []
    filter_types = _tally_filter_types(tally)
    if any(filter_type in ("mesh", "meshfilter") for filter_type in filter_types):
        findings.append(
            _finding(
                "handoff.mesh-filter",
                "info",
                f"Tally {tally_id or name} uses a mesh filter; uniform mode maps the "
                "mean over all mesh bins. Spatial (same mesh) imports the per-element "
                "field as a DG0 checkpoint when the tally mesh matches the case mesh.",
                "Keep Uniform per volume, or switch to Spatial (same mesh).",
                path=f"tallies.{tally_id or 0}",
                category="sources",
            )
        )
    if not scores:
        scores = ["flux"]
    values = _tally_mean(tally)
    volume_id = volume_ids[0] if volume_ids else None
    volume_override = _entry_get(tally, "volumeId", "volume_id", "volume")
    if isinstance(volume_override, int) and not isinstance(volume_override, bool):
        volume_id = volume_override
    for raw_score in scores:
        score = str(raw_score)
        kind = _score_kind(score)
        if kind is None:
            findings.append(
                _finding(
                    "handoff.tally-not-source",
                    "warning",
                    f"Tally {tally_id or name} score {score!r} does not map to a "
                    "ParticleSource/HeatSource value; skipped.",
                    "Score flux/absorption/fission/MT rates for particle sources, "
                    "or heating for heat sources.",
                    path=f"tallies.{tally_id or 0}",
                    category="sources",
                )
            )
            continue
        descriptor: dict[str, Any] = {
            "id": 0,
            "kind": kind,
            "name": name,
            "volumeId": volume_id,
            "value": values,
            "unit": "atoms/m^3/s" if kind == "particle" else "W/m^3",
            "tallyId": tally_id,
            "score": score,
            "spatial": "uniform-per-volume",
            "source": "openmc-tally",
        }
        if kind == "particle":
            descriptor["speciesId"] = species_id
        descriptors.append(descriptor)
    return descriptors, findings


def _normalise_mesh_type(value: Any) -> str:
    text = str(value or "").strip().lower()
    for prefix in ("openmc.", "openmc_"):
        if text.startswith(prefix):
            text = text[len(prefix) :]
    if text.endswith("meshbase") or text.endswith("mesh"):
        text = text.removesuffix("base").removesuffix("mesh")
    aliases = {
        "unstructured": "unstructured",
        "regular": "regular",
        "rectilinear": "rectilinear",
        "cylindrical": "cylindrical",
        "spherical": "spherical",
    }
    return aliases.get(text, text)


def _float_entries(value: Any) -> list[float]:
    if not isinstance(value, list | tuple):
        return []
    result: list[float] = []
    for item in value:
        if isinstance(item, int | float) and not isinstance(item, bool):
            try:
                result.append(float(item))
            except (TypeError, ValueError):
                return []
    return result


def _vector_entries(value: Any) -> list[list[float]]:
    if value is None or not isinstance(value, list | tuple):
        return []
    vectors: list[list[float]] = []
    for row in value:
        entries = _float_entries(row)
        if len(entries) != 3:
            return []
        vectors.append(entries)
    return vectors


def _mesh_descriptor(entry: Any, mesh_id: int | None = None) -> dict[str, Any] | None:
    """Normalise a synthetic/project tally ``mesh`` block."""
    if not isinstance(entry, dict):
        return None
    mesh_type = _normalise_mesh_type(
        _entry_get(entry, "type", "kind", "meshType", "mesh_type", default="")
    )
    raw_id = _entry_get(entry, "id", "meshId", "mesh_id", default=mesh_id)
    descriptor: dict[str, Any] = {"type": mesh_type or "unknown"}
    if isinstance(raw_id, int) and not isinstance(raw_id, bool):
        descriptor["id"] = raw_id
    centroids = _vector_entries(_entry_get(entry, "centroids", "centers", "centres"))
    if centroids:
        descriptor["centroids"] = centroids
    vertices = _vector_entries(_entry_get(entry, "vertices", "vertexCoordinates"))
    if vertices:
        descriptor["vertices"] = vertices
    raw_connectivity = _entry_get(entry, "connectivity", "cellConnectivity")
    if isinstance(raw_connectivity, list | tuple):
        connectivity: list[list[int]] = []
        for row in raw_connectivity:
            if not isinstance(row, list | tuple):
                connectivity = []
                break
            entries = [
                int(value)
                for value in row
                if isinstance(value, int) and not isinstance(value, bool)
            ]
            if not entries:
                connectivity = []
                break
            connectivity.append(entries)
        if connectivity:
            descriptor["connectivity"] = connectivity
    volumes = _float_entries(_entry_get(entry, "volumes", "volume"))
    if volumes:
        descriptor["volumes"] = volumes
    raw_bounds = _entry_get(entry, "bounds", "boundingBox", "bounding_box")
    if isinstance(raw_bounds, list | tuple) and len(raw_bounds) == 2:
        lower = _float_entries(raw_bounds[0])
        upper = _float_entries(raw_bounds[1])
        if len(lower) == 3 and len(upper) == 3:
            descriptor["bounds"] = [lower, upper]
    raw_count = _entry_get(entry, "nElements", "n_elements", "elementCount", "element_count")
    if isinstance(raw_count, int) and not isinstance(raw_count, bool):
        descriptor["nElements"] = raw_count
    elif centroids:
        descriptor["nElements"] = len(centroids)
    return descriptor


def _statepoint_mesh_descriptor(mesh: Any) -> dict[str, Any] | None:
    """Extract same-mesh metadata from an OpenMC statepoint mesh object."""
    if not HAS_NUMPY:
        return None
    type_name = type(mesh).__name__
    descriptor: dict[str, Any] = {
        "type": _normalise_mesh_type(type_name),
        "id": int(getattr(mesh, "id", 0)),
    }
    try:
        descriptor["nElements"] = int(mesh.n_elements)
    except Exception:  # noqa: BLE001
        pass
    try:
        centroids = np.asarray(mesh.centroids, dtype=float).reshape(-1, 3)
        if centroids.size:
            descriptor["centroids"] = centroids.tolist()
    except Exception:  # noqa: BLE001
        pass
    try:
        vertices = np.asarray(mesh.vertices, dtype=float).reshape(-1, 3)
        if vertices.size:
            descriptor["vertices"] = vertices.tolist()
    except Exception:  # noqa: BLE001
        pass
    try:
        connectivity = np.asarray(mesh.connectivity).reshape(-1, 8)
        descriptor["connectivity"] = connectivity.tolist()
    except Exception:  # noqa: BLE001
        pass
    try:
        volumes = np.asarray(mesh.volumes, dtype=float).reshape(-1)
        if volumes.size:
            descriptor["volumes"] = volumes.tolist()
    except Exception:  # noqa: BLE001
        pass
    try:
        lower = np.asarray(mesh.lower_left, dtype=float).reshape(3).tolist()
        upper = np.asarray(mesh.upper_right, dtype=float).reshape(3).tolist()
        descriptor["bounds"] = [lower, upper]
    except Exception:  # noqa: BLE001
        pass
    return descriptor


def _project_mesh_descriptor(entry: Any) -> dict[str, Any] | None:
    """Extract the mesh shape a ``.nuke-openmc`` project declares (no tally values)."""
    if not isinstance(entry, dict):
        return None
    mesh_type = _normalise_mesh_type(_entry_get(entry, "type", "kind"))
    raw_id = entry.get("id")
    descriptor: dict[str, Any] = {"type": mesh_type or "unknown"}
    if isinstance(raw_id, int) and not isinstance(raw_id, bool):
        descriptor["id"] = raw_id
    dimension = _entry_get(entry, "dimension", "dims")
    if mesh_type == "regular" and isinstance(dimension, list | tuple) and len(dimension) == 3:
        counts = [int(value) for value in dimension if isinstance(value, int)]
        if len(counts) == 3:
            descriptor["nElements"] = counts[0] * counts[1] * counts[2]
            lower = _float_entries(_entry_get(entry, "lowerLeft", "lower_left"))
            upper = _float_entries(_entry_get(entry, "upperRight", "upper_right"))
            if len(lower) == 3 and len(upper) == 3:
                descriptor["bounds"] = [lower, upper]
    return descriptor


def _mesh_tally_entries(tallies: list[Any]) -> list[dict[str, Any]]:
    """Describe every tally that carries a mesh filter or mesh metadata."""
    entries: list[dict[str, Any]] = []
    for tally in tallies:
        if not isinstance(tally, dict):
            continue
        filter_types = _tally_filter_types(tally)
        mesh_filter_count = sum(1 for name in filter_types if name in ("mesh", "meshfilter"))
        mesh = _mesh_descriptor(tally.get("mesh"))
        if mesh_filter_count == 0 and mesh is None:
            continue
        other_filters = [name for name in filter_types if name not in ("mesh", "meshfilter")]
        raw_id = tally.get("id")
        tally_id = raw_id if isinstance(raw_id, int) and not isinstance(raw_id, bool) else None
        scores = [score for score in _tally_scores(tally) if score.strip()]
        transformed = bool(tally.get("meshFilterTransformed"))
        supported = (
            mesh_filter_count == 1
            and not other_filters
            and not transformed
            and mesh is not None
            and mesh.get("type") == "unstructured"
            and bool(mesh.get("centroids"))
        )
        reason: str | None = None
        if mesh_filter_count == 0:
            reason = "the tally carries mesh metadata without a mesh filter"
        elif mesh_filter_count > 1:
            reason = "the tally has more than one mesh filter"
        elif transformed:
            reason = (
                "the mesh filter applies a translation or rotation; the statepoint "
                "mesh coordinates are untransformed"
            )
        elif other_filters:
            reason = (
                "the tally also bins "
                + ", ".join(sorted(other_filters))
                + " filters, so it does not carry one value per mesh element"
            )
        elif mesh is None:
            reason = "the tally has no mesh element data"
        elif mesh.get("type") != "unstructured":
            reason = (
                f"the tally uses a {mesh.get('type', 'structured')} mesh; only an "
                "unstructured tally mesh can be proven identical to the FESTIM case mesh"
            )
        elif not mesh.get("centroids"):
            reason = "the tally mesh has no element coordinates in this source"
        entry: dict[str, Any] = {
            "id": tally_id,
            "name": str(_entry_get(tally, "name", default=f"tally_{tally_id or 0}")),
            "scores": scores,
            "meshType": (mesh or {}).get("type", "unknown"),
            "supported": supported,
        }
        if mesh is not None:
            entry["mesh"] = mesh
            if mesh.get("nElements") is not None:
                entry["elementCount"] = mesh["nElements"]
        if reason is not None:
            entry["reason"] = reason
        entries.append(entry)
    return entries


def _finite_positive(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    result = float(value)
    return result if result > 0 and result == result and result != float("inf") else None


def _safe_checkpoint_token(value: str) -> str:
    token = re.sub(r"[^A-Za-z0-9_.-]", "_", value.strip())
    return token or "openmc_source"


def _spatial_options(
    request: dict[str, Any],
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Parse and validate explicit spatial-mode normalization options."""
    findings: list[dict[str, Any]] = []
    if str(request.get("mode", MODE_UNIFORM)).strip().lower() != MODE_SPATIAL:
        return None, findings
    raw = request.get("spatial")
    if not isinstance(raw, dict):
        findings.append(
            _finding(
                "handoff.spatial-options",
                "error",
                "Spatial mode needs an explicit 'spatial' normalization object with a unit.",
                "Set the source rate, scale, and resulting unit before previewing.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    options: dict[str, Any] = {}
    for field in ("tallyId", "speciesId", "volumeId"):
        value = raw.get(field)
        if value is None:
            continue
        if not isinstance(value, int) or isinstance(value, bool) or value < 1:
            findings.append(
                _finding(
                    f"handoff.spatial-{field}",
                    "error",
                    f"spatial.{field} must be a positive integer.",
                    f"Set spatial.{field} to an existing positive id.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        options[field] = value
    score = raw.get("score")
    if score is not None:
        if not isinstance(score, str) or not score.strip():
            findings.append(
                _finding(
                    "handoff.spatial-score",
                    "error",
                    "spatial.score must be a non-empty OpenMC score name.",
                    "Pick the tally score to map.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        options["score"] = score.strip()
    source_rate = raw.get("sourceRate", 1.0)
    scale = raw.get("scale", 1.0)
    tolerance = raw.get("meshTolerance", DEFAULT_MESH_TOLERANCE)
    timestamp = raw.get("checkpointTimestamp", 0.0)
    for key, value in (
        ("sourceRate", source_rate),
        ("scale", scale),
        ("meshTolerance", tolerance),
    ):
        parsed = _finite_positive(value)
        if parsed is None:
            findings.append(
                _finding(
                    f"handoff.spatial-{key}",
                    "error",
                    f"spatial.{key} must be a finite positive number.",
                    f"Set spatial.{key} to a positive value.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        options[key] = parsed
    if isinstance(timestamp, bool) or not isinstance(timestamp, int | float) or timestamp < 0:
        findings.append(
            _finding(
                "handoff.spatial-timestamp",
                "error",
                "spatial.checkpointTimestamp must be a finite non-negative number.",
                "Use 0 for a single deterministic checkpoint snapshot.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    options["checkpointTimestamp"] = float(timestamp)
    per_volume = raw.get("perVolume", False)
    if not isinstance(per_volume, bool):
        findings.append(
            _finding(
                "handoff.spatial-per-volume",
                "error",
                "spatial.perVolume must be a boolean.",
                "Choose whether the tally score is normalized by mesh-element volume.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    options["perVolume"] = per_volume
    unit = raw.get("unit")
    if not isinstance(unit, str) or not unit.strip():
        findings.append(
            _finding(
                "handoff.spatial-unit",
                "error",
                "Spatial mode needs the resulting source unit (for example atoms/m^3/s).",
                "Enter the unit produced by the source rate and scale.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    options["unit"] = unit.strip()
    backend = raw.get("backend")
    if backend is not None and backend not in ("adios2", "h5py"):
        findings.append(
            _finding(
                "handoff.spatial-backend",
                "error",
                "spatial.backend must be adios2 or h5py.",
                "Use an io4dolfinx checkpoint backend.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    filename = raw.get("checkpointFilename")
    if filename is not None:
        if not isinstance(filename, str) or not filename.strip():
            findings.append(
                _finding(
                    "handoff.spatial-checkpoint-file",
                    "error",
                    "spatial.checkpointFilename must be a non-empty file name.",
                    "Use a project-relative .h5 or .bp file.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        options["checkpointFilename"] = Path(filename).name
    name = raw.get("checkpointName")
    if name is not None:
        if not isinstance(name, str) or not name.strip():
            findings.append(
                _finding(
                    "handoff.spatial-checkpoint-name",
                    "error",
                    "spatial.checkpointName must be a non-empty function name.",
                    "Use a stable name for the stored DG0 field.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        options["checkpointName"] = _sanitize_var(name, "openmc_source")
    if backend is not None:
        options["checkpointBackend"] = backend
    return options, findings


def _score_index(
    tally: dict[str, Any], score: str | None
) -> tuple[int | None, str | None, str | None]:
    scores = _tally_scores(tally)
    if score is None:
        if len(scores) == 0:
            return 0, "flux", None
        if len(scores) == 1:
            return 0, scores[0], None
        return None, None, "the tally carries several scores; choose one"
    for index, candidate in enumerate(scores):
        if candidate.lower() == score.lower():
            return index, candidate, None
    if not scores and not score:
        return 0, score, None
    return None, None, f"score {score!r} is not in the tally"


def _spatial_values(
    tally: dict[str, Any],
    n_elements: int,
    score_index: int,
    score_count: int,
) -> tuple[Any | None, str | None]:
    """Select one value per mesh element from the tally mean."""
    if not HAS_NUMPY:
        return None, "reading a mesh tally needs numpy"
    mean = tally.get("mean")
    if mean is None:
        return None, "the tally carries no mean values"
    try:
        values = np.asarray(mean, dtype=float)
    except (TypeError, ValueError):
        return None, "the tally mean is not numeric"
    if values.ndim == 1:
        if values.size != n_elements:
            return None, f"tally mean has {values.size} entries for {n_elements} mesh elements"
        if score_count > 1:
            return None, "a flat tally mean cannot select one of several scores"
        return values, None
    if values.ndim == 2:
        if values.shape[0] != n_elements:
            return None, f"tally mean has {values.shape[0]} bins for {n_elements} mesh elements"
        if score_index >= values.shape[1]:
            return None, "tally mean has fewer score columns than requested"
        return values[:, score_index], None
    if values.ndim == 3:
        if values.shape[0] != n_elements:
            return None, f"tally mean has {values.shape[0]} bins for {n_elements} mesh elements"
        if values.shape[1] != 1:
            return None, "tally mean has nuclide bins; spatial import needs one value per element"
        if score_index >= values.shape[2]:
            return None, "tally mean has fewer score columns than requested"
        return values[:, 0, score_index], None
    return None, f"tally mean has unsupported shape {values.shape}"


def _project_directory(request: dict[str, Any]) -> Path:
    raw = request.get("projectPath") or request.get("projectFilePath")
    if isinstance(raw, str) and raw:
        return Path(raw).expanduser().resolve().parent
    raw = request.get("workingDirectory") or request.get("working_directory")
    if isinstance(raw, str) and raw:
        return Path(raw).expanduser().resolve()
    return Path.cwd()


def _read_case_mesh(
    state: dict[str, Any], request: dict[str, Any]
) -> tuple[Any | None, int | None, str | None, str | None]:
    """Materialise the case mesh for the same-mesh check (XDMF only)."""
    mesh_entries = _entries(state, "mesh", "meshes")
    if not mesh_entries:
        return None, None, None, "the case has no mesh"
    entry = mesh_entries[0]
    kind = str(_entry_get(entry, "kind", "type", default="")).lower()
    raw_id = entry.get("id")
    mesh_id = raw_id if isinstance(raw_id, int) and not isinstance(raw_id, bool) else None
    if kind != "xdmf":
        return (
            None,
            mesh_id,
            kind or None,
            "the case mesh is not a materialised XDMF mesh; spatial import needs "
            "MeshFromXDMF so the driver can read the same cell geometry",
        )
    coordinate_system = str(
        _entry_get(entry, "coordinateSystem", "coordinate_system", default="cartesian")
    ).lower()
    if coordinate_system != "cartesian":
        return (
            None,
            mesh_id,
            kind,
            f"the case mesh uses the {coordinate_system} coordinate system; spatial "
            "import compares Cartesian cell coordinates and needs a Cartesian case mesh",
        )
    volume_file = _entry_get(entry, "volumeFile", "volume_file")
    if not isinstance(volume_file, str) or not volume_file.strip():
        return None, mesh_id, kind, "the XDMF case mesh has no volume file"
    path = Path(volume_file).expanduser()
    if not path.is_absolute():
        path = _project_directory(request) / path
    if not path.is_file():
        return None, mesh_id, kind, f"the XDMF volume file does not exist: {path}"
    if not HAS_DOLFINX:
        return (
            None,
            mesh_id,
            kind,
            "dolfinx and io4dolfinx are not available in the selected environment",
        )
    mesh_name = _entry_get(entry, "meshName", "mesh_name", default="Grid")
    try:
        with XDMFFile(MPI.COMM_WORLD, str(path), "r") as xdmf:
            case_mesh = xdmf.read_mesh(name=str(mesh_name or "Grid"))
    except Exception as exc:  # noqa: BLE001
        return None, mesh_id, kind, f"could not read the XDMF case mesh: {exc}"
    return case_mesh, mesh_id, kind, None


def _case_centroids(case_mesh: Any) -> Any:
    tdim = case_mesh.topology.dim
    cells = np.arange(case_mesh.topology.index_map(tdim).size_local, dtype=np.int32)
    return np.asarray(dolfinx_mesh.compute_midpoints(case_mesh, tdim, cells), dtype=float)


def _match_mesh(
    tally_mesh: dict[str, Any],
    case_mesh: Any,
    case_kind: str | None,
    tolerance: float,
) -> tuple[dict[str, Any], Any | None]:
    """Locate every tally cell in the case mesh; never interpolate."""
    centroids = np.asarray(tally_mesh.get("centroids") or [], dtype=float).reshape(-1, 3)
    case_count = int(case_mesh.topology.index_map(case_mesh.topology.dim).size_global)
    result: dict[str, Any] = {
        "status": "unsupported",
        "matched": False,
        "tallyMeshType": tally_mesh.get("type", "unknown"),
        "caseMeshKind": case_kind,
        "tallyElementCount": int(len(centroids)),
        "caseElementCount": case_count,
        "tolerance": tolerance,
    }
    if tally_mesh.get("type") != "unstructured":
        result["reason"] = (
            f"the tally uses a {tally_mesh.get('type', 'structured')} mesh; only an "
            "unstructured tally mesh can be proven identical to the case mesh"
        )
        return result, None
    if len(centroids) != case_count:
        result["status"] = "mismatch"
        result["reason"] = (
            f"the tally mesh has {len(centroids)} elements but the case mesh has {case_count}"
        )
        return result, None
    points = centroids * OPENMC_LENGTH_TO_METRES
    tree = geometry.bb_tree(case_mesh, case_mesh.topology.dim)
    candidates = geometry.compute_collisions_points(tree, points)
    colliding = geometry.compute_colliding_cells(case_mesh, candidates, points)
    mapping = np.full(len(points), -1, dtype=np.int64)
    for index in range(len(points)):
        links = colliding.links(index)
        if len(links) != 1:
            result["status"] = "mismatch"
            result["reason"] = (
                f"tally element {index} does not fall in exactly one case cell "
                f"({len(links)} candidates)"
            )
            return result, None
        mapping[index] = int(links[0])
    if len({int(value) for value in mapping}) != case_count:
        result["status"] = "mismatch"
        result["reason"] = "tally cells do not map one-to-one onto the case cells"
        return result, None
    case_centroids = _case_centroids(case_mesh)
    deltas = np.linalg.norm(case_centroids[mapping] - points, axis=1)
    max_delta = float(deltas.max()) if deltas.size else 0.0
    lower = case_mesh.geometry.x.min(axis=0)
    upper = case_mesh.geometry.x.max(axis=0)
    extent = float(np.linalg.norm(upper - lower))
    relative = max_delta / max(extent, 1.0)
    result["maxCentroidDistance"] = max_delta
    result["relativeMaxDistance"] = relative
    raw_bounds = tally_mesh.get("bounds")
    if isinstance(raw_bounds, list | tuple) and len(raw_bounds) == 2:
        tally_lower = np.asarray(raw_bounds[0], dtype=float) * OPENMC_LENGTH_TO_METRES
        tally_upper = np.asarray(raw_bounds[1], dtype=float) * OPENMC_LENGTH_TO_METRES
    else:
        tally_lower = points.min(axis=0)
        tally_upper = points.max(axis=0)
    result["tallyBounds"] = [tally_lower.tolist(), tally_upper.tolist()]
    result["caseBounds"] = [lower.tolist(), upper.tolist()]
    if relative > tolerance:
        result["status"] = "mismatch"
        result["reason"] = (
            f"tally cell centroids differ from the case cells by up to {max_delta:.6g} m "
            f"(relative {relative:.3g} > tolerance {tolerance:.3g})"
        )
        return result, None
    raw_vertices = tally_mesh.get("vertices")
    if raw_vertices:
        tally_vertices = np.asarray(raw_vertices, dtype=float).reshape(-1, 3)
        connectivity = tally_mesh.get("connectivity")
        if connectivity:
            connection_array = np.asarray(connectivity, dtype=np.int64)
            used = np.unique(connection_array[connection_array >= 0])
            if used.size:
                tally_vertices = tally_vertices[used]
        tally_vertices = tally_vertices * OPENMC_LENGTH_TO_METRES
        case_vertices = np.asarray(case_mesh.geometry.x, dtype=float)
        result["tallyVertexCount"] = int(tally_vertices.shape[0])
        result["caseVertexCount"] = int(case_vertices.shape[0])
        try:
            from scipy.spatial import cKDTree

            tree = cKDTree(case_vertices)
            distances, indices = tree.query(tally_vertices, k=1)
            threshold = tolerance * max(extent, 1.0)
            unique_indices = len({int(index) for index in indices})
            if (
                float(np.max(distances)) > threshold
                or unique_indices != tally_vertices.shape[0]
                or unique_indices != case_vertices.shape[0]
            ):
                result["status"] = "mismatch"
                result["reason"] = (
                    "tally mesh vertex coordinates do not match the case mesh "
                    f"({tally_vertices.shape[0]} vs {case_vertices.shape[0]} used vertices; "
                    f"max vertex distance {float(np.max(distances)):.6g} m, "
                    f"tolerance {threshold:.3g} m)"
                )
                return result, None
        except ImportError:
            # A centroid proof is still required; the vertex confirmation is
            # skipped only when scipy is unavailable.
            pass
    result["status"] = "match"
    result["matched"] = True
    return result, mapping


def _spatial_stats(values: Any, case_centroids: Any, unit: str) -> dict[str, Any]:
    finite = values[np.isfinite(values)]
    preview: list[dict[str, Any]] = []
    for case_index in range(min(len(values), 8)):
        preview.append(
            {
                "element": case_index,
                "centroid": case_centroids[case_index].tolist(),
                "value": float(values[case_index]),
            }
        )
    return {
        "elementCount": int(values.size),
        "min": float(finite.min()) if finite.size else None,
        "max": float(finite.max()) if finite.size else None,
        "mean": float(finite.mean()) if finite.size else None,
        "sum": float(finite.sum()) if finite.size else None,
        "unit": unit,
        "preview": preview,
    }


def _spatial_plan(
    request: dict[str, Any],
    state: dict[str, Any],
    tallies: list[Any],
    volume_ids: list[int],
    species_id: int | None,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Build a same-mesh DG0 checkpoint plan, or report why it falls back."""
    findings: list[dict[str, Any]] = []
    options, option_findings = _spatial_options(request)
    findings.extend(option_findings)
    if options is None:
        return None, findings
    mesh_tallies = _mesh_tally_entries(tallies)
    if not mesh_tallies:
        findings.append(
            _finding(
                "handoff.spatial-no-mesh-tally",
                "warning",
                "Spatial mode needs a mesh-filter tally, but none was found. "
                "The preview keeps the uniform-per-volume plan.",
                "Read a statepoint with a mesh tally, or switch to Uniform per volume.",
                path="tallies",
                category="sources",
            )
        )
        return None, findings
    selected: dict[str, Any] | None = None
    tally_id = options.get("tallyId")
    supported_mesh_tallies = [entry for entry in mesh_tallies if entry.get("supported")]
    if tally_id is not None:
        matches = [entry for entry in mesh_tallies if entry.get("id") == tally_id]
        if not matches:
            findings.append(
                _finding(
                    "handoff.spatial-tally-missing",
                    "error",
                    f"Tally {tally_id} is not a mesh-filter tally in this source.",
                    "Choose one of the detected mesh tallies.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        selected = matches[0]
    elif len(supported_mesh_tallies) == 1:
        selected = supported_mesh_tallies[0]
    elif len(supported_mesh_tallies) == 0:
        selected = mesh_tallies[0]
    else:
        ids = ", ".join(str(entry.get("id")) for entry in supported_mesh_tallies)
        findings.append(
            _finding(
                "handoff.spatial-tally-ambiguous",
                "error",
                f"Several importable mesh-filter tallies were found ({ids}); choose one.",
                "Set spatial.tallyId to the tally to import.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    if not selected.get("supported"):
        reason = selected.get("reason") or "the tally mesh is not usable for a same-mesh import"
        findings.append(
            _finding(
                "handoff.spatial-unsupported",
                "warning",
                f"Tally {selected.get('id')} cannot be imported spatially: {reason}. "
                "The preview keeps the uniform-per-volume plan.",
                "Use an unstructured mesh tally on the case mesh, or keep Uniform per volume.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    tally = next(
        (
            entry
            for entry in tallies
            if isinstance(entry, dict) and entry.get("id") == selected.get("id")
        ),
        None,
    )
    if tally is None:
        findings.append(
            _finding(
                "handoff.spatial-tally-missing",
                "error",
                f"Tally {selected.get('id')} disappeared while planning.",
                "Preview again.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    score_index, score, score_error = _score_index(tally, options.get("score"))
    if score_index is None:
        findings.append(
            _finding(
                "handoff.spatial-score",
                "error",
                f"Tally {selected.get('id')} cannot be mapped spatially: {score_error}.",
                "Choose a single tally score.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    kind = _score_kind(score or "")
    if kind is None:
        findings.append(
            _finding(
                "handoff.spatial-score-not-source",
                "error",
                f"Tally {selected.get('id')} score {score!r} does not map to a "
                "ParticleSource/HeatSource field.",
                "Score flux/absorption/fission/MT rates for particle sources, "
                "or heating for heat sources.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    tally_mesh = selected["mesh"]
    n_elements = int(tally_mesh.get("nElements") or len(tally_mesh.get("centroids") or []))
    centroid_count = len(tally_mesh.get("centroids") or [])
    if centroid_count != n_elements:
        findings.append(
            _finding(
                "handoff.spatial-mesh-shape",
                "warning",
                f"Tally {selected.get('id')} mesh reports {n_elements} elements but "
                f"{centroid_count} cell centroids. The preview keeps the uniform-per-volume plan.",
                "Read a statepoint with complete unstructured-mesh metadata.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    raw_values, value_error = _spatial_values(
        tally, n_elements, score_index, len(_tally_scores(tally))
    )
    if raw_values is None:
        findings.append(
            _finding(
                "handoff.spatial-values",
                "warning",
                f"Tally {selected.get('id')} cannot be mapped spatially: {value_error}. "
                "The preview keeps the uniform-per-volume plan.",
                "Read a statepoint whose mean has one value per mesh element.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    centroids = np.asarray(tally_mesh.get("centroids") or [], dtype=float)
    if not np.all(np.isfinite(centroids)):
        findings.append(
            _finding(
                "handoff.spatial-mesh-centroids",
                "warning",
                f"Tally {selected.get('id')} mesh has non-finite cell centroids "
                "(unsupported element types). The preview keeps the uniform-per-volume plan.",
                "Read a statepoint whose mesh contains only linear tet/hex elements.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    case_mesh, case_mesh_id, case_kind, mesh_error = _read_case_mesh(state, request)
    if mesh_error is not None:
        findings.append(
            _finding(
                "handoff.spatial-case-mesh",
                "warning",
                f"Spatial import is unavailable: {mesh_error}. "
                "The preview keeps the uniform-per-volume plan.",
                "Use a saved MeshFromXDMF case with dolfinx available, or keep Uniform per volume.",
                path="mesh",
                category="sources",
            )
        )
        return None, findings
    match, mapping = _match_mesh(tally_mesh, case_mesh, case_kind, options["meshTolerance"])
    if not match.get("matched") or mapping is None:
        findings.append(
            _finding(
                "handoff.spatial-mesh-mismatch",
                "warning",
                f"Tally {selected.get('id')} mesh does not match the case mesh: "
                f"{match.get('reason')}. No interpolation is attempted; the preview keeps "
                "the uniform-per-volume plan.",
                "Import a tally on the case mesh, or keep Uniform per volume.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    if not np.all(np.isfinite(raw_values)):
        findings.append(
            _finding(
                "handoff.spatial-values",
                "warning",
                f"Tally {selected.get('id')} has non-finite mesh values. "
                "The preview keeps the uniform-per-volume plan.",
                "Increase the tally statistics or choose another score.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    if np.any(raw_values < 0):
        findings.append(
            _finding(
                "handoff.spatial-negative-values",
                "warning",
                f"Tally {selected.get('id')} has negative mesh-bin means "
                f"(minimum {float(raw_values.min()):.6g}); a negative source is not physical. "
                "The preview keeps the uniform-per-volume plan.",
                "Increase the tally statistics or choose another score.",
                path=f"tallies.{selected.get('id')}",
                category="sources",
            )
        )
        return None, findings
    volumes_m3: Any | None = None
    if options["perVolume"]:
        raw_volumes = tally_mesh.get("volumes") or []
        if len(raw_volumes) != n_elements:
            findings.append(
                _finding(
                    "handoff.spatial-volume-missing",
                    "warning",
                    f"Tally {selected.get('id')} requests per-volume normalization but its "
                    "mesh has no per-element volumes. The preview keeps the uniform-per-volume plan.",
                    "Use a statepoint that stores unstructured-mesh volumes, or disable perVolume.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        volumes_cm3 = np.asarray(raw_volumes, dtype=float)
        if np.any(volumes_cm3 <= 0) or not np.all(np.isfinite(volumes_cm3)):
            findings.append(
                _finding(
                    "handoff.spatial-volume-invalid",
                    "warning",
                    f"Tally {selected.get('id')} mesh volumes include zero or non-finite values. "
                    "The preview keeps the uniform-per-volume plan.",
                    "Use a valid unstructured tally mesh, or disable perVolume.",
                    path="spatial",
                    category="sources",
                )
            )
            return None, findings
        volumes_m3 = volumes_cm3 * OPENMC_VOLUME_TO_M3
    scale_factor = options["sourceRate"] * options["scale"]
    case_values = raw_values.astype(float) * scale_factor
    if volumes_m3 is not None:
        case_values = case_values / volumes_m3
    mapped_values = np.empty(
        int(case_mesh.topology.index_map(case_mesh.topology.dim).size_global), dtype=float
    )
    mapped_values[mapping] = case_values
    if not np.all(np.isfinite(mapped_values)):
        findings.append(
            _finding(
                "handoff.spatial-normalization-invalid",
                "warning",
                f"Tally {selected.get('id')} normalization produced non-finite values. "
                "The preview keeps the uniform-per-volume plan.",
                "Review the source rate, scale, and per-volume choice.",
                path="spatial",
                category="sources",
            )
        )
        return None, findings
    score_token = _safe_checkpoint_token(score or "score")
    default_filename = f"openmc_source_{selected.get('id') or 0}_{score_token}.h5"
    filename = options.get("checkpointFilename") or default_filename
    backend = options.get("checkpointBackend")
    if backend is None:
        lowered = filename.lower()
        backend = "adios2" if lowered.endswith(".bp") else "h5py"
    extension = ".bp" if backend == "adios2" else ".h5"
    filename_path = Path(filename)
    if filename_path.suffix.lower() not in (".bp", ".h5"):
        filename = f"{filename_path.stem}{extension}"
    checkpoint_name = options.get("checkpointName") or f"openmc_source_{selected.get('id') or 0}"
    timestamp = options["checkpointTimestamp"]
    checkpoint = {
        "filename": filename,
        "name": checkpoint_name,
        "timestamp": timestamp,
        "backend": backend,
        "family": SPATIAL_CHECKPOINT_FAMILY,
        "order": SPATIAL_CHECKPOINT_ORDER,
        "meshId": case_mesh_id,
    }
    case_centroids = _case_centroids(case_mesh)
    stats = _spatial_stats(mapped_values, case_centroids, options["unit"])
    denominator = " / element volume [m^3]" if options["perVolume"] else ""
    formula = (
        f"value[{options['unit']}] = tally_mean[per source particle] "
        f"* sourceRate[{options['sourceRate']:g} 1/s] * scale[{options['scale']:g}]{denominator}"
    )
    spatial_result = {
        "requested": True,
        "applied": True,
        "tally": {
            "id": selected.get("id"),
            "name": selected.get("name"),
            "score": score,
            "scores": _tally_scores(tally),
        },
        "meshMatch": match,
        "normalization": {
            "sourceRate": options["sourceRate"],
            "scale": options["scale"],
            "perVolume": options["perVolume"],
            "unit": options["unit"],
            "formula": formula,
        },
        "field": stats,
        "checkpoint": checkpoint,
    }
    descriptor = {
        "id": 0,
        "kind": kind,
        "name": selected.get("name"),
        "volumeId": options.get("volumeId") or (volume_ids[0] if volume_ids else None),
        "value": None,
        "unit": options["unit"],
        "tallyId": selected.get("id"),
        "score": score,
        "spatial": "checkpoint-field",
        "source": "openmc-tally",
        "checkpoint": checkpoint,
    }
    if kind == "particle":
        descriptor["speciesId"] = options.get("speciesId") or species_id
    findings.append(
        _finding(
            "handoff.spatial-same-mesh",
            "info",
            f"Tally {selected.get('id')} mesh matches the case mesh: "
            f"{match.get('tallyElementCount')} cells, max centroid delta "
            f"{float(match.get('maxCentroidDistance', 0.0)):.3g} m "
            f"(tolerance {options['meshTolerance']:.3g} relative). The plan writes "
            f"DG0 checkpoint {filename!r} with {stats['elementCount']} element values.",
            "No fix needed; the field uses the case mesh cells without interpolation.",
            path=f"tallies.{selected.get('id')}",
            category="sources",
        )
    )
    findings.append(
        _finding(
            "handoff.spatial-normalization",
            "info",
            f"Spatial normalization: {formula}. Result unit: {options['unit']}.",
            "Verify the source rate and scale against the OpenMC run before applying.",
            path="spatial",
            category="sources",
        )
    )
    return {
        "descriptor": descriptor,
        "spatial": spatial_result,
        "mesh": case_mesh,
        "values": mapped_values,
    }, findings


def _load_project_tallies(request: dict[str, Any]) -> tuple[list[Any], list[dict[str, Any]]]:
    """Load tally definitions from a ``.nuke-openmc``-style project file."""
    tallies: list[Any] = []
    findings: list[dict[str, Any]] = []
    raw_path = request.get("openmcProjectPath")
    if not isinstance(raw_path, str) or not raw_path:
        return tallies, findings
    candidate = Path(raw_path).expanduser()
    if not candidate.is_file():
        findings.append(
            _finding(
                "handoff.project-missing",
                "error",
                f"OpenMC project file not found: {raw_path}",
                "Provide a readable openmcProjectPath or pass tally data directly.",
                path="openmcProjectPath",
                category="general",
            )
        )
        return tallies, findings
    try:
        data = json.loads(candidate.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        findings.append(
            _finding(
                "handoff.project-invalid",
                "error",
                f"Could not read OpenMC project file: {exc}",
                "Provide a readable openmcProjectPath or pass tally data directly.",
                path="openmcProjectPath",
                category="general",
            )
        )
        return tallies, findings
    state = data.get("state") if isinstance(data, dict) else None
    container = state if isinstance(state, dict) else data
    if isinstance(container, dict):
        raw = container.get("tallies") or container.get("tally")
        if isinstance(raw, list):
            tallies = [entry for entry in raw if isinstance(entry, dict)]
        elif isinstance(raw, dict):
            tallies = [raw]
        mesh_by_id: dict[int, dict[str, Any]] = {}
        raw_meshes = container.get("meshes")
        if isinstance(raw_meshes, list):
            for mesh_entry in raw_meshes:
                descriptor = _project_mesh_descriptor(mesh_entry)
                if descriptor is not None and isinstance(descriptor.get("id"), int):
                    mesh_by_id[descriptor["id"]] = descriptor
        for tally in tallies:
            if tally.get("mesh") is not None:
                continue
            for filter_entry in tally.get("filters") or []:
                if not isinstance(filter_entry, dict):
                    continue
                filter_type = str(_entry_get(filter_entry, "type", "kind", default="")).lower()
                if filter_type not in ("mesh", "meshfilter"):
                    continue
                mesh_id = _entry_get(filter_entry, "meshId", "mesh_id", "bins")
                if isinstance(mesh_id, list) and mesh_id:
                    mesh_id = mesh_id[0]
                if isinstance(mesh_id, int) and mesh_id in mesh_by_id:
                    tally["mesh"] = mesh_by_id[mesh_id]
                break
    if not tallies:
        findings.append(
            _finding(
                "handoff.no-tallies",
                "warning",
                "No openmc tallies found in the project file; source descriptors "
                "fall back to the tritium generation preset.",
                "Score flux or heating in the OpenMC project, or pass tally data directly.",
                path="openmcProjectPath",
                category="sources",
            )
        )
    return tallies, findings


def _load_statepoint_tallies(path_str: str) -> list[dict[str, Any]]:
    """Read tallies from an OpenMC statepoint (requires OpenMC)."""
    _require_deps()
    import openmc  # noqa: F401

    tallies: list[dict[str, Any]] = []
    with openmc.StatePoint(path_str) as statepoint:
        for tally_id, tally in statepoint.tallies.items():
            try:
                mean_raw = tally.mean
                mean = mean_raw.tolist() if hasattr(mean_raw, "tolist") else list(mean_raw)
            except Exception:  # noqa: BLE001
                mean = None
            filter_types: list[str] = []
            mesh_descriptor: dict[str, Any] | None = None
            mesh_filter_transformed = False
            try:
                for entry in tally.filters:
                    filter_types.append(type(entry).__name__.lower())
                    if type(entry).__name__ == "MeshFilter" and mesh_descriptor is None:
                        mesh_descriptor = _statepoint_mesh_descriptor(entry.mesh)
                        translation = getattr(entry, "translation", None)
                        rotation = getattr(entry, "rotation", None)
                        if translation is not None and np.any(
                            np.abs(np.asarray(translation, dtype=float)) > 0
                        ):
                            mesh_filter_transformed = True
                        if rotation is not None and not np.allclose(
                            np.asarray(rotation, dtype=float), np.eye(3)
                        ):
                            mesh_filter_transformed = True
            except Exception:  # noqa: BLE001
                pass
            tally_entry: dict[str, Any] = {
                "id": int(tally_id),
                "name": str(getattr(tally, "name", "") or f"tally_{tally_id}"),
                "scores": [str(score) for score in tally.scores],
                "mean": mean,
                "filters": [{"type": name} for name in filter_types],
            }
            if mesh_descriptor is not None:
                tally_entry["mesh"] = mesh_descriptor
            if mesh_filter_transformed:
                tally_entry["meshFilterTransformed"] = True
            tallies.append(tally_entry)
    return tallies


def _synthetic_tally(filter_entry: Any) -> dict[str, Any] | None:
    if not isinstance(filter_entry, dict):
        return None
    score = _entry_get(filter_entry, "score", default="flux")
    synthetic: dict[str, Any] = {
        "id": _entry_get(filter_entry, "tallyId", "tally_id", "id", default=0),
        "name": _entry_get(filter_entry, "name", default="handoff_tally"),
        "scores": [score] if isinstance(score, str) else score,
        "mean": _entry_get(filter_entry, "value", "mean"),
        "volumeId": _entry_get(filter_entry, "volumeId", "volume_id", "volume"),
    }
    return synthetic


def _collect_tallies(request: dict[str, Any]) -> tuple[list[Any], list[dict[str, Any]]]:
    tallies: list[Any] = []
    findings: list[dict[str, Any]] = []
    for key in ("tallies", "tallyData"):
        raw = request.get(key)
        if isinstance(raw, list):
            tallies.extend(entry for entry in raw if isinstance(entry, dict))
    tally_filter = request.get("tallyFilter") or request.get("tally_filter")
    if tally_filter is not None:
        filters = tally_filter if isinstance(tally_filter, list) else [tally_filter]
        for entry in filters:
            synthetic = _synthetic_tally(entry)
            if synthetic is not None:
                tallies.append(synthetic)
    if not tallies:
        project_tallies, project_findings = _load_project_tallies(request)
        tallies.extend(project_tallies)
        findings.extend(project_findings)
    statepoint = request.get("openmcStatepointPath") or request.get("statepointPath")
    if isinstance(statepoint, str) and statepoint:
        statepoint_tallies = _load_statepoint_tallies(statepoint)
        tallies.extend(statepoint_tallies)
    return tallies, findings


def _checkpoint_plan(
    request: dict[str, Any], state: dict[str, Any]
) -> tuple[str | None, dict[str, Any] | None, list[dict[str, Any]]]:
    """Plan the ``model.temperature`` checkpoint import."""
    findings: list[dict[str, Any]] = []
    checkpoint = request.get("checkpoint")
    if not checkpoint and _entries(state, "temperature"):
        for entry in _entries(state, "temperature"):
            if str(_entry_get(entry, "kind", "type", "class", default="")).lower() == "checkpoint":
                checkpoint = {
                    "filename": _entry_get(entry, "file", "filename", "checkpointFile"),
                    "name": _entry_get(entry, "checkpointName", "name", default="f"),
                    "timestamp": _entry_get(entry, "checkpointTimestamp", "timestamp"),
                    "backend": _entry_get(entry, "checkpointBackend", "backend"),
                    "family": _entry_get(entry, "checkpointFamily", "family"),
                    "order": _entry_get(entry, "checkpointOrder", "order"),
                    "meshId": _entry_get(entry, "checkpointMeshId", "meshId"),
                }
                break
    if not isinstance(checkpoint, dict):
        return None, None, findings
    filename = checkpoint.get("filename") or checkpoint.get("file") or ""
    name = checkpoint.get("name") or "f"
    timestamp = checkpoint.get("timestamp", 0)
    timestamp_value = float(timestamp) if isinstance(timestamp, (int, float)) else 0.0
    backend = checkpoint.get("backend") or checkpoint.get("checkpointBackend")
    mesh_id = checkpoint.get("meshId") or checkpoint.get("checkpointMeshId")
    mesh_text = _mesh_id(state)
    if mesh_id is not None and mesh_text is not None and mesh_id != mesh_text:
        findings.append(
            _finding(
                "handoff.temperature-mesh-mismatch",
                "error",
                "Checkpoint temperature import mesh mismatch: checkpoint meshId "
                f"{mesh_id} does not equal case meshId {mesh_text}. "
                "Checkpoint temperature path: heat solution --(f, checkpoint)--> "
                "model.temperature on the same Mesh "
                "(model.temperature = F.read_function_from_file(..., mesh=mesh.mesh)); "
                "restarting on another mesh needs "
                "F.read_function_from_file(..., mesh=new_mesh.mesh) interpolation.",
                "Set the checkpoint meshId to the case meshId, or pass mesh= "
                "interpolation for a deliberate mesh change.",
                path="temperature",
                category="temperature",
            )
        )
    else:
        findings.append(
            _finding(
                "handoff.temperature-same-mesh",
                "info",
                "Checkpoint temperature import is planned on the same Mesh: "
                "model.temperature = F.read_function_from_file(filename=..., "
                "name='f', timestamp=..., backend=...) reuses the case mesh. "
                "A different mesh needs mesh= interpolation.",
                "No fix needed; keep the case mesh and the checkpoint mesh aligned.",
                path="temperature",
                category="temperature",
            )
        )
    parts = [
        f"filename={str(filename)!r}",
        f"name={str(name)!r}",
        f"timestamp={timestamp_value!r}",
    ]
    family = checkpoint.get("family") or checkpoint.get("checkpointFamily")
    if isinstance(family, str) and family:
        parts.append(f"family={family!r}")
    order = checkpoint.get("order") or checkpoint.get("checkpointOrder")
    if isinstance(order, int) and not isinstance(order, bool):
        parts.append(f"order={order}")
    if backend:
        parts.append(f"backend={str(backend)!r}")
    line = f"model.temperature = F.read_function_from_file({', '.join(parts)})"
    patch_dict: dict[str, Any] = {
        "filename": str(filename),
        "name": str(name),
        "timestamp": timestamp_value,
        "meshId": mesh_id,
    }
    if backend:
        patch_dict["backend"] = backend
    return line, patch_dict, findings


def _checkpoint_code(checkpoint: dict[str, Any]) -> str:
    parts = [
        f"filename={str(checkpoint.get('filename', ''))!r}",
        f"name={str(checkpoint.get('name', 'f'))!r}",
        f"timestamp={float(checkpoint.get('timestamp', 0.0))!r}",
    ]
    family = checkpoint.get("family")
    if isinstance(family, str) and family:
        parts.append(f"family={family!r}")
    order = checkpoint.get("order")
    if isinstance(order, int) and not isinstance(order, bool):
        parts.append(f"order={order}")
    mesh_id = checkpoint.get("meshId")
    if isinstance(mesh_id, int) and not isinstance(mesh_id, bool):
        parts.append(f"mesh=mesh_{mesh_id}.mesh")
    backend = checkpoint.get("backend")
    if isinstance(backend, str) and backend:
        parts.append(f"backend={backend!r}")
    return f"F.read_function_from_file({', '.join(parts)})"


def _descriptor_code(state: dict[str, Any], descriptor: dict[str, Any], index: int) -> str:
    volume = descriptor.get("volumeId")
    volume_var = f"vol_{volume}" if isinstance(volume, int) else "None"
    checkpoint = descriptor.get("checkpoint")
    if isinstance(checkpoint, dict) and checkpoint.get("filename"):
        value_code = _checkpoint_code(checkpoint)
    else:
        value = descriptor.get("value")
        value_code = (
            repr(value) if isinstance(value, (int, float)) else "0.0  # tally value missing"
        )
    if descriptor.get("kind") == "heat":
        return f"handoff_heat_{index} = F.HeatSource(value={value_code}, volume={volume_var})"
    species_var = _species_var(state, descriptor.get("speciesId"))
    return (
        f"handoff_source_{index} = F.ParticleSource(value={value_code}, "
        f"volume={volume_var}, species={species_var})"
    )


def preview_handoff(request: dict[str, Any]) -> dict[str, Any]:
    """Preview the OpenMC-to-source handoff without writing anything."""
    state, error = _resolve_state(request)
    if error is not None:
        return {
            "success": False,
            "error": error,
            "findings": [_finding("state.missing", "error", error, "Provide the state object.")],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    if not isinstance(state, dict):
        return {
            "success": False,
            "error": "Case state must be a JSON object.",
            "findings": [
                _finding(
                    "state.missing",
                    "error",
                    "Case state must be a JSON object.",
                    "Provide the state object.",
                )
            ],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    _print_progress("Previewing OpenMC handoff")
    try:
        tallies, findings = _collect_tallies(request)
    except RuntimeError as exc:
        return {
            "success": False,
            "error": str(exc),
            "findings": [
                _finding(
                    "handoff.no-openmc",
                    "error",
                    str(exc),
                    "Install openmc or pass tally data directly.",
                )
            ],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    volume_ids = _volume_ids(state)
    species_id = _first_species_id(state)
    if not volume_ids:
        findings.append(
            _finding(
                "handoff.no-volume",
                "error",
                "No volume subdomains in the case state; source descriptors have no target.",
                "Add a volume subdomain for the OpenMC target region.",
                path="subdomains",
                category="sources",
            )
        )
    mesh_tallies = _mesh_tally_entries(tallies)
    mesh_tally_summary = [
        {key: value for key, value in entry.items() if key != "mesh"} for entry in mesh_tallies
    ]
    requested_mode = str(request.get("mode", MODE_UNIFORM)).strip().lower()
    if requested_mode not in (MODE_UNIFORM, MODE_SPATIAL):
        findings.append(
            _finding(
                "handoff.mode-invalid",
                "error",
                f"Unknown handoff mode {requested_mode!r}; use uniform or spatial.",
                "Choose Uniform per volume or Spatial (same mesh).",
                path="mode",
                category="sources",
            )
        )
        requested_mode = MODE_UNIFORM
    descriptors: list[dict[str, Any]] = []
    spatial_result: dict[str, Any] | None = None
    actual_mode = requested_mode
    if requested_mode == MODE_SPATIAL:
        spatial_plan, spatial_findings = _spatial_plan(
            request, state, tallies, volume_ids, species_id
        )
        findings.extend(spatial_findings)
        if spatial_plan is not None:
            descriptors = [spatial_plan["descriptor"]]
            spatial_result = spatial_plan["spatial"]
            if request.get("includeTritiumPreset", True):
                findings.append(
                    _finding(
                        "handoff.spatial-preset-skipped",
                        "warning",
                        "The tritium generation preset was not added: the spatial field is "
                        "the source for this handoff. Add a uniform preset separately if the "
                        "case still needs one.",
                        "Review the Sources & ICs tab after applying.",
                        path="sources",
                        category="sources",
                    )
                )
        else:
            actual_mode = MODE_UNIFORM
            reason = next(
                (
                    str(finding.get("message"))
                    for finding in reversed(spatial_findings)
                    if finding.get("severity") == "warning"
                ),
                "the spatial import could not be proven",
            )
            spatial_result = {"requested": True, "applied": False, "reason": reason}
    if actual_mode == MODE_UNIFORM:
        for tally in tallies:
            mapped, tally_findings = _tally_to_descriptors(tally, state, volume_ids, species_id)
            descriptors.extend(mapped)
            findings.extend(tally_findings)
        include_preset = request.get("includeTritiumPreset", True)
        if include_preset:
            descriptors.append(
                {
                    "id": 0,
                    "kind": "particle",
                    "name": TRITIUM_PRESET_NAME,
                    "volumeId": volume_ids[0] if volume_ids else None,
                    "speciesId": species_id,
                    "value": TRITIUM_PRESET_RATE_ATOMS_M3_S,
                    "unit": "atoms/m^3/s",
                    "tallyId": None,
                    "score": None,
                    "spatial": "uniform-per-volume",
                    "source": "tritium-preset",
                }
            )
            findings.append(
                _finding(
                    "handoff.tritium-preset",
                    "info",
                    "Tritium generation preset added "
                    f"({TRITIUM_PRESET_RATE_ATOMS_M3_S!r} atoms/m^3/s on the first volume). "
                    "Scale it to the blanket breeding rate for the target region.",
                    "Scale the preset to the design breeding rate before running.",
                    path="sources",
                    category="sources",
                )
            )
    if not tallies:
        findings.append(
            _finding(
                "handoff.no-tallies",
                "info",
                "No OpenMC tallies were mapped; only the tritium generation preset is in the plan.",
                "Pass tally data, an OpenMC project path, or a statepoint path.",
                path="tallies",
                category="sources",
            )
        )
    temperature_line, temperature_patch, temperature_findings = _checkpoint_plan(request, state)
    findings.extend(temperature_findings)
    next_id = 1
    for descriptor in descriptors:
        descriptor["id"] = next_id
        next_id += 1
    lines: list[str] = [PATCH_MARKER]
    if actual_mode == MODE_SPATIAL:
        lines.append("# OpenMC mesh tally mapped onto a same-mesh DG0 checkpoint source field")
    else:
        lines.append("# OpenMC tallies mapped onto ParticleSource/HeatSource value descriptors")
        lines.append(
            "# (uniform per volume; Spatial (same mesh) writes a DG0 checkpoint source field)."
        )
    lines.append("import festim as F")
    for index, descriptor in enumerate(descriptors, start=1):
        lines.append(_descriptor_code(state, descriptor, index))
    if temperature_line is not None:
        lines.append(temperature_line)
    model_py_patch = "\n".join(lines) + "\n"
    success = all(finding.get("severity") != "error" for finding in findings)
    result: dict[str, Any] = {
        "success": success,
        "mode": actual_mode,
        "findings": findings,
        "modelPyPatch": model_py_patch,
        "sourceDescriptors": descriptors,
        "meshTallies": mesh_tally_summary,
        "changedPaths": [],
    }
    if spatial_result is not None:
        result["spatial"] = spatial_result
    if temperature_patch is not None:
        result["temperaturePatch"] = temperature_patch
    return result


def _patched_state(
    state: dict[str, Any],
    descriptors: list[dict[str, Any]],
    temperature_patch: dict[str, Any] | None,
) -> dict[str, Any]:
    updated = copy.deepcopy(state)
    sources = updated.get("sources")
    if not isinstance(sources, list):
        sources = []
        updated["sources"] = sources
    used_ids = {entry.get("id") for entry in sources if isinstance(entry, dict)}
    next_source_id = (max([i for i in used_ids if isinstance(i, int)], default=0)) + 1
    for descriptor in descriptors:
        entry: dict[str, Any] = {
            "id": next_source_id,
            "kind": descriptor.get("kind", "particle"),
            "name": descriptor.get("name") or "openmc_handoff_source",
            "volumeId": descriptor.get("volumeId"),
        }
        checkpoint = descriptor.get("checkpoint")
        if isinstance(checkpoint, dict) and checkpoint.get("filename"):
            entry["checkpoint"] = dict(checkpoint)
        else:
            entry["value"] = descriptor.get("value")
        if descriptor.get("kind") == "particle":
            entry["speciesId"] = descriptor.get("speciesId")
        sources.append(entry)
        next_source_id += 1
    if temperature_patch is not None:
        temperature: dict[str, Any] = {
            "id": 1,
            "kind": "checkpoint",
            "file": temperature_patch.get("filename", ""),
            "checkpointName": temperature_patch.get("name", "f"),
            "checkpointTimestamp": temperature_patch.get("timestamp", 0),
            "checkpointMeshId": temperature_patch.get("meshId"),
        }
        if temperature_patch.get("backend"):
            temperature["checkpointBackend"] = temperature_patch["backend"]
        existing = updated.get("temperature")
        if isinstance(existing, list) and existing:
            existing[0] = temperature
        else:
            updated["temperature"] = [temperature]
    metadata = updated.get("metadata") if isinstance(updated.get("metadata"), dict) else {}
    import datetime

    metadata["modified"] = datetime.datetime.now(datetime.UTC).isoformat()
    updated["metadata"] = metadata
    return updated


def _write_spatial_checkpoint(
    request: dict[str, Any], state: dict[str, Any]
) -> tuple[Path | None, str | None]:
    """Write the same-mesh DG0 checkpoint described by a spatial preview."""
    if not HAS_DOLFINX or not HAS_NUMPY:
        return None, "dolfinx and io4dolfinx are required to write a spatial checkpoint."
    working_raw = request.get("workingDirectory") or request.get("working_directory")
    if not isinstance(working_raw, str) or not working_raw:
        return None, "Request must include a 'workingDirectory' path."
    working_dir = Path(working_raw).expanduser().resolve()
    try:
        tallies, _ = _collect_tallies(request)
    except RuntimeError as exc:
        return None, str(exc)
    volume_ids = _volume_ids(state)
    species_id = _first_species_id(state)
    plan, plan_findings = _spatial_plan(request, state, tallies, volume_ids, species_id)
    if plan is None:
        reason = next(
            (
                str(finding.get("message"))
                for finding in reversed(plan_findings)
                if finding.get("severity") in ("error", "warning")
            ),
            "the spatial import could not be proven",
        )
        return None, reason
    checkpoint = plan["descriptor"].get("checkpoint")
    if not isinstance(checkpoint, dict):
        return None, "The spatial plan carries no checkpoint descriptor."
    mesh = plan["mesh"]
    values = np.asarray(plan["values"], dtype=float)
    space = fem.functionspace(mesh, (SPATIAL_CHECKPOINT_FAMILY, SPATIAL_CHECKPOINT_ORDER))
    function = fem.Function(space, name=str(checkpoint.get("name", "openmc_source")))
    if function.x.array.size != values.size:
        return None, (
            f"DG0 checkpoint has {function.x.array.size} dofs for {values.size} mesh values."
        )
    function.x.array[:] = values
    path = working_dir / str(checkpoint["filename"])
    path.parent.mkdir(parents=True, exist_ok=True)
    backend = str(checkpoint.get("backend") or "h5py")
    try:
        io4dolfinx.write_mesh(str(path), mesh, backend=backend, mode=io4dolfinx.FileMode.write)
        io4dolfinx.write_function(
            str(path),
            function,
            time=float(checkpoint.get("timestamp", 0.0)),
            name=str(checkpoint.get("name", "openmc_source")),
            backend=backend,
            mode=io4dolfinx.FileMode.append,
        )
    except Exception as exc:  # noqa: BLE001
        return None, f"Could not write the spatial checkpoint: {exc}"
    return path, None


def apply_handoff(request: dict[str, Any]) -> dict[str, Any]:
    """Apply the handoff plan declare-only (writes files, never runs FESTIM)."""
    state, error = _resolve_state(request)
    if error is not None:
        return {
            "success": False,
            "error": error,
            "findings": [_finding("state.missing", "error", error, "Provide the state object.")],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    if not isinstance(state, dict):
        return {
            "success": False,
            "error": "Case state must be a JSON object.",
            "findings": [
                _finding(
                    "state.missing",
                    "error",
                    "Case state must be a JSON object.",
                    "Provide the state object.",
                )
            ],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    working_dir_raw = request.get("workingDirectory") or request.get("working_directory")
    if not isinstance(working_dir_raw, str) or not working_dir_raw:
        return {
            "success": False,
            "error": "Request must include a 'workingDirectory' path.",
            "findings": [
                _finding(
                    "handoff.no-working-directory",
                    "error",
                    "Request must include a 'workingDirectory' path.",
                    "Provide the directory that owns model.py and the project copy.",
                    path="workingDirectory",
                    category="general",
                )
            ],
            "modelPyPatch": "",
            "changedPaths": [],
        }
    _print_progress("Applying OpenMC handoff")
    preview = preview_handoff(request)
    if not preview.get("success"):
        return {
            "success": False,
            "error": preview.get("error", "OpenMC handoff preview failed."),
            "findings": preview.get("findings", []),
            "modelPyPatch": preview.get("modelPyPatch", ""),
            "changedPaths": [],
        }
    working_dir = Path(working_dir_raw).expanduser().resolve()
    working_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_path: Path | None = None
    spatial = preview.get("spatial") if isinstance(preview.get("spatial"), dict) else {}
    if preview.get("mode") == MODE_SPATIAL and spatial.get("applied") is True:
        checkpoint_path, checkpoint_error = _write_spatial_checkpoint(request, state)
        if checkpoint_error is not None or checkpoint_path is None:
            return {
                "success": False,
                "error": checkpoint_error or "Could not write the spatial checkpoint.",
                "findings": preview.get("findings", []),
                "modelPyPatch": preview.get("modelPyPatch", ""),
                "changedPaths": [],
            }
    patch = str(preview.get("modelPyPatch", ""))
    model_py_path = working_dir / "model.py"
    try:
        if model_py_path.is_file():
            text = model_py_path.read_text(encoding="utf-8")
            marker = text.find(PATCH_MARKER)
            if marker != -1:
                text = text[:marker].rstrip("\n") + "\n\n"
            model_py_path.write_text(text + patch, encoding="utf-8")
        else:
            model_py_path.write_text(patch, encoding="utf-8")
    except OSError as exc:
        return {
            "success": False,
            "error": f"Could not write model.py: {exc}",
            "findings": preview.get("findings", []),
            "modelPyPatch": patch,
            "changedPaths": [],
        }
    updated = _patched_state(
        state,
        list(preview.get("sourceDescriptors", [])),
        preview.get("temperaturePatch"),
    )
    project_raw = request.get("projectPath") or request.get("projectFilePath")
    if isinstance(project_raw, str) and project_raw:
        stem = Path(project_raw).stem or "festim"
    else:
        metadata = state.get("metadata") if isinstance(state.get("metadata"), dict) else {}
        raw_name = str(metadata.get("name") or "festim")
        stem = _sanitize_var(raw_name, "festim")
    project_copy_path = working_dir / f"{stem}.patched.nuke-festim"
    try:
        project_copy_path.write_text(
            json.dumps({"version": "0.1.0", "state": updated}, indent=2),
            encoding="utf-8",
        )
    except OSError as exc:
        written = [str(model_py_path)]
        if checkpoint_path is not None:
            written.append(str(checkpoint_path))
        return {
            "success": False,
            "error": f"Could not write patched project file: {exc}",
            "findings": preview.get("findings", []),
            "modelPyPatch": patch,
            "changedPaths": written,
        }
    changed_paths = [str(model_py_path)]
    if checkpoint_path is not None:
        changed_paths.append(str(checkpoint_path))
    changed_paths.append(str(project_copy_path))
    result: dict[str, Any] = {
        "success": True,
        "mode": preview.get("mode", MODE_UNIFORM),
        "findings": preview.get("findings", []),
        "modelPyPatch": patch,
        "sourceDescriptors": preview.get("sourceDescriptors", []),
        "state": updated,
        "changedPaths": changed_paths,
    }
    if isinstance(preview.get("spatial"), dict):
        result["spatial"] = preview["spatial"]
    if isinstance(preview.get("meshTallies"), list):
        result["meshTallies"] = preview["meshTallies"]
    return result


_PREVIEW_OPERATIONS = {"preview", "previewOpenMcHandoff", "preview_handoff"}
_APPLY_OPERATIONS = {"apply", "applyOpenMcHandoff", "apply_handoff"}


def main() -> int:
    """CLI entry point: read a JSON request file and dispatch on operation."""
    parser = argparse.ArgumentParser(description="OpenMC handoff driver for festim-studio.")
    parser.add_argument("--request", required=True, help="Path to JSON request file.")
    args = parser.parse_args()

    request_path = Path(args.request).resolve()
    try:
        with open(request_path, encoding="utf-8") as handle:
            file_request = json.load(handle)
    except Exception as exc:  # noqa: BLE001
        print(
            json.dumps({"success": False, "error": str(exc), "traceback": traceback.format_exc()})
        )
        return 1
    if not isinstance(file_request, dict):
        print(json.dumps({"success": False, "error": "Request file must contain a JSON object."}))
        return 1

    operation = str(file_request.get("operation", "preview"))
    try:
        if operation in _PREVIEW_OPERATIONS:
            result = preview_handoff(file_request)
        elif operation in _APPLY_OPERATIONS:
            result = apply_handoff(file_request)
        else:
            result = {"success": False, "error": f"Unknown operation: {operation}"}
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        result = {"success": False, "error": str(exc), "traceback": traceback.format_exc()}

    print(json.dumps(result))
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
