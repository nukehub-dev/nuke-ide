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
"""foamForNuclear bridge for openfoam-studio.

One `--request <json>` file selects the operation; exactly one JSON object is
printed on stdout and progress goes to stderr. Heavy foamForNuclear imports are
lazy so this module stays importable in a minimal Python environment.

The bridge builds structured nuclear cases through the foamForNuclear Python
API. It never accepts raw OpenFOAM dictionaries or shell commands.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata
import importlib.util
import inspect
import json
import math
import numbers
import os
import re
import shutil
import sys
import traceback
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

TARGET_FFN_VERSION = "v2512"
TARGET_OPENFOAM_VERSION = "v2606"
STATE_SCHEMA_VERSION = "0.1.0"
PROJECT_SUFFIX = ".nuke-openfoam"
GUIDED_TEMPLATE_ID = "slab-1d-1g"
GUIDED_APPLICATION = "GeN-Foam"
GUIDED_LOG_NAME = "log.GeN-Foam"
MAX_ARTIFACTS = 250
OPENMC_DEFAULT_STATE_NAME = "openmc"
OPENMC_DOMAIN_TYPES = ("cell", "material", "universe")
MAX_SCATTERING_ORDER = 6
MIN_ENERGY_GROUP_EDGES = 2

GROUP_VECTOR_KEYS = (
    "removalXS",
    "nuFissionXS",
    "powerXS",
    "discFactor",
    "chiPrompt",
    "chiDelayed",
    "inverseVelocity",
    "diffusionCoefficient",
    "integralFlux",
)

SOLVER_CATALOG = [
    {
        "id": "diffusionNeutronics",
        "label": "Diffusion neutronics",
        "kind": "neutronics",
        "description": "Multi-group neutron diffusion with delayed precursors.",
    },
    {
        "id": "SP3Neutronics",
        "label": "SP3 neutronics",
        "kind": "neutronics",
        "description": "Simplified P3 transport approximation.",
    },
    {
        "id": "SNNeutronics",
        "label": "SN neutronics",
        "kind": "neutronics",
        "description": "Discrete-ordinates transport on an unstructured mesh.",
    },
    {
        "id": "adjointDiffusion",
        "label": "Adjoint diffusion",
        "kind": "neutronics",
        "description": "Adjoint multi-group diffusion for importance and kinetics.",
    },
    {
        "id": "pointKinetics",
        "label": "Point kinetics",
        "kind": "neutronics",
        "description": "Lumped point-kinetics model coupled to thermal hydraulics.",
    },
    {
        "id": "onePhase",
        "label": "One-phase thermal hydraulics",
        "kind": "thermalHydraulics",
        "description": "Single-phase RANS and porous thermal hydraulics.",
    },
    {
        "id": "twoPhase",
        "label": "Two-phase thermal hydraulics",
        "kind": "thermalHydraulics",
        "description": "Euler-Euler porous two-phase thermal hydraulics.",
    },
    {
        "id": "compressibleInterFoam",
        "label": "Compressible interFoam",
        "kind": "thermalHydraulics",
        "description": "Compressible two-phase volume-of-fluid flow.",
    },
    {
        "id": "rhoPimpleFoam",
        "label": "rhoPimpleFoam",
        "kind": "thermalHydraulics",
        "description": "Transient compressible turbulent flow.",
    },
    {
        "id": "offbeat",
        "label": "OFFBEAT fuel performance",
        "kind": "fuelPerformance",
        "description": "Fuel thermomechanics, fission gas release, and burnup.",
    },
]

TUTORIAL_CATALOG = [
    {
        "id": GUIDED_TEMPLATE_ID,
        "name": "Guided 1D reactor slab",
        "kind": "guided",
        "description": "One-group diffusion in a 1.5 m slab with the foamForNuclear tutorial cross sections.",
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics",
        "reference": "foamForNuclear guided reactor slab (1D, 1 group)",
    },
    {
        "id": "2d-fftf",
        "name": "2D FFTF core",
        "kind": "reactor",
        "description": "Fast Flux Test Facility core reference case for coupled neutronics and thermal hydraulics.",
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor case 2D_FFTF",
    },
    {
        "id": "3d-small-esfr",
        "name": "3D SmallESFR core",
        "kind": "reactor",
        "description": "Small sodium-cooled fast reactor core reference case.",
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor case 3D_SmallESFR",
    },
    {
        "id": "msr",
        "name": "Molten salt reactor",
        "kind": "reactor",
        "description": (
            "Molten-salt reactor reference with liquid-fuel salt neutronics and porous "
            "thermal hydraulics."
        ),
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor case 2D_MSFR",
    },
    {
        "id": "htgr",
        "name": "HTGR core",
        "kind": "reactor",
        "description": (
            "High-temperature gas-cooled reactor core reference with graphite-moderated "
            "fuel and gas coolant."
        ),
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor case 3D_HTR-10",
    },
    {
        "id": "sfr",
        "name": "Sodium fast reactor",
        "kind": "reactor",
        "description": "Sodium-cooled fast reactor core reference with coupled neutronics.",
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor cases 2D_FFTF and 3D_SmallESFR",
    },
    {
        "id": "offbeat-fuel-pin",
        "name": "OFFBEAT fuel pin",
        "kind": "fuel",
        "description": "Fuel-pin thermomechanics and fission gas release with OFFBEAT.",
        "buildable": False,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear fuel-performance cases",
    },
    {
        "id": "generic-pwr",
        "name": "Generic PWR fuel rod",
        "kind": "fuel",
        "description": (
            "Generic pressurized-water reactor fuel rod for OFFBEAT thermomechanics and "
            "fission-gas release."
        ),
        "buildable": False,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear fuel-performance case generic_pwr",
    },
    {
        "id": "triso-benchmark",
        "name": "TRISO fuel benchmark",
        "kind": "fuel",
        "description": (
            "TRISO-coated particle benchmarks for OFFBEAT fuel thermomechanics and "
            "failure behaviour."
        ),
        "buildable": False,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear TRISO benchmark cases",
    },
]


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _module_available(name: str) -> bool:
    """Probe an importable module without importing it."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ModuleNotFoundError, ValueError):
        return False


HAS_FFN = _module_available("foamForNuclear")


def _finding(
    severity: str,
    code: str,
    message: str,
    suggestion: str | None = None,
    path: str | None = None,
) -> dict[str, Any]:
    """Build one structured finding."""
    finding: dict[str, Any] = {"severity": severity, "code": code, "message": message}
    if suggestion is not None:
        finding["suggestion"] = suggestion
    if path is not None:
        finding["path"] = path
    return finding


def _normalize_version(value: Any) -> str:
    """Normalize a version token such as `v2606` to `2606`."""
    if value is None:
        return ""
    text = str(value).strip().lower()
    if text.startswith("v"):
        text = text[1:]
    return text


def _distribution_version(name: str) -> str | None:
    """Read a distribution version without importing the package."""
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None
    except Exception:
        return None


def _is_number(value: Any) -> bool:
    """True for a finite int/float (never a bool)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value


def _is_finite_number(value: Any) -> bool:
    """True for a finite int/float/numpy scalar (never a bool)."""
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        return False
    return math.isfinite(float(value))


def _finite_float(value: Any, default: float) -> float:
    """Return a finite float or the default."""
    if _is_number(value):
        number = float(value)
        if number == number and abs(number) != float("inf"):
            return number
    return default


def _positive_int(value: Any, default: int) -> int:
    """Return a positive integer or the default."""
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return default


def _positive_float(value: Any, default: float) -> float:
    """Return a positive float or the default."""
    number = _finite_float(value, default)
    return number if number > 0 else default


def _number_list(value: Any, default: list[float]) -> list[float]:
    """Normalize a numeric list, falling back to a default."""
    if isinstance(value, list) and value and all(_is_number(entry) for entry in value):
        return [float(entry) for entry in value]
    return list(default)


def _matrix(value: Any, group_count: int) -> list[list[float]]:
    """Normalize a square group matrix."""
    if (
        isinstance(value, list)
        and len(value) == group_count
        and all(isinstance(row, list) and len(row) == group_count for row in value)
    ):
        return [[float(entry) for entry in row] for row in value]
    size = max(group_count, 1)
    return [[0.0 for _ in range(size)] for _ in range(size)]


def _now() -> str:
    """ISO timestamp for project metadata."""
    return datetime.now(UTC).isoformat()


def _read_json(path: Path) -> Any:
    """Read one JSON document."""
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    """Write one pretty JSON document with a trailing newline."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def _load_project(path: Path) -> dict[str, Any]:
    """Read a `.nuke-openfoam` file and return its state object."""
    payload = _read_json(path)
    if isinstance(payload, dict) and isinstance(payload.get("state"), dict):
        return payload["state"]
    if isinstance(payload, dict) and isinstance(payload.get("metadata"), dict):
        return payload
    raise ValueError("Project file does not contain an OpenFOAM Studio state.")


