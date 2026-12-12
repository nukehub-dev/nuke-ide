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
"""OpenFOAM-to-FESTIM same-mesh CFD field handoff driver.

``inspect`` reads the case metadata (times, regions, fields, cell type/count,
boundary patches) without writing anything. ``preview`` validates the field
mapping, the target material/species, the diffusivity options, and the target
mesh rule, then computes field ranges on the CFD mesh without writing files.
``apply`` revalidates the whole request, writes a volume/facet XDMF pair plus
one HDF5 checkpoint, and returns the updated FESTIM state that wires the
imported velocity, temperature, source, and CFD-derived diffusivity into the
case.

Heavy dependencies (``foam2dolfinx``, ``dolfinx``/``io4dolfinx``, ``pyvista``)
are probed lazily so the module stays importable and structurally testable
without them. Cheap request/state validation runs before any dependency gate,
so minimal-profile errors are profile-independent. Progress and diagnostics
print on stderr; stdout carries exactly one JSON object. This driver never
runs FESTIM, never writes ``model.py``, and never saves the project.
"""

from __future__ import annotations

import argparse
import contextlib
import copy
import json
import os
import re
import shutil
import sys
import tempfile
import traceback
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

try:
    import numpy as np

    HAS_NUMPY = True
except ImportError:
    np = None  # type: ignore[assignment]
    HAS_NUMPY = False

# Optional heavy dependency; only reading a case gates on it.
try:
    import foam2dolfinx  # noqa: F401

    HAS_FOAM2DOLFINX = True
except ImportError:
    HAS_FOAM2DOLFINX = False

# dolfinx/io4dolfinx/xdmf are needed to read fields and write the artifacts.
try:
    import basix.ufl
    import dolfinx
    import dolfinx.cpp.mesh as _cpp_mesh
    import io4dolfinx
    from dolfinx import fem
    from dolfinx.io import XDMFFile
    from dolfinx.mesh import meshtags
    from mpi4py import MPI

    HAS_DOLFINX = True
    DOLFINX_VERSION = str(getattr(dolfinx, "__version__", "") or "")
except ImportError:
    HAS_DOLFINX = False
    DOLFINX_VERSION = ""

FOAM2DOLFINX_INSTALL_HINT = "pip install 'foam2dolfinx>=1.1,<1.2'"
MINIMUM_DOLFINX_VERSION = (0, 9)
CHECKPOINT_BACKEND = "h5py"
CHECKPOINT_TIMESTAMP = 0.0
MESH_NAME = "mesh"
MESHTAGS_NAME = "mesh_tags"
# FESTIM's Boltzmann constant in eV/K.
BOLTZMANN_EV_PER_K = 8.6173303e-05
SUPPORTED_CELL_TYPES = {12: "hexahedron", 10: "tetrahedron"}
DEFAULT_CELL_TYPE_ID = 12
MESH_ORDER_ATTEMPTS = 4
# Dof-coordinate identity check for the index-copy fallback in
# ``_interpolate_to``: coordinates are compared dof-by-dof, so a tolerance far
# below any mesh spacing (rtol 1e-9, atol 1e-12 m) accepts only a true
# same-ordering copy.
DOF_COORDINATE_RTOL = 1e-9
DOF_COORDINATE_ATOL = 1e-12
VELOCITY_CHECKPOINT_NAME = "U"
TEMPERATURE_CHECKPOINT_NAME = "T"
NUT_CHECKPOINT_NAME = "nut"
DIFFUSIVITY_CHECKPOINT_NAME = "D_eff"

_OVERLAY_DIR_NAME = "festim-overlay"
_OVERLAY_MARKER_NAME = "source.foam"

_INSPECT_OPERATIONS = {"inspect", "inspectCfdCase", "inspect_cfd_case"}
_PREVIEW_OPERATIONS = {"preview", "previewCfdHandoff", "preview_cfd_handoff"}
_APPLY_OPERATIONS = {"apply", "applyCfdHandoff", "apply_cfd_handoff"}


class CfdFailure(Exception):
    """Fatal handoff failure carrying structured findings."""

    def __init__(self, findings: list[dict[str, Any]]):
        super().__init__(_first_error(findings) or "CFD handoff failed.")
        self.findings = findings


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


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


def _first_error(findings: list[dict[str, Any]]) -> str | None:
    for finding in findings:
        if finding.get("severity") == "error":
            return str(finding.get("message") or "CFD handoff failed.")
    return None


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


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_positive_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _finite(value: Any) -> float | None:
    if not _is_number(value):
        return None
    result = float(value)
    if result != result or result in (float("inf"), float("-inf")):
        return None
    return result


def _sanitize_token(value: str, fallback: str) -> str:
    token = re.sub(r"[^A-Za-z0-9_.-]", "_", value.strip())
    return token or fallback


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


def _project_directory(request: dict[str, Any]) -> Path:
    raw = request.get("projectPath") or request.get("projectFilePath")
    if isinstance(raw, str) and raw:
        return Path(raw).expanduser().resolve().parent
    raw = request.get("workingDirectory") or request.get("working_directory")
    if isinstance(raw, str) and raw:
        return Path(raw).expanduser().resolve()
    return Path.cwd().resolve()


def _working_directory(request: dict[str, Any]) -> Path:
    raw = request.get("workingDirectory") or request.get("working_directory")
    if isinstance(raw, str) and raw:
        return Path(raw).expanduser().resolve()
    return _project_directory(request)


def _state_path(path: Path, project_dir: Path) -> str:
    """Store paths relative to the project directory whenever possible."""
    resolved = path.expanduser().resolve()
    try:
        return os.path.relpath(resolved, project_dir).replace(os.sep, "/")
    except ValueError:
        return str(resolved)


def _project_stem(request: dict[str, Any], state: dict[str, Any]) -> str:
    raw = request.get("projectPath") or request.get("projectFilePath")
    if isinstance(raw, str) and raw:
        stem = Path(raw).stem
        if stem:
            return _sanitize_token(stem, "festim")
    metadata = state.get("metadata") if isinstance(state.get("metadata"), dict) else {}
    name = metadata.get("name") if isinstance(metadata, dict) else None
    if isinstance(name, str) and name.strip():
        return _sanitize_token(name, "festim")
    return "festim"


def _foam_path(request: dict[str, Any], project_dir: Path) -> Path:
    raw = request.get("foamFile")
    if not isinstance(raw, str) or not raw.strip():
        return Path()
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        candidate = project_dir / candidate
    return candidate.resolve()


def _remove_consumed_festim_overlay(foam_path: Path) -> bool:
    """Remove the OpenFOAM overlay a successful apply consumed, best-effort.

    Only a ``festim-overlay/source.foam`` marker whose resolved parent is the
    overlay directory itself, holding nothing but symlinks plus the marker
    regular file, is removed. Entries are unlinked without following them;
    non-overlay or mixed-content directories are refused and left untouched.
    """
    try:
        if not foam_path or foam_path.name != _OVERLAY_MARKER_NAME:
            return False
        overlay = foam_path.parent
        if overlay.name != _OVERLAY_DIR_NAME or overlay.is_symlink() or not overlay.is_dir():
            return False
        marker = overlay / _OVERLAY_MARKER_NAME
        if marker.is_symlink() or not marker.is_file():
            return False
        # The consumed marker must resolve inside the expected overlay dir.
        if marker.resolve() != overlay.resolve() / _OVERLAY_MARKER_NAME:
            return False
        entries = list(overlay.iterdir())
        for entry in entries:
            if entry.is_symlink():
                continue
            if entry.name == _OVERLAY_MARKER_NAME and entry.is_file():
                continue
            return False
        for entry in entries:
            entry.unlink()
        overlay.rmdir()
    except OSError:
        return False
    return True


