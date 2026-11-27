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

Maps OpenMC tally results onto FESTIM source-field value descriptors
(uniform-per-volume first; spatially resolved mesh fields are a follow-up),
plans a checkpoint temperature import into ``model.temperature``, and applies
the plan declare-only (text writes, never solver execution).

Progress and diagnostics are emitted on stderr; exactly one JSON object is
printed on stdout. Heavy OpenMC imports are probed lazily so the module stays
importable and structurally testable without them. Cheap validation (``state``
presence) runs before any dependency gate so minimal-profile errors are
profile-independent. This driver never imports ``festim_service`` and is
never imported by it; it is a separate driver like ``run_r2s.py``.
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

PATCH_MARKER = "# --- OpenMC handoff patch (festim-studio) ---"
TRITIUM_PRESET_RATE_ATOMS_M3_S = 1.0e18
TRITIUM_PRESET_NAME = "tritium_generation_preset"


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
    if isinstance(raw, list) and raw:
        numbers = [
            float(item)
            for item in raw
            if isinstance(item, (int, float)) and not isinstance(item, bool)
        ]
        if numbers:
            return sum(numbers) / len(numbers)
    return None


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
    if "mesh" in filter_types:
        findings.append(
            _finding(
                "handoff.mesh-filter",
                "info",
                f"Tally {tally_id or name} uses a mesh filter; preview keeps the "
                "uniform-per-volume mean. Spatially resolved .h5 field import is a "
                "follow-up step.",
                "Use the per-volume mean now, or import the mesh field later.",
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
            try:
                for entry in tally.filters:
                    filter_types.append(type(entry).__name__.lower())
            except Exception:  # noqa: BLE001
                pass
            tallies.append(
                {
                    "id": int(tally_id),
                    "name": str(getattr(tally, "name", "") or f"tally_{tally_id}"),
                    "scores": [str(score) for score in tally.scores],
                    "mean": mean,
                    "filters": [{"type": name} for name in filter_types],
                }
            )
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


def _descriptor_code(state: dict[str, Any], descriptor: dict[str, Any], index: int) -> str:
    volume = descriptor.get("volumeId")
    volume_var = f"vol_{volume}" if isinstance(volume, int) else "None"
    value = descriptor.get("value")
    value_code = repr(value) if isinstance(value, (int, float)) else "0.0  # tally value missing"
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
    descriptors: list[dict[str, Any]] = []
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
    lines: list[str] = [
        PATCH_MARKER,
        "# OpenMC tallies mapped onto ParticleSource/HeatSource value descriptors",
        "# (uniform-per-volume first; spatially resolved .h5 fields are a follow-up).",
        "import festim as F",
    ]
    for index, descriptor in enumerate(descriptors, start=1):
        lines.append(_descriptor_code(state, descriptor, index))
    if temperature_line is not None:
        lines.append(temperature_line)
    model_py_patch = "\n".join(lines) + "\n"
    success = all(finding.get("severity") != "error" for finding in findings)
    result: dict[str, Any] = {
        "success": success,
        "findings": findings,
        "modelPyPatch": model_py_patch,
        "sourceDescriptors": descriptors,
        "changedPaths": [],
    }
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
            "value": descriptor.get("value"),
        }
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
        return {
            "success": False,
            "error": f"Could not write patched project file: {exc}",
            "findings": preview.get("findings", []),
            "modelPyPatch": patch,
            "changedPaths": [str(model_py_path)],
        }
    return {
        "success": True,
        "findings": preview.get("findings", []),
        "modelPyPatch": patch,
        "sourceDescriptors": preview.get("sourceDescriptors", []),
        "state": updated,
        "changedPaths": [str(model_py_path), str(project_copy_path)],
    }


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