def default_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the guided one-group slab state."""
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    length = _positive_float(params.get("length"), 1.5)
    cells = _positive_int(params.get("cells"), 150)
    cross_section = params.get("crossSection")
    if (
        isinstance(cross_section, list)
        and len(cross_section) == 2
        and all(_is_number(entry) and entry > 0 for entry in cross_section)
    ):
        width, depth = float(cross_section[0]), float(cross_section[1])
    else:
        width, depth = 0.1, 0.1
    fuel_fraction = _finite_float(params.get("fuelFraction"), 0.4)
    where = fuel_fraction if 0 < fuel_fraction <= 1 else 0.4
    zone = {
        "name": "zone0",
        "fuelFraction": where,
        "removalXS": [5.0082],
        "nuFissionXS": [5.5675],
        "powerXS": [1.0],
        "scatteringMatrixP0": [[0.1]],
        "discFactor": [1.0],
        "chiPrompt": [1.0],
        "chiDelayed": [1.0],
        "inverseVelocity": [7.1e-08],
        "diffusionCoefficient": [0.1275],
        "integralFlux": [1.0],
        "decayConstant": [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
        "delayedFraction": [
            7.2315e-05,
            0.000609661,
            0.000471181,
            0.00118907,
            0.000445487,
            9.58515e-05,
        ],
    }
    return {
        "metadata": {
            "name": "Guided 1D slab",
            "description": "One-group neutron diffusion in a 1D reactor slab.",
            "created": now,
            "modified": now,
        },
        "solver": GUIDED_APPLICATION,
        "templateId": GUIDED_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": length,
            "crossSection": [width, depth],
            "cells": cells,
        },
        "nuclearData": {"stateName": "reference", "zones": [zone]},
        "boundaryConditions": [
            {"patch": "walls", "kind": "zeroGradient"},
            {"patch": "top", "kind": "fixedValue", "value": 0.0},
            {"patch": "bottom", "kind": "fixedValue", "value": 0.0},
        ],
        "run": {
            "endTime": _positive_float(params.get("endTime"), 1.0),
            "deltaT": _positive_float(params.get("deltaT"), 1e-9),
            "writeInterval": _positive_float(params.get("writeInterval"), 1.0),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": True,
            "processes": _positive_int(params.get("processes"), 1),
        },
        "artifacts": {},
    }


def _validate_parameters(parameters: Any) -> list[dict[str, Any]]:
    """Validate guided-case parameter overrides."""
    if parameters is None:
        return []
    if not isinstance(parameters, dict):
        return [_finding("error", "openfoam.invalid-parameters", "Parameters must be an object.")]
    findings: list[dict[str, Any]] = []
    for key in ("length", "endTime", "deltaT", "writeInterval"):
        value = parameters.get(key)
        if value is not None and (not _is_number(value) or value <= 0):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-parameters",
                    f"{key} must be positive.",
                    path=f"parameters.{key}",
                )
            )
    cells = parameters.get("cells")
    if cells is not None and (not isinstance(cells, int) or isinstance(cells, bool) or cells <= 0):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "cells must be a positive integer.",
                path="parameters.cells",
            )
        )
    processes = parameters.get("processes")
    if processes is not None and (
        not isinstance(processes, int) or isinstance(processes, bool) or processes <= 0
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "processes must be a positive integer.",
                path="parameters.processes",
            )
        )
    fuel_fraction = parameters.get("fuelFraction")
    if fuel_fraction is not None and (
        not _is_number(fuel_fraction) or fuel_fraction <= 0 or fuel_fraction > 1
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "fuelFraction must be between 0 and 1.",
                path="parameters.fuelFraction",
            )
        )
    cross_section = parameters.get("crossSection")
    if cross_section is not None and (
        not isinstance(cross_section, list)
        or len(cross_section) != 2
        or not all(_is_number(entry) and entry > 0 for entry in cross_section)
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "crossSection must be two positive dimensions.",
                path="parameters.crossSection",
            )
        )
    return findings


def _validate_build_request(request: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate buildCase fields before any dependency gate."""
    findings: list[dict[str, Any]] = []
    template = request.get("templateId")
    if not isinstance(template, str) or not template.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-template",
                "A case template is required.",
                path="templateId",
            )
        )
    elif template != GUIDED_TEMPLATE_ID:
        findings.append(
            _finding(
                "error",
                "openfoam.unsupported-template",
                f"Template '{template}' is not buildable yet.",
                suggestion=f"Use the guided template '{GUIDED_TEMPLATE_ID}'.",
                path="templateId",
            )
        )
    name = request.get("projectName")
    if not isinstance(name, str) or not name.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-project-name",
                "A project name is required.",
                path="projectName",
            )
        )
    elif not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name.strip()):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-project-name",
                "Project name must use letters, digits, dots, underscores, or dashes.",
                path="projectName",
            )
        )
    output = request.get("outputDirectory")
    if not isinstance(output, str) or not output.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-output-directory",
                "An output directory is required.",
                path="outputDirectory",
            )
        )
    findings.extend(_validate_parameters(request.get("parameters")))
    return findings


def _validate_state(state: Any) -> list[dict[str, Any]]:
    """Validate a project state before running."""
    findings: list[dict[str, Any]] = []
    if not isinstance(state, dict):
        return [_finding("error", "openfoam.missing-state", "Project state is required.")]
    if state.get("solver") not in (GUIDED_APPLICATION, "OFFBEAT"):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-solver",
                f"Unknown solver '{state.get('solver')}'.",
                path="solver",
            )
        )
    template = state.get("templateId")
    if not isinstance(template, str) or not template:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-template",
                "A case template is required.",
                path="templateId",
            )
        )

    mesh = state.get("mesh")
    if not isinstance(mesh, dict):
        findings.append(
            _finding("error", "openfoam.missing-mesh", "A block mesh is required.", path="mesh")
        )
    else:
        if mesh.get("kind") != "blockMesh":
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh",
                    "Only blockMesh is supported.",
                    path="mesh.kind",
                )
            )
        if not _is_number(mesh.get("length")) or mesh.get("length") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-length",
                    "Mesh length must be positive.",
                    path="mesh.length",
                )
            )
        cross_section = mesh.get("crossSection")
        if (
            not isinstance(cross_section, list)
            or len(cross_section) != 2
            or not all(_is_number(entry) and entry > 0 for entry in cross_section)
        ):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-cross-section",
                    "Mesh cross-section must be two positive dimensions.",
                    path="mesh.crossSection",
                )
            )
        cells = mesh.get("cells")
        if not isinstance(cells, int) or isinstance(cells, bool) or cells <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-cells",
                    "Mesh cells must be a positive integer.",
                    path="mesh.cells",
                )
            )

    nuclear_data = state.get("nuclearData")
    zones = nuclear_data.get("zones") if isinstance(nuclear_data, dict) else None
    if not isinstance(nuclear_data, dict) or not isinstance(zones, list) or not zones:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-nuclear-data",
                "At least one nuclear-data zone is required.",
                path="nuclearData.zones",
            )
        )
    else:
        names: set[str] = set()
        for index, zone in enumerate(zones):
            path = f"nuclearData.zones[{index}]"
            if not isinstance(zone, dict):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "Zone must be an object.",
                        path=path,
                    )
                )
                continue
            name = zone.get("name")
            if isinstance(name, str) and name:
                if name in names:
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.duplicate-nuclear-zone",
                            f"Duplicate zone '{name}'.",
                            path=f"{path}.name",
                        )
                    )
                names.add(name)
            removal = zone.get("removalXS")
            group_count = len(removal) if isinstance(removal, list) else 0
            for key in GROUP_VECTOR_KEYS:
                vector = zone.get(key)
                if (
                    group_count == 0
                    or not isinstance(vector, list)
                    or len(vector) != group_count
                    or not all(_is_number(entry) for entry in vector)
                ):
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.invalid-nuclear-data",
                            f"{key} must have one finite value per energy group.",
                            path=f"{path}.{key}",
                        )
                    )
            matrix = zone.get("scatteringMatrixP0")
            if (
                group_count == 0
                or not isinstance(matrix, list)
                or len(matrix) != group_count
                or not all(
                    isinstance(row, list)
                    and len(row) == group_count
                    and all(_is_number(entry) for entry in row)
                    for row in matrix
                )
            ):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "scatteringMatrixP0 must be a square group matrix.",
                        path=f"{path}.scatteringMatrixP0",
                    )
                )
            decay = zone.get("decayConstant")
            delayed = zone.get("delayedFraction")
            if (
                not isinstance(decay, list)
                or not isinstance(delayed, list)
                or not decay
                or len(decay) != len(delayed)
                or not all(_is_number(entry) for entry in decay)
                or not all(_is_number(entry) for entry in delayed)
            ):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "Delayed-group vectors must be non-empty and the same length.",
                        path=path,
                    )
                )

    provenance = nuclear_data.get("provenance") if isinstance(nuclear_data, dict) else None
    if provenance is not None:
        findings.extend(_validate_nuclear_provenance(provenance))

    boundaries = state.get("boundaryConditions")
    if not isinstance(boundaries, list) or not boundaries:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-boundary-conditions",
                "At least one boundary condition is required.",
                path="boundaryConditions",
            )
        )
    else:
        patches: set[str] = set()
        for index, boundary in enumerate(boundaries):
            path = f"boundaryConditions[{index}]"
            if not isinstance(boundary, dict):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-boundary-condition",
                        "Boundary must be an object.",
                        path=path,
                    )
                )
                continue
            patch = boundary.get("patch")
            if isinstance(patch, str) and patch:
                if patch in patches:
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.duplicate-boundary-patch",
                            f"Duplicate patch '{patch}'.",
                            path=f"{path}.patch",
                        )
                    )
                patches.add(patch)
            if boundary.get("kind") not in ("zeroGradient", "fixedValue", "wall", "symmetry"):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-boundary-condition",
                        "Unsupported boundary kind.",
                        path=f"{path}.kind",
                    )
                )

    run = state.get("run")
    if not isinstance(run, dict):
        findings.append(
            _finding("error", "openfoam.missing-run", "Run settings are required.", path="run")
        )
    else:
        if not _is_number(run.get("endTime")) or run.get("endTime") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-end-time",
                    "End time must be positive.",
                    path="run.endTime",
                )
            )
        if not _is_number(run.get("deltaT")) or run.get("deltaT") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-delta-t",
                    "Time step must be positive.",
                    path="run.deltaT",
                )
            )
        if not _is_number(run.get("writeInterval")) or run.get("writeInterval") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-write-interval",
                    "Write interval must be positive.",
                    path="run.writeInterval",
                )
            )
        processes = run.get("processes")
        if not isinstance(processes, int) or isinstance(processes, bool) or processes <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-processes",
                    "Processes must be a positive integer.",
                    path="run.processes",
                )
            )
    return findings