def _validate_request_shape(
    request: dict[str, Any],
    project_dir: Path,
    require_state: bool,
    require_mapping: bool,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Cheap validation that never imports a heavy dependency."""
    findings: list[dict[str, Any]] = []
    state: dict[str, Any] | None = None
    if require_state:
        resolved, error = _resolve_state(request)
        if error is not None:
            findings.append(
                _finding(
                    "cfd.missing-state",
                    "error",
                    error,
                    "Pass the active FESTIM case state with the request.",
                    path="state",
                )
            )
        elif not isinstance(resolved, dict) or not resolved:
            findings.append(
                _finding(
                    "cfd.missing-state",
                    "error",
                    "The case state must be a non-empty JSON object.",
                    "Pass the active FESTIM case state with the request.",
                    path="state",
                )
            )
        else:
            state = resolved

    foam = _foam_path(request, project_dir)
    if not request.get("foamFile"):
        findings.append(
            _finding(
                "cfd.missing-path",
                "error",
                "No OpenFOAM case was selected.",
                "Pick the case `.foam` marker file.",
                path="foamFile",
            )
        )
    elif not foam.is_file():
        findings.append(
            _finding(
                "cfd.missing-path",
                "error",
                f"The OpenFOAM case file does not exist: {foam}",
                "Pick an existing `.foam` case marker file.",
                path="foamFile",
            )
        )

    raw_time = request.get("sourceTime")
    if raw_time is not None:
        source_time = _finite(raw_time)
        if source_time is None or source_time < 0:
            findings.append(
                _finding(
                    "cfd.invalid-source-time",
                    "error",
                    "The source time must be a finite number >= 0.",
                    "Pick one of the case times.",
                    path="sourceTime",
                )
            )

    raw_region = request.get("region")
    if raw_region is not None and (not isinstance(raw_region, str) or not raw_region.strip()):
        findings.append(
            _finding(
                "cfd.region-not-found",
                "error",
                "The OpenFOAM region must be a non-empty name.",
                "Pick a region reported by the case inspection.",
                path="region",
            )
        )

    if not require_mapping:
        return state, findings

    fields = request.get("fields")
    if not isinstance(fields, dict):
        findings.append(
            _finding(
                "cfd.invalid-fields",
                "error",
                "The request must map the velocity, temperature, and turbulent viscosity fields.",
                "Select U, T, and nut from the case fields.",
                path="fields",
            )
        )
    else:
        for key, label in (
            ("velocity", "velocity"),
            ("temperature", "temperature"),
            ("turbulentViscosity", "turbulent viscosity"),
        ):
            value = fields.get(key)
            if not isinstance(value, str) or not value.strip():
                findings.append(
                    _finding(
                        "cfd.invalid-fields",
                        "error",
                        f"The {label} field name is missing.",
                        f"Select the {label} field from the case.",
                        path=f"fields.{key}",
                    )
                )
        source = fields.get("source")
        if source is not None:
            if not isinstance(source, dict):
                findings.append(
                    _finding(
                        "cfd.invalid-source",
                        "error",
                        "The source selection must be an object.",
                        "Select a source field or clear the source.",
                        path="fields.source",
                    )
                )
            else:
                if not isinstance(source.get("field"), str) or not source["field"].strip():
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The source field name is missing.",
                            "Select the scalar source field from the case.",
                            path="fields.source.field",
                            category="sources",
                        )
                    )
                if source.get("kind") not in ("particle", "heat"):
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The source kind must be 'particle' or 'heat'.",
                            "Choose ParticleSource or HeatSource.",
                            path="fields.source.kind",
                            category="sources",
                        )
                    )
                if not isinstance(source.get("name"), str) or not source["name"].strip():
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The source checkpoint name is missing.",
                            "Give the source a stored checkpoint name.",
                            path="fields.source.name",
                            category="sources",
                        )
                    )
                elif _sanitize_token(source["name"], "cfd_source") in (
                    VELOCITY_CHECKPOINT_NAME,
                    TEMPERATURE_CHECKPOINT_NAME,
                    NUT_CHECKPOINT_NAME,
                    DIFFUSIVITY_CHECKPOINT_NAME,
                ):
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            f"Source checkpoint name '{source['name']}' collides with a CFD field name.",
                            "Use a distinct source checkpoint name (U, T, nut, and D_eff are reserved).",
                            path="fields.source.name",
                            category="sources",
                        )
                    )
                if not isinstance(source.get("unit"), str) or not source["unit"].strip():
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The source unit is missing.",
                            "Enter the target source unit (for example 1/m^3/s or W/m^3).",
                            path="fields.source.unit",
                            category="sources",
                        )
                    )
                scale = _finite(source.get("scale"))
                if scale is None or scale <= 0:
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The source scale must be a finite number > 0.",
                            "Use a positive multiplier from the case field to the target unit.",
                            path="fields.source.scale",
                            category="sources",
                        )
                    )
                if source.get("kind") == "particle" and not _is_positive_int(
                    source.get("speciesId")
                ):
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "A particle source needs a target species id.",
                            "Pick a defined mobile species.",
                            path="fields.source.speciesId",
                            category="sources",
                        )
                    )
                volume_id = source.get("volumeId")
                if volume_id is not None and volume_id != 1:
                    findings.append(
                        _finding(
                            "cfd.invalid-source",
                            "error",
                            "The CFD source targets the imported volume 1.",
                            "Use the CFD volume (tag 1) as the source volume.",
                            path="fields.source.volumeId",
                            category="sources",
                        )
                    )

        diffusivity = request.get("diffusivity")
        if not isinstance(diffusivity, dict):
            findings.append(
                _finding(
                    "cfd.invalid-diffusivity",
                    "error",
                    "The request must select the material, species, and diffusivity options.",
                    "Pick a material and its single mobile species.",
                    path="diffusivity",
                )
            )
        else:
            if not _is_positive_int(diffusivity.get("materialId")):
                findings.append(
                    _finding(
                        "cfd.invalid-diffusivity",
                        "error",
                        "The diffusivity material id is missing.",
                        "Pick a material with D_0 and E_D.",
                        path="diffusivity.materialId",
                    )
                )
            if not _is_positive_int(diffusivity.get("speciesId")):
                findings.append(
                    _finding(
                        "cfd.invalid-diffusivity",
                        "error",
                        "The diffusivity species id is missing.",
                        "Pick the material's mobile species.",
                        path="diffusivity.speciesId",
                    )
                )
            schmidt = _finite(diffusivity.get("turbulentSchmidtNumber"))
            if schmidt is None or schmidt <= 0:
                findings.append(
                    _finding(
                        "cfd.invalid-diffusivity",
                        "error",
                        "The turbulent Schmidt number must be a finite number > 0.",
                        "Use a positive Sc_t (0.5 is a common starting point).",
                        path="diffusivity.turbulentSchmidtNumber",
                    )
                )
            delta = _finite(diffusivity.get("stabilizationDelta"))
            if delta is None or delta < 0:
                findings.append(
                    _finding(
                        "cfd.invalid-diffusivity",
                        "error",
                        "The stabilization delta must be a finite number >= 0.",
                        "Use a non-negative delta, or disable the stabilization term.",
                        path="diffusivity.stabilizationDelta",
                    )
                )
            if not isinstance(diffusivity.get("includeStabilization"), bool):
                findings.append(
                    _finding(
                        "cfd.invalid-diffusivity",
                        "error",
                        "includeStabilization must be a boolean.",
                        "Set includeStabilization to true or false.",
                        path="diffusivity.includeStabilization",
                    )
                )
    return state, findings


def _dolfinx_version() -> tuple[int, int] | None:
    """Return the installed DOLFINx major/minor line, or ``None`` when unknown."""
    match = re.match(r"(\d+)\.(\d+)", DOLFINX_VERSION)
    if match is None:
        return None
    return int(match.group(1)), int(match.group(2))


def _dolfinx_supported() -> bool:
    """Whether the installed DOLFINx line meets foam2dolfinx's minimum."""
    if not HAS_DOLFINX:
        return False
    version = _dolfinx_version()
    return version is None or version >= MINIMUM_DOLFINX_VERSION


def cfd_handoff_dependencies_available() -> bool:
    """Whether the optional CFD reader stack is importable and supported."""
    return bool(HAS_FOAM2DOLFINX and _dolfinx_supported() and HAS_NUMPY)


def _require_cfd_deps() -> None:
    if HAS_DOLFINX and not _dolfinx_supported():
        raise CfdFailure(
            [
                _finding(
                    "cfd.unsupported-dolfinx",
                    "error",
                    "The CFD field import needs DOLFINx 0.9 or newer; this environment has "
                    + (DOLFINX_VERSION or "an unknown version")
                    + ".",
                    "Update the FEniCSx packages to DOLFINx 0.9 or newer, then install foam2dolfinx.",
                    path="environment",
                )
            ]
        )
    missing: list[str] = []
    if not HAS_FOAM2DOLFINX:
        missing.append("foam2dolfinx")
    if not HAS_DOLFINX:
        missing.append("dolfinx/io4dolfinx")
    if not HAS_NUMPY:
        missing.append("numpy")
    if not missing:
        return
    raise CfdFailure(
        [
            _finding(
                "cfd.missing-dependency",
                "error",
                "The CFD field import needs "
                + ", ".join(missing)
                + " in the selected Python environment.",
                f"Install foam2dolfinx in the selected environment: {FOAM2DOLFINX_INSTALL_HINT}",
                path="environment",
            )
        ]
    )


def _import_pyvista() -> Any:
    try:
        import pyvista
    except ImportError as exc:  # pragma: no cover - foam2dolfinx pulls pyvista
        raise CfdFailure(
            [
                _finding(
                    "cfd.missing-dependency",
                    "error",
                    f"pyvista is not available in the selected environment: {exc}",
                    f"Install foam2dolfinx (which provides the reader stack): {FOAM2DOLFINX_INSTALL_HINT}",
                    path="environment",
                )
            ]
        ) from exc
    return pyvista


def _split_case_block(block: Any, region: str | None) -> tuple[str, Any, Any]:
    """Return ``(region_key, internal_mesh, boundary)`` from a pyvista case read."""
    keys = list(block.keys())
    if "internalMesh" in keys:
        return "default", block["internalMesh"], block["boundary"]
    regions = [key for key in keys if key not in ("defaultRegion", "boundary")]
    if not regions:
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    "The OpenFOAM case has no internal mesh block.",
                    "Check that the `.foam` marker points at a complete case.",
                    path="foamFile",
                )
            ]
        )
    region_key = region or regions[0]
    if region_key not in keys:
        raise CfdFailure(
            [
                _finding(
                    "cfd.region-not-found",
                    "error",
                    f"Region '{region_key}' is not in the case (found: {', '.join(regions)}).",
                    "Pick a region reported by the inspection.",
                    path="region",
                )
            ]
        )
    sub_block = block[region_key]
    if "internalMesh" in list(sub_block.keys()):
        return region_key, sub_block["internalMesh"], sub_block["boundary"]
    return region_key, sub_block, block["boundary"]


def _patch_types(foam: Path) -> dict[str, str]:
    """Read patch types from the ASCII ``constant/polyMesh/boundary`` dict."""
    types: dict[str, str] = {}
    boundary_file = foam.parent / "constant" / "polyMesh" / "boundary"
    if not boundary_file.is_file():
        return types
    try:
        text = boundary_file.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return types
    text = re.sub(r"//[^\n]*", "", text)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    for match in re.finditer(r"([A-Za-z_][A-Za-z0-9_]*)\s*\{([^{}]*)\}", text):
        name, body = match.group(1), match.group(2)
        if name == "FoamFile":
            continue
        type_match = re.search(r"\btype\s+([A-Za-z0-9_]+)\s*;", body)
        if type_match:
            types[name] = type_match.group(1)
    return types


def _field_names(dataset: Any) -> list[str]:
    names: set[str] = set()
    for collection in (dataset.point_data, dataset.cell_data):
        for name in collection.keys():
            lowered = name.lower()
            if lowered.startswith("vtk") or lowered.startswith("openfoam"):
                continue
            if lowered in ("subdomain_id", "cellid", "pointid"):
                continue
            names.add(name)
    return sorted(names)