def _resolve_output_directory(output: str, working_directory: str | None) -> Path:
    """Resolve the output directory and enforce the workspace boundary."""
    output_path = Path(output).expanduser()
    if not output_path.is_absolute():
        base = Path(working_directory).expanduser() if working_directory else Path.cwd()
        output_path = base / output_path
    output_path = output_path.resolve()
    if working_directory:
        workspace = Path(working_directory).expanduser().resolve()
        try:
            output_path.relative_to(workspace)
        except ValueError:
            raise ValueError(
                f"Output directory must stay inside the workspace: {workspace}"
            ) from None
    return output_path


def _resolve_project_name(name: str) -> str:
    """Normalize a project name and strip the project suffix when present."""
    candidate = name.strip()
    if candidate.endswith(PROJECT_SUFFIX):
        candidate = candidate[: -len(PROJECT_SUFFIX)]
    return candidate


def _build_model(state: dict[str, Any], case_directory: Path) -> Any:
    """Build and export the guided case through the foamForNuclear API."""
    import foamForNuclear as ffn
    import foamForNuclear.boundaryConditions as bc
    import foamForNuclear.mesh as mesh

    if state.get("solver") != GUIDED_APPLICATION:
        raise ValueError("Only GeN-Foam guided cases are supported by the builder.")

    mesh_state = state["mesh"]
    zone_state = state["nuclearData"]["zones"][0]
    region = str(mesh_state.get("region") or "neutroRegion")
    length = _positive_float(mesh_state.get("length"), 1.5)
    cells = _positive_int(mesh_state.get("cells"), 150)
    cross_section = mesh_state.get("crossSection")
    if isinstance(cross_section, list) and len(cross_section) == 2:
        width = _positive_float(cross_section[0], 0.1)
        depth = _positive_float(cross_section[1], 0.1)
    else:
        width, depth = 0.1, 0.1

    block_mesh = mesh.BlockMesh(region=region)
    zone_name = str(zone_state.get("name") or "zone0")
    zone = block_mesh.create_cube(
        zone_name,
        -width / 2.0,
        -depth / 2.0,
        0.0,
        width / 2.0,
        depth / 2.0,
        length,
        1,
        1,
        cells,
    )

    walls = mesh.Face("walls", boundaryType="wall")
    walls.add_sub_face(zone.frontFace())
    walls.add_sub_face(zone.backFace())
    walls.add_sub_face(zone.leftFace())
    walls.add_sub_face(zone.rightFace())
    top = mesh.Face("top")
    top.add_sub_face(zone.topFace())
    bottom = mesh.Face("bottom")
    bottom.add_sub_face(zone.bottomFace())
    block_mesh.add_boundary(walls)
    block_mesh.add_boundary(top)
    block_mesh.add_boundary(bottom)

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region=region)
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    default_flux.internalField = 1e21
    for boundary in state.get("boundaryConditions") or []:
        if not isinstance(boundary, dict):
            continue
        patch = boundary.get("patch")
        if not isinstance(patch, str):
            continue
        default_flux.set_boundary_condition(patch, _make_boundary_condition(bc, boundary))
    time_folder.append(default_flux)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region=region,
        solver="diffusionNeutronics",
        mesh=block_mesh,
    )
    # The solver owns the initial fields in the current FFN API; bind the
    # tutorial time folder so the export writes the field and reactor state.
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "steadyState"
    processes = _positive_int(state.get("run", {}).get("processes"), 1)
    if processes > 1:
        neutronics_solver.decomposeParDict.numberOfSubdomains = processes

    nuclear_data = neutronics_solver.nuclearData
    nuclear_state = ffn.nuclearData.NuclearDataState(
        name=str(state["nuclearData"].get("stateName") or "reference"),
        zones=[_make_nuclear_zone(ffn, zone_state)],
    )
    nuclear_data.add_state(nuclear_state)

    # foamForNuclear's exporter walks a relative caseFolder and cannot create an
    # absolute path (its first split component is empty). Export from the parent
    # directory, then restore the absolute path for ffn.run/model.keff.
    model = ffn.Case(caseFolder=case_directory.name)
    model.solvers.append(neutronics_solver)
    model.timeFolders = [time_folder]

    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.endTime = _positive_float(state["run"].get("endTime"), 1.0)
    settings.deltaT = _positive_float(state["run"].get("deltaT"), 1e-9)
    settings.writeControl = str(state["run"].get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state["run"].get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = bool(state["run"].get("adjustTimeStep", True))

    _print_progress(f"Exporting case to {case_directory}")
    cwd = os.getcwd()
    os.chdir(case_directory.parent)
    try:
        model.export_to_openfoam()
    finally:
        os.chdir(cwd)
    model.caseFolder = str(case_directory)
    return model


def _make_boundary_condition(boundary_module: Any, boundary: dict[str, Any]) -> Any:
    """Map a structured boundary to a foamForNuclear patch object."""
    kind = boundary.get("kind")
    if kind == "fixedValue":
        return boundary_module.FixedValue(_finite_float(boundary.get("value"), 0.0))
    if kind == "symmetry":
        return boundary_module.Symmetry()
    return boundary_module.ZeroGradient()


def _make_nuclear_zone(ffn: Any, zone: dict[str, Any]) -> Any:
    """Build one foamForNuclear nuclear-data zone."""
    group_count = len(zone.get("removalXS") or [1])
    return ffn.nuclearData.NuclearDataZone(
        str(zone.get("name") or "zone0"),
        fuelFraction=_finite_float(zone.get("fuelFraction"), 0.4),
        removalXS=_number_list(zone.get("removalXS"), [5.0082]),
        nuFissionXS=_number_list(zone.get("nuFissionXS"), [5.5675]),
        powerXS=_number_list(zone.get("powerXS"), [1.0]),
        scatteringMatrixP0=_matrix(zone.get("scatteringMatrixP0"), group_count),
        discFactor=_number_list(zone.get("discFactor"), [1.0]),
        chiPrompt=_number_list(zone.get("chiPrompt"), [1.0]),
        chiDelayed=_number_list(zone.get("chiDelayed"), [1.0]),
        inverseVelocity=_number_list(zone.get("inverseVelocity"), [7.1e-08]),
        diffusionCoefficient=_number_list(zone.get("diffusionCoefficient"), [0.1275]),
        integralFlux=_number_list(zone.get("integralFlux"), [1.0]),
        decayConstant=_number_list(
            zone.get("decayConstant"),
            [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
        ),
        delayedFraction=_number_list(
            zone.get("delayedFraction"),
            [7.2315e-05, 0.000609661, 0.000471181, 0.00118907, 0.000445487, 9.58515e-05],
        ),
    )


def check_environment(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI."""
    _print_progress("Checking foamForNuclear and OpenFOAM environment")
    findings: list[dict[str, Any]] = []
    missing: list[str] = []

    ffn_available = False
    try:
        import foamForNuclear  # noqa: F401

        ffn_available = True
    except Exception as exc:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-ffn",
                f"foamForNuclear is not importable: {exc}",
                suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
            )
        )
        missing.append("foamForNuclear")

    ffn_version = _distribution_version("foamForNuclear")
    if ffn_available and ffn_version is None:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-ffn-version",
                "foamForNuclear imports but its distribution version could not be read.",
                suggestion="Install the pinned foamForNuclear v2512 distribution.",
            )
        )
    elif ffn_available and _normalize_version(ffn_version) != _normalize_version(
        TARGET_FFN_VERSION
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.mismatch-ffn",
                f"foamForNuclear {ffn_version or 'unknown'} does not match the supported {TARGET_FFN_VERSION}.",
                suggestion=f"Install foamForNuclear {TARGET_FFN_VERSION}.",
            )
        )
        missing.append(f"foamForNuclear {TARGET_FFN_VERSION}")

    openfoam_version = os.environ.get("WM_PROJECT_VERSION")
    openfoam_directory = os.environ.get("WM_PROJECT_DIR")
    normalized_openfoam = _normalize_version(openfoam_version)
    openfoam_flavour = "unknown"
    if openfoam_version:
        openfoam_flavour = (
            "esi" if str(openfoam_version).strip().lower().startswith("v") else "foundation"
        )
    openfoam_available = (
        bool(openfoam_version)
        and normalized_openfoam == _normalize_version(TARGET_OPENFOAM_VERSION)
        and bool(openfoam_directory)
        and Path(openfoam_directory).is_dir()
    )
    if not openfoam_version:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-openfoam",
                "No OpenFOAM environment is active (WM_PROJECT_VERSION is unset).",
                suggestion=f"Source the ESI OpenFOAM {TARGET_OPENFOAM_VERSION} environment.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")
    elif normalized_openfoam != _normalize_version(TARGET_OPENFOAM_VERSION):
        findings.append(
            _finding(
                "error",
                "openfoam.mismatch-openfoam",
                f"OpenFOAM {openfoam_version} does not match the supported {TARGET_OPENFOAM_VERSION}.",
                suggestion=f"Use ESI OpenFOAM {TARGET_OPENFOAM_VERSION}.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")
    elif not openfoam_directory or not Path(openfoam_directory).is_dir():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-openfoam-directory",
                "WM_PROJECT_DIR is not set to an existing OpenFOAM installation.",
                suggestion=f"Source the ESI OpenFOAM {TARGET_OPENFOAM_VERSION} environment.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")

    solver_available = shutil.which("GeN-Foam") is not None
    if not solver_available:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-solver",
                "The GeN-Foam executable is not on PATH.",
                suggestion="Source the foamForNuclear environment after building GeN-Foam.",
            )
        )
        missing.append("GeN-Foam")

    foamlib_available = _module_available("foamlib")
    foamlib_version = _distribution_version("foamlib")
    if not foamlib_available:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-foamlib",
                "foamlib is not installed in this Python environment.",
                suggestion="Install foamForNuclear with its Python dependencies.",
            )
        )
        missing.append("foamlib")

    mpi_available = shutil.which("mpirun") is not None
    if not mpi_available:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-mpi",
                "mpirun is not on PATH; only serial runs are available.",
                suggestion="Install an MPI runtime for parallel cases.",
            )
        )
        missing.append("mpirun")

    ready = ffn_available and openfoam_available and solver_available and foamlib_available
    return {
        "success": True,
        "ready": ready,
        "pythonCommand": sys.executable,
        "ffnAvailable": ffn_available,
        "ffnVersion": ffn_version,
        "openfoamAvailable": openfoam_available,
        "openfoamVersion": openfoam_version,
        "openfoamFlavour": openfoam_flavour,
        "solverAvailable": solver_available,
        "mpiAvailable": mpi_available,
        "foamlibAvailable": foamlib_available,
        "foamlibVersion": foamlib_version,
        "missing": missing,
        "findings": findings,
    }


def list_solvers(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return the fixed foamForNuclear solver catalog."""
    available = _module_available("foamForNuclear")
    return {
        "success": True,
        "solvers": [dict(entry, available=available) for entry in SOLVER_CATALOG],
        "findings": [],
    }


def list_tutorials(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return guided, reactor, and fuel template references."""
    return {
        "success": True,
        "templates": [dict(entry) for entry in TUTORIAL_CATALOG],
        "findings": [],
    }


def build_case(request: dict[str, Any]) -> dict[str, Any]:
    """Build a guided case through the foamForNuclear Python API."""
    findings = _validate_build_request(request)
    if findings:
        return {
            "success": False,
            "files": [],
            "findings": findings,
            "error": findings[0]["message"],
        }

    output = str(request["outputDirectory"])
    working_directory = request.get("workingDirectory")
    if not isinstance(working_directory, str) or not working_directory:
        working_directory = None
    try:
        output_directory = _resolve_output_directory(output, working_directory)
    except ValueError as exc:
        finding = _finding(
            "error", "openfoam.invalid-output-directory", str(exc), path="outputDirectory"
        )
        return {"success": False, "files": [], "findings": [finding], "error": str(exc)}

    project_name = _resolve_project_name(str(request["projectName"]))
    project_file = output_directory / f"{project_name}{PROJECT_SUFFIX}"
    case_directory = output_directory / project_name

    if not HAS_FFN:
        finding = _finding(
            "error",
            "openfoam.missing-ffn",
            "foamForNuclear is not installed in this Python environment.",
            suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    _print_progress("Validating guided case parameters")
    state = default_state(request.get("parameters"))
    state_findings = _validate_state(state)
    if state_findings:
        return {
            "success": False,
            "files": [],
            "findings": state_findings,
            "error": state_findings[0]["message"],
        }

    try:
        output_directory.mkdir(parents=True, exist_ok=True)
        case_directory.mkdir(parents=True, exist_ok=True)
        _print_progress("Building foamForNuclear model")
        _build_model(state, case_directory)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        finding = _finding(
            "error",
            "openfoam.build-failed",
            f"Could not build the guided case: {exc}",
            suggestion="Check the foamForNuclear and OpenFOAM environment, then retry.",
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    state["artifacts"] = {
        "caseDirectory": str(case_directory),
        "projectFile": str(project_file),
        "logFile": str(case_directory / GUIDED_LOG_NAME),
    }
    try:
        _write_json(project_file, {"version": STATE_SCHEMA_VERSION, "state": state})
    except OSError as exc:
        finding = _finding(
            "error", "openfoam.project-write-failed", f"Could not write project file: {exc}"
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    files = _collect_files(case_directory)
    findings = [
        _finding(
            "info",
            "openfoam.case-built",
            "Guided case exported; the solver has not been run.",
            path=str(case_directory),
        )
    ]
    _print_progress("Guided case exported")
    return {
        "success": True,
        "state": state,
        "projectFile": str(project_file),
        "caseDirectory": str(case_directory),
        "files": files,
        "findings": findings,
    }


def run_case(request: dict[str, Any]) -> dict[str, Any]:
    """Run an existing `.nuke-openfoam` project."""
    project_value = request.get("projectFile")
    if not isinstance(project_value, str) or not project_value.strip():
        finding = _finding(
            "error", "openfoam.missing-project", "A project file is required.", path="projectFile"
        )
        return {
            "success": False,
            "logTail": "",
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }

    project_file = Path(project_value).expanduser()
    if not project_file.is_absolute():
        working_directory = request.get("workingDirectory")
        base = (
            Path(working_directory).expanduser()
            if isinstance(working_directory, str) and working_directory
            else Path.cwd()
        )
        project_file = base / project_file
    project_file = project_file.resolve()
    if not project_file.is_file():
        finding = _finding(
            "error",
            "openfoam.missing-project",
            f"Project file not found: {project_file}",
            path=str(project_file),
        )
        return {
            "success": False,
            "logTail": "",
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }

    try:
        state = _load_project(project_file)
    except Exception as exc:
        finding = _finding(
            "error", "openfoam.invalid-project", f"Could not read project file: {exc}"
        )
        return {
            "success": False,
            "logTail": "",
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }

    findings = _validate_state(state)
    processes = request.get("processes")
    if processes is not None:
        if isinstance(processes, int) and not isinstance(processes, bool) and processes > 0:
            state.setdefault("run", {})["processes"] = processes
        else:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-processes",
                    "Processes must be a positive integer.",
                    path="processes",
                )
            )
    if findings:
        return {
            "success": False,
            "logTail": "",
            "artifacts": [],
            "findings": findings,
            "error": findings[0]["message"],
        }

    environment = check_environment({})
    environment_findings = [
        finding for finding in environment.get("findings", []) if finding.get("severity") != "info"
    ]
    if not environment.get("ready"):
        blocked = _finding(
            "error",
            "openfoam.environment-not-ready",
            "The foamForNuclear toolchain is not ready; run the environment check and fix its findings.",
        )
        return {
            "success": False,
            "logTail": "",
            "artifacts": [],
            "findings": [*environment_findings, blocked],
            "error": blocked["message"],
        }

    artifacts_state = state.get("artifacts") if isinstance(state.get("artifacts"), dict) else {}
    case_value = artifacts_state.get("caseDirectory")
    if isinstance(case_value, str) and case_value:
        case_directory = Path(case_value).expanduser()
        if not case_directory.is_absolute():
            case_directory = project_file.parent / case_directory
    else:
        case_directory = project_file.parent / project_file.stem
    case_directory = case_directory.resolve()

    try:
        _print_progress("Building foamForNuclear model from project state")
        model = _build_model(state, case_directory)
        _print_progress("Running GeN-Foam")
        import foamForNuclear as ffn

        ffn.run(model, is_preprocessing=True)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        log_file = case_directory / GUIDED_LOG_NAME
        log_tail = _log_tail(log_file)
        finding = _finding(
            "error",
            "openfoam.run-failed",
            f"GeN-Foam did not complete: {exc}",
            suggestion="Inspect the solver log and the environment check findings.",
            path=str(log_file) if log_file.exists() else str(case_directory),
        )
        return {
            "success": False,
            "logFile": str(log_file) if log_file.exists() else None,
            "logTail": log_tail,
            "artifacts": _collect_artifacts(case_directory),
            "findings": [*environment_findings, finding],
            "error": finding["message"],
        }

    log_file = case_directory / GUIDED_LOG_NAME
    log_text = log_file.read_text(encoding="utf-8", errors="ignore") if log_file.is_file() else ""
    keff = None
    try:
        keff = float(model.keff())
    except Exception:
        keff = _parse_keff(log_text)
    if keff is None:
        keff = _read_reactor_state(case_directory)
    power = _parse_power(log_text)
    findings = list(environment_findings)
    if keff is None:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-keff",
                "The solver finished without reporting k-eff.",
                path=str(log_file) if log_file.exists() else str(case_directory),
            )
        )
    _print_progress("GeN-Foam run completed")
    return {
        "success": True,
        "keff": keff,
        "power": power,
        "logFile": str(log_file) if log_file.exists() else None,
        "logTail": _log_tail(log_file),
        "artifacts": _collect_artifacts(case_directory),
        "findings": findings,
    }


def summarize_results(request: dict[str, Any]) -> dict[str, Any]:
    """Summarize an existing case directory and solver log."""
    case_value = request.get("caseDirectory")
    if not isinstance(case_value, str) or not case_value.strip():
        finding = _finding(
            "error", "openfoam.missing-case", "A case directory is required.", path="caseDirectory"
        )
        return {
            "success": False,
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }
    case_directory = Path(case_value).expanduser().resolve()
    if not case_directory.is_dir():
        finding = _finding(
            "error",
            "openfoam.missing-case",
            f"Case directory not found: {case_directory}",
            path=str(case_directory),
        )
        return {
            "success": False,
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }

    log_value = request.get("logFile")
    log_file = (
        Path(log_value).expanduser()
        if isinstance(log_value, str) and log_value
        else case_directory / GUIDED_LOG_NAME
    )
    if not log_file.is_absolute():
        log_file = case_directory / log_file
    log_file = log_file.resolve()
    findings: list[dict[str, Any]] = []
    log_text = ""
    if log_file.is_file():
        log_text = log_file.read_text(encoding="utf-8", errors="ignore")
    else:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-log",
                f"Solver log not found: {log_file}",
                suggestion="Run the case first.",
                path=str(log_file),
            )
        )

    keff = _parse_keff(log_text)
    if keff is None:
        keff = _read_reactor_state(case_directory)
    power = _parse_power(log_text)
    residuals = _parse_residuals(log_text)
    if keff is None:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-keff",
                "No k-eff was found in the log or reactor state.",
                path=str(log_file),
            )
        )
    return {
        "success": True,
        "keff": keff,
        "power": power,
        "residuals": residuals,
        "artifacts": _collect_artifacts(case_directory),
        "findings": findings,
    }


class _ClosedSummaryFile:
    """No-op HDF5 handle for a summary synthesized from an OpenMC model."""

    def close(self) -> None:
        """Match the h5py file interface used by StatePoint.close()."""


class _HandoffError(Exception):
    """Structured handoff failure with a finding code and field path."""

    def __init__(
        self,
        code: str,
        message: str,
        suggestion: str | None = None,
        path: str | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.suggestion = suggestion
        self.path = path


def _validate_nuclear_provenance(provenance: Any) -> list[dict[str, Any]]:
    """Validate optional OpenMC provenance paths on a nuclear-data state."""
    findings: list[dict[str, Any]] = []
    if not isinstance(provenance, dict):
        return [
            _finding(
                "error",
                "openfoam.invalid-nuclear-data",
                "Nuclear-data provenance must be an object.",
                path="nuclearData.provenance",
            )
        ]
    if provenance.get("source") != "openmc":
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-nuclear-data",
                "Nuclear-data provenance source must be 'openmc'.",
                path="nuclearData.provenance.source",
            )
        )
    for key in ("statepointPath", "modelDirectory", "stateName"):
        value = provenance.get(key)
        if not isinstance(value, str) or not value.strip():
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-nuclear-data",
                    f"Nuclear-data provenance {key} must be a non-empty path or name.",
                    path=f"nuclearData.provenance.{key}",
                )
            )
    return findings


def _validate_openmc_handoff_request(request: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the handoff request before project and dependency checks."""
    findings: list[dict[str, Any]] = []

    def invalid(message: str, path: str, suggestion: str | None = None) -> None:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-openmc-request",
                message,
                suggestion=suggestion,
                path=path,
            )
        )

    project = request.get("projectFile")
    if not isinstance(project, str) or not project.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-project",
                "A project file is required.",
                path="projectFile",
            )
        )

    statepoint = request.get("statepointPath")
    if not isinstance(statepoint, str) or not statepoint.strip():
        invalid(
            "An OpenMC statepoint file is required.",
            "statepointPath",
            "Point to the statepoint.h5 written by the OpenMC run.",
        )

    model_directory = request.get("modelDirectory")
    if not isinstance(model_directory, str) or not model_directory.strip():
        invalid(
            "An OpenMC model directory is required.",
            "modelDirectory",
            "Point to model.xml or the directory holding the OpenMC XML files.",
        )

    energy_groups = request.get("energyGroups")
    if not isinstance(energy_groups, list) or len(energy_groups) < MIN_ENERGY_GROUP_EDGES:
        invalid(
            "At least two energy group edges are required.",
            "energyGroups",
            "Provide the OpenMC energy group structure in eV.",
        )
    elif not all(_is_finite_number(edge) for edge in energy_groups):
        invalid("Energy group edges must be finite numbers.", "energyGroups")
    elif any(
        not later > earlier
        for earlier, later in zip(energy_groups, energy_groups[1:], strict=False)
    ):
        invalid("Energy group edges must be strictly increasing.", "energyGroups")

    delayed_groups = request.get("delayedGroups")
    if not isinstance(delayed_groups, list) or not delayed_groups:
        invalid(
            "At least one delayed neutron group is required.",
            "delayedGroups",
            "Use the delayed group indices from the OpenMC tallies, for example 1 through 6.",
        )
    else:
        seen: set[int] = set()
        for index, group in enumerate(delayed_groups):
            if not isinstance(group, int) or isinstance(group, bool) or group <= 0:
                invalid(
                    "Delayed groups must be positive integers.",
                    f"delayedGroups[{index}]",
                )
                break
            if group in seen:
                invalid(
                    f"Delayed group {group} is selected more than once.",
                    f"delayedGroups[{index}]",
                )
                break
            seen.add(group)

    zones = request.get("zones")
    if not isinstance(zones, list) or not zones:
        invalid(
            "At least one OpenMC domain selection is required.",
            "zones",
            "Select a cell, material, or universe for each foamForNuclear zone.",
        )
    else:
        zone_names: set[str] = set()
        for index, zone in enumerate(zones):
            path = f"zones[{index}]"
            if not isinstance(zone, dict):
                invalid("Zone selection must be an object.", path)
                continue
            domain = zone.get("domain")
            if not isinstance(domain, str) or not domain.strip():
                invalid("An OpenMC domain name is required.", f"{path}.domain")
            domain_type = zone.get("domainType")
            if domain_type is not None and domain_type not in OPENMC_DOMAIN_TYPES:
                invalid(
                    "domainType must be cell, material, or universe.",
                    f"{path}.domainType",
                )
            zone_name = zone.get("zone")
            if not isinstance(zone_name, str) or not zone_name.strip():
                invalid("A foamForNuclear zone name is required.", f"{path}.zone")
            elif zone_name in zone_names:
                invalid(f"Duplicate zone '{zone_name}'.", f"{path}.zone")
            else:
                zone_names.add(zone_name)
            fuel_fraction = zone.get("fuelFraction")
            if not _is_finite_number(fuel_fraction) or fuel_fraction < 0 or fuel_fraction > 1:
                invalid(
                    "Fuel fraction must be between 0 and 1.",
                    f"{path}.fuelFraction",
                )

    state_name = request.get("stateName")
    if state_name is not None and (not isinstance(state_name, str) or not state_name.strip()):
        invalid("stateName must be a non-empty string.", "stateName")

    scattering_order = request.get("scatteringMatrixNumber")
    if scattering_order is not None and (
        not isinstance(scattering_order, int)
        or isinstance(scattering_order, bool)
        or scattering_order < 1
        or scattering_order > MAX_SCATTERING_ORDER
    ):
        invalid(
            f"scatteringMatrixNumber must be an integer from 1 to {MAX_SCATTERING_ORDER}.",
            "scatteringMatrixNumber",
        )

    is_prompt = request.get("isPrompt")
    if is_prompt is not None and not isinstance(is_prompt, bool):
        invalid("isPrompt must be a boolean.", "isPrompt")

    return findings


def _resolve_request_path(value: str, working_directory: Any) -> Path:
    """Resolve a request path against the workspace when it is relative."""
    path = Path(value).expanduser()
    if not path.is_absolute():
        base = (
            Path(working_directory).expanduser()
            if isinstance(working_directory, str) and working_directory
            else Path.cwd()
        )
        path = base / path
    return path.resolve()


def _load_openmc_model_file(openmc: Any, model_xml: Path) -> Any:
    """Read model.xml and report a structured model failure."""
    try:
        return openmc.Model.from_model_xml(str(model_xml))
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read OpenMC model {model_xml}: {exc}",
            suggestion="Re-export the model XML that generated the statepoint.",
            path="modelDirectory",
        ) from exc


def _load_openmc_model(openmc: Any, model_path: Path) -> Any:
    """Load an OpenMC model from model.xml or the legacy XML set."""
    if model_path.is_file():
        return _load_openmc_model_file(openmc, model_path)
    if not model_path.is_dir():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"OpenMC model not found: {model_path}",
            suggestion="Point modelDirectory at model.xml or the exported OpenMC XML files.",
            path="modelDirectory",
        )
    model_xml = model_path / "model.xml"
    if model_xml.is_file():
        return _load_openmc_model_file(openmc, model_xml)
    geometry_xml = model_path / "geometry.xml"
    materials_xml = model_path / "materials.xml"
    settings_xml = model_path / "settings.xml"
    if not geometry_xml.is_file() or not materials_xml.is_file() or not settings_xml.is_file():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"No OpenMC model XML found in {model_path}. Expected model.xml or geometry.xml, materials.xml, and settings.xml.",
            suggestion="Export the model with openmc.Model.export_to_model_xml() or export_to_xml().",
            path="modelDirectory",
        )
    try:
        return openmc.Model.from_xml(
            geometry=str(geometry_xml),
            materials=str(materials_xml),
            settings=str(settings_xml),
            tallies=str(model_path / "tallies.xml"),
            plots=str(model_path / "plots.xml"),
        )
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read the OpenMC model XML in {model_path}: {exc}",
            suggestion="Re-export the model XML that generated the statepoint.",
            path="modelDirectory",
        ) from exc