def _read_case_info(request: dict[str, Any], project_dir: Path) -> dict[str, Any]:
    """Read case metadata with pyvista (no dolfinx mesh build, no writes)."""
    _require_cfd_deps()
    foam = _foam_path(request, project_dir)
    pyvista = _import_pyvista()
    try:
        reader = pyvista.POpenFOAMReader(str(foam))
        times = [float(value) for value in reader.time_values]
    except Exception as exc:  # noqa: BLE001
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    f"Could not read the OpenFOAM case: {exc}",
                    "Check that the `.foam` marker sits in a complete OpenFOAM case.",
                    path="foamFile",
                )
            ]
        ) from exc
    if not times:
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    "The OpenFOAM case has no time directories.",
                    "Write at least one time directory with the fields to import.",
                    path="foamFile",
                )
            ]
        )
    raw_time = request.get("sourceTime")
    time = times[-1]
    if raw_time is not None:
        wanted = _finite(raw_time)
        matches = [value for value in times if wanted is not None and _close(value, wanted)]
        if not matches:
            raise CfdFailure(
                [
                    _finding(
                        "cfd.invalid-source-time",
                        "error",
                        f"Source time {raw_time} is not in the case (found: {', '.join(_format_times(times))}).",
                        "Pick one of the case times.",
                        path="sourceTime",
                    )
                ]
            )
        time = matches[0]

    warnings: list[dict[str, Any]] = []
    try:
        reader.set_active_time_value(time)
        block = reader.read()
        region_key, dataset, boundary = _split_case_block(block, request.get("region"))
    except CfdFailure:
        raise
    except Exception as exc:  # noqa: BLE001
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    f"Could not read the case at t={time:g}: {exc}",
                    "Check the case fields and time directories.",
                    path="foamFile",
                )
            ]
        ) from exc

    region_keys = (
        ["default"]
        if "internalMesh" in list(block.keys())
        else [key for key in block.keys() if key not in ("defaultRegion", "boundary")]
    )
    requested_region = request.get("region")
    if (
        isinstance(requested_region, str)
        and requested_region.strip()
        and requested_region not in region_keys
    ):
        raise CfdFailure(
            [
                _finding(
                    "cfd.region-not-found",
                    "error",
                    f"Region '{requested_region}' is not in the case (found: {', '.join(region_keys)}).",
                    "Pick a region reported by the inspection.",
                    path="region",
                )
            ]
        )
    cell_ids = sorted(int(key) for key in dataset.cells_dict.keys())
    cell_type: str | None = None
    if len(cell_ids) == 1:
        cell_type = SUPPORTED_CELL_TYPES.get(cell_ids[0])
    if len(cell_ids) != 1:
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-cell-type",
                    "error",
                    "The OpenFOAM mesh mixes cell types (VTK ids: "
                    + ", ".join(str(value) for value in cell_ids)
                    + ").",
                    "Use a case with a single hexahedron or tetrahedron cell type.",
                    path="mesh",
                )
            ]
        )
    if cell_type is None:
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-cell-type",
                    "error",
                    f"VTK cell type {cell_ids[0]} is not supported.",
                    "Use a single hexahedron (VTK 12) or tetrahedron (VTK 10) mesh.",
                    path="mesh",
                )
            ]
        )

    types = _patch_types(foam)
    patches: list[dict[str, Any]] = []
    boundary_names = list(boundary.keys())
    for index, name in enumerate(boundary_names, start=1):
        patch_type = types.get(name)
        if patch_type is None:
            patch_type = "patch"
            warnings.append(
                _finding(
                    "cfd.patch-type-unknown",
                    "warning",
                    f"Patch '{name}' has no readable type in constant/polyMesh/boundary.",
                    "Map its boundary condition manually after the import.",
                    path="patches",
                )
            )
        patches.append({"name": name, "type": patch_type, "tag": index})
    if types:
        parsed_order = [name for name in types if name in boundary_names]
        if parsed_order and parsed_order != boundary_names:
            warnings.append(
                _finding(
                    "cfd.patch-order",
                    "warning",
                    "The patch order differs between the boundary file and the reader; "
                    "tags follow the reader order.",
                    "Check the patch tags before mapping boundary conditions.",
                    path="patches",
                )
            )

    fields = _field_names(dataset)
    return {
        "success": True,
        "times": times,
        "regions": region_keys,
        "regionKey": region_key,
        "regionLabel": None if region_key == "default" else region_key,
        "cellType": cell_type,
        "cellCount": int(dataset.n_cells),
        "fields": fields,
        "patches": patches,
        "warnings": warnings,
        "vtkCellType": cell_ids[0],
        "meshDimension": 3,
        "time": time,
    }


def _close(left: float, right: float) -> bool:
    return abs(left - right) <= 1e-9 * max(1.0, abs(left), abs(right))


def _format_times(times: list[float]) -> list[str]:
    return [f"{value:g}" for value in times]


def _public_inspection(info: dict[str, Any]) -> dict[str, Any]:
    return {
        "success": True,
        "times": info["times"],
        "regions": info["regions"],
        "cellType": info["cellType"],
        "cellCount": info["cellCount"],
        "fields": info["fields"],
        "patches": info["patches"],
        "warnings": info["warnings"],
    }


def _resolve_material_species(
    state: dict[str, Any], diffusivity: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any], float, float, list[dict[str, Any]]]:
    """Resolve the material/species pair and its Arrhenius diffusion values."""
    findings: list[dict[str, Any]] = []
    material_id = diffusivity.get("materialId")
    species_id = diffusivity.get("speciesId")
    material = next(
        (entry for entry in _entries(state, "materials") if entry.get("id") == material_id),
        None,
    )
    if material is None:
        findings.append(
            _finding(
                "cfd.material-species",
                "error",
                f"The CFD diffusivity references unknown material {material_id}.",
                "Pick a defined material.",
                path="diffusivity.materialId",
                category="materials",
            )
        )
    species = next(
        (entry for entry in _entries(state, "species") if entry.get("id") == species_id),
        None,
    )
    if species is None:
        findings.append(
            _finding(
                "cfd.material-species",
                "error",
                f"The CFD diffusivity references unknown species {species_id}.",
                "Pick a defined mobile species.",
                path="diffusivity.speciesId",
                category="materials",
            )
        )
    elif species.get("mobile") is not True:
        findings.append(
            _finding(
                "cfd.material-species",
                "error",
                f"Species '{species.get('name')}' is not mobile.",
                "Pick a mobile species.",
                path="diffusivity.speciesId",
                category="materials",
            )
        )
    mobile = [entry for entry in _entries(state, "species") if entry.get("mobile") is True]
    if len(mobile) > 1:
        findings.append(
            _finding(
                "cfd.multiple-mobile-species",
                "error",
                "The case holds "
                + str(len(mobile))
                + " mobile species; the CFD diffusivity is single-species.",
                "Keep exactly one mobile species for the CFD-derived diffusivity.",
                path="species",
                category="materials",
            )
        )
    elif len(mobile) == 0:
        findings.append(
            _finding(
                "cfd.material-species",
                "error",
                "The case has no mobile species for the CFD-derived diffusivity.",
                "Add a mobile species and bind it to the selected material.",
                path="species",
                category="materials",
            )
        )
    if findings:
        raise CfdFailure(findings)

    species_name = str(species.get("name") or "")
    d0 = _arrhenius_value(material, "d0", species_name)
    eD = _arrhenius_value(material, "eD", species_name)
    if d0 is None or eD is None:
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-diffusivity",
                    "error",
                    f"Material '{material.get('name')}' has no D_0/E_D for species '{species_name}'.",
                    "Complete the Arrhenius pair before computing the CFD diffusivity.",
                    path=f"materials.{material_id}",
                    category="materials",
                )
            ]
        )
    if d0 < 0:
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-diffusivity",
                    "error",
                    f"Material '{material.get('name')}' has a negative D_0.",
                    "Use a non-negative pre-exponential factor.",
                    path=f"materials.{material_id}.d0",
                    category="materials",
                )
            ]
        )
    return material, species, d0, eD, []


def _arrhenius_value(material: dict[str, Any], field: str, species_name: str) -> float | None:
    value = material.get(field)
    if isinstance(value, dict):
        value = value.get(species_name)
    return _finite(value)


def _previous_import(state: dict[str, Any]) -> dict[str, Any] | None:
    entries = state.get("cfd")
    if not isinstance(entries, list):
        return None
    return entries[0] if entries and isinstance(entries[0], dict) else None


def _validate_source_species(
    state: dict[str, Any], selection: dict[str, Any]
) -> list[dict[str, Any]]:
    """A particle source needs a defined mobile species."""
    source = selection.get("source")
    if not isinstance(source, dict) or source.get("kind") != "particle":
        return []
    species_id = source.get("speciesId")
    target = next(
        (entry for entry in _entries(state, "species") if entry.get("id") == species_id),
        None,
    )
    if target is None:
        return [
            _finding(
                "cfd.invalid-source",
                "error",
                f"The particle source references unknown species {species_id}.",
                "Pick a defined mobile species.",
                path="fields.source.speciesId",
                category="sources",
            )
        ]
    if target.get("mobile") is not True:
        return [
            _finding(
                "cfd.material-species",
                "error",
                f"Species '{target.get('name')}' is not mobile.",
                "Pick a mobile species for the particle source.",
                path="fields.source.speciesId",
                category="sources",
            )
        ]
    return []


def _check_target_mesh(
    state: dict[str, Any], project_dir: Path
) -> tuple[int, list[dict[str, Any]]]:
    """Enforce the empty-or-same-import mesh rule and return the mesh id to reuse."""
    findings: list[dict[str, Any]] = []
    entries = state.get("cfd")
    if isinstance(entries, list) and len(entries) > 1:
        findings.append(
            _finding(
                "cfd.multiple-imports",
                "error",
                f"The case holds {len(entries)} CFD imports; a case imports at most one.",
                "Remove the extra imports; re-importing updates the existing entry.",
                path="cfd",
            )
        )
    meshes = _entries(state, "mesh", "meshes")
    previous = _previous_import(state)
    mesh_id = 1
    if not meshes:
        return mesh_id, findings
    if len(meshes) > 1:
        findings.append(
            _finding(
                "cfd.mesh-mismatch",
                "error",
                f"The case holds {len(meshes)} meshes; the CFD import owns the only mesh.",
                "Open a case with no mesh, or the case created by the previous CFD import.",
                path="mesh",
            )
        )
        return mesh_id, findings
    mesh = meshes[0]
    raw_id = mesh.get("id")
    if isinstance(raw_id, int) and not isinstance(raw_id, bool):
        mesh_id = raw_id
    if previous is None:
        findings.append(
            _finding(
                "cfd.mesh-mismatch",
                "error",
                "The case already has a mesh; a CFD import never replaces an existing mesh.",
                "Open a case with no mesh to import the CFD fields.",
                path="mesh.0",
            )
        )
        return mesh_id, findings
    volume = _entry_get(mesh, "volumeFile", "volume_file")
    facet = _entry_get(mesh, "facetFile", "facet_file")
    same_import = (
        str(_entry_get(mesh, "kind", "type", default="")).lower() == "xdmf"
        and _same_state_path(volume, previous.get("meshFile"), project_dir)
        and _same_state_path(facet, previous.get("facetFile"), project_dir)
    )
    if not same_import:
        findings.append(
            _finding(
                "cfd.mesh-mismatch",
                "error",
                "The case mesh is not the mesh of the previous CFD import.",
                "Re-import into the case created by the previous CFD import, or clear its mesh.",
                path="mesh.0",
            )
        )
    return mesh_id, findings


def _same_state_path(left: Any, right: Any, project_dir: Path) -> bool:
    if not isinstance(left, str) or not isinstance(right, str):
        return False
    if left == right:
        return True
    left_path = Path(left).expanduser()
    right_path = Path(right).expanduser()
    if not left_path.is_absolute():
        left_path = project_dir / left_path
    if not right_path.is_absolute():
        right_path = project_dir / right_path
    try:
        return left_path.resolve() == right_path.resolve()
    except OSError:
        return False