def _load_openmc_statepoint(openmc: Any, statepoint_path: Path) -> Any:
    """Read an OpenMC statepoint with a structured failure."""
    try:
        return openmc.StatePoint(str(statepoint_path))
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-read-failed",
            f"Could not read OpenMC statepoint {statepoint_path}: {exc}",
            suggestion="Check that the file is an OpenMC statepoint with multi-group tallies.",
            path="statepointPath",
        ) from exc


def _link_openmc_summary(
    openmc: Any,
    statepoint: Any,
    model: Any,
    statepoint_path: Path,
    model_path: Path,
) -> list[dict[str, Any]]:
    """Link the statepoint to summary metadata so OpenMC MGXS can resolve domains.

    A run normally writes summary.h5 next to the statepoint. When only the
    statepoint and model XML survive, the model geometry is used as the summary
    because MGXS only needs the cell, material, and universe lookups.
    """
    if getattr(statepoint, "summary", None) is not None:
        return []
    candidates = [statepoint_path.with_name("summary.h5")]
    if model_path.is_dir():
        candidates.append(model_path / "summary.h5")
    else:
        candidates.append(model_path.parent / "summary.h5")
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            statepoint.link_with_summary(openmc.Summary(str(candidate)))
            return []
        except Exception:
            continue
    try:
        summary = object.__new__(openmc.Summary)
        summary._geometry = model.geometry
        summary._materials = model.materials
        try:
            model.geometry.determine_paths()
        except Exception:
            pass
        materials = {material.id: material for material in model.materials}
        for material in model.geometry.get_all_materials().values():
            materials.setdefault(material.id, material)
        summary._fast_cells = {cell.id: cell for cell in model.geometry.get_all_cells().values()}
        summary._fast_universes = {
            universe.id: universe for universe in model.geometry.get_all_universes().values()
        }
        summary._fast_materials = materials
        summary._f = _ClosedSummaryFile()
        statepoint.link_with_summary(summary)
    except Exception as exc:
        return [
            _finding(
                "warning",
                "openfoam.openmc-tallies",
                f"Statepoint could not be linked to the OpenMC model geometry: {exc}",
                suggestion="Keep summary.h5 next to the statepoint or re-export the model XML.",
                path=str(statepoint_path),
            )
        ]
    return [
        _finding(
            "info",
            "openfoam.openmc-summary",
            "The statepoint has no usable linked summary.h5; domains were matched from the provided OpenMC model.",
            path=str(statepoint_path),
        )
    ]


def _openmc_domains(model: Any, domain_type: str) -> list[Any]:
    """Return named cells, materials, or universes from the model."""
    geometry = model.geometry
    if domain_type == "cell":
        return list(geometry.get_all_cells().values())
    if domain_type == "material":
        return list(geometry.get_all_materials().values())
    return list(geometry.get_all_universes().values())


def _matching_domains(model: Any, domain_type: str, name: str) -> list[Any]:
    """Find model entities of one kind with an exact name match."""
    return [
        entity
        for entity in _openmc_domains(model, domain_type)
        if getattr(entity, "name", None) == name
    ]


def _resolve_openmc_domains(model: Any, zones: list[Any]) -> list[tuple[dict[str, Any], Any]]:
    """Resolve selected domain names, refusing ambiguous matches."""
    resolved: list[tuple[dict[str, Any], Any]] = []
    for index, selection in enumerate(zones):
        name = str(selection["domain"]).strip()
        requested_type = selection.get("domainType")
        path = f"zones[{index}].domain"
        if requested_type is not None:
            matches = _matching_domains(model, requested_type, name)
            if not matches:
                raise _HandoffError(
                    "openfoam.openmc-model",
                    f"OpenMC {requested_type} '{name}' was not found in the model.",
                    suggestion="Use a name present in the exported OpenMC model or change domainType.",
                    path=path,
                )
            if len(matches) > 1:
                raise _HandoffError(
                    "openfoam.openmc-model",
                    f"OpenMC {requested_type} '{name}' is ambiguous: {len(matches)} entities share that name.",
                    suggestion="Rename the entity or select a unique domain.",
                    path=path,
                )
            resolved.append((selection, matches[0]))
            continue
        matches_by_type = {
            domain_type: _matching_domains(model, domain_type, name)
            for domain_type in OPENMC_DOMAIN_TYPES
        }
        kinds = [kind for kind, matches in matches_by_type.items() if matches]
        if not kinds:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC domain '{name}' was not found as a cell, material, or universe.",
                suggestion="Use a name present in the exported OpenMC model.",
                path=path,
            )
        if len(kinds) > 1:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC domain '{name}' matches {', '.join(kinds)}; set domainType to disambiguate.",
                suggestion="Set domainType to cell, material, or universe.",
                path=path,
            )
        matches = matches_by_type[kinds[0]]
        if len(matches) > 1:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC {kinds[0]} '{name}' is ambiguous: {len(matches)} entities share that name.",
                suggestion="Rename the entity or select a unique domain.",
                path=path,
            )
        resolved.append((selection, matches[0]))
    return resolved


def _handoff_float_list(
    value: Any, label: str, path: str, expected: int | None = None
) -> list[float]:
    """Convert an FFN list-like object into finite JSON floats."""
    try:
        entries = list(value)
    except TypeError as exc:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced a non-numeric {label}.",
            path=path,
        ) from exc
    if expected is not None and len(entries) != expected:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced {len(entries)} {label} value(s); expected {expected}.",
            path=path,
        )
    numbers: list[float] = []
    for entry in entries:
        if not _is_finite_number(entry):
            raise _HandoffError(
                "openfoam.openmc-tallies",
                f"OpenMC produced a non-finite {label} value.",
                suggestion="Check that the OpenMC tallies scored every selected energy group.",
                path=path,
            )
        numbers.append(float(entry))
    return numbers


def _handoff_matrix(value: Any, group_count: int, path: str) -> list[list[float]]:
    """Convert an FFN matrix into a finite square JSON matrix."""
    try:
        rows = [list(row) for row in value]
    except TypeError as exc:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            "OpenMC produced a non-numeric scatteringMatrixP0.",
            path=path,
        ) from exc
    if len(rows) != group_count or any(len(row) != group_count for row in rows):
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced a scatteringMatrixP0 that is not {group_count}x{group_count}.",
            path=path,
        )
    matrix: list[list[float]] = []
    for row in rows:
        values: list[float] = []
        for entry in row:
            if not _is_finite_number(entry):
                raise _HandoffError(
                    "openfoam.openmc-tallies",
                    "OpenMC produced a non-finite scatteringMatrixP0 value.",
                    suggestion="Check that the OpenMC tallies scored every selected energy group.",
                    path=path,
                )
            values.append(float(entry))
        matrix.append(values)
    return matrix