def _cg1_space(mesh: Any, vector: bool) -> Any:
    shape = (mesh.geometry.dim,) if vector else ()
    element = basix.ufl.element("P", mesh.topology.cell_name(), 1, shape=shape)
    return fem.functionspace(mesh, element)


def _lift_rows(space: Any, rows: Any) -> Any:
    """Average per-cell rows onto the CG1 dofs of ``space``."""
    mesh = space.mesh
    num_cells = mesh.topology.index_map(mesh.topology.dim).size_local
    num_blocks = space.dofmap.index_map.size_local
    bs = space.dofmap.bs
    accumulation = np.zeros((num_blocks, bs), dtype=float)
    counts = np.zeros(num_blocks, dtype=float)
    dofmap = space.dofmap.list
    for cell in range(num_cells):
        dofs = dofmap[cell]
        accumulation[dofs] += np.asarray(rows[cell], dtype=float).reshape(bs)
        counts[dofs] += 1.0
    function = fem.Function(space)
    function.x.array[:] = (accumulation / np.maximum(counts, 1.0)[:, None]).reshape(-1)
    return function


def _cell_sizes(mesh: Any) -> Any:
    """Per-cell size from the DOLFINx mesh (longest edge)."""
    tdim = mesh.topology.dim
    num_cells = mesh.topology.index_map(tdim).size_local
    cells = np.arange(num_cells, dtype=np.int32)
    try:
        return np.asarray(_cpp_mesh.h(mesh._cpp_object, tdim, cells), dtype=float)
    except Exception:  # noqa: BLE001 - keep the import working across dolfinx lines
        connectivity = mesh.topology.connectivity(tdim, 0)
        sizes = np.zeros(num_cells, dtype=float)
        for cell in range(num_cells):
            vertices = connectivity.links(cell)
            coordinates = mesh.geometry.x[vertices]
            deltas = coordinates[:, None, :] - coordinates[None, :, :]
            distances = np.linalg.norm(deltas, axis=2)
            sizes[cell] = float(distances.max())
        return sizes


def _is_vector(function: Any) -> bool:
    return int(function.function_space.dofmap.bs) > 1


def _function_values(function: Any) -> Any:
    """Return ``(values, vector)`` with vector values shaped ``(n, bs)``."""
    array = np.asarray(function.x.array, dtype=float)
    bs = int(function.function_space.dofmap.bs)
    if bs > 1:
        return array.reshape(-1, bs), True
    return array, False


def _read_case_fields(
    request: dict[str, Any],
    info: dict[str, Any],
    time: float,
    selection: dict[str, Any],
    project_dir: Path,
) -> dict[str, Any]:
    """Read the selected fields as CG1 functions on the case mesh."""
    _require_cfd_deps()
    foam = _foam_path(request, project_dir)
    pyvista = _import_pyvista()
    try:
        pv_reader = pyvista.POpenFOAMReader(str(foam))
        pv_reader.set_active_time_value(time)
        block = pv_reader.read()
        _, dataset, _ = _split_case_block(block, info.get("regionLabel"))
    except Exception as exc:  # noqa: BLE001
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    f"Could not read the case fields at t={time:g}: {exc}",
                    "Check the case time directories.",
                    path="foamFile",
                )
            ]
        ) from exc
    point_names = set(dataset.point_data.keys())
    cell_names = set(dataset.cell_data.keys())

    try:
        reader = foam2dolfinx.OpenFOAMReader(str(foam), cell_type=info["vtkCellType"])
    except Exception as exc:  # noqa: BLE001
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    f"Could not open the case with foam2dolfinx: {exc}",
                    "Check that the case mesh is a single hexahedron or tetrahedron type.",
                    path="foamFile",
                )
            ]
        ) from exc

    def read_function(name: str, fallback_role: str) -> Any:
        region_key = info["regionKey"]
        if name in point_names:
            try:
                return reader.create_dolfinx_function_with_point_data(
                    t=time, name=name, subdomain=region_key
                )
            except Exception:  # noqa: BLE001 - fall back to cell data
                pass
        if name in cell_names:
            try:
                source = reader.create_dolfinx_function_with_cell_data(
                    t=time, name=name, subdomain=region_key
                )
            except Exception as exc:  # noqa: BLE001
                raise CfdFailure(
                    [
                        _finding(
                            "cfd.field-missing",
                            "error",
                            f"Could not read field '{name}' at t={time:g}: {exc}",
                            "Pick a field stored in the selected time directory.",
                            path=f"fields.{fallback_role}",
                        )
                    ]
                ) from exc
            values, vector = _function_values(source)
            return _lift_rows(_cg1_space(source.function_space.mesh, vector), values)
        raise CfdFailure(
            [
                _finding(
                    "cfd.field-missing",
                    "error",
                    f"Field '{name}' is not in the case at t={time:g}.",
                    "Pick a field stored in the selected time directory.",
                    path=f"fields.{fallback_role}",
                )
            ]
        )

    functions: dict[str, Any] = {}
    for role, name in (
        ("velocity", selection.get("velocity")),
        ("temperature", selection.get("temperature")),
        ("turbulentViscosity", selection.get("turbulentViscosity")),
    ):
        if isinstance(name, str) and name:
            functions[role] = read_function(name, role)
    source = selection.get("source")
    if isinstance(source, dict) and isinstance(source.get("field"), str):
        functions["source"] = read_function(source["field"], "source")

    mesh = functions["velocity"].function_space.mesh
    for role in ("velocity", "temperature", "turbulentViscosity", "source"):
        function = functions.get(role)
        if function is None:
            continue
        vector = _is_vector(function)
        if role == "velocity" and not vector:
            raise CfdFailure(
                [
                    _finding(
                        "cfd.invalid-fields",
                        "error",
                        f"Velocity field '{selection.get('velocity')}' is scalar; a vector field is required.",
                        "Pick a volVectorField for the velocity.",
                        path="fields.velocity",
                    )
                ]
            )
        if role != "velocity" and vector:
            raise CfdFailure(
                [
                    _finding(
                        "cfd.invalid-fields",
                        "error",
                        f"Field for {role!r} is a vector; a scalar field is required.",
                        "Pick a volScalarField for temperature, turbulent viscosity, and the source.",
                        path=f"fields.{role}",
                    )
                ]
            )

    try:
        # foam2dolfinx prints its tag summaries on stdout; the driver's stdout
        # carries exactly one JSON object, so route the chatter to stderr.
        with contextlib.redirect_stdout(sys.stderr):
            volume_tags = reader.create_cell_meshtags(t=time)
            facet_tags = reader.create_facet_meshtags(t=time)
    except Exception as exc:  # noqa: BLE001
        raise CfdFailure(
            [
                _finding(
                    "cfd.read-failed",
                    "error",
                    f"Could not read the case cell/facet tags: {exc}",
                    "Check the boundary patches and mesh.",
                    path="patches",
                )
            ]
        ) from exc
    return {
        "mesh": mesh,
        "functions": functions,
        "volumeTags": volume_tags,
        "facetTags": facet_tags,
    }


def _field_stats(role: str, name: str, unit: str, values: Any) -> dict[str, Any]:
    finite = values[np.isfinite(values)]
    return {
        "role": role,
        "name": name,
        "unit": unit,
        "min": float(finite.min()) if finite.size else None,
        "max": float(finite.max()) if finite.size else None,
        "mean": float(finite.mean()) if finite.size else None,
    }


def _diffusivity_values(
    mesh: Any,
    temperature: Any,
    turbulent: Any,
    velocity: Any,
    d0: float,
    eD: float,
    options: dict[str, Any],
) -> dict[str, Any]:
    """Compute the CFD-derived effective diffusivity on the given mesh."""
    scalar_space = _cg1_space(mesh, vector=False)
    num_dofs = scalar_space.dofmap.index_map.size_local
    temperature_values = np.asarray(temperature.x.array, dtype=float)[:num_dofs]
    turbulent_values = np.asarray(turbulent.x.array, dtype=float)[:num_dofs]
    velocity_values, vector = _function_values(velocity)
    if not vector:
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-fields",
                    "error",
                    "The velocity field is scalar; a vector field is required.",
                    "Pick a volVectorField for the velocity.",
                    path="fields.velocity",
                )
            ]
        )
    magnitude = np.linalg.norm(velocity_values, axis=1)[:num_dofs]
    sizes_cells = _cell_sizes(mesh)
    sizes = _lift_rows(scalar_space, sizes_cells).x.array[:num_dofs]

    if not np.all(np.isfinite(temperature_values)) or np.any(temperature_values <= 0):
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-temperature",
                    "error",
                    "The temperature field has non-finite or non-positive values.",
                    "Use a case whose T field is a positive absolute temperature.",
                    path="fields.temperature",
                )
            ]
        )
    schmidt = float(options["turbulentSchmidtNumber"])
    delta = float(options["stabilizationDelta"])
    with np.errstate(over="ignore", invalid="ignore", divide="ignore"):
        fickian = d0 * np.exp(-eD / (BOLTZMANN_EV_PER_K * temperature_values))
        turbulent_term = turbulent_values / schmidt
        artificial = (
            delta * sizes * magnitude if options["includeStabilization"] else np.zeros_like(fickian)
        )
        effective = fickian + turbulent_term + artificial
    if not np.all(np.isfinite(effective)):
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-diffusivity",
                    "error",
                    "The computed D_eff has non-finite values.",
                    "Check the material D_0/E_D, the T field, and Sc_t.",
                    path="materials.diffusivity",
                )
            ]
        )
    if np.any(effective < 0):
        raise CfdFailure(
            [
                _finding(
                    "cfd.invalid-diffusivity",
                    "error",
                    "The computed D_eff has negative values.",
                    "Check for negative nut or D_0 values.",
                    path="materials.diffusivity",
                )
            ]
        )
    warnings: list[dict[str, Any]] = []
    if np.any(turbulent_values < 0):
        warnings.append(
            _finding(
                "cfd.negative-turbulent-viscosity",
                "warning",
                "The turbulent viscosity field has negative values.",
                "Check the CFD solution before trusting D_turb.",
                path="fields.turbulentViscosity",
            )
        )
    if np.any(magnitude < 0):  # pragma: no cover - norms are non-negative
        warnings.append(
            _finding(
                "cfd.velocity-magnitude",
                "warning",
                "The velocity magnitude has negative values.",
                "Check the velocity field.",
                path="fields.velocity",
            )
        )
    function = fem.Function(scalar_space)
    function.x.array[:] = effective
    return {
        "values": effective,
        "function": function,
        "magnitude": magnitude,
        "temperatureValues": temperature_values,
        "turbulentValues": turbulent_values,
        "warnings": warnings,
    }