def _serialize_openmc_zone(zone: Any, index: int) -> dict[str, Any]:
    """Serialize one FFN NuclearDataZone into the project schema."""
    path = f"nuclearData.zones[{index}]"
    name = getattr(zone, "name", None)
    if not isinstance(name, str) or not name.strip():
        raise _HandoffError(
            "openfoam.openmc-tallies", "OpenMC zone has no name.", path=f"{path}.name"
        )
    fuel_fraction = getattr(zone, "fuelFraction", None)
    if not _is_finite_number(fuel_fraction) or fuel_fraction < 0 or fuel_fraction > 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' produced an invalid fuel fraction.",
            path=f"{path}.fuelFraction",
        )
    group_count = len(zone.inverseVelocity)
    if group_count < 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' has no energy groups.",
            path=f"{path}.inverseVelocity",
        )
    serialized: dict[str, Any] = {
        "name": name,
        "fuelFraction": float(fuel_fraction),
    }
    for key in GROUP_VECTOR_KEYS:
        serialized[key] = _handoff_float_list(
            getattr(zone, key), key, f"{path}.{key}", expected=group_count
        )
    serialized["scatteringMatrixP0"] = _handoff_matrix(
        zone.scatteringMatrixP0, group_count, f"{path}.scatteringMatrixP0"
    )
    delayed_count = len(zone.decayConstant)
    if delayed_count < 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' has no delayed neutron groups.",
            path=f"{path}.decayConstant",
        )
    serialized["decayConstant"] = _handoff_float_list(
        zone.decayConstant, "decayConstant", f"{path}.decayConstant", expected=delayed_count
    )
    serialized["delayedFraction"] = _handoff_float_list(
        zone.delayedFraction,
        "delayedFraction",
        f"{path}.delayedFraction",
        expected=delayed_count,
    )
    # Keep the canonical key order used by the project schema.
    ordered = {
        "name": serialized["name"],
        "fuelFraction": serialized["fuelFraction"],
        **{key: serialized[key] for key in GROUP_VECTOR_KEYS},
        "scatteringMatrixP0": serialized["scatteringMatrixP0"],
        "decayConstant": serialized["decayConstant"],
        "delayedFraction": serialized["delayedFraction"],
    }
    return ordered


def _range_summary(values: list[float]) -> dict[str, float] | None:
    """Return min, max, and mean for a non-empty finite vector."""
    if not values:
        return None
    return {
        "min": min(values),
        "max": max(values),
        "mean": sum(values) / len(values),
    }


def _summarize_openmc_zone(zone: dict[str, Any]) -> dict[str, Any]:
    """Build the preview summary for one serialized zone."""
    summary: dict[str, Any] = {
        "zone": zone["name"],
        "fuelFraction": zone["fuelFraction"],
        "energyGroups": len(zone["removalXS"]),
        "precGroups": len(zone["decayConstant"]),
    }
    for key in ("removalXS", "nuFissionXS", "diffusionCoefficient"):
        values = _range_summary(zone[key])
        if values is not None:
            summary[key] = values
    return summary


def _is_nuclear_data_finding(finding: dict[str, Any]) -> bool:
    """True for a validation finding owned by the nuclear-data section."""
    path = finding.get("path")
    if isinstance(path, str) and path.startswith("nuclearData"):
        return True
    return finding.get("code") in (
        "openfoam.missing-nuclear-data",
        "openfoam.invalid-nuclear-data",
        "openfoam.duplicate-nuclear-zone",
    )


def _openmc_handoff_failure(
    findings: list[dict[str, Any]], error: str, *, apply_changes: bool
) -> dict[str, Any]:
    """Build a handoff failure result for preview or apply."""
    result: dict[str, Any] = {
        "success": False,
        "zones": [],
        "findings": findings,
        "error": error,
    }
    if apply_changes:
        result["changedPaths"] = []
    return result


def _openmc_handoff(request: dict[str, Any], *, apply_changes: bool) -> dict[str, Any]:
    """Convert selected OpenMC domains into FFN nuclear data."""
    findings = _validate_openmc_handoff_request(request)
    if findings:
        return _openmc_handoff_failure(
            findings, findings[0]["message"], apply_changes=apply_changes
        )

    working_directory = request.get("workingDirectory")
    project_file = _resolve_request_path(str(request["projectFile"]), working_directory)
    statepoint_path = _resolve_request_path(str(request["statepointPath"]), working_directory)
    model_path = _resolve_request_path(str(request["modelDirectory"]), working_directory)

    if not project_file.is_file():
        finding = _finding(
            "error",
            "openfoam.missing-project",
            f"Project file not found: {project_file}",
            suggestion="Build the guided case first.",
            path=str(project_file),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)
    if not statepoint_path.is_file():
        finding = _finding(
            "error",
            "openfoam.openmc-read-failed",
            f"OpenMC statepoint not found: {statepoint_path}",
            suggestion="Point statepointPath at the OpenMC statepoint.h5.",
            path=str(statepoint_path),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)
    if not model_path.exists():
        finding = _finding(
            "error",
            "openfoam.openmc-model",
            f"OpenMC model path not found: {model_path}",
            suggestion="Point modelDirectory at model.xml or the exported OpenMC XML files.",
            path=str(model_path),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    try:
        state = _load_project(project_file)
    except Exception as exc:
        finding = _finding(
            "error",
            "openfoam.invalid-project",
            f"Could not read project file: {exc}",
            path=str(project_file),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    state_findings = [
        finding for finding in _validate_state(state) if not _is_nuclear_data_finding(finding)
    ]
    if state_findings:
        return _openmc_handoff_failure(
            state_findings, state_findings[0]["message"], apply_changes=apply_changes
        )

    missing: list[dict[str, Any]] = []
    if not _module_available("foamForNuclear"):
        missing.append(
            _finding(
                "error",
                "openfoam.missing-ffn",
                "foamForNuclear is not installed in this Python environment.",
                suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
            )
        )
    if not _module_available("openmc"):
        missing.append(
            _finding(
                "error",
                "openfoam.missing-openmc",
                "OpenMC is not installed in this Python environment.",
                suggestion="Install OpenMC in the selected environment to read statepoints.",
            )
        )
    if missing:
        return _openmc_handoff_failure(missing, missing[0]["message"], apply_changes=apply_changes)

    try:
        import foamForNuclear as ffn
        import openmc
    except Exception as exc:
        module = getattr(exc, "name", "") or ""
        code = "openfoam.missing-openmc" if "openmc" in module else "openfoam.missing-ffn"
        finding = _finding(
            "error",
            code,
            f"Could not import the OpenMC handoff runtime: {exc}",
            suggestion="Check the selected environment's OpenMC and foamForNuclear installs.",
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    statepoint = None
    try:
        _print_progress(f"Loading OpenMC model from {model_path}")
        model = _load_openmc_model(openmc, model_path)
        _print_progress(f"Reading OpenMC statepoint {statepoint_path}")
        statepoint = _load_openmc_statepoint(openmc, statepoint_path)
        findings.extend(
            _link_openmc_summary(openmc, statepoint, model, statepoint_path, model_path)
        )

        resolved = _resolve_openmc_domains(model, request["zones"])
        _print_progress(f"Converting {len(resolved)} OpenMC domain(s) to FFN nuclear data")
        state_name = str(request.get("stateName") or OPENMC_DEFAULT_STATE_NAME)
        energy_groups = openmc.mgxs.EnergyGroups([float(edge) for edge in request["energyGroups"]])
        delayed_groups = [int(group) for group in request["delayedGroups"]]
        options: dict[str, Any] = {}
        try:
            parameters = inspect.signature(
                ffn.nuclearData.NuclearDataZone.read_from_openmc
            ).parameters
        except (TypeError, ValueError):
            parameters = {}
        if "scatteringMatrixNumber" in parameters:
            options["scatteringMatrixNumber"] = int(
                request.get("scatteringMatrixNumber") or MAX_SCATTERING_ORDER
            )
        if "isPrompt" in parameters:
            options["isPrompt"] = bool(request.get("isPrompt", False))

        ffn_state = ffn.nuclearData.NuclearDataState(name=state_name)
        used_scattering_fallback = False
        for index, (selection, domain) in enumerate(resolved):
            zone_name = str(selection["zone"])
            zone = ffn.nuclearData.NuclearDataZone(
                name=zone_name,
                fuelFraction=float(selection["fuelFraction"]),
            )
            zone_options = dict(options)
            try:
                zone.read_from_openmc(
                    str(statepoint_path),
                    domain=domain,
                    energyGroups=energy_groups,
                    delayedGroups=delayed_groups,
                    rootDomain=model.geometry.root_universe,
                    openmcStatepointFile=statepoint,
                    **zone_options,
                )
            except Exception as exc:
                # The pinned FFN reader always builds P0-P5 from the full
                # scattering tallies; retry at the supported order so a lower
                # request still produces the P0 matrix stored by the project.
                requested_order = zone_options.get("scatteringMatrixNumber")
                if isinstance(requested_order, int) and requested_order < MAX_SCATTERING_ORDER:
                    zone_options["scatteringMatrixNumber"] = MAX_SCATTERING_ORDER
                    try:
                        zone.read_from_openmc(
                            str(statepoint_path),
                            domain=domain,
                            energyGroups=energy_groups,
                            delayedGroups=delayed_groups,
                            rootDomain=model.geometry.root_universe,
                            openmcStatepointFile=statepoint,
                            **zone_options,
                        )
                        used_scattering_fallback = True
                    except Exception as retry_exc:
                        raise _HandoffError(
                            "openfoam.openmc-tallies",
                            f"OpenMC tallies for zone '{zone_name}' could not be read: {retry_exc}",
                            suggestion=(
                                "Run OpenMC with the foamForNuclear multi-group tallies, keep "
                                "scatteringMatrixNumber at 6 for the pinned FFN API, and match "
                                "isPrompt to how the tallies were generated."
                            ),
                            path=f"zones[{index}].zone",
                        ) from retry_exc
                else:
                    raise _HandoffError(
                        "openfoam.openmc-tallies",
                        f"OpenMC tallies for zone '{zone_name}' could not be read: {exc}",
                        suggestion=(
                            "Run OpenMC with the foamForNuclear multi-group tallies, keep "
                            "scatteringMatrixNumber at 6 for the pinned FFN API, and match "
                            "isPrompt to how the tallies were generated."
                        ),
                        path=f"zones[{index}].zone",
                    ) from exc
            ffn_state.add_zone(zone)
        if used_scattering_fallback:
            findings.append(
                _finding(
                    "info",
                    "openfoam.openmc-scattering-order",
                    "The pinned foamForNuclear reader always computes P0-P5; the handoff used the full scattering order and stored the P0 matrix.",
                    path="scatteringMatrixNumber",
                )
            )

        zones = [_serialize_openmc_zone(zone, index) for index, zone in enumerate(ffn_state.zones)]
        summaries = [_summarize_openmc_zone(zone) for zone in zones]
    except _HandoffError as exc:
        finding = _finding("error", exc.code, str(exc), suggestion=exc.suggestion, path=exc.path)
        return _openmc_handoff_failure(
            [*findings, finding], finding["message"], apply_changes=apply_changes
        )
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        finding = _finding(
            "error",
            "openfoam.openmc-read-failed",
            f"OpenMC handoff failed: {exc}",
            suggestion="Check the OpenMC model, statepoint, and multi-group tallies.",
            path=str(statepoint_path),
        )
        return _openmc_handoff_failure(
            [*findings, finding], finding["message"], apply_changes=apply_changes
        )
    finally:
        close = getattr(statepoint, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                pass

    if not apply_changes:
        findings.append(
            _finding(
                "info",
                "openfoam.openmc-handoff-preview",
                f"Converted {len(summaries)} OpenMC domain(s).",
                path=str(project_file),
            )
        )
        return {
            "success": True,
            "stateName": state_name,
            "energyGroups": [float(edge) for edge in request["energyGroups"]],
            "precGroups": [int(group) for group in request["delayedGroups"]],
            "zones": summaries,
            "findings": findings,
        }

    nuclear_data = state.get("nuclearData")
    if not isinstance(nuclear_data, dict):
        nuclear_data = {}
    nuclear_data["stateName"] = state_name
    nuclear_data["zones"] = zones
    nuclear_data["provenance"] = {
        "source": "openmc",
        "statepointPath": str(statepoint_path),
        "modelDirectory": str(model_path),
        "stateName": state_name,
    }
    state["nuclearData"] = nuclear_data
    metadata = state.get("metadata")
    if isinstance(metadata, dict):
        metadata["modified"] = _now()

    post_findings = _validate_state(state)
    if post_findings:
        return _openmc_handoff_failure(
            [*findings, *post_findings],
            post_findings[0]["message"],
            apply_changes=apply_changes,
        )

    patched_project = project_file.with_name(f"{project_file.stem}.openmc{PROJECT_SUFFIX}")
    try:
        _write_json(patched_project, {"version": STATE_SCHEMA_VERSION, "state": state})
    except OSError as exc:
        finding = _finding(
            "error",
            "openfoam.project-write-failed",
            f"Could not write patched project file: {exc}",
            path=str(patched_project),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    findings.append(
        _finding(
            "info",
            "openfoam.openmc-handoff-applied",
            f"Wrote OpenMC-derived nuclear data to {patched_project}.",
            path=str(patched_project),
        )
    )
    _print_progress(f"Wrote patched project {patched_project}")
    return {
        "success": True,
        "state": state,
        "projectFile": str(project_file),
        "patchedProjectFile": str(patched_project),
        "zones": summaries,
        "findings": findings,
        "changedPaths": [str(patched_project)],
    }


def preview_openmc_nuclear_data(request: dict[str, Any]) -> dict[str, Any]:
    """Preview an OpenMC statepoint to FFN nuclear-data handoff."""
    return _openmc_handoff(request, apply_changes=False)


def apply_openmc_nuclear_data(request: dict[str, Any]) -> dict[str, Any]:
    """Apply the handoff to a patched `.nuke-openfoam` copy."""
    return _openmc_handoff(request, apply_changes=True)


def _parse_keff(text: str) -> float | None:
    """Extract the last k-eff value from a solver log."""
    matches = re.findall(r"keff_?\s*=\s*([-+0-9.eE]+)", text)
    if not matches:
        return None
    try:
        value = float(matches[-1])
    except ValueError:
        return None
    return value if value == value else None


def _parse_power(text: str) -> float | None:
    """Extract the last power value from a solver log."""
    matches = re.findall(r"(?<![\w.])power\s*=\s*([-+0-9.eE]+)", text)
    if not matches:
        return None
    try:
        value = float(matches[-1])
    except ValueError:
        return None
    return value if value == value else None


def _parse_residuals(text: str) -> list[dict[str, Any]]:
    """Extract the latest initial residual per equation label."""
    matches = re.findall(r"Solving for\s+([^,\n]+),\s*Initial residual\s*=\s*([-+0-9.eE]+)", text)
    latest: dict[str, float] = {}
    for label, value in matches:
        try:
            latest[label.strip()] = float(value)
        except ValueError:
            continue
    return [{"label": label, "value": value} for label, value in latest.items()]


def _log_tail(path: Path, max_lines: int = 80) -> str:
    """Read the trailing solver log lines."""
    if not path.is_file():
        return ""
    try:
        lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return ""
    return "\n".join(lines[-max_lines:])


def _read_reactor_state(case_directory: Path) -> float | None:
    """Read k-eff from the latest `uniform/reactorState` file."""
    if not case_directory.is_dir():
        return None
    candidates = sorted(
        case_directory.rglob("uniform/reactorState"), key=lambda path: path.stat().st_mtime
    )
    for candidate in reversed(candidates):
        try:
            text = candidate.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        match = re.search(r"\bkeff\s+([-+0-9.eE]+)\s*;", text)
        if match:
            try:
                return float(match.group(1))
            except ValueError:
                continue
    return None


def _collect_files(case_directory: Path) -> list[str]:
    """List generated case files (bounded)."""
    files: list[str] = []
    for path in sorted(case_directory.rglob("*")):
        if path.is_file():
            files.append(str(path))
            if len(files) >= 500:
                break
    return files


def _collect_artifacts(case_directory: Path) -> list[str]:
    """Collect case, log, reactor-state, VTK, and CSV artifacts."""
    if not case_directory.is_dir():
        return []
    artifacts: list[str] = [str(case_directory)]
    for name in (GUIDED_LOG_NAME, "foam.foam", "Allrun.prerun"):
        candidate = case_directory / name
        if candidate.exists():
            artifacts.append(str(candidate))
    for candidate in sorted(case_directory.rglob("uniform/reactorState")):
        if candidate.is_file():
            artifacts.append(str(candidate))
    for pattern in ("*.vtk", "*.csv"):
        for candidate in sorted(case_directory.rglob(pattern)):
            if candidate.is_file():
                artifacts.append(str(candidate))
            if len(artifacts) >= MAX_ARTIFACTS:
                break
        if len(artifacts) >= MAX_ARTIFACTS:
            break
    seen: set[str] = set()
    unique: list[str] = []
    for entry in artifacts:
        if entry not in seen:
            seen.add(entry)
            unique.append(entry)
    return unique[:MAX_ARTIFACTS]


def dispatch(request: dict[str, Any]) -> dict[str, Any]:
    """Route one request to its operation."""
    operation = request.get("operation")
    if operation == "checkEnvironment":
        return check_environment(request)
    if operation == "listSolvers":
        return list_solvers(request)
    if operation == "listTutorials":
        return list_tutorials(request)
    if operation == "buildCase":
        return build_case(request)
    if operation == "runCase":
        return run_case(request)
    if operation == "summarizeResults":
        return summarize_results(request)
    if operation in ("previewOpenMcNuclearData", "previewOpenMcHandoff"):
        return preview_openmc_nuclear_data(request)
    if operation in ("applyOpenMcNuclearData", "applyOpenMcHandoff"):
        return apply_openmc_nuclear_data(request)
    finding = _finding(
        "error",
        "openfoam.unknown-operation",
        f"Unknown operation '{operation}'.",
        suggestion=(
            "Use checkEnvironment, listSolvers, listTutorials, buildCase, runCase, "
            "summarizeResults, previewOpenMcNuclearData, or applyOpenMcNuclearData."
        ),
        path="operation",
    )
    return {"success": False, "findings": [finding], "error": finding["message"]}


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: read one JSON request and print one JSON result."""
    parser = argparse.ArgumentParser(description="foamForNuclear bridge for openfoam-studio.")
    parser.add_argument("--request", required=True, help="Path to the JSON request file.")
    args = parser.parse_args(argv)
    real_stdout = sys.stdout
    try:
        request = _read_json(Path(args.request))
        if not isinstance(request, dict):
            raise ValueError("Request must be a JSON object.")
    except Exception as exc:
        print(json.dumps({"success": False, "error": str(exc)}), file=real_stdout)
        return 1
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = dispatch(request)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        result = {"success": False, "error": str(exc)}
    print(json.dumps(result), file=real_stdout)
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