def _planned_changes(
    material: dict[str, Any],
    species: dict[str, Any],
    selection: dict[str, Any],
    patches: list[dict[str, Any]],
    has_source: bool,
    previous: dict[str, Any] | None,
) -> list[dict[str, str]]:
    material_name = str(material.get("name") or material.get("id"))
    species_name = str(species.get("name") or species.get("id"))
    patch_names = ", ".join(str(patch.get("name")) for patch in patches)
    changes = [
        {
            "path": "mesh.0",
            "description": "Use the imported CFD XDMF volume/facet pair with the `mesh`/`mesh_tags` names.",
        },
        {
            "path": "subdomains",
            "description": f"Bind volume 1 to {material_name} and create surface tags for {patch_names}.",
        },
        {
            "path": "driftTerms",
            "description": f"Advect {species_name or 'the selected species'} with the imported U field on volume 1.",
        },
        {
            "path": "temperature.0",
            "description": "Read the transported temperature T from the CFD checkpoint.",
        },
        {
            "path": f"materials.{material.get('id')}.diffusivity",
            "description": f"Override the {material_name} diffusivity with the CFD-derived D_eff.",
        },
        {
            "path": "cfd.0",
            "description": "Record the CFD import provenance (case, time, cell type/count, fields, patches).",
        },
    ]
    if has_source:
        changes.insert(
            4,
            {
                "path": "sources",
                "description": f"Add the {selection['source']['kind']} source checkpoint `{selection['source']['name']}` on volume 1.",
            },
        )
    elif previous is not None and previous.get("source") is not None:
        changes.insert(
            4,
            {
                "path": "sources",
                "description": "Remove the previous CFD source mapping (no source selected).",
            },
        )
    previous_diffusivity = previous.get("diffusivity") if isinstance(previous, dict) else None
    if isinstance(previous_diffusivity, dict):
        old_material_id = previous_diffusivity.get("materialId")
        if _is_positive_int(old_material_id) and old_material_id != material.get("id"):
            changes.append(
                {
                    "path": f"materials.{old_material_id}.diffusivity",
                    "description": f"Clear the previous CFD diffusivity override from material {old_material_id}.",
                }
            )
    return changes


def _build_plan(
    request: dict[str, Any], state: dict[str, Any], info: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Validate the complete request and compute the imported field set."""
    project_dir = _project_directory(request)
    working_dir = _working_directory(request)
    try:
        working_dir.relative_to(project_dir)
    except ValueError:
        raise CfdFailure(
            [
                _finding(
                    "cfd.working-directory",
                    "error",
                    f"The CFD import writes inside the project directory, but the working directory is {working_dir}.",
                    "Apply the import from inside the project.",
                    path="workingDirectory",
                )
            ]
        )
    findings = list(_validate_request_shape(request, project_dir, True, True)[1])
    if _first_error(findings):
        raise CfdFailure(findings)

    diffusivity = request["diffusivity"]
    material, species, d0, eD, material_findings = _resolve_material_species(state, diffusivity)
    findings.extend(material_findings)
    findings.extend(_validate_source_species(state, request["fields"]))
    mesh_id, mesh_findings = _check_target_mesh(state, project_dir)
    findings.extend(mesh_findings)
    if _first_error(findings):
        raise CfdFailure(findings)

    _print_progress("Inspecting OpenFOAM case")
    if info is None:
        info = _read_case_info(request, project_dir)
    findings.extend(info["warnings"])
    if len(info["regions"]) > 1:
        raise CfdFailure(
            [
                _finding(
                    "cfd.unsupported-multiregion",
                    "error",
                    "Multi-region OpenFOAM cases are not supported by this import (found: "
                    + ", ".join(info["regions"])
                    + ").",
                    "Export the region as a single-region case, then import it.",
                    path="region",
                )
            ]
        )
    time = info["time"]
    selection = request["fields"]
    available = set(info["fields"])
    for role, name in (
        ("velocity", selection.get("velocity")),
        ("temperature", selection.get("temperature")),
        ("turbulentViscosity", selection.get("turbulentViscosity")),
    ):
        if isinstance(name, str) and name and name not in available:
            findings.append(
                _finding(
                    "cfd.invalid-fields",
                    "error",
                    f"Field '{name}' for {role!r} is not in the case at t={time:g}.",
                    "Pick a field from the inspected field list.",
                    path=f"fields.{role}",
                )
            )
    source = selection.get("source")
    if isinstance(source, dict) and source.get("field") not in available:
        findings.append(
            _finding(
                "cfd.invalid-source",
                "error",
                f"Source field '{source.get('field')}' is not in the case at t={time:g}.",
                "Pick a scalar field from the inspected field list.",
                path="fields.source.field",
                category="sources",
            )
        )
    if _first_error(findings):
        raise CfdFailure(findings)

    _print_progress("Reading CFD fields")
    case_fields = _read_case_fields(request, info, time, selection, project_dir)
    functions = case_fields["functions"]
    mesh = case_fields["mesh"]
    diffusivity_result = _diffusivity_values(
        mesh,
        functions["temperature"],
        functions["turbulentViscosity"],
        functions["velocity"],
        d0,
        eD,
        diffusivity,
    )
    findings.extend(diffusivity_result["warnings"])

    temperature_values = diffusivity_result["temperatureValues"]
    turbulent_values = diffusivity_result["turbulentValues"]
    magnitude = diffusivity_result["magnitude"]
    summaries = [
        _field_stats("velocity", str(selection["velocity"]), "m/s", magnitude),
        _field_stats("temperature", str(selection["temperature"]), "K", temperature_values),
        _field_stats(
            "turbulentViscosity",
            str(selection["turbulentViscosity"]),
            "m^2/s",
            turbulent_values,
        ),
    ]
    source_values = None
    if isinstance(source, dict):
        values, vector = _function_values(functions["source"])
        if vector:
            raise CfdFailure(
                [
                    _finding(
                        "cfd.invalid-source",
                        "error",
                        "The source field is a vector; a scalar field is required.",
                        "Pick a volScalarField for the source.",
                        path="fields.source.field",
                        category="sources",
                    )
                ]
            )
        source_values = values * float(source["scale"])
        summaries.append(
            _field_stats(
                "source",
                _sanitize_token(str(source["name"]), "cfd_source"),
                str(source["unit"]),
                source_values,
            )
        )
    summaries.append(
        _field_stats(
            "diffusivity",
            DIFFUSIVITY_CHECKPOINT_NAME,
            "m^2/s",
            diffusivity_result["values"],
        )
    )

    if np.any(magnitude < 0):  # pragma: no cover - defensive
        findings.append(
            _finding(
                "cfd.velocity-magnitude",
                "warning",
                "The velocity magnitude has negative values.",
                "Check the velocity field.",
                path="fields.velocity",
            )
        )
    patches = info["patches"]
    previous = _previous_import(state)
    if previous is not None:
        findings.append(
            _finding(
                "cfd.reimport",
                "info",
                "Re-importing updates the fields on the existing CFD mesh and replaces the "
                "CFD-owned velocity, temperature, source, and diffusivity mappings.",
                "No fix needed; review the changed state paths.",
                path="cfd",
            )
        )
    findings.append(
        _finding(
            "cfd.same-mesh",
            "info",
            f"Case '{Path(request['foamFile']).name}' at t={time:g} s uses "
            f"{info['cellCount']} {info['cellType']} cells; the CFD mesh becomes the "
            "FESTIM MeshFromXDMF mesh without interpolation.",
            "No fix needed; the imported fields live on the case mesh.",
            path="mesh",
        )
    )
    findings.append(
        _finding(
            "cfd.patches",
            "info",
            "Boundary patch tags: "
            + ", ".join(f"{patch['name']}={patch['tag']}" for patch in patches)
            + ". Map them in Boundary Conditions after applying.",
            "Map the imported surface tags to boundary conditions.",
            path="subdomains",
        )
    )
    findings.append(
        _finding(
            "cfd.diffusivity",
            "info",
            f"D_eff = {d0:g} * exp(-{eD:g} / (k_B T)) + nut / {diffusivity['turbulentSchmidtNumber']:g}"
            + (
                f" + {diffusivity['stabilizationDelta']:g} * h * |U|"
                if diffusivity["includeStabilization"]
                else ""
            )
            + ".",
            "Review the D_eff range before applying.",
            path="materials.diffusivity",
        )
    )

    return {
        "info": info,
        "time": time,
        "projectDir": project_dir,
        "workingDir": working_dir,
        "meshId": mesh_id,
        "mesh": mesh,
        "functions": functions,
        "volumeTags": case_fields["volumeTags"],
        "facetTags": case_fields["facetTags"],
        "material": material,
        "species": species,
        "d0": d0,
        "eD": eD,
        "diffusivity": diffusivity,
        "diffusivityResult": diffusivity_result,
        "sourceValues": source_values,
        "fields": summaries,
        "findings": findings,
        "changes": _planned_changes(
            material, species, selection, patches, source is not None, previous
        ),
    }


def inspect_cfd_case(request: dict[str, Any]) -> dict[str, Any]:
    """Inspect one OpenFOAM case (read-only)."""
    project_dir = _project_directory(request)
    _, findings = _validate_request_shape(request, project_dir, False, False)
    if _first_error(findings):
        return {"success": False, "error": _first_error(findings), "warnings": findings}
    _print_progress("Inspecting OpenFOAM case")
    try:
        info = _read_case_info(request, project_dir)
    except CfdFailure as failure:
        return {
            "success": False,
            "error": str(failure),
            "warnings": failure.findings,
        }
    return _public_inspection(info)


def _best_effort_inspection(
    request: dict[str, Any], project_dir: Path
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Inspect the case for the dialog, tolerating a missing reader stack."""
    if not cfd_handoff_dependencies_available():
        return None, []
    try:
        info = _read_case_info(request, project_dir)
    except Exception:  # noqa: BLE001 - the caller reports its own findings
        return None, []
    return _public_inspection(info), info["patches"]


def preview_cfd_handoff(request: dict[str, Any]) -> dict[str, Any]:
    """Validate and describe a CFD import without writing anything."""
    _print_progress("Previewing CFD field handoff")
    empty: dict[str, Any] = {
        "success": False,
        "fields": [],
        "patches": [],
        "findings": [],
        "changes": [],
    }
    project_dir = _project_directory(request)
    # State/case validation is cheap and runs before any dependency gate.
    _, base_findings = _validate_request_shape(request, project_dir, True, False)
    if _first_error(base_findings):
        return {**empty, "error": _first_error(base_findings), "findings": base_findings}
    state, _ = _resolve_state(request)
    if not isinstance(state, dict):
        return {**empty, "error": "Case state must be a JSON object."}
    _, mapping_findings = _validate_request_shape(request, project_dir, False, True)
    if _first_error(mapping_findings):
        # The dialog reads a case before the field/diffusivity mapping is
        # complete; attach the inspection when the reader stack is available.
        inspection, patches = _best_effort_inspection(request, project_dir)
        return {
            **empty,
            **({"inspection": inspection} if inspection is not None else {}),
            "patches": patches,
            "error": _first_error(mapping_findings),
            "findings": mapping_findings,
        }
    # Material/species and target-mesh checks only need the state; run them
    # before the reader stack so minimal-profile errors stay profile-independent.
    try:
        _resolve_material_species(state, request["diffusivity"])
    except CfdFailure as failure:
        inspection, patches = _best_effort_inspection(request, project_dir)
        return {
            **empty,
            **({"inspection": inspection} if inspection is not None else {}),
            "patches": patches,
            "error": _first_error(failure.findings) or str(failure),
            "findings": failure.findings,
        }
    source_findings = _validate_source_species(state, request["fields"])
    if _first_error(source_findings):
        inspection, patches = _best_effort_inspection(request, project_dir)
        return {
            **empty,
            **({"inspection": inspection} if inspection is not None else {}),
            "patches": patches,
            "error": _first_error(source_findings),
            "findings": source_findings,
        }
    _, state_findings = _check_target_mesh(state, project_dir)
    if _first_error(state_findings):
        inspection, patches = _best_effort_inspection(request, project_dir)
        return {
            **empty,
            **({"inspection": inspection} if inspection is not None else {}),
            "patches": patches,
            "error": _first_error(state_findings),
            "findings": state_findings,
        }
    try:
        info = _read_case_info(request, project_dir)
    except CfdFailure as failure:
        return {
            **empty,
            "error": _first_error(failure.findings) or str(failure),
            "findings": failure.findings,
        }
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        return {**empty, "error": f"CFD inspection failed: {exc}"}
    inspection = _public_inspection(info)
    try:
        plan = _build_plan(request, state, info)
    except CfdFailure as failure:
        return {
            **empty,
            "inspection": inspection,
            "patches": info["patches"],
            "error": _first_error(failure.findings) or str(failure),
            "findings": failure.findings,
        }
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        return {**empty, "inspection": inspection, "error": f"CFD preview failed: {exc}"}
    findings = list(plan["findings"])
    success = _first_error(findings) is None
    return {
        "success": success,
        "inspection": _public_inspection(plan["info"]),
        "fields": plan["fields"],
        "patches": plan["info"]["patches"],
        "findings": findings,
        "changes": plan["changes"],
        **({} if success else {"error": _first_error(findings)}),
    }


def _write_mesh_pair(
    volume_path: Path,
    facet_path: Path,
    mesh: Any,
    volume_tags: Any,
    facet_tags: Any,
) -> None:
    with XDMFFile(MPI.COMM_WORLD, volume_path, "w") as handle:
        handle.write_mesh(mesh)
        handle.write_meshtags(volume_tags, mesh.geometry)
    with XDMFFile(MPI.COMM_WORLD, facet_path, "w") as handle:
        handle.write_mesh(mesh)
        handle.write_meshtags(facet_tags, mesh.geometry)


def _read_mesh(path: Path, expected_dim: int) -> Any:
    with XDMFFile(MPI.COMM_WORLD, path, "r") as handle:
        mesh = handle.read_mesh(name=MESH_NAME)
    if mesh.topology.dim != expected_dim:
        raise CfdFailure(
            [
                _finding(
                    "cfd.write-failed",
                    "error",
                    f"The written XDMF mesh has dimension {mesh.topology.dim}, expected {expected_dim}.",
                    "Use a 3D OpenFOAM case mesh.",
                    path="mesh",
                )
            ]
        )
    return mesh


def _read_tags(path: Path, mesh: Any) -> Any:
    tdim = mesh.topology.dim
    mesh.topology.create_entities(tdim - 1)
    mesh.topology.create_connectivity(tdim - 1, tdim)
    with XDMFFile(MPI.COMM_WORLD, path, "r") as handle:
        return handle.read_meshtags(mesh, name=MESHTAGS_NAME)


def _whole_volume_tags(mesh: Any) -> Any:
    tdim = mesh.topology.dim
    count = mesh.topology.index_map(tdim).size_local
    return meshtags(
        mesh,
        tdim,
        np.arange(count, dtype=np.int32),
        np.ones(count, dtype=np.int32),
    )


def _is_identity_index(mesh: Any) -> bool:
    original = np.asarray(mesh.topology.original_cell_index, dtype=np.int64)
    return bool(np.array_equal(original, np.arange(original.size, dtype=np.int64)))


def _stable_model_mesh(
    staging_dir: Path,
    stem: str,
    plan: dict[str, Any],
) -> tuple[Any, Path, Path]:
    """Write the final XDMF pair and return the mesh the model will read.

    DOLFINx reorders cells while reading an XDMF file, and the checkpoint
    reader maps function cell rows through ``original_cell_index``. A file
    written from the mesh that already carries the reader's order reads back
    with an identity cell index, so the checkpoint written from that mesh lines
    up with the model mesh. The first write+read establishes the case ordering;
    rewrite until the read mesh reports the identity cell index.
    """
    staging_volume = staging_dir / "case-volume.xdmf"
    staging_facet = staging_dir / "case-facets.xdmf"
    _write_mesh_pair(
        staging_volume,
        staging_facet,
        plan["mesh"],
        plan["volumeTags"],
        plan["facetTags"],
    )
    current = _read_mesh(staging_volume, plan["info"]["meshDimension"])
    volume_tags = _read_tags(staging_volume, current)
    facet_tags = _read_tags(staging_facet, current)

    volume_target = staging_dir / f"{stem}.cfd-mesh.xdmf"
    facet_target = staging_dir / f"{stem}.cfd-facets.xdmf"
    for _ in range(MESH_ORDER_ATTEMPTS):
        _write_mesh_pair(volume_target, facet_target, current, volume_tags, facet_tags)
        candidate = _read_mesh(volume_target, plan["info"]["meshDimension"])
        if _is_identity_index(candidate):
            return candidate, volume_target, facet_target
        current = candidate
        volume_tags = _read_tags(volume_target, current)
        facet_tags = _read_tags(facet_target, current)
    raise CfdFailure(
        [
            _finding(
                "cfd.write-failed",
                "error",
                "Could not stabilize the XDMF cell ordering for the CFD mesh.",
                "Retry the import; report the case if it persists.",
                path="mesh",
            )
        ]
    )


def _dof_coordinates(space: Any) -> Any:
    """Coordinates of every dof in ``space``, one row per dof."""
    return np.asarray(space.tabulate_dof_coordinates(), dtype=np.float64)


def _dof_coordinates_match(source: Any, target: Any) -> bool:
    """Whether two dof-coordinate tables agree dof-by-dof within tolerance."""
    if np is None:
        return False
    source_array = np.asarray(source, dtype=np.float64)
    target_array = np.asarray(target, dtype=np.float64)
    if source_array.shape != target_array.shape:
        return False
    return bool(
        np.allclose(
            source_array,
            target_array,
            rtol=DOF_COORDINATE_RTOL,
            atol=DOF_COORDINATE_ATOL,
        )
    )


def _dof_copy_refusal(cause: Exception, detail: str) -> CfdFailure:
    return CfdFailure(
        [
            _finding(
                "cfd.interpolation-failed",
                "error",
                f"Could not interpolate a CFD field onto the model mesh ({cause}), "
                f"and {detail} Copying values by dof index would scramble the field.",
                "Retry the import; report the case if it persists.",
                path="fields",
            )
        ]
    )


def _copy_dofs_if_identical(function: Any, space: Any, cause: Exception) -> Any:
    """Copy dof values by index, but only after verifying dof identity.

    The index copy is valid only when the source and target spaces order
    their dofs identically; verifying that order means comparing the dof
    coordinates dof-by-dof. Any mismatch (different dof counts, reordered
    dofs, or unavailable coordinates) fails closed with a structured
    finding instead of silently scrambling the field.
    """
    try:
        target = fem.Function(space)
    except Exception as copy_exc:  # noqa: BLE001 - reported as the refusal below
        raise _dof_copy_refusal(
            cause, f"the target function could not be built ({copy_exc})."
        ) from cause
    source_values = np.asarray(function.x.array)
    if source_values.size != np.asarray(target.x.array).size:
        raise _dof_copy_refusal(
            cause,
            f"the source has {source_values.size} dofs but the target has "
            f"{np.asarray(target.x.array).size}.",
        ) from cause
    try:
        source_coordinates = _dof_coordinates(function.function_space)
        target_coordinates = _dof_coordinates(space)
    except Exception as coords_exc:  # noqa: BLE001 - identity cannot be verified
        raise _dof_copy_refusal(
            cause, f"the dof coordinates are unavailable ({coords_exc})."
        ) from cause
    if not _dof_coordinates_match(source_coordinates, target_coordinates):
        raise _dof_copy_refusal(
            cause, "the source and target dofs are not in the same order."
        ) from cause
    target.x.array[:] = source_values
    return target


def _interpolate_to(function: Any, space: Any) -> Any:
    mesh = space.mesh
    num_cells = mesh.topology.index_map(mesh.topology.dim).size_local
    cells = np.arange(num_cells, dtype=np.int32)
    padding = 1e2 * np.finfo(mesh.geometry.x.dtype).eps
    try:
        interpolation = fem.create_interpolation_data(
            space, function.function_space, cells, padding=padding
        )
        target = fem.Function(space)
        target.interpolate_nonmatching(function, cells, interpolation)
    except Exception as exc:  # noqa: BLE001 - verified copy or fail closed
        return _copy_dofs_if_identical(function, space, exc)
    return target


def _write_checkpoint(
    path: Path,
    mesh: Any,
    fields: list[tuple[str, Any]],
) -> None:
    """Write the mesh and the named functions into one HDF5 checkpoint.

    ``io4dolfinx`` needs the mesh in the file for ``read_function_from_file``;
    the h5py backend then appends each function at the same timestamp.
    """
    io4dolfinx.write_mesh(filename=path, mesh=mesh, backend=CHECKPOINT_BACKEND)
    for name, function in fields:
        function.name = name
        io4dolfinx.write_function(
            filename=path,
            u=function,
            time=CHECKPOINT_TIMESTAMP,
            name=name,
            backend=CHECKPOINT_BACKEND,
            mode=io4dolfinx.FileMode.append,
        )


def _next_id(entries: list[Any]) -> int:
    ids = [
        entry.get("id")
        for entry in entries
        if isinstance(entry, dict)
        and isinstance(entry.get("id"), int)
        and not isinstance(entry.get("id"), bool)
    ]
    return max(ids, default=0) + 1


def _checkpoint_path_matches(candidate: Any, previous_file: Any, project_dir: Path) -> bool:
    if not isinstance(candidate, str) or not candidate:
        return False
    if _same_state_path(candidate, previous_file, project_dir):
        return True
    return Path(candidate).name.endswith(".cfd-fields.h5")


def _previous_velocity_term(
    state: dict[str, Any], previous: dict[str, Any], project_dir: Path
) -> dict[str, Any] | None:
    for term in _entries(state, "driftTerms", "advectionTerms"):
        if term.get("kind") != "advection":
            continue
        velocity = term.get("velocity")
        if not isinstance(velocity, dict) or velocity.get("kind") != "fem-function":
            continue
        checkpoint = velocity.get("checkpoint")
        if not isinstance(checkpoint, dict):
            continue
        if checkpoint.get("name") != VELOCITY_CHECKPOINT_NAME:
            continue
        if _checkpoint_path_matches(
            checkpoint.get("filename"), previous.get("checkpointFile"), project_dir
        ):
            return term
    return None


def _previous_temperature(
    state: dict[str, Any], previous: dict[str, Any], project_dir: Path
) -> dict[str, Any] | None:
    fields = previous.get("fields")
    temperature_name = fields.get("temperature") if isinstance(fields, dict) else None
    for entry in _entries(state, "temperature"):
        if entry.get("kind") != "checkpoint":
            continue
        if entry.get("checkpointName") != temperature_name:
            continue
        if _checkpoint_path_matches(entry.get("file"), previous.get("checkpointFile"), project_dir):
            return entry
    return None


def _previous_source(
    state: dict[str, Any], previous: dict[str, Any], project_dir: Path
) -> dict[str, Any] | None:
    fields = previous.get("fields")
    source_name = fields.get("source") if isinstance(fields, dict) else None
    if not isinstance(source_name, str) or not source_name:
        return None
    for entry in _entries(state, "sources"):
        checkpoint = entry.get("checkpoint")
        if not isinstance(checkpoint, dict):
            continue
        if checkpoint.get("name") != source_name:
            continue
        if _checkpoint_path_matches(
            checkpoint.get("filename"), previous.get("checkpointFile"), project_dir
        ):
            return entry
    return None


def _find_subdomain(state: dict[str, Any], subdomain_id: int, kind: str) -> dict[str, Any] | None:
    for entry in _entries(state, "subdomains"):
        if entry.get("id") == subdomain_id and entry.get("kind") == kind:
            return entry
    return None


def _patched_state(
    state: dict[str, Any],
    plan: dict[str, Any],
    request: dict[str, Any],
    paths: dict[str, str],
    imported_at: str,
) -> tuple[dict[str, Any], list[str], list[dict[str, Any]]]:
    """Return the updated state, changed state paths, and findings."""
    updated = copy.deepcopy(state)
    project_dir = plan["projectDir"]
    previous = _previous_import(state)
    info = plan["info"]
    material = plan["material"]
    species = plan["species"]
    selection = request["fields"]
    diffusivity = request["diffusivity"]
    findings: list[dict[str, Any]] = []
    changed: set[str] = set()

    # Mesh
    updated["mesh"] = [
        {
            "id": plan["meshId"],
            "kind": "xdmf",
            "coordinateSystem": "cartesian",
            "meshDimension": info["meshDimension"],
            "volumeFile": paths["meshFile"],
            "facetFile": paths["facetFile"],
            "meshName": MESH_NAME,
            "volumeMeshtagsName": MESHTAGS_NAME,
            "surfaceMeshtagsName": MESHTAGS_NAME,
        }
    ]
    changed.add("mesh.0")

    # Subdomains: volume 1 plus one surface per patch.
    subdomains = [entry for entry in _entries(updated, "subdomains") if isinstance(entry, dict)]
    volume_entry = _find_subdomain(updated, 1, "volume")
    if volume_entry is None:
        volume_entry = {"id": 1, "kind": "volume"}
        subdomains.append(volume_entry)
    elif volume_entry.get("materialId") not in (None, material.get("id")):
        findings.append(
            _finding(
                "cfd.volume-rebound",
                "warning",
                f"Volume subdomain 1 is rebound from material {volume_entry.get('materialId')} "
                f"to {material.get('id')} for the CFD domain.",
                "Review the Materials tab after applying.",
                path="subdomains.1",
            )
        )
    if volume_entry.get("name") is None:
        volume_entry["name"] = "CFD volume"
    volume_entry["materialId"] = material.get("id")
    volume_entry.pop("material", None)
    new_tags = {patch["tag"] for patch in info["patches"]}
    old_patches = previous.get("patches") if previous else []
    old_by_tag = {
        patch.get("tag"): patch
        for patch in (old_patches if isinstance(old_patches, list) else [])
        if isinstance(patch, dict)
    }
    for patch in info["patches"]:
        entry = _find_subdomain(updated, patch["tag"], "surface")
        if entry is None:
            entry = {"id": patch["tag"], "kind": "surface"}
            subdomains.append(entry)
        elif (
            isinstance(entry.get("name"), str)
            and entry["name"] != patch["name"]
            and patch["tag"] not in old_by_tag
        ):
            findings.append(
                _finding(
                    "cfd.patch-renamed",
                    "warning",
                    f"Surface subdomain {patch['tag']} is renamed from '{entry['name']}' "
                    f"to the CFD patch '{patch['name']}'.",
                    "Review the Boundary Conditions tab after applying.",
                    path=f"subdomains.{patch['tag']}",
                )
            )
        entry["name"] = patch["name"]
    for tag, old_patch in old_by_tag.items():
        if tag in new_tags:
            continue
        entry = _find_subdomain(updated, tag, "surface")
        if entry is None:
            continue
        if entry.get("name") in (None, old_patch.get("name")):
            subdomains.remove(entry)
            findings.append(
                _finding(
                    "cfd.patch-removed",
                    "info",
                    f"Removed surface subdomain {tag} for the patch no longer in the case.",
                    "No fix needed.",
                    path=f"subdomains.{tag}",
                )
            )
    updated["subdomains"] = subdomains
    changed.add("subdomains")

    # Velocity drift term.
    drift_terms = [entry for entry in _entries(updated, "driftTerms") if isinstance(entry, dict)]
    legacy_terms = updated.get("advectionTerms")
    if isinstance(legacy_terms, list):
        for legacy in legacy_terms:
            if isinstance(legacy, dict) and legacy not in drift_terms:
                drift_terms.append(legacy)
        findings.append(
            _finding(
                "cfd.legacy-advection-terms",
                "info",
                "Moved the deprecated advection_terms entries into driftTerms.",
                "No fix needed.",
                path="driftTerms",
            )
        )
    existing_term = _previous_velocity_term(updated, previous, project_dir) if previous else None
    if existing_term is not None:
        drift_terms = [entry for entry in drift_terms if entry is not existing_term]
    if isinstance(legacy_terms, list):
        updated.pop("advectionTerms", None)
    term_id = (
        existing_term.get("id")
        if existing_term is not None and _is_positive_int(existing_term.get("id"))
        else _next_id(drift_terms)
    )
    drift_terms.append(
        {
            "id": term_id,
            "kind": "advection",
            "name": "CFD velocity",
            "speciesId": species.get("id"),
            "subdomainId": 1,
            "velocity": {
                "kind": "fem-function",
                "checkpoint": {
                    "filename": paths["checkpointFile"],
                    "name": VELOCITY_CHECKPOINT_NAME,
                    "timestamp": CHECKPOINT_TIMESTAMP,
                    "backend": CHECKPOINT_BACKEND,
                    "meshId": plan["meshId"],
                },
            },
        }
    )
    updated["driftTerms"] = drift_terms
    updated.pop("advectionTerms", None)
    changed.add("driftTerms")

    # Temperature: the CFD-owned checkpoint replaces any previous mapping.
    temperature_entries = [
        entry for entry in _entries(updated, "temperature") if isinstance(entry, dict)
    ]
    previous_temperature = (
        _previous_temperature(updated, previous, project_dir) if previous else None
    )
    other_temperature = next(
        (entry for entry in temperature_entries if entry is not previous_temperature),
        None,
    )
    if other_temperature is not None:
        findings.append(
            _finding(
                "cfd.temperature-replaced",
                "warning",
                "The case temperature is replaced by the imported CFD temperature T.",
                "Review the Temperature & Heat tab after applying.",
                path="temperature.0",
                category="temperature",
            )
        )
    temperature_id = (
        previous_temperature.get("id")
        if previous_temperature is not None and _is_positive_int(previous_temperature.get("id"))
        else (
            other_temperature.get("id")
            if other_temperature and _is_positive_int(other_temperature.get("id"))
            else 1
        )
    )
    updated["temperature"] = [
        {
            "id": temperature_id,
            "kind": "checkpoint",
            "file": paths["checkpointFile"],
            "checkpointName": TEMPERATURE_CHECKPOINT_NAME,
            "checkpointTimestamp": CHECKPOINT_TIMESTAMP,
            "checkpointBackend": CHECKPOINT_BACKEND,
            "checkpointMeshId": plan["meshId"],
        }
    ]
    changed.add("temperature.0")

    # Source: add/replace the selected mapping, or clear the previous one.
    sources = [entry for entry in _entries(updated, "sources") if isinstance(entry, dict)]
    previous_source = _previous_source(updated, previous, project_dir) if previous else None
    source_selection = selection.get("source")
    if isinstance(source_selection, dict):
        if previous_source is not None:
            sources.remove(previous_source)
        source_id = (
            previous_source.get("id")
            if previous_source is not None and _is_positive_int(previous_source.get("id"))
            else _next_id(sources)
        )
        source_name = _sanitize_token(str(source_selection["name"]), "cfd_source")
        entry: dict[str, Any] = {
            "id": source_id,
            "kind": source_selection["kind"],
            "name": source_name,
            "volumeId": 1,
            "unit": source_selection["unit"],
            "scale": float(source_selection["scale"]),
            "checkpoint": {
                "filename": paths["checkpointFile"],
                "name": source_name,
                "timestamp": CHECKPOINT_TIMESTAMP,
                "backend": CHECKPOINT_BACKEND,
                "meshId": plan["meshId"],
            },
        }
        if source_selection["kind"] == "particle":
            entry["speciesId"] = source_selection.get("speciesId")
        sources.append(entry)
        changed.add("sources")
    elif previous_source is not None:
        sources.remove(previous_source)
        findings.append(
            _finding(
                "cfd.source-removed",
                "info",
                "Removed the previous CFD source mapping because no source is selected.",
                "No fix needed.",
                path="sources",
                category="sources",
            )
        )
        changed.add("sources")
    updated["sources"] = sources

    # Material diffusivity override.
    material_id = material.get("id")
    previous_diffusivity = (previous.get("diffusivity") or {}) if previous is not None else {}
    old_material_id = previous_diffusivity.get("materialId")
    if _is_positive_int(old_material_id) and old_material_id != material_id:
        old_material = next(
            (
                entry
                for entry in _entries(updated, "materials")
                if entry.get("id") == old_material_id
            ),
            None,
        )
        if old_material is not None and isinstance(old_material.get("diffusivity"), dict):
            override = old_material["diffusivity"]
            if override.get("source") == "cfd":
                old_material.pop("diffusivity", None)
                changed.add(f"materials.{old_material_id}.diffusivity")
                findings.append(
                    _finding(
                        "cfd.diffusivity-moved",
                        "info",
                        f"Cleared the CFD diffusivity override from material {old_material_id}.",
                        "No fix needed.",
                        path=f"materials.{old_material_id}.diffusivity",
                        category="materials",
                    )
                )
    material_entry = next(
        (entry for entry in _entries(updated, "materials") if entry.get("id") == material_id),
        None,
    )
    if material_entry is None:
        raise CfdFailure(
            [
                _finding(
                    "cfd.material-species",
                    "error",
                    f"Material {material_id} disappeared while patching the state.",
                    "Retry the import.",
                    path="materials",
                    category="materials",
                )
            ]
        )
    cfd_id = (
        previous.get("id") if previous is not None and _is_positive_int(previous.get("id")) else 1
    )
    material_entry["diffusivity"] = {
        "kind": "checkpoint",
        "checkpoint": {
            "filename": paths["checkpointFile"],
            "name": DIFFUSIVITY_CHECKPOINT_NAME,
            "timestamp": CHECKPOINT_TIMESTAMP,
            "backend": CHECKPOINT_BACKEND,
            "family": "P",
            "order": 1,
            "meshId": plan["meshId"],
        },
        "source": "cfd",
        "cfdImportId": cfd_id,
        "materialId": material_id,
        "speciesId": species.get("id"),
    }
    changed.add(f"materials.{material_id}.diffusivity")

    # Provenance.
    source_name = (
        _sanitize_token(str(source_selection["name"]), "cfd_source")
        if isinstance(source_selection, dict)
        else None
    )
    entry = {
        "id": cfd_id,
        "casePath": paths["casePath"],
        "sourceTime": plan["time"],
        "cellType": info["cellType"],
        "cellCount": info["cellCount"],
        "meshFile": paths["meshFile"],
        "facetFile": paths["facetFile"],
        "checkpointFile": paths["checkpointFile"],
        "fields": {
            "velocity": VELOCITY_CHECKPOINT_NAME,
            "temperature": TEMPERATURE_CHECKPOINT_NAME,
            "turbulentViscosity": NUT_CHECKPOINT_NAME,
            **({"source": source_name} if source_name else {}),
            "diffusivity": DIFFUSIVITY_CHECKPOINT_NAME,
        },
        "diffusivity": {
            "materialId": material_id,
            "speciesId": species.get("id"),
            "turbulentSchmidtNumber": float(diffusivity["turbulentSchmidtNumber"]),
            "stabilizationDelta": float(diffusivity["stabilizationDelta"]),
            "includeStabilization": bool(diffusivity["includeStabilization"]),
        },
        "patches": info["patches"],
        "importedAt": imported_at,
    }
    if info.get("regionLabel"):
        entry["region"] = info["regionLabel"]
    if isinstance(source_selection, dict):
        entry["source"] = {
            "kind": source_selection["kind"],
            "name": source_name,
            "unit": source_selection["unit"],
            "scale": float(source_selection["scale"]),
            **(
                {"speciesId": source_selection.get("speciesId")}
                if source_selection["kind"] == "particle"
                else {}
            ),
            "volumeId": 1,
        }
    updated["cfd"] = [entry]
    changed.add("cfd.0")

    return updated, sorted(changed), findings


def apply_cfd_handoff(request: dict[str, Any]) -> dict[str, Any]:
    """Write the CFD mesh/checkpoint artifacts and return the patched state."""
    _print_progress("Applying CFD field handoff")
    empty: dict[str, Any] = {
        "success": False,
        "fields": [],
        "findings": [],
        "changedPaths": [],
    }
    project_dir = _project_directory(request)
    _, findings = _validate_request_shape(request, project_dir, True, True)
    if _first_error(findings):
        return {**empty, "error": _first_error(findings), "findings": findings}
    state, _ = _resolve_state(request)
    if not isinstance(state, dict):
        return {**empty, "error": "Case state must be a JSON object."}

    try:
        plan = _build_plan(request, state)
        if _first_error(plan["findings"]):
            return {
                **empty,
                "error": _first_error(plan["findings"]),
                "findings": plan["findings"],
                "fields": plan["fields"],
            }
        working_dir = plan["workingDir"]
        working_dir.mkdir(parents=True, exist_ok=True)
        stem = _project_stem(request, state)
        mesh_target = working_dir / f"{stem}.cfd-mesh.xdmf"
        facet_target = working_dir / f"{stem}.cfd-facets.xdmf"
        checkpoint_target = working_dir / f"{stem}.cfd-fields.h5"
        staging_dir = Path(tempfile.mkdtemp(prefix=".nuke-festim-cfd-", dir=str(working_dir)))
        try:
            _print_progress("Writing CFD mesh")
            model_mesh, staged_volume, staged_facet = _stable_model_mesh(staging_dir, stem, plan)
            mesh_dimension = model_mesh.topology.dim
            plan["info"]["meshDimension"] = mesh_dimension

            _print_progress("Writing CFD fields")
            functions = plan["functions"]
            velocity_model = _interpolate_to(
                functions["velocity"], _cg1_space(model_mesh, vector=True)
            )
            temperature_model = _interpolate_to(
                functions["temperature"], _cg1_space(model_mesh, vector=False)
            )
            turbulent_model = _interpolate_to(
                functions["turbulentViscosity"], _cg1_space(model_mesh, vector=False)
            )
            diffusivity_model = _diffusivity_values(
                model_mesh,
                temperature_model,
                turbulent_model,
                velocity_model,
                plan["d0"],
                plan["eD"],
                plan["diffusivity"],
            )
            checkpoint_fields: list[tuple[str, Any]] = [
                (VELOCITY_CHECKPOINT_NAME, velocity_model),
                (TEMPERATURE_CHECKPOINT_NAME, temperature_model),
                (NUT_CHECKPOINT_NAME, turbulent_model),
            ]
            if plan["functions"].get("source") is not None:
                source_model = _interpolate_to(
                    functions["source"], _cg1_space(model_mesh, vector=False)
                )
                source_name = _sanitize_token(
                    str(request["fields"]["source"]["name"]), "cfd_source"
                )
                source_model.x.array[:] = source_model.x.array * float(
                    request["fields"]["source"]["scale"]
                )
                checkpoint_fields.append((source_name, source_model))
            checkpoint_fields.append((DIFFUSIVITY_CHECKPOINT_NAME, diffusivity_model["function"]))
            staged_checkpoint = staging_dir / f"{stem}.cfd-fields.h5"
            _write_checkpoint(staged_checkpoint, model_mesh, checkpoint_fields)

            paths = {
                "casePath": _state_path(_foam_path(request, project_dir), project_dir),
                "meshFile": _state_path(mesh_target, project_dir),
                "facetFile": _state_path(facet_target, project_dir),
                "checkpointFile": _state_path(checkpoint_target, project_dir),
            }
            imported_at = datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")
            updated, changed_paths, patch_findings = _patched_state(
                state, plan, request, paths, imported_at
            )
            findings_out = list(plan["findings"]) + patch_findings

            _print_progress("Installing CFD artifacts")
            for source_path, target_path in (
                (staged_volume, mesh_target),
                (staged_volume.with_suffix(".h5"), mesh_target.with_suffix(".h5")),
                (staged_facet, facet_target),
                (staged_facet.with_suffix(".h5"), facet_target.with_suffix(".h5")),
                (staged_checkpoint, checkpoint_target),
            ):
                if not source_path.is_file():
                    raise CfdFailure(
                        [
                            _finding(
                                "cfd.write-failed",
                                "error",
                                f"The CFD artifact {source_path.name} was not written.",
                                "Retry the import.",
                                path="mesh",
                            )
                        ]
                    )
                os.replace(source_path, target_path)
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)
    except CfdFailure as failure:
        return {
            **empty,
            "error": _first_error(failure.findings) or str(failure),
            "findings": failure.findings,
        }
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        return {**empty, "error": f"CFD import failed: {exc}"}

    # The import consumed the mesh/fields; drop the disposable OpenFOAM
    # overlay when the foam path was one (best-effort, never fails the apply).
    with contextlib.suppress(Exception):
        _remove_consumed_festim_overlay(_foam_path(request, project_dir))

    return {
        "success": True,
        "state": updated,
        "meshFile": paths["meshFile"],
        "facetFile": paths["facetFile"],
        "checkpointFile": paths["checkpointFile"],
        "fields": plan["fields"],
        "findings": findings_out,
        "changedPaths": changed_paths,
    }


def main() -> int:
    """CLI entry point: read a JSON request file and dispatch on operation."""
    parser = argparse.ArgumentParser(description="CFD field handoff driver for festim-studio.")
    parser.add_argument("--request", required=True, help="Path to JSON request file.")
    args = parser.parse_args()

    request_path = Path(args.request).resolve()
    try:
        with open(request_path, encoding="utf-8") as handle:
            file_request = json.load(handle)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"success": False, "error": str(exc)}))
        return 1
    if not isinstance(file_request, dict):
        print(json.dumps({"success": False, "error": "Request file must contain a JSON object."}))
        return 1

    operation = str(file_request.get("operation", "preview"))
    try:
        if operation in _INSPECT_OPERATIONS:
            result = inspect_cfd_case(file_request)
        elif operation in _PREVIEW_OPERATIONS:
            result = preview_cfd_handoff(file_request)
        elif operation in _APPLY_OPERATIONS:
            result = apply_cfd_handoff(file_request)
        else:
            result = {"success": False, "error": f"Unknown operation: {operation}"}
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        result = {"success": False, "error": str(exc), "traceback": traceback.format_exc()}

    print(json.dumps(result))
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
