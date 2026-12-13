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
"""FESTIM case service for festim-studio.

Validates a case state, emits a standalone model script, and dispatches run
requests. Progress and diagnostics are emitted on stderr; exactly one JSON
object is printed on stdout.

Heavy solver dependencies (``dolfinx`` / ``festim``) are probed lazily so the
module stays importable and structurally testable without them. Cheap
validation (request shape, ``state`` presence, referenced file presence) runs
before any dependency gate so minimal-profile errors are
profile-independent. Solver execution of the generated script is performed
by the backend runner, never inside these request handlers.
"""

from __future__ import annotations

import argparse
import json
import keyword
import math
import re
import sys
import traceback
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

# Optional heavy solver dependencies. The module must remain importable
# without them; only ``_require_deps`` gates the full solver path.
try:
    import dolfinx  # noqa: F401
    import dolfinx.fem  # noqa: F401

    HAS_DOLFINX = True
except ImportError:
    HAS_DOLFINX = False

try:
    import festim  # noqa: F401

    HAS_FESTIM = True
except ImportError:
    HAS_FESTIM = False


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _require_deps() -> None:
    """Raise a clear error if the FESTIM solver stack is not available."""
    if not HAS_FESTIM:
        raise RuntimeError(
            "FESTIM is not installed in the active Python environment. "
            "Install the FEniCSx stack (see the package requirements)."
        )
    if not HAS_DOLFINX:
        raise RuntimeError(
            "DOLFINx is not installed in the active Python environment. "
            "FESTIM requires fenics-dolfinx."
        )


# ---------------------------------------------------------------------------
# Generic state access helpers (camelCase and snake_case aliases)
# ---------------------------------------------------------------------------


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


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


def _isclose(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=0.0, abs_tol=1e-9)


def _descriptor_kind(descriptor: Any) -> str | None:
    if not isinstance(descriptor, dict):
        return None
    raw = _entry_get(descriptor, "kind", "type", "descriptorKind", "valueKind")
    return str(raw) if raw is not None else None


def _descriptor_args(descriptor: Any) -> list[str] | None:
    if not isinstance(descriptor, dict):
        return None
    raw = _entry_get(
        descriptor,
        "args",
        "arguments",
        "dependsOn",
        "depends_on",
        "variables",
        "params",
        "parameters",
    )
    if isinstance(raw, str):
        parts = [part.strip() for part in raw.replace(",", " ").split() if part.strip()]
        return parts if parts else None
    if isinstance(raw, list):
        return [str(part) for part in raw]
    if isinstance(raw, dict):
        return list(raw.keys())
    kind = _descriptor_kind(descriptor)
    if kind is not None:
        lowered = kind.lower()
        if lowered in ("t-only", "t_only", "t", "time", "time-only", "time_only", "tcallable"):
            return ["t"]
        if lowered in ("x-only", "x_only", "x", "space", "x-bearing"):
            return ["x"]
    return None


def _descriptor_expression(descriptor: Any) -> str | None:
    if not isinstance(descriptor, dict):
        return None
    raw = _entry_get(
        descriptor,
        "expr",
        "expression",
        "code",
        "source",
        "body",
        "formula",
        "text",
        "lambda",
    )
    return raw if isinstance(raw, str) else None


_T_ONLY_FORBIDDEN = re.compile(r"\b[xXT]\b")


def _is_t_only_callable(value: Any) -> bool:
    """Whether a value is a non-empty, time-only callable descriptor.

    Mirrors the TypeScript ``FestimTCallableValue`` contract: the expression
    may use Python conditionals but must not reference ``x`` or ``T``.
    """
    if not isinstance(value, dict):
        return False
    kind = _descriptor_kind(value)
    if kind is None:
        return False
    lowered = kind.lower().replace("_", "").replace("-", "")
    if lowered not in ("tcallable", "t", "time", "timeonly", "tonly"):
        return False
    expr = _descriptor_expression(value)
    return isinstance(expr, str) and bool(expr.strip()) and not _T_ONLY_FORBIDDEN.search(expr)


def _is_positive_tolerance(value: Any) -> bool:
    return _is_number(value) and math.isfinite(float(value)) and float(value) > 0  # type: ignore[arg-type]


def _unwrap_value(entry: Any) -> Any:
    raw = _entry_get(entry, "value", "val", "flux", "strength", "amplitude")
    if raw is not None:
        return raw
    raw = _entry_get(entry, "descriptor", "valueDescriptor", "expression", "code")
    return raw


def _is_gas_species_reference(obj: Any) -> bool:
    if isinstance(obj, dict):
        for key in ("gasSpecies", "gas_species", "GasSpecies", "gas"):
            if key in obj and obj[key] not in (None, False, "", [], {}):
                return True
        kind = _descriptor_kind(obj)
        if kind is not None and "gas" in kind.lower():
            return True
        marker = _entry_get(obj, "gasSpecies", "gas_species", "type", "kind")
        if isinstance(marker, str) and "gas" in marker.lower():
            return True
        return False
    if isinstance(obj, str):
        lowered = obj.lower()
        return "gas" in lowered and "species" in lowered
    return False


# ---------------------------------------------------------------------------
# Subdomain / mesh / material / value check helpers
# ---------------------------------------------------------------------------


def _collect_subdomains(state: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    volumes: list[dict[str, Any]] = []
    surfaces: list[dict[str, Any]] = []
    for entry in _entries(state, "subdomains", "subdomain"):
        kind = str(
            _entry_get(entry, "kind", "type", "class", "subdomainType", default="") or ""
        ).lower()
        if "surface" in kind:
            surfaces.append(entry)
        else:
            volumes.append(entry)
    volumes.extend(
        _entries(
            state,
            "volumeSubdomains",
            "volume_subdomains",
            "volumes",
            "volumeSubdomain1D",
            "volumeSubdomain1Ds",
        )
    )
    surfaces.extend(
        _entries(
            state,
            "surfaceSubdomains",
            "surface_subdomains",
            "surfaces",
            "surfaceSubdomain1D",
            "surfaceSubdomain1Ds",
        )
    )
    return volumes, surfaces


def _collect_meshes(state: dict[str, Any]) -> list[dict[str, Any]]:
    meshes = _entries(state, "mesh", "meshes", "mesh1d", "mesh1D", "mesh_1d")
    if meshes:
        return meshes
    if "vertices" in state or "blocks" in state:
        synthetic: dict[str, Any] = {"kind": "mesh1d"}
        if "vertices" in state:
            synthetic["vertices"] = state["vertices"]
        if "blocks" in state:
            synthetic["blocks"] = state["blocks"]
        coord = _entry_get(state, "coordinateSystem", "coordinate_system")
        if coord is not None:
            synthetic["coordinateSystem"] = coord
        return [synthetic]
    return []


def _mesh_blocks(mesh: Any) -> list[list[float]]:
    if not isinstance(mesh, dict):
        return []
    raw_blocks = _entry_get(mesh, "blocks", "block", "vertexBlocks", "vertex_blocks")
    raw_vertices = _entry_get(mesh, "vertices", "vertex", "vertices1d", "vertices_1d")
    blocks: list[list[float]] = []
    if isinstance(raw_blocks, list) and raw_blocks:
        if all(isinstance(block, list) for block in raw_blocks):
            for block in raw_blocks:
                numbers = [float(x) for x in block if _is_number(x)]
                blocks.append(numbers)
            return blocks
        if all(_is_number(x) for x in raw_blocks):
            return [[float(x) for x in raw_blocks]]
        return blocks
    if isinstance(raw_vertices, list) and raw_vertices:
        if all(isinstance(block, list) for block in raw_vertices):
            for block in raw_vertices:
                numbers = [float(x) for x in block if _is_number(x)]
                blocks.append(numbers)
            return blocks
        if all(_is_number(x) for x in raw_vertices):
            return [[float(x) for x in raw_vertices]]
    if isinstance(raw_vertices, (int, float)) and not isinstance(raw_vertices, bool):
        return [[float(raw_vertices)]]
    return blocks


def _mesh_coordinate_system(mesh: Any) -> str | None:
    raw = _entry_get(mesh, "coordinateSystem", "coordinate_system", "system", "coordsystem")
    return str(raw).lower() if isinstance(raw, str) else None


def _borders_of(entry: Any) -> list[float] | None:
    raw = _entry_get(entry, "borders", "border", "range", "interval", "xRange", "x_range")
    if isinstance(raw, (list, tuple)) and len(raw) == 2 and all(_is_number(x) for x in raw):
        return [float(raw[0]), float(raw[1])]
    if isinstance(raw, dict):
        low = _entry_get(raw, "min", "low", "lo", "start", "left", "x0")
        high = _entry_get(raw, "max", "high", "hi", "end", "right", "x1")
        if _is_number(low) and _is_number(high):
            return [float(low), float(high)]
    return None


def _x_of(entry: Any) -> float | None:
    raw = _entry_get(entry, "x", "position", "coordinate", "coord", "location", "x0")
    if _is_number(raw):
        return float(raw)
    if isinstance(raw, (list, tuple)) and len(raw) >= 1 and _is_number(raw[0]):
        return float(raw[0])
    return None


def _id_of(entry: Any) -> int | None:
    if not isinstance(entry, dict):
        return None
    raw = entry.get("id")
    return raw if isinstance(raw, int) and not isinstance(raw, bool) else None


def _material_field(entry: Any, *aliases: str) -> Any:
    return _entry_get(entry, *aliases)


_D0_ALIASES = ("D_0", "d0", "D0", "d_0")
_ED_ALIASES = ("E_D", "eD", "ED", "e_d", "activationEnergy", "activation_energy")
_KS0_ALIASES = ("K_S_0", "kS0", "KS0", "k_s_0", "KS0")
_EKS_ALIASES = ("E_K_S", "eKS", "EKS", "e_k_s")
_LAW_ALIASES = ("solubilityLaw", "solubility_law", "law", "solubilitylaw")
_DFUNC_ALIASES = ("D", "D_field", "diffusionFunction", "diffusion_function", "D_function")
_THERMAL_CONDUCTIVITY_ALIASES = ("thermalConductivity", "thermal_conductivity", "lambda", "k")
_DENSITY_ALIASES = ("density", "rho")
_HEAT_CAPACITY_ALIASES = ("heatCapacity", "heat_capacity", "cp", "Cp", "c_p")
_K0_ALIASES = ("k_0", "k0", "kZero", "k_zero")
_EK_ALIASES = ("E_k", "eK", "EK", "e_k", "activationEnergyK")
_P0_ALIASES = ("p_0", "p0", "pZero")
_EP_ALIASES = ("E_p", "eP", "EP", "e_p")
_FORWARD_RATE_ALIASES = ("forward_rate", "forwardRate", "forward", "k_1")
_BACKWARD_RATE_ALIASES = ("backward_rate", "backwardRate", "backward", "k_2")
_REACTION_RATE_ALIASES = ("reaction_rate", "reactionRate", "reaction_rate_coeff", "rate")
_HALF_LIFE_ALIASES = ("half_life", "halfLife", "halflife", "half-life", "half_life_s")
_ARG_TO_SPECIES_ALIASES = (
    "arg_to_species",
    "argToSpecies",
    "species_dependent_value",
    "speciesDependentValue",
)
_REACTANT_ALIASES = (
    "reactants",
    "reactant",
    "reactantIds",
    "reactantId",
    "reactant_ids",
    "reactant_id",
)
_PRODUCT_ALIASES = ("products", "product", "productIds", "productId", "product_ids", "product_id")
_VOLUME_ALIASES = ("volumeId", "volume_id", "volume", "volId")
_SPECIES_DEPENDENT_ALIASES = (
    "speciesDependentValue",
    "species_dependent_value",
    "species_dependent",
    "arg_to_species",
    "argToSpecies",
)


def _is_claimed_t_only(entry: Any, descriptor: Any) -> bool:
    if isinstance(descriptor, dict):
        args = _descriptor_args(descriptor)
        if args == ["t"]:
            return True
        kind = _descriptor_kind(descriptor)
        if kind is not None and (
            "t-only" in kind.lower() or "t_only" in kind.lower() or "tcallable" in kind.lower()
        ):
            return True
    if isinstance(entry, dict):
        for key in ("valueKind", "value_kind", "valueType", "value_type"):
            raw = entry.get(key)
            if isinstance(raw, str) and (
                "t-only" in raw.lower() or "t_only" in raw.lower() or "tcallable" in raw.lower()
            ):
                return True
    return False


def _check_t_only_value(
    entry: Any, findings: list[dict[str, Any]], path: str, category: str
) -> None:
    value = _unwrap_value(entry)
    ret: Any = None
    if isinstance(value, dict):
        ret = _entry_get(value, "returnType", "return_type", "returns", "resultType")
        if ret is not None:
            lowered = str(ret).lower()
            if lowered not in ("float", "int", "number", "scalar", "float/int"):
                findings.append(
                    _finding(
                        "value.t-return",
                        "error",
                        f"self.value should return a float or an int, not {ret} ({path})",
                        "Use a t-only callable that returns a scalar float or int.",
                        path=path,
                        category=category,
                    )
                )
                return
    if not _is_claimed_t_only(entry, value if isinstance(value, dict) else None):
        return
    expr: str | None = None
    if isinstance(value, dict):
        expr = _descriptor_expression(value)
    if isinstance(value, str):
        expr = value
    if isinstance(value, dict):
        nested = _entry_get(value, "value")
        if isinstance(nested, str) and expr is None:
            expr = nested
    if expr is not None and re.search(r"\b[xT]\b", expr):
        findings.append(
            _finding(
                "value.t-only-uses-x",
                "error",
                "self.value should return a float or an int, not "
                "<class 'numpy.ndarray'> (t-only callable references x or T)",
                "t-only callables must not use x or T; use an x-bearing "
                "expression for space-dependent values.",
                path=path,
                category=category,
            )
        )
        return
    if isinstance(value, dict):
        args = _descriptor_args(value)
        if args is not None and "x" in args:
            findings.append(
                _finding(
                    "value.t-only-uses-x",
                    "error",
                    "self.value should return a float or an int, not "
                    "<class 'numpy.ndarray'> (t-only callable references x)",
                    "A t-only descriptor cannot declare x; use an x-bearing "
                    "expression for space-dependent values.",
                    path=path,
                    category=category,
                )
            )


def _is_temperature_dependent(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    flag = _entry_get(entry, "temperatureDependent", "temperature_dependent")
    if flag is True:
        return True
    value = _unwrap_value(entry)
    if isinstance(value, dict):
        args = _descriptor_args(value)
        if args is not None and ("T" in args or "temperature" in [a.lower() for a in args]):
            return True
        expr = _descriptor_expression(value)
        if expr is not None and re.search(r"\bT\b", expr):
            return True
    if isinstance(value, str) and re.search(r"\bT\b", value):
        return True
    return False


def _gas_pressure_finding(path: str, category: str) -> dict[str, Any]:
    return _finding(
        "boundaryConditions.gas-species",
        "error",
        "GasSpecies pressure (gas_pressure) requires an enclosure, "
        "which is not supported until enclosures exist",
        "Use a float or a supported pressure callable; GasSpecies "
        "needs an enclosure and cannot be used here.",
        path=path,
        category=category,
    )


def _normalize_solubility_law(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip().lower()
    if isinstance(value, dict):
        for key in ("value", "name", "kind", "law", "id"):
            raw = value.get(key)
            if isinstance(raw, str) and raw.strip():
                return raw.strip().lower()
        kind = _descriptor_kind(value)
        if kind is not None:
            lowered = kind.lower()
            if "sievert" in lowered:
                return "sievert"
            if "henry" in lowered:
                return "henry"
            if "none" in lowered:
                return "none"
        return None
    return None


def _is_per_species_dict(value: Any) -> bool:
    return isinstance(value, dict) and not _looks_like_callable_descriptor(value)


def _looks_like_callable_descriptor(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    if _descriptor_kind(value) is not None:
        return True
    for key in ("expr", "expression", "args", "arguments", "value", "descriptor"):
        if key in value:
            return True
    return False


def _stress_field_ok(value: Any) -> bool:
    """Whether a stress-drift coefficient is finite or a non-empty callable.

    A time-only descriptor may not reference ``x`` or ``T``; spatial callables
    use ``x``/``t``/``T`` and are emitted with the descriptor's arguments.
    """
    if _is_number(value):
        return math.isfinite(float(value))
    if not isinstance(value, dict):
        return False
    expr = _descriptor_expression(value)
    if not isinstance(expr, str) or not expr.strip():
        return False
    kind = _descriptor_kind(value)
    if kind is not None and str(kind).lower() == "tcallable":
        return re.search(r"\b[xT]\b", expr) is None
    return True


def _stress_is_uniform(value: Any) -> bool:
    """Whether a hydrostatic-stress coefficient has no spatial gradient."""
    if _is_number(value):
        return True
    if not isinstance(value, dict):
        return False
    kind = _descriptor_kind(value)
    if kind is not None and str(kind).lower() == "tcallable":
        return True
    args = _descriptor_args(value)
    if args is not None:
        return all(arg == "t" for arg in args)
    expr = _descriptor_expression(value)
    return isinstance(expr, str) and re.search(r"\b[xT]\b", expr) is None


def _species_key_set(value: Any) -> set[str] | None:
    if not isinstance(value, dict):
        return None
    if _looks_like_callable_descriptor(value):
        return None
    try:
        return {str(key) for key in value.keys()}
    except Exception:  # noqa: BLE001
        return None


def _settings_transient(state: dict[str, Any]) -> bool:
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    if isinstance(settings, dict):
        return bool(settings.get("transient", False))
    return False


def _settings_final_time(state: dict[str, Any]) -> float | None:
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    if isinstance(settings, dict):
        raw = _entry_get(settings, "finalTime", "final_time", "finaltime")
        if _is_number(raw):
            return float(raw)  # type: ignore[arg-type]
    return None


def _heat_entries(state: dict[str, Any]) -> list[dict[str, Any]]:
    return _entries(state, "heatProblem", "heat_problem", "heatProblems", "heat")


def _coupled_entries(state: dict[str, Any]) -> list[dict[str, Any]]:
    return _entries(state, "coupledProblem", "coupled_problem", "coupledProblems", "coupled")


# ---------------------------------------------------------------------------
# Discontinuous / enclosures / interfaces / manifolds helpers
# ---------------------------------------------------------------------------

_K_B_EV_PER_K = 8.617e-5

_GAS_CONSTANT_ALIASES = ("gasConstant", "gas_constant", "gasConstantKind", "gas_constant_kind")
_OPENING_KIND_ALIASES = ("kind", "type", "class", "openingKind", "opening_kind")
_PUMP_SPEED_ALIASES = ("pumpingSpeed", "pumping_speed", "pumping_speed_m3_s", "speed", "S")
_CONDUCTANCE_ALIASES = ("conductance", "C", "connectionConductance")
_PRESSURE_ALIASES_BC = ("pressure", "gasPressure", "gas_pressure", "pressureValue")
_FLOW_RATE_ALIASES = ("flowRate", "flow_rate", "flow", "Q", "flow_rate_particle_s")
_VOLUME_ALIASES_ENC = ("volume", "volumeM3", "volume_m3", "enclosureVolume", "V")
_TEMPERATURE_ENC_ALIASES = ("temperature", "temperatureK", "temperature_k", "T")
_SPECIES_ENC_ALIASES = (
    "species",
    "gasSpecies",
    "gas_species",
    "GasSpecies",
    "gasSpeciesList",
    "speciesIds",
    "species_ids",
)
_SURFACES_ENC_ALIASES = ("surfaces", "surface", "contactSurfaces", "contact_surfaces")
_OPENINGS_ENC_ALIASES = ("openings", "opening", "openingSet", "openings_list")
_PENALTY_TERM_ALIASES = ("penaltyTerm", "penalty_term", "penalty", "alpha")
_METHOD_ALIASES = (
    "method",
    "methodInterface",
    "method_interface",
    "interfaceMethod",
    "couplingMethod",
)
_KPLUS_ALIASES = ("kPlus", "k_plus", "k_plus_value")
_KMINUS_ALIASES = ("kMinus", "k_minus", "k_minus_value")
_SUBDOMAINS_ALIASES = ("subdomains", "subdomain", "volumeIds", "volume_ids", "pair")


def _raw_problem_kind(state: dict[str, Any]) -> str | None:
    for key in (
        "problemKind",
        "problem_kind",
        "hydrogenProblemKind",
        "hydrogen_problem_kind",
        "problem",
        "hydrogenProblem",
        "kind",
    ):
        raw = _entry_get(state, key)
        if isinstance(raw, dict):
            raw = _entry_get(raw, "kind", "type", "class", "name")
        if isinstance(raw, str) and raw.strip():
            text = raw.strip().lower()
            if "changevar" in text.replace("-", "").replace("_", ""):
                return "changevar"
            if "discontinuous" in text.replace("-", "").replace("_", ""):
                return "discontinuous"
            if "continuous" in text.replace("-", "").replace("_", ""):
                return "continuous"
            return text
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    if isinstance(settings, dict):
        raw = _entry_get(settings, "problemKind", "problem_kind", "hydrogenProblemKind")
        if isinstance(raw, str) and raw.strip():
            text = raw.strip().lower()
            if "changevar" in text.replace("-", "").replace("_", ""):
                return "changevar"
            if "discontinuous" in text.replace("-", "").replace("_", ""):
                return "discontinuous"
            if "continuous" in text.replace("-", "").replace("_", ""):
                return "continuous"
    return None


def _is_discontinuous_intent(state: dict[str, Any]) -> bool:
    return _raw_problem_kind(state) == "discontinuous"


def _is_changevar_intent(state: dict[str, Any]) -> bool:
    return _raw_problem_kind(state) == "changevar"


def _collect_enclosures(state: dict[str, Any]) -> list[dict[str, Any]]:
    return _entries(state, "enclosures", "enclosure", "Enclosures", "gasEnclosures")


def _collect_interfaces_entries(state: dict[str, Any]) -> list[dict[str, Any]]:
    collected = _entries(state, "interfaces", "interface", "Interface")
    collected.extend(
        _entries(state, "interfaceReactions", "interface_reactions", "interfaceReactionsList")
    )
    return collected


def _gas_species_names_in_enclosure(entry: Any) -> list[str]:
    raw = _entry_get(entry, *_SPECIES_ENC_ALIASES)
    names: list[str] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, str) and item.strip():
                names.append(item.strip())
            elif isinstance(item, dict):
                name = _entry_get(item, "name", "speciesName", "gasName")
                if isinstance(name, str) and name.strip():
                    names.append(name.strip())
    elif isinstance(raw, dict):
        name = _entry_get(raw, "name")
        if isinstance(name, str) and name.strip():
            names.append(name.strip())
    return names


def _top_level_gas_species(state: dict[str, Any]) -> list[dict[str, Any]]:
    """Top-level gas-species entries (the `speciesIds` reference target)."""
    return [
        entry
        for entry in _entries(state, "gasSpecies", "gas_species", "GasSpecies")
        if isinstance(entry, dict)
    ]


def _all_gas_species_names(state: dict[str, Any]) -> list[str]:
    names: list[str] = []
    for entry in _top_level_gas_species(state):
        name = _entry_get(entry, "name")
        if isinstance(name, str) and name.strip():
            names.append(name.strip())
    for entry in _collect_enclosures(state):
        names.extend(_gas_species_names_in_enclosure(entry))
    return names


def _enclosure_volume(entry: Any) -> Any:
    return _entry_get(entry, *_VOLUME_ALIASES_ENC)


def _enclosure_species_list(entry: Any) -> list[Any]:
    raw = _entry_get(entry, *_SPECIES_ENC_ALIASES)
    if raw is None:
        return []
    if isinstance(raw, list):
        return list(raw)
    return [raw]


def _enclosure_openings_list(entry: Any) -> list[Any]:
    raw = _entry_get(entry, *_OPENINGS_ENC_ALIASES)
    if raw is None:
        return []
    if isinstance(raw, list):
        return list(raw)
    return [raw]


def _enclosure_temperature(entry: Any) -> Any:
    return _entry_get(entry, *_TEMPERATURE_ENC_ALIASES)


def _opening_kind(entry: Any) -> str:
    raw = _entry_get(entry, *_OPENING_KIND_ALIASES)
    text = str(raw).lower() if raw is not None else ""
    text = text.replace("-", "").replace("_", "").replace(" ", "")
    if "pump" in text:
        return "pump"
    if "reservoir" in text:
        return "reservoir"
    if "prescribed" in text or "flowrate" in text:
        return "prescribed-flow-rate"
    if "connection" in text:
        return "connection"
    return text


def _opening_species_list(entry: Any) -> list[Any]:
    raw = _entry_get(entry, "species", "gasSpecies", "gas_species", "targetSpecies")
    if raw is None:
        return []
    if isinstance(raw, list):
        return list(raw)
    return [raw]


def _opening_species_names(entry: Any) -> list[str]:
    names: list[str] = []
    for item in _opening_species_list(entry):
        if isinstance(item, str) and item.strip():
            names.append(item.strip())
        elif isinstance(item, dict):
            name = _entry_get(item, "name", "speciesName")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    return names


def _mesh_dimension(state: dict[str, Any]) -> int | None:
    meshes = _collect_meshes(state)
    if meshes:
        raw = _entry_get(meshes[0], "meshDimension", "mesh_dimension", "dimension", "dim")
        if isinstance(raw, int) and not isinstance(raw, bool) and raw in (1, 2, 3):
            return raw
        kind_raw = _entry_get(meshes[0], "kind", "type", "class")
        if str(kind_raw).lower() == "mesh1d":
            return 1
        if _mesh_blocks(meshes[0]):
            return 1
    if "vertices" in state or "blocks" in state:
        return 1
    return None


def _species_by_id(state: dict[str, Any]) -> dict[int, dict[str, Any]]:
    mapping: dict[int, dict[str, Any]] = {}
    for entry in _entries(state, "species"):
        entry_id = _id_of(entry)
        if entry_id is not None:
            mapping[entry_id] = entry
    return mapping


def _species_by_name(state: dict[str, Any]) -> dict[str, dict[str, Any]]:
    mapping: dict[str, dict[str, Any]] = {}
    for entry in _entries(state, "species"):
        name = _entry_get(entry, "name")
        if isinstance(name, str) and name.strip():
            mapping[name.strip()] = entry
    return mapping


def _species_subdomains_list(entry: Any) -> list[int] | None:
    raw = _entry_get(
        entry, "subdomains", "subdomainIds", "subdomain_ids", "subdomainsList", "volumes"
    )
    if raw is None:
        return None
    if isinstance(raw, list):
        ids: list[int] = []
        for item in raw:
            if isinstance(item, dict):
                inner = _entry_get(item, "id", "volumeId", "subdomainId")
                if isinstance(inner, int) and not isinstance(inner, bool):
                    ids.append(inner)
            elif isinstance(item, int) and not isinstance(item, bool):
                ids.append(item)
        return ids
    return None


def _resolve_species_entry(state: dict[str, Any], ref: Any) -> dict[str, Any] | None:
    by_id = _species_by_id(state)
    by_name = _species_by_name(state)
    if isinstance(ref, int) and not isinstance(ref, bool):
        return by_id.get(ref)
    if isinstance(ref, dict):
        inner_id = _entry_get(ref, "id", "speciesId", "species_id")
        if isinstance(inner_id, int) and not isinstance(inner_id, bool):
            found = by_id.get(inner_id)
            if found is not None:
                return found
        inner_name = _entry_get(ref, "name", "speciesName")
        if isinstance(inner_name, str) and inner_name.strip() in by_name:
            return by_name[inner_name.strip()]
    if isinstance(ref, str) and ref.strip() in by_name:
        return by_name[ref.strip()]
    return None


def _species_name_of(state: dict[str, Any], ref: Any) -> str:
    resolved = _resolve_species_entry(state, ref)
    if resolved is not None:
        name = _entry_get(resolved, "name")
        if isinstance(name, str) and name.strip():
            return name.strip()
    if isinstance(ref, int):
        return str(ref)
    if isinstance(ref, dict):
        raw = _entry_get(ref, "name", "id")
        return str(raw) if raw is not None else "species"
    return str(ref)


def _interface_mode(entry: Any) -> str:
    kind_raw = _entry_get(entry, "kind", "type", "class", "mode", "interfaceKind")
    text = str(kind_raw).lower().replace("-", "").replace("_", "") if kind_raw else ""
    if "reaction" in text:
        return "reaction"
    kplus = _entry_get(entry, *_KPLUS_ALIASES)
    kminus = _entry_get(entry, *_KMINUS_ALIASES)
    if kplus is not None or kminus is not None:
        return "reaction"
    reactants = _extract_id_list(entry, *_REACTANT_ALIASES)
    if _entry_get(entry, "kPlus", "k_plus") is not None:
        return "reaction"
    if reactants is not None and _entry_get(entry, "method") is None and "lte" not in text:
        # A bare interface entry with reactants but no rates is ambiguous; default to LTE.
        if "interface" in text or text == "":
            return "lte"
    return "lte"


def _interface_subdomains_list(entry: Any) -> list[int] | None:
    raw = _entry_get(entry, *_SUBDOMAINS_ALIASES)
    if raw is None:
        return None
    if isinstance(raw, list):
        ids: list[int] = []
        for item in raw:
            if isinstance(item, dict):
                inner = _entry_get(item, "id", "volumeId", "subdomainId")
                if isinstance(inner, int) and not isinstance(inner, bool):
                    ids.append(inner)
            elif isinstance(item, int) and not isinstance(item, bool):
                ids.append(item)
        return ids
    if isinstance(raw, int) and not isinstance(raw, bool):
        return [raw]
    return None


def _temperature_k_of_state(state: dict[str, Any]) -> float | None:
    for entry in _entries(state, "temperature"):
        kind_raw = _entry_get(entry, "kind", "type", "class")
        if str(kind_raw).lower() == "constant":
            value = _entry_get(entry, "value", "val", "temperature", "T")
            if _is_number(value):
                return float(value)  # type: ignore[arg-type]
        value = _entry_get(entry, "value")
        if _is_number(value):
            return float(value)  # type: ignore[arg-type]
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    if isinstance(settings, dict):
        value = _entry_get(settings, "temperature", "T")
        if _is_number(value):
            return float(value)  # type: ignore[arg-type]
    return 500.0


def _material_for_volume(state: dict[str, Any], volume_id: int) -> dict[str, Any] | None:
    volumes, _surfaces = _collect_subdomains(state)
    for entry in volumes:
        if _id_of(entry) == volume_id:
            mat_ref = _entry_get(entry, "materialId", "material_id", "material", "materialName")
            for material in _entries(state, "materials", "material"):
                mat_id = _id_of(material)
                mat_name = _entry_get(material, "name")
                if isinstance(mat_ref, int) and not isinstance(mat_ref, bool):
                    if mat_id == mat_ref:
                        return material
                elif isinstance(mat_ref, str):
                    if mat_name == mat_ref:
                        return material
            materials = _entries(state, "materials", "material")
            return materials[0] if materials else None
    materials = _entries(state, "materials", "material")
    return materials[0] if materials else None


def _solubility_k_at_t(material: Any, temp_k: float) -> float | None:
    if not isinstance(material, dict):
        return None
    ks0 = _material_field(material, *_KS0_ALIASES)
    eks = _material_field(material, *_EKS_ALIASES)
    if not _is_number(ks0):
        return None
    eks_value = float(eks) if _is_number(eks) else 0.0  # type: ignore[arg-type]
    try:
        return float(ks0) * math.exp(  # type: ignore[arg-type]
            -eks_value / (_K_B_EV_PER_K * temp_k)
        )
    except (OverflowError, ValueError):
        return None


def _detailed_balance_expected(
    state: dict[str, Any],
    first_id: int,
    second_id: int,
    reactants: list[Any] | None,
    products: list[Any] | None,
) -> tuple[float | None, str]:
    temp_k = _temperature_k_of_state(state) or 500.0
    mat0 = _material_for_volume(state, first_id)
    mat1 = _material_for_volume(state, second_id)
    law0 = _normalize_solubility_law(_material_field(mat0, *_LAW_ALIASES)) if mat0 else None
    law1 = _normalize_solubility_law(_material_field(mat1, *_LAW_ALIASES)) if mat1 else None
    k0 = _solubility_k_at_t(mat0, temp_k) if mat0 else None
    k1 = _solubility_k_at_t(mat1, temp_k) if mat1 else None
    if k0 is None or k1 is None or k0 <= 0 or k1 <= 0:
        if law0 == "sievert" and law1 == "henry":
            return None, "K = K_H / K_S^2"
        if law0 in ("sievert", "henry", "none") and law1 in ("sievert", "henry", "none"):
            return None, "K = K_1 / K_0"
        return None, ""
    n0 = len(reactants) if reactants else 1
    n1 = len(products) if products else 0
    exp0 = 0.5 if law0 == "sievert" else 1.0
    exp1 = 0.5 if law1 == "sievert" else 1.0
    # Pressure-dependent factor cancels when total exponents match (first-order
    # same-law and 2H<->H2 recombination both cancel); otherwise evaluate at 1 Pa.
    p_ref = 1.0
    ratio = (k1**n1 / k0**n0) * (p_ref ** (n1 * exp1 - n0 * exp0)) if n1 > 0 else k1 / k0
    note = ""
    if n0 == 2 and n1 == 1 and law0 == "sievert" and law1 == "henry":
        note = "for Sievert<->Henry recombination K = K_H / K_S^2"
    elif n0 == 1 and n1 == 1:
        note = "for first-order exchange K = K_1 / K_0"
    return ratio, note


def _is_manifold_volume(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    dim = entry.get("dim")
    return dim is not None


def _is_manifold_surface(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    return entry.get("dim") is not None


def _manifold_volume_entries(state: dict[str, Any]) -> list[dict[str, Any]]:
    volumes, _surfaces = _collect_subdomains(state)
    return [entry for entry in volumes if _is_manifold_volume(entry)]


def _codim2_surface_entries(state: dict[str, Any]) -> list[dict[str, Any]]:
    _volumes, surfaces = _collect_subdomains(state)
    return [entry for entry in surfaces if _is_manifold_surface(entry)]


def _is_interior_manifold_entry(entry: Any) -> bool:
    placement = _entry_get(entry, "placement", "location", "interior", "isInterior", default=None)
    if isinstance(placement, bool):
        return placement
    if isinstance(placement, str):
        lowered = placement.strip().lower()
        if lowered in ("interior", "inside"):
            return True
        if lowered in ("exterior", "boundary", "outer"):
            return False
    if _entry_get(entry, "interior") is True or _entry_get(entry, "isInterior") is True:
        return True
    if _entry_get(entry, "exterior") is True or _entry_get(entry, "isExterior") is True:
        return False
    # Default: a manifold without an explicit exterior/boundary tag is treated as
    # interior for the parallel guard (the safe authoring assumption).
    if _entry_get(entry, "exterior") is True:
        return False
    return True


def _bc_gas_species_name(entry: Any, gas_names: set[str]) -> str | None:
    for key in (
        "pressure",
        "gasPressure",
        "gas_pressure",
        "pressureValue",
        "gasSpecies",
        "gas_species",
    ):
        raw = _entry_get(entry, key)
        if raw is None:
            continue
        if isinstance(raw, dict):
            if _is_gas_species_reference(raw):
                name = _entry_get(raw, "name", "gasSpecies", "speciesName")
                if isinstance(name, str) and name.strip():
                    return name.strip()
                return "gas species"
            name = _entry_get(raw, "name")
            if isinstance(name, str) and name.strip() and name.strip() in gas_names:
                return name.strip()
            kind = _descriptor_kind(raw)
            if kind is not None and "gas" in kind.lower():
                name = _entry_get(raw, "name")
                return str(name).strip() if isinstance(name, str) else "gas species"
        elif isinstance(raw, str):
            text = raw.strip()
            if text in gas_names:
                return text
            if "gas" in text.lower() and "species" in text.lower():
                return text
    for key in ("gasPressure", "gas_pressure", "gasSpecies", "gas_species"):
        if key in entry:
            raw = entry[key]
            if isinstance(raw, dict):
                name = _entry_get(raw, "name")
                return (
                    str(name).strip() if isinstance(name, str) and name.strip() else "gas species"
                )
            if isinstance(raw, str) and raw.strip() in gas_names:
                return raw.strip()
    return None


def _gas_species_var_from_reference(
    reference: Any, by_name: dict[str, str], by_id: dict[int, str]
) -> str | None:
    """Resolve a gas-species id, name, or reference descriptor to its variable."""
    if isinstance(reference, dict):
        raw_id = _entry_get(reference, "speciesId", "species_id", "id")
        if isinstance(raw_id, int) and not isinstance(raw_id, bool) and raw_id in by_id:
            return by_id[raw_id]
        raw_name = _entry_get(reference, "name", "gasSpecies", "gas_species", "speciesName")
        if isinstance(raw_name, str) and raw_name.strip() in by_name:
            return by_name[raw_name.strip()]
        return None
    if isinstance(reference, int) and not isinstance(reference, bool):
        return by_id.get(reference)
    if isinstance(reference, str):
        text = reference.strip()
        if text in by_name:
            return by_name[text]
        if text.isdigit() and int(text) in by_id:
            return by_id[int(text)]
    return None


def manifold_flux_to_source(flux: float, layer_thickness: float) -> float:
    """Convert a bulk->manifold flux density J (H/m2/s) to a volumetric source.

    The manifold source term is H/m3/s while the bulk flux BC is H/m2/s; the
    conversion divides by the layer thickness lambda: S = J / lambda.
    """
    if layer_thickness == 0:
        raise ValueError("layer thickness lambda must be non-zero")
    return flux / layer_thickness


def _normalize_reaction_kind(entry: Any) -> str:
    raw = _entry_get(entry, "kind", "type", "class", "reactionKind", "reaction_kind")
    text = str(raw).lower() if raw is not None else ""
    text = text.replace("-", "").replace("_", "").replace(" ", "")
    if "arrhenius" in text:
        return "arrhenius"
    if "generic" in text:
        return "generic"
    if "decay" in text:
        return "decay"
    if "base" in text:
        return "base"
    if text in ("reaction",):
        return "arrhenius"
    return text


def _extract_id_list(entry: Any, *aliases: str) -> list[Any] | None:
    raw = _entry_get(entry, *aliases)
    if raw is None:
        return None
    if isinstance(raw, list):
        return list(raw)
    if isinstance(raw, (int, str)) and not isinstance(raw, bool):
        return [raw]
    if isinstance(raw, dict):
        inner_id = _entry_get(raw, "id", "speciesId", "species_id", "value")
        if inner_id is not None:
            return [inner_id]
        return [raw]
    return [raw]


def _extract_arg_to_species(entry: Any) -> dict[str, Any] | None:
    raw = _entry_get(entry, *_ARG_TO_SPECIES_ALIASES)
    if isinstance(raw, dict) and not _looks_like_callable_descriptor(raw):
        return {str(key): value for key, value in raw.items()}
    return None


def _rate_nested_species_map(rate: Any) -> dict[str, Any] | None:
    if not isinstance(rate, dict):
        return None
    for key in (
        "speciesDependentValue",
        "species_dependent_value",
        "speciesDependent",
        "arg_to_species",
        "argToSpecies",
    ):
        raw = rate.get(key)
        if isinstance(raw, dict) and raw:
            return {str(k): v for k, v in raw.items()}
    return None


def _rate_descriptor_args(rate: Any) -> list[str] | None:
    if isinstance(rate, dict) and _looks_like_callable_descriptor(rate):
        return _descriptor_args(rate)
    return None


# ---------------------------------------------------------------------------
# Validators (structural / physics, no solver execution)
# ---------------------------------------------------------------------------


def _check_zero_and_duplicate_ids(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    volumes, surfaces = _collect_subdomains(state)
    for path, entries in (
        ("subdomains.volume", volumes),
        ("subdomains.surface", surfaces),
    ):
        seen: set[int] = set()
        for entry in entries:
            raw_id = entry.get("id") if isinstance(entry, dict) else None
            if raw_id is None:
                continue
            if raw_id == 0:
                message = (
                    "AssertionError: Volume subdomain id cannot be 0"
                    if "volume" in path
                    else "AssertionError: Surface subdomain id cannot be 0"
                )
                findings.append(
                    _finding(
                        "subdomains.zero-id",
                        "error",
                        message,
                        "Assign a non-zero id to the subdomain.",
                        path=path,
                        category="subdomains",
                    )
                )
                continue
            if isinstance(raw_id, int) and not isinstance(raw_id, bool):
                if raw_id in seen:
                    if "volume" in path:
                        findings.append(
                            _finding(
                                "subdomains.duplicate-volume-id",
                                "error",
                                "ValueError: Volume ids are not unique",
                                "Make volume subdomain ids unique.",
                                path=path,
                                category="subdomains",
                            )
                        )
                    else:
                        findings.append(
                            _finding(
                                "subdomains.duplicate-surface-id",
                                "error",
                                f"ValueError: Surface ids [{raw_id}] are not unique",
                                "Make surface subdomain ids unique.",
                                path=path,
                                category="subdomains",
                            )
                        )
                else:
                    seen.add(raw_id)
    for section, keys in (
        ("mesh", ("mesh", "meshes")),
        ("materials", ("materials", "material")),
        ("species", ("species",)),
        ("sources", ("sources", "source")),
        ("boundaryConditions", ("boundaryConditions", "boundary_conditions")),
        ("exports", ("exports", "export")),
    ):
        if section == "mesh":
            entries = _collect_meshes(state)
        else:
            entries = _entries(state, *keys)
        for entry in entries:
            if isinstance(entry, dict) and entry.get("id") == 0:
                findings.append(
                    _finding(
                        f"{section}.zero-id",
                        "error",
                        f"AssertionError: {section} id cannot be 0",
                        "Assign a non-zero id.",
                        path=section,
                        category="general",
                    )
                )


def _check_mesh_and_tiling(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    meshes = _collect_meshes(state)
    volumes, _surfaces = _collect_subdomains(state)
    for mesh in meshes:
        kind_raw = _entry_get(mesh, "kind", "type", "class")
        kind = str(kind_raw).lower() if kind_raw is not None else ""
        if kind in ("xdmf", "meshfromxdmf", "mesh_from_xdmf"):
            volume_file = _entry_get(mesh, "volumeFile", "volume_file")
            facet_file = _entry_get(mesh, "facetFile", "facet_file")
            if not isinstance(volume_file, str) or not volume_file.strip():
                findings.append(
                    _finding(
                        "mesh.missing-xdmf-file",
                        "error",
                        "MeshFromXDMF requires a volume file",
                        "Pick the XDMF volume file written by the CAD mesher.",
                        path="mesh.volumeFile",
                        category="mesh",
                    )
                )
            if not isinstance(facet_file, str) or not facet_file.strip():
                findings.append(
                    _finding(
                        "mesh.missing-xdmf-file",
                        "error",
                        "MeshFromXDMF requires a facet file",
                        "Pick the XDMF facet file written by the CAD mesher.",
                        path="mesh.facetFile",
                        category="mesh",
                    )
                )
        if kind == "external":
            findings.append(
                _finding(
                    "mesh.external-not-supported",
                    "error",
                    "External mesh ingestion is not supported; use Mesh1D, MeshFromXDMF, or an external DOLFINx mesh",
                    "Author Mesh1D vertices, pick MeshFromXDMF files, or name an external DOLFINx mesh.",
                    path="mesh",
                    category="mesh",
                )
            )
        coord = _mesh_coordinate_system(mesh)
        if coord is not None and coord not in ("cartesian", "cylindrical", "spherical"):
            findings.append(
                _finding(
                    "mesh.coordinate-system",
                    "error",
                    "coordinate_system must be one of 'cartesian', 'cylindrical', or 'spherical'",
                    "Use cartesian, cylindrical, or spherical for coordinate_system.",
                    path="mesh.coordinateSystem",
                    category="mesh",
                )
            )
        mesh_dimension_raw = _entry_get(mesh, "meshDimension", "mesh_dimension", "dimension", "dim")
        mesh_dimension: int | None = None
        if mesh_dimension_raw is not None:
            if (
                isinstance(mesh_dimension_raw, int)
                and not isinstance(mesh_dimension_raw, bool)
                and mesh_dimension_raw in (1, 2, 3)
            ):
                mesh_dimension = mesh_dimension_raw
            else:
                findings.append(
                    _finding(
                        "mesh.dimension",
                        "error",
                        "mesh dimension must be 1, 2, or 3",
                        "Use 1, 2, or 3 for the mesh dimension.",
                        path="mesh.meshDimension",
                        category="mesh",
                    )
                )
        if coord == "spherical" and mesh_dimension is not None and mesh_dimension != 1:
            findings.append(
                _finding(
                    "mesh.coordinate-system",
                    "error",
                    "spherical coordinates can be used for one-dimensional domains only",
                    "Use a 1D mesh for spherical coordinates.",
                    path="mesh.coordinateSystem",
                    category="mesh",
                )
            )
        if coord == "cylindrical" and mesh_dimension is not None and mesh_dimension == 3:
            findings.append(
                _finding(
                    "mesh.coordinate-system",
                    "error",
                    "cylindrical coordinates cannot be used for 3D domains",
                    "Use a 1D or 2D mesh for cylindrical coordinates.",
                    path="mesh.coordinateSystem",
                    category="mesh",
                )
            )
        if coord in ("cylindrical", "spherical"):
            for block in _mesh_blocks(mesh):
                if block and min(block) < 0:
                    findings.append(
                        _finding(
                            "mesh.invalid-radius",
                            "error",
                            "Mesh uses a radial coordinate system with a negative radius",
                            "Use non-negative radial vertices for cylindrical or spherical systems.",
                            path="mesh.vertices",
                            category="mesh",
                        )
                    )
                    break
        blocks = _mesh_blocks(mesh)
        if not blocks:
            continue
        clean_blocks: list[list[float]] = []
        for block in blocks:
            unique = sorted(set(block))
            if len(unique) < 2:
                findings.append(
                    _finding(
                        "mesh.block-size",
                        "error",
                        "Each block of vertices must have at least 2 vertices",
                        "Give each mesh block at least two distinct vertices.",
                        path="mesh.vertices",
                        category="mesh",
                    )
                )
                continue
            clean_blocks.append(unique)
        for prev, nxt in zip(clean_blocks[:-1], clean_blocks[1:], strict=False):
            if nxt[0] < prev[-1]:
                findings.append(
                    _finding(
                        "mesh.blocks-overlap",
                        "error",
                        "Blocks of vertices must not overlap",
                        "Order disconnected blocks so they do not overlap.",
                        path="mesh.blocks",
                        category="mesh",
                    )
                )
        if len(clean_blocks) > 1:
            findings.append(
                _finding(
                    "mesh.disconnected-blocks-uncoupled",
                    "warning",
                    f"Mesh uses {len(clean_blocks)} disconnected blocks; gaps are uncoupled, "
                    "an enclosure with surface reactions can couple them through the gas phase",
                    "Keep gaps uncoupled, or remove a block until enclosures are supported.",
                    path="mesh.blocks",
                    category="mesh",
                )
            )
        if not clean_blocks:
            continue
        volumes_with_borders: list[list[float]] = []
        for entry in volumes:
            borders = _borders_of(entry)
            if borders is not None:
                volumes_with_borders.append(borders)
        if not volumes:
            findings.append(
                _finding(
                    "mesh.no-volume-subdomains",
                    "error",
                    "No volume subdomains defined",
                    "Define a volume subdomain that tiles the mesh domain.",
                    path="subdomains.volume",
                    category="subdomains",
                )
            )
            continue
        if not volumes_with_borders:
            continue
        remaining = list(volumes_with_borders)
        for block in clean_blocks:
            block_min = block[0]
            block_max = block[-1]
            in_block = [
                borders
                for borders in remaining
                if block_min <= min(borders) and max(borders) <= block_max
            ]
            for borders in in_block:
                remaining.remove(borders)
            block_borders = sorted(border for borders in in_block for border in borders)
            if not block_borders:
                findings.append(
                    _finding(
                        "mesh.borders-domain",
                        "error",
                        "borders dont match domain borders",
                        "Tile each block exactly from its first to its last vertex.",
                        path="subdomains.volume.borders",
                        category="subdomains",
                    )
                )
                continue
            for start, end in zip(block_borders[1:-2:2], block_borders[2:-1:2], strict=False):
                if not _isclose(start, end):
                    findings.append(
                        _finding(
                            "mesh.borders-adjacent",
                            "error",
                            "Subdomain borders don't match to each other",
                            "Make neighbouring volume subdomains share a border.",
                            path="subdomains.volume.borders",
                            category="subdomains",
                        )
                    )
            if not _isclose(block_borders[0], block_min) or not _isclose(
                block_borders[-1], block_max
            ):
                findings.append(
                    _finding(
                        "mesh.borders-domain",
                        "error",
                        "borders dont match domain borders",
                        "Tile each block exactly from its first to its last vertex.",
                        path="subdomains.volume.borders",
                        category="subdomains",
                    )
                )
        if remaining:
            findings.append(
                _finding(
                    "mesh.borders-domain",
                    "error",
                    "borders dont match domain borders",
                    "Each volume subdomain must lie inside a single mesh block.",
                    path="subdomains.volume.borders",
                    category="subdomains",
                )
            )


def _check_paired_dict_pair(
    a: Any,
    b: Any,
    a_name: str,
    b_name: str,
    findings: list[dict[str, Any]],
    path: str,
) -> None:
    a_is_dict = _is_per_species_dict(a)
    b_is_dict = _is_per_species_dict(b)
    if a_is_dict and b_is_dict:
        a_keys = _species_key_set(a)
        b_keys = _species_key_set(b)
        a_list = list(a.keys()) if isinstance(a, dict) else []  # type: ignore[union-attr]
        b_list = list(b.keys()) if isinstance(b, dict) else []  # type: ignore[union-attr]
        if a_keys is not None and b_keys is not None and a_list != b_list:
            findings.append(
                _finding(
                    "materials.dict-keys",
                    "error",
                    f"{a_name} and {b_name} have different keys",
                    "Use the same species keys for paired Arrhenius values.",
                    path=path,
                    category="materials",
                )
            )
        return
    if (a_is_dict or b_is_dict) and not (a_is_dict and b_is_dict):
        if (
            (a is not None and b is not None)
            or (a_is_dict and b is not None)
            or (b_is_dict and a is not None)
        ):
            findings.append(
                _finding(
                    "materials.dict-mixing",
                    "error",
                    f"{a_name} and {b_name} must be either floats or dicts",
                    "Give both values as numbers or both as per-species dicts.",
                    path=path,
                    category="materials",
                )
            )


def _check_materials(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    materials = _entries(state, "materials", "material")
    laws_seen: set[str] = set()
    # A heat-only case solves temperature only; D_0/E_D are not part of its
    # governing equation, and the thermal triple is validated below.
    heat_only = _is_heat_only(state)
    for entry in materials:
        d0 = _material_field(entry, *_D0_ALIASES)
        ed = _material_field(entry, *_ED_ALIASES)
        ks0 = _material_field(entry, *_KS0_ALIASES)
        eks = _material_field(entry, *_EKS_ALIASES)
        d_func = _material_field(entry, *_DFUNC_ALIASES)
        has_d0 = d0 is not None
        has_d = d_func is not None
        if not heat_only:
            if has_d0 and has_d:
                findings.append(
                    _finding(
                        "materials.d0-and-d",
                        "error",
                        "D_0 and D cannot be set at the same time. Please set only one of them.",
                        "Set only D_0 (with E_D) or a D field, not both.",
                        path="materials",
                        category="materials",
                    )
                )
            if not has_d0 and not has_d:
                findings.append(
                    _finding(
                        "materials.missing-d0",
                        "error",
                        "D_0 and D cannot both be None. Please set one of them.",
                        "Set D_0 and E_D for the material diffusion coefficient.",
                        path="materials",
                        category="materials",
                    )
                )
            if has_d and not has_d0:
                findings.append(
                    _finding(
                        "materials.d-function",
                        "error",
                        "D as fem.Function is not emittable from the schema and is refused",
                        "Use Arrhenius D_0/E_D values; a direct D fem.Function "
                        "cannot be generated from the project state.",
                        path="materials",
                        category="materials",
                    )
                )
            _check_paired_dict_pair(d0, ed, "D_0", "E_D", findings, "materials")
        _check_paired_dict_pair(ks0, eks, "K_S_0", "E_K_S", findings, "materials")
        if not heat_only and not (_is_per_species_dict(d0) or _is_per_species_dict(ed)):
            if has_d0 and _is_number(d0) and ed is None:
                findings.append(
                    _finding(
                        "materials.missing-ed",
                        "error",
                        "E_D is required with D_0 for Arrhenius diffusion "
                        "(D_0 and D cannot both be None. Please set one of them.)",
                        "Set the activation energy E_D in eV.",
                        path="materials",
                        category="materials",
                    )
                )
        law = _material_field(entry, *_LAW_ALIASES)
        if law is not None:
            normalized = _normalize_solubility_law(law)
            if normalized is not None:
                laws_seen.add(normalized)
            if normalized not in ("sievert", "henry", "none"):
                findings.append(
                    _finding(
                        "materials.solubility-law",
                        "error",
                        "solubility_law must be one of 'sievert', 'henry', or 'none'",
                        "Use sievert, henry, or none as the solubility law.",
                        path="materials.solubilityLaw",
                        category="materials",
                    )
                )
    if "sievert" in laws_seen and "henry" in laws_seen:
        findings.append(
            _finding(
                "materials.solubility-law-conversion",
                "warning",
                "Sievert and Henry solubilities cannot be converted by a constant factor; "
                "capture the law and dissolved species with every value",
                "Keep each material's solubility law with its K_S_0/E_K_S values.",
                path="materials.solubilityLaw",
                category="materials",
            )
        )
    heat_entries = _heat_entries(state)
    coupled_entries = _coupled_entries(state)
    needs_heat = bool(heat_entries or coupled_entries)
    if needs_heat and materials:
        transient = _settings_transient(state)
        if heat_entries and not coupled_entries:
            # The standing heat model uses the heat problem's settings.
            transient = bool(_heat_settings_of(state).get("transient", transient))
        for entry in materials:
            thermal = _entry_get(entry, *_THERMAL_CONDUCTIVITY_ALIASES)
            density = _entry_get(entry, *_DENSITY_ALIASES)
            heat_cap = _entry_get(entry, *_HEAT_CAPACITY_ALIASES)
            name = str(_entry_get(entry, "name", default="material"))
            if thermal is None:
                findings.append(
                    _finding(
                        "materials.thermal-conductivity-required",
                        "error",
                        f"Material '{name}' is missing thermal_conductivity required "
                        "for heat transfer problems",
                        "Set thermal_conductivity (W/m/K) for every material on a heat problem.",
                        path="materials",
                        category="materials",
                    )
                )
            if transient:
                if density is None:
                    findings.append(
                        _finding(
                            "materials.density-required",
                            "error",
                            f"Material '{name}' is missing density required for "
                            "transient heat transfer",
                            "Set density (kg/m^3) for transient heat problems.",
                            path="materials",
                            category="materials",
                        )
                    )
                if heat_cap is None:
                    findings.append(
                        _finding(
                            "materials.heat-capacity-required",
                            "error",
                            f"Material '{name}' is missing heat_capacity required for "
                            "transient heat transfer",
                            "Set heat_capacity (J/kg/K) for transient heat problems.",
                            path="materials",
                            category="materials",
                        )
                    )


def _check_species(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    # Immobile species are supported now: no refusal. The trap wiring is
    # validated on the traps collection and explicit Arrhenius triplets.
    del state, findings


def _check_traps_and_implicit(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    species_entries = _entries(state, "species")
    species_by_id: dict[int, dict[str, Any]] = {}
    species_ids: set[int] = set()
    for entry in species_entries:
        entry_id = _id_of(entry)
        if entry_id is not None:
            species_by_id[entry_id] = entry
            species_ids.add(entry_id)
    volumes, _surfaces = _collect_subdomains(state)
    volume_ids: set[int] = set()
    for entry in volumes:
        entry_id = _id_of(entry)
        if entry_id is not None:
            volume_ids.add(entry_id)
    for idx, entry in enumerate(_entries(state, "traps", "trap", "Trap", "TRAPS")):
        path = f"traps[{idx}]"
        mobile_ref = _entry_get(
            entry, "mobileSpeciesId", "mobile_species_id", "mobileSpecies", "mobile_species"
        )
        if isinstance(mobile_ref, dict):
            mobile_ref = _entry_get(mobile_ref, "id", "speciesId", "species_id")
        mobile_id: int | None = None
        if isinstance(mobile_ref, int) and not isinstance(mobile_ref, bool):
            mobile_id = mobile_ref
        elif isinstance(mobile_ref, str) and mobile_ref.strip().lstrip("-").isdigit():
            mobile_id = int(mobile_ref.strip())
        if mobile_id is not None:
            mobile_entry = species_by_id.get(mobile_id)
            if mobile_entry is None:
                findings.append(
                    _finding(
                        "traps.unknown-mobile",
                        "error",
                        f"Trap references unknown mobile species {mobile_id}",
                        "Pick a defined mobile species for the trap.",
                        path=path,
                        category="species",
                    )
                )
            elif mobile_entry.get("mobile") is False:
                findings.append(
                    _finding(
                        "traps.mobile-not-mobile",
                        "error",
                        "Traps require a mobile species for mobile_species",
                        "Use a mobile species as the trap's mobile_species.",
                        path=path,
                        category="species",
                    )
                )
        vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume")
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id")
        if isinstance(vol_ref, int) and not isinstance(vol_ref, bool):
            if vol_ref not in volume_ids and volume_ids:
                findings.append(
                    _finding(
                        "traps.unknown-volume",
                        "error",
                        f"Trap references unknown volume {vol_ref}",
                        "Pick a defined volume subdomain for the trap.",
                        path=path,
                        category="species",
                    )
                )
    for idx, entry in enumerate(
        _entries(state, "implicitSpecies", "implicit_species", "implicit", "implicitSpeciesSet")
    ):
        path = f"implicitSpecies[{idx}]"
        n_value = _entry_get(entry, "n", "density", "value")
        if n_value is None:
            findings.append(
                _finding(
                    "species.implicit-n-missing",
                    "error",
                    "ImplicitSpecies requires a trap density n",
                    "Set n (atoms/m^3) for the implicit species.",
                    path=path,
                    category="species",
                )
            )
        others = _extract_id_list(entry, "others")
        if others is None and _entry_get(entry, "others") is None:
            findings.append(
                _finding(
                    "species.implicit-others-missing",
                    "warning",
                    "ImplicitSpecies has no other species listed; c = n is constant",
                    "Add trapped species ids to others when the available sites depend on occupied traps.",
                    path=path,
                    category="species",
                )
            )


def _check_reactions(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    for idx, entry in enumerate(_entries(state, "reactions", "reaction")):
        path = f"reactions[{idx}]"
        kind = _normalize_reaction_kind(entry)
        reactants = _extract_id_list(entry, *_REACTANT_ALIASES)
        products = _extract_id_list(entry, *_PRODUCT_ALIASES)
        has_product = products is not None and len(products) > 0
        if reactants is None or len(reactants) == 0:
            findings.append(
                _finding(
                    "reactions.empty-reactant",
                    "error",
                    "reactant must be an entry of one or more species objects, not an empty list.",
                    "Give at least one reactant species id.",
                    path=path,
                    category="reactions",
                )
            )
            reactants = []
        if kind == "decay":
            if reactants is not None and len(reactants) > 1:
                findings.append(
                    _finding(
                        "reactions.decay-single",
                        "error",
                        "reactant must be a single species for a DecayReaction, "
                        f"not {len(reactants)}; a decay is first order in the "
                        "decaying species",
                        "Give exactly one decaying reactant species.",
                        path=path,
                        category="reactions",
                    )
                )
            half_life = _entry_get(entry, *_HALF_LIFE_ALIASES)
            if (
                half_life is None
                or isinstance(half_life, bool)
                or isinstance(half_life, (dict, list, str))
            ):
                type_name = type(half_life).__name__ if half_life is not None else "NoneType"
                findings.append(
                    _finding(
                        "reactions.half-life-type",
                        "error",
                        f"half_life must be a float, not {type_name}",
                        "Set half_life to a positive number in seconds.",
                        path=path,
                        category="reactions",
                    )
                )
            elif _is_number(half_life):
                if float(half_life) <= 0:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "reactions.half-life-positive",
                            "error",
                            f"half_life must be positive, not {half_life}",
                            "Set half_life to a positive number in seconds.",
                            path=path,
                            category="reactions",
                        )
                    )
            else:
                type_name = type(half_life).__name__
                findings.append(
                    _finding(
                        "reactions.half-life-type",
                        "error",
                        f"half_life must be a float, not {type_name}",
                        "Set half_life to a positive number in seconds.",
                        path=path,
                        category="reactions",
                    )
                )
            continue
        if kind == "arrhenius":
            p0 = _entry_get(entry, *_P0_ALIASES)
            ep = _entry_get(entry, *_EP_ALIASES)
            if not has_product:
                if p0 is not None:
                    findings.append(
                        _finding(
                            "reactions.p0-no-product",
                            "error",
                            f"p_0 must be None, not {p0} when no products are present.",
                            "Remove p_0 for irreversible reactions without a product.",
                            path=path,
                            category="reactions",
                        )
                    )
                if ep is not None:
                    findings.append(
                        _finding(
                            "reactions.ep-no-product",
                            "error",
                            f"E_p must be None, not {ep} when no products are present.",
                            "Remove E_p for irreversible reactions without a product.",
                            path=path,
                            category="reactions",
                        )
                    )
            else:
                if p0 is None:
                    findings.append(
                        _finding(
                            "reactions.p0-required",
                            "error",
                            "p_0 cannot be None when reaction products are present.",
                            "Set p_0 for a reversible Arrhenius reaction with a product.",
                            path=path,
                            category="reactions",
                        )
                    )
                if ep is None:
                    findings.append(
                        _finding(
                            "reactions.ep-required",
                            "error",
                            "E_p cannot be None when reaction products are present.",
                            "Set E_p for a reversible Arrhenius reaction with a product.",
                            path=path,
                            category="reactions",
                        )
                    )
            continue
        if kind in ("generic", "base"):
            if kind == "generic":
                rate_keys = _FORWARD_RATE_ALIASES + _BACKWARD_RATE_ALIASES
            else:
                rate_keys = _REACTION_RATE_ALIASES
            rate_values: list[Any] = []
            for key in rate_keys:
                if key in entry and entry[key] is not None:
                    rate_values.append(entry[key])
            arg_map = _extract_arg_to_species(entry)
            nested_maps: list[dict[str, Any]] = []
            for rate in rate_values:
                nested = _rate_nested_species_map(rate)
                if nested:
                    nested_maps.append(nested)
            has_nested = any(bool(m) for m in nested_maps)
            has_top = arg_map is not None and len(arg_map) > 0
            if has_top and has_nested:
                findings.append(
                    _finding(
                        "reactions.arg-to-species-double",
                        "error",
                        "a species mapping was given both to a rate coefficient "
                        "(via the species_dependent_value of a festim.Value) and to "
                        "arg_to_species; provide it in only one place",
                        "Keep the species mapping on arg_to_species only or on the "
                        "rate value only.",
                        path=path,
                        category="reactions",
                    )
                )
            species_args: set[str] = set()
            declared_args = False
            for rate in rate_values:
                args = _rate_descriptor_args(rate)
                if args is not None:
                    declared_args = True
                    for arg in args:
                        if arg not in {"t", "x", "T"}:
                            species_args.add(arg)
            effective_map = arg_map if has_top else (nested_maps[0] if nested_maps else None)
            if declared_args and effective_map is not None:
                mapped = set(effective_map.keys())
                unmapped = species_args - mapped
                if unmapped:
                    findings.append(
                        _finding(
                            "reactions.arg-to-species-unmapped",
                            "error",
                            f"the reaction rate coefficients depend on {sorted(unmapped)}, "
                            "which must be given in arg_to_species",
                            "Add the missing entries to arg_to_species.",
                            path=path,
                            category="reactions",
                        )
                    )
                unused = mapped - species_args
                if unused:
                    findings.append(
                        _finding(
                            "reactions.arg-to-species-unused",
                            "warning",
                            f"arg_to_species contains {sorted(unused)}, which is not an "
                            "argument of any reaction rate coefficient; it will be ignored",
                            "Remove unused arg_to_species entries or declare the rate arguments.",
                            path=path,
                            category="reactions",
                        )
                    )
            elif has_top and not declared_args and rate_values:
                first = rate_values[0]
                if _is_number(first) and arg_map:
                    unused = set(arg_map.keys())
                    findings.append(
                        _finding(
                            "reactions.arg-to-species-unused",
                            "warning",
                            f"arg_to_species contains {sorted(unused)}, which is not an "
                            "argument of any reaction rate coefficient; it will be ignored",
                            "Remove unused arg_to_species entries or declare the rate arguments.",
                            path=path,
                            category="reactions",
                        )
                    )


def _check_species_dependent_double_mapping(
    entry: Any,
    findings: list[dict[str, Any]],
    path: str,
    category: str,
) -> None:
    top = _entry_get(entry, *_SPECIES_DEPENDENT_ALIASES)
    top_map: dict[str, Any] | None = None
    if isinstance(top, dict) and top and not _looks_like_callable_descriptor(top):
        top_map = top
    value = _unwrap_value(entry)
    nested = _rate_nested_species_map(value) if isinstance(value, dict) else None
    if top_map and nested:
        findings.append(
            _finding(
                "sources.species-dependent-double",
                "error",
                "a species mapping was given both to a source value "
                "(via the species_dependent_value of a festim.Value) and to "
                "species_dependent_value; provide it in only one place",
                "Keep the species mapping in only one place.",
                path=path,
                category=category,
            )
        )


def _check_sources_and_ics(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    for idx, entry in enumerate(_entries(state, "sources", "source")):
        path = f"sources[{idx}]"
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower() if kind_raw is not None else ""
        is_heat = "heat" in kind
        if is_heat and _is_temperature_dependent(entry):
            findings.append(
                _finding(
                    "sources.heat-temperature-dependent",
                    "error",
                    "HeatSource cannot be temperature dependent",
                    "Use a heat value independent of temperature (no T argument).",
                    path=path,
                    category="sources",
                )
            )
        _check_t_only_value(entry, findings, path, "sources")
        _check_species_dependent_double_mapping(entry, findings, path, "sources")
        checkpoint = _entry_get(entry, "checkpoint")
        source_dependent = _entry_get(entry, *_SPECIES_DEPENDENT_ALIASES)
        if isinstance(checkpoint, dict) and (
            _entry_get(entry, "value") is not None
            or _entry_get(entry, "implantation") is not None
            or (isinstance(source_dependent, dict) and bool(source_dependent))
        ):
            findings.append(
                _finding(
                    "checkpoint-value-conflict",
                    "warning",
                    "Source sets both a checkpoint and a value; the checkpoint takes precedence",
                    "Remove the unused value/implantation or the checkpoint.",
                    path=path,
                    category="sources",
                )
            )
    for idx, entry in enumerate(
        _entries(state, "initialConditions", "initial_conditions", "initialCondition", "ics")
    ):
        path = f"initialConditions[{idx}]"
        value = _unwrap_value(entry)
        args: list[str] | None = None
        if isinstance(value, dict):
            args = _descriptor_args(value)
        if args is not None and "t" in args:
            findings.append(
                _finding(
                    "initialConditions.time-dependent",
                    "error",
                    "Initial condition cannot be a function of time.",
                    "Use a spatial or temperature-only callable without t.",
                    path=path,
                    category="initialConditions",
                )
            )
        _check_species_dependent_double_mapping(entry, findings, path, "initialConditions")
        checkpoint = _entry_get(entry, "checkpoint")
        dependent = _entry_get(entry, *_SPECIES_DEPENDENT_ALIASES)
        if isinstance(checkpoint, dict) and (
            _entry_get(entry, "value") is not None
            or (isinstance(dependent, dict) and bool(dependent))
        ):
            findings.append(
                _finding(
                    "checkpoint-value-conflict",
                    "warning",
                    "Initial condition sets both a checkpoint and a value; the "
                    "checkpoint takes precedence",
                    "Remove the unused constant/expression value or the checkpoint.",
                    path=path,
                    category="initialConditions",
                )
            )


def _check_species_and_sources(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    _check_species(state, findings)
    _check_traps_and_implicit(state, findings)
    _check_reactions(state, findings)
    _check_sources_and_ics(state, findings)


def _bc_class_name(kind: str) -> str:
    lowered = kind.lower().replace("-", "").replace("_", "")
    if "sievert" in lowered:
        return "SievertsBC"
    if "henry" in lowered:
        return "HenrysBC"
    if "surfacereaction" in lowered or ("surface" in lowered and "reaction" in lowered):
        return "SurfaceReactionBC"
    if "fixedconcentration" in lowered:
        return "FixedConcentrationBC"
    if "fixedtemperature" in lowered:
        return "FixedTemperatureBC"
    if "particleflux" in lowered:
        return "ParticleFluxBC"
    if "heatflux" in lowered:
        return "HeatFluxBC"
    if "outflow" in lowered:
        return "OutflowBC"
    return "FixedConcentrationBC"


def _check_boundary_conditions(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    allowed_pressure_args = {"x", "t", "T"}
    gas_names = set(_all_gas_species_names(state))
    has_enclosures = bool(_collect_enclosures(state))
    for idx, entry in enumerate(_entries(state, "boundaryConditions", "boundary_conditions")):
        path = f"boundaryConditions[{idx}]"
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower().replace("_", "-") if kind_raw is not None else ""
        is_fixed_temp = "fixed-temperature" in kind or "fixedtemperature" in kind
        if is_fixed_temp:
            fixed_value = _unwrap_value(entry)
            fixed_args: list[str] | None = None
            if isinstance(fixed_value, dict):
                fixed_args = _descriptor_args(fixed_value)
            if fixed_args is not None and "T" in fixed_args:
                findings.append(
                    _finding(
                        "boundaryConditions.fixed-temperature-args",
                        "error",
                        "FixedTemperatureBC value cannot depend on T; use x/t only",
                        "Give FixedTemperatureBC a value over x/t in K without T.",
                        path=path,
                        category="boundaryConditions",
                    )
                )
        if True:
            enforce = _entry_get(entry, "enforceWeakly", "enforce_weakly", "enforceWeak")
            penalty = _entry_get(entry, "penalty")
            if enforce is True and penalty is None:
                findings.append(
                    _finding(
                        "boundaryConditions.penalty-required",
                        "error",
                        "Penalty parameter must be given for weakly enforced "
                        "Dirichlet BCs (penalty=None asserts at solve time); "
                        "penalty is dimensionless, typically 10-100",
                        "Set a dimensionless penalty around 10-100 for weak enforcement.",
                        path=path,
                        category="boundaryConditions",
                    )
                )
            elif penalty is not None:
                if not _is_number(penalty) or float(penalty) <= 0:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "boundaryConditions.penalty-invalid",
                            "error",
                            "penalty must be a positive dimensionless number",
                            "Set penalty to a positive dimensionless value.",
                            path=path,
                            category="boundaryConditions",
                        )
                    )
                elif float(penalty) < 10 or float(penalty) > 100:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "boundaryConditions.penalty-range",
                            "warning",
                            "penalty is dimensionless and typically 10-100; "
                            f"{penalty} is outside that range",
                            "Use a dimensionless penalty around 10-100.",
                            path=path,
                            category="boundaryConditions",
                        )
                    )
        _check_t_only_value(entry, findings, path, "boundaryConditions")
        _check_species_dependent_double_mapping(entry, findings, path, "boundaryConditions")
        gas_name = _bc_gas_species_name(entry, gas_names)
        # Fallback detection when no named enclosure species is known: any GasSpecies
        # marker still gates through the enclosure path below.
        if gas_name is None:
            for gas_key in ("gasPressure", "gas_pressure", "gasSpecies", "gas_species"):
                if gas_key in entry and entry[gas_key] not in (None, False, "", [], {}):
                    if _is_gas_species_reference(entry[gas_key]):
                        gas_name = "gas species"
                        break
        if gas_name is not None:
            needs_weak = any(
                token in kind
                for token in ("fixed-concentration", "fixedconcentration", "sievert", "henry")
            )
            if not has_enclosures:
                findings.append(_gas_pressure_finding(path, "boundaryConditions"))
            elif not needs_weak:
                # Flux (surface-reaction) coupling needs no weak enforcement.
                pass
            else:
                enforce = _entry_get(entry, "enforceWeakly", "enforce_weakly", "enforceWeak")
                penalty = _entry_get(entry, "penalty")
                if enforce is not True or penalty is None:
                    surface_id = _entry_get(
                        entry, "subdomainId", "subdomain_id", "surfaceId", default="?"
                    )
                    findings.append(
                        _finding(
                            "boundaryConditions.gas-weak-coupling",
                            "error",
                            f"{_bc_class_name(kind)} on surface {surface_id} is coupled to "
                            f"{gas_name}, whose pressure is an unknown of the problem. "
                            "Such a boundary condition can only be enforced weakly: pass "
                            "enforce_weakly=True and a penalty (a dimensionless value of "
                            "order 10-100).",
                            "Set enforce_weakly=True with a dimensionless penalty "
                            "around 10-100 for GasSpecies-coupled Dirichlet BCs.",
                            path=path,
                            category="boundaryConditions",
                        )
                    )
        if "sievert" in kind or "henry" in kind:
            pressure = _entry_get(entry, "pressure", "gasPressure", "gas_pressure", "pressureValue")
            if pressure is None:
                findings.append(
                    _finding(
                        "boundaryConditions.pressure-missing",
                        "error",
                        "ValueError: pressure is required for SievertsBC/HenrysBC",
                        "Set a float pressure in Pa or a supported pressure callable.",
                        path=path,
                        category="boundaryConditions",
                    )
                )
                continue
            if _bc_gas_species_name(entry, gas_names) is not None:
                # GasSpecies-coupled Dirichlet pressure: handled by the weak gate above.
                continue
            if _is_gas_species_reference(pressure):
                findings.append(_gas_pressure_finding(path, "boundaryConditions"))
                continue
            if isinstance(pressure, dict):
                if _is_gas_species_reference(pressure):
                    findings.append(_gas_pressure_finding(path, "boundaryConditions"))
                    continue
                args = _descriptor_args(pressure)
                if args is not None:
                    if any(arg not in allowed_pressure_args for arg in args):
                        findings.append(
                            _finding(
                                "boundaryConditions.pressure-function",
                                "error",
                                "pressure function not supported",
                                "Use a float pressure or a callable over x, t, T.",
                                path=path,
                                category="boundaryConditions",
                            )
                        )
                else:
                    kind_pressure = _descriptor_kind(pressure)
                    if kind_pressure is not None and (
                        "callable" in kind_pressure.lower()
                        or "lambda" in kind_pressure.lower()
                        or "function" in kind_pressure.lower()
                    ):
                        findings.append(
                            _finding(
                                "boundaryConditions.pressure-function",
                                "error",
                                "pressure function not supported",
                                "Declare the pressure callable args as a subset of x, t, T.",
                                path=path,
                                category="boundaryConditions",
                            )
                        )
            elif isinstance(pressure, str):
                text = pressure.lower()
                if "gas" in text and "species" in text:
                    findings.append(_gas_pressure_finding(path, "boundaryConditions"))
        if "surface" in kind and "reaction" in kind:
            gas_pressure = _entry_get(entry, "gasPressure", "gas_pressure", "pressure")
            gas_coupled = _bc_gas_species_name(entry, gas_names) is not None
            if gas_coupled:
                if not has_enclosures:
                    findings.append(_gas_pressure_finding(path, "boundaryConditions"))
                # With an enclosure the surface-reaction path is allowed.
            elif gas_pressure is not None and _is_gas_species_reference(gas_pressure):
                findings.append(_gas_pressure_finding(path, "boundaryConditions"))
            elif isinstance(gas_pressure, dict) and not gas_coupled:
                if _is_gas_species_reference(gas_pressure):
                    findings.append(_gas_pressure_finding(path, "boundaryConditions"))
                else:
                    args = _descriptor_args(gas_pressure)
                    if args is not None:
                        if any(arg != "t" for arg in args):
                            if args:
                                findings.append(
                                    _finding(
                                        "boundaryConditions.gas-pressure-function",
                                        "error",
                                        "gas_pressure function not supported; use float or t-only",
                                        "Use a float gas_pressure or a t-only callable.",
                                        path=path,
                                        category="boundaryConditions",
                                    )
                                )
                    else:
                        kind_pressure = _descriptor_kind(gas_pressure)
                        if kind_pressure is not None and (
                            "callable" in kind_pressure.lower()
                            or "lambda" in kind_pressure.lower()
                            or "function" in kind_pressure.lower()
                        ):
                            findings.append(
                                _finding(
                                    "boundaryConditions.gas-pressure-function",
                                    "error",
                                    "gas_pressure function not supported; use float or t-only",
                                    "Declare the gas_pressure callable as t-only.",
                                    path=path,
                                    category="boundaryConditions",
                                )
                            )
            elif isinstance(gas_pressure, str) and not gas_coupled:
                text = gas_pressure.lower()
                if "gas" in text and "species" in text:
                    findings.append(_gas_pressure_finding(path, "boundaryConditions"))


def _check_exports(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    species_entries = _entries(state, "species")
    species_names: set[str] = set()
    for entry in species_entries:
        name = _entry_get(entry, "name")
        if isinstance(name, str) and name.strip():
            species_names.add(name.strip())
    manifold_ids = {
        entry_id
        for entry_id in (_id_of(e) for e in _manifold_volume_entries(state))
        if entry_id is not None
    }
    volume_ids_all = {
        entry_id
        for entry_id in (_id_of(e) for e in _collect_subdomains(state)[0])
        if entry_id is not None
    }
    surface_ids_all = {
        entry_id
        for entry_id in (_id_of(e) for e in _collect_subdomains(state)[1])
        if entry_id is not None
    }
    discontinuous = _is_discontinuous_intent(state)
    gas_names = set(_all_gas_species_names(state))
    has_enclosures = bool(_collect_enclosures(state))
    for idx, entry in enumerate(_entries(state, "exports", "export")):
        path = f"exports[{idx}]"
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower() if kind_raw is not None else ""
        flat_kind = kind.replace("-", "").replace("_", "")
        settings = _settings_of(state)
        meshes = _collect_meshes(state)
        coordinate_system = (_mesh_coordinate_system(meshes[0]) if meshes else None) or "cartesian"
        run_config = _entry_get(state, "run")
        run_processes = (
            _entry_get(run_config, "processes") if isinstance(run_config, dict) else None
        )
        parallel_run = (
            isinstance(run_processes, int)
            and not isinstance(run_processes, bool)
            and run_processes > 1
        )
        times_raw = _entry_get(entry, "times")
        valid_times: list[float] = []
        if times_raw is not None:
            if not isinstance(times_raw, list) or any(
                not _is_number(time) or float(time) <= 0
                for time in times_raw  # type: ignore[arg-type]
            ):
                findings.append(
                    _finding(
                        "exports.invalid-times",
                        "error",
                        "Export times must be finite positive numbers in seconds; "
                        "empty means every step",
                        "Use finite positive times (comma-separated in the editor).",
                        path=f"{path}.times",
                        category="exports",
                    )
                )
            else:
                valid_times = [float(time) for time in times_raw]  # type: ignore[arg-type]
                if valid_times != sorted(set(valid_times)):
                    findings.append(
                        _finding(
                            "exports.unsorted-times",
                            "warning",
                            "Export times are unsorted or contain duplicates; the editor "
                            "sorts and dedupes them",
                            "Save the case again to normalize the export times.",
                            path=f"{path}.times",
                            category="exports",
                        )
                    )
                atol = _entry_get(settings, "exportTimeAtol", "export_time_atol", default=0)
                rtol = _entry_get(settings, "exportTimeRtol", "export_time_rtol", default=1e-5)
                atol_value = float(atol) if _is_number(atol) else 0.0
                rtol_value = float(rtol) if _is_number(rtol) else 1e-5
                sorted_times = sorted(set(valid_times))
                for previous, current in zip(sorted_times, sorted_times[1:], strict=False):
                    if abs(previous - current) <= atol_value + rtol_value * abs(current):
                        findings.append(
                            _finding(
                                "exports.near-duplicate-times",
                                "warning",
                                f"Export times {previous} and {current} are within the "
                                "export-time tolerance; FESTIM matches them to the same step",
                                "Keep distinct times separated by more than "
                                "exportTimeAtol + exportTimeRtol*|t|.",
                                path=f"{path}.times",
                                category="exports",
                            )
                        )
                        break
        derived_kinds = {
            "totalvolume",
            "averagevolume",
            "maximumvolume",
            "minimumvolume",
            "totalsurface",
            "averagesurface",
            "maximumsurface",
            "minimumsurface",
            "surfaceflux",
            "customquantity",
            "gaspressure",
        }
        if (
            coordinate_system != "cartesian"
            and flat_kind in derived_kinds
            and flat_kind != "surfaceflux"
        ):
            findings.append(
                _finding(
                    "exports.non-cartesian-derived",
                    "error",
                    f"Derived quantity exports are not implemented for {coordinate_system} "
                    "meshes; SurfaceFlux is the only derived export allowed outside Cartesian",
                    "Use SurfaceFlux, a Profile1D/SpeciesExport/TemperatureExport field "
                    "file, or a Cartesian mesh.",
                    path=path,
                    category="exports",
                )
            )
        if "gaspressure" in flat_kind:
            filename = _entry_get(entry, "filename", "file", "path")
            if not has_enclosures or not discontinuous:
                findings.append(
                    _finding(
                        "exports.gas-pressure-disabled",
                        "error",
                        "GasPressure exports require enclosures and the discontinuous problem family",
                        "Add a gas enclosure and switch the problem family to discontinuous.",
                        path=path,
                        category="exports",
                    )
                )
            else:
                gas_ids: set[int] = set()
                for enclosure in _collect_enclosures(state):
                    for item in _enclosure_species_list(enclosure):
                        if isinstance(item, dict):
                            inner_id = _entry_get(item, "id")
                            if isinstance(inner_id, int) and not isinstance(inner_id, bool):
                                gas_ids.add(inner_id)
                field_ref = _entry_get(entry, "field", "speciesId", "species", "gasSpecies")
                field_name: str | None = None
                field_known = field_ref is None
                if isinstance(field_ref, str) and field_ref.strip():
                    field_name = field_ref.strip()
                    field_known = field_name in gas_names or (
                        field_name.isdigit() and int(field_name) in gas_ids
                    )
                elif isinstance(field_ref, dict):
                    raw_id = _entry_get(field_ref, "speciesId", "species_id", "id")
                    raw_name = _entry_get(field_ref, "name", "gasSpecies")
                    field_name = str(raw_name).strip() if isinstance(raw_name, str) else None
                    field_known = (
                        isinstance(raw_id, int)
                        and not isinstance(raw_id, bool)
                        and raw_id in gas_ids
                    ) or (field_name is not None and field_name in gas_names)
                elif isinstance(field_ref, int) and not isinstance(field_ref, bool):
                    field_name = str(field_ref)
                    field_known = field_ref in gas_ids
                if (gas_names or gas_ids) and not field_known:
                    # A GasSpecies reference that matches no enclosure species is refused.
                    if field_name != "gas species":
                        findings.append(
                            _finding(
                                "exports.gas-pressure-field",
                                "error",
                                f"GasPressure field {field_name!r} is not a GasSpecies of any enclosure",
                                "Name a GasSpecies defined in an enclosure.",
                                path=path,
                                category="exports",
                            )
                        )
                if (
                    isinstance(filename, str)
                    and filename
                    and not (filename.lower().endswith(".csv") or filename.lower().endswith(".txt"))
                ):
                    findings.append(
                        _finding(
                            "exports.gas-pressure-filename",
                            "error",
                            "GasPressure filename must end .csv or .txt",
                            "Give the GasPressure export a .csv or .txt filename.",
                            path=path,
                            category="exports",
                        )
                    )
            continue
        # Manifold / surface-quantity refusals (bulk species on manifold facets is allowed).
        surface_ref = _entry_get(entry, "surfaceId", "surface", "subdomainId", "subdomain")
        volume_ref = _entry_get(entry, "volumeId", "volume", "subdomainId", "subdomain")
        if isinstance(surface_ref, dict):
            surface_ref = _entry_get(surface_ref, "id")
        if isinstance(volume_ref, dict):
            volume_ref = _entry_get(volume_ref, "id")
        surface_id: int | None = (
            surface_ref
            if isinstance(surface_ref, int) and not isinstance(surface_ref, bool)
            else None
        )
        volume_id: int | None = (
            volume_ref if isinstance(volume_ref, int) and not isinstance(volume_ref, bool) else None
        )
        is_custom_field = flat_kind in ("customfieldexport", "customfield")
        if is_custom_field and discontinuous and (surface_id is not None or volume_id is not None):
            if valid_times:
                findings.append(
                    _finding(
                        "exports.mixed-domain-times",
                        "warning",
                        "times on a mixed-domain CustomFieldExport cannot add time "
                        "dependence: FESTIM evaluates mixed-domain custom fields on a "
                        "submesh, where a time-dependent expression is unsupported "
                        "(dolfinx#3207); times only select write steps",
                        "Keep the custom-field expression independent of t; times "
                        "cannot add time dependence to a mixed-domain field.",
                        path=f"{path}.times",
                        category="exports",
                    )
                )
            expression = _entry_get(entry, "expr", "expression", "code")
            if isinstance(expression, str) and re.search(r"\bt\b", expression):
                findings.append(
                    _finding(
                        "exports.mixed-domain-time-expression",
                        "error",
                        "CustomFieldExport uses t in a mixed domain/discontinuous case: "
                        "dolfinx.fem.Expression does not support co-dim 0 submeshes and "
                        "time is defined on the parent mesh (dolfinx#3207)",
                        "Remove t from the expression, or export a species/temperature "
                        "field instead.",
                        path=f"{path}.expression",
                        category="exports",
                    )
                )
        species_ref = _entry_get(entry, "field", "speciesId", "species", "speciesName")
        species_entry = (
            _resolve_species_entry(state, species_ref) if species_ref is not None else None
        )
        species_subdomains: list[int] | None = (
            _species_subdomains_list(species_entry) if species_entry is not None else None
        )
        is_surface_quantity = flat_kind in (
            "totalsurface",
            "averagesurface",
            "maximumsurface",
            "minimumsurface",
            "maxsurface",
            "minsurface",
            "surfaceflux",
        )
        is_volume_quantity = flat_kind in (
            "totalvolume",
            "averagevolume",
            "maximumvolume",
            "minimumvolume",
            "maxvolume",
            "minvolume",
        )
        is_field_export = flat_kind in (
            "speciesexport",
            "species",
            "temperatureexport",
            "customfieldexport",
            "customfield",
        )
        # Surface quantity on a manifold's own facets with its own species is refused.
        if is_surface_quantity and surface_id is not None and surface_id in manifold_ids:
            if not discontinuous:
                findings.append(
                    _finding(
                        "exports.manifold-requires-discontinuous",
                        "error",
                        "Only HydrogenTransportProblemDiscontinuous supports manifolds; "
                        f"export on manifold {surface_id} needs the discontinuous problem",
                        "Select the discontinuous problem for manifold exports.",
                        path=path,
                        category="exports",
                    )
                )
            elif species_subdomains is not None and surface_id in species_subdomains:
                species_name = _species_name_of(state, species_ref)
                findings.append(
                    _finding(
                        "exports.manifold-flux-refused",
                        "error",
                        f"species {species_name} lives on codim-1 volume subdomain "
                        f"{surface_id} itself, so it has no flux across it. Export it with "
                        "a volume quantity over that subdomain instead, or name a bulk "
                        "species to get the exchange with one side of it.",
                        "Export the manifold species with a volume quantity, or name a "
                        "bulk species for the surface quantity.",
                        path=path,
                        category="exports",
                    )
                )
            elif species_subdomains is not None and not species_subdomains:
                pass
        # Surface quantity with an ordinary volume as its surface is refused.
        # Surface subdomains keep their own id namespace, so an id that exists
        # in both namespaces is a valid surface target.
        if is_surface_quantity and surface_id is not None:
            if (
                surface_id in volume_ids_all
                and surface_id not in surface_ids_all
                and surface_id not in manifold_ids
            ):
                findings.append(
                    _finding(
                        "exports.not-a-manifold",
                        "error",
                        f"volume subdomain {surface_id} is not a manifold, so it cannot be "
                        "used as the surface of a derived quantity. Only a codim-1 volume "
                        "subdomain occupies facets; give a surface subdomain, or a volume "
                        "quantity over this subdomain.",
                        "Give a surface subdomain, or a volume quantity over this volume.",
                        path=path,
                        category="exports",
                    )
                )
        if is_volume_quantity and volume_id is not None and volume_id in manifold_ids:
            if not discontinuous:
                findings.append(
                    _finding(
                        "exports.manifold-requires-discontinuous",
                        "error",
                        "Only HydrogenTransportProblemDiscontinuous supports manifolds; "
                        f"volume export on manifold {volume_id} needs the discontinuous problem",
                        "Select the discontinuous problem for manifold exports.",
                        path=path,
                        category="exports",
                    )
                )
        if is_field_export:
            target_id = volume_id if volume_id is not None else surface_id
            if target_id is not None and target_id in manifold_ids and not discontinuous:
                findings.append(
                    _finding(
                        "exports.manifold-requires-discontinuous",
                        "error",
                        "Only HydrogenTransportProblemDiscontinuous supports manifolds; "
                        f"field export on manifold {target_id} needs the discontinuous problem",
                        "Select the discontinuous problem for manifold field exports.",
                        path=path,
                        category="exports",
                    )
                )
        if flat_kind == "profile1d" or flat_kind == "profile" or flat_kind == "profile1dexport":
            if parallel_run:
                findings.append(
                    _finding(
                        "exports.profile1d-parallel",
                        "warning",
                        "Profile1DExport only collects the part of the profile owned by "
                        "each process in parallel; the collected profile is truncated "
                        "without raising an error.",
                        "Run serially, or compare serial and parallel runs.",
                        path=path,
                        category="exports",
                    )
                )
        if "customquantity" in kind.replace("-", "").replace("_", ""):
            expr = _entry_get(entry, "expr", "expression", "code", "func", "function")
            kwargs_raw = _entry_get(entry, "kwargs", "kwarg", "customKwargs")
            declared: set[str] = set()
            if isinstance(kwargs_raw, dict):
                declared = {str(k) for k in kwargs_raw.keys()}
            elif isinstance(kwargs_raw, list):
                declared = {str(k) for k in kwargs_raw}
            elif isinstance(expr, dict):
                args = _descriptor_args(expr)
                if args is not None:
                    declared = set(args)
                else:
                    inner_kwargs = _entry_get(expr, "kwargs")
                    if isinstance(inner_kwargs, dict):
                        declared = {str(k) for k in inner_kwargs.keys()}
            elif isinstance(expr, str):
                for token in re.findall(r"\b[A-Za-z_][A-Za-z0-9_]*\b", expr):
                    if token in {"kwargs", "ufl", "import", "def", "lambda"}:
                        continue
                    declared.add(token)
            allowed_base = {"n", "T", "D", "x", "t"}
            allowed_d = {f"D_{name}" for name in species_names}
            allowed = allowed_base | species_names | allowed_d
            if allowed and declared:
                unknown = declared - allowed
                if unknown:
                    findings.append(
                        _finding(
                            "exports.custom-quantity-kwargs",
                            "error",
                            f"CustomQuantity kwargs {sorted(unknown)} are not supported; "
                            "use A/B... species, n, T, D, D_<species>, x, t",
                            "Use species names, n, T, D, D_<species>, x, or t.",
                            path=path,
                            category="exports",
                        )
                    )
            filename = _entry_get(entry, "filename", "file", "path")
            if (
                isinstance(filename, str)
                and filename
                and not (filename.lower().endswith(".csv") or filename.lower().endswith(".txt"))
            ):
                findings.append(
                    _finding(
                        "exports.custom-quantity-filename",
                        "error",
                        "CustomQuantity filename must end .csv or .txt",
                        "Give the derived quantity a .csv or .txt filename.",
                        path=path,
                        category="exports",
                    )
                )
        if "reactionrate" in kind.replace("-", "").replace("_", ""):
            direction = _entry_get(entry, "direction")
            if direction is not None and str(direction).lower() not in (
                "both",
                "forward",
                "backward",
            ):
                findings.append(
                    _finding(
                        "exports.reaction-rate-direction",
                        "error",
                        "ReactionRateExport direction must be both, forward, or backward",
                        "Use both, forward, or backward for the reaction-rate direction.",
                        path=path,
                        category="exports",
                    )
                )
        filename = _entry_get(entry, "filename", "file", "path")
        fmt = _entry_get(entry, "format", "fileFormat", "file_format")
        fname = str(filename or "").lower().strip()
        fmt_text = str(fmt or "").lower().strip()
        if fmt_text and fname:
            ext = ""
            for ext_candidate in (".vtx", ".vtkhdf", ".xdmf", ".h5", ".bp", ".csv", ".txt"):
                if fmt_text == ext_candidate.lstrip("."):
                    ext = ext_candidate
                    break
            if ext and not fname.endswith(ext):
                if not (fmt_text == "checkpoint" and fname.endswith((".bp", ".h5"))):
                    findings.append(
                        _finding(
                            "exports.format-extension",
                            "warning",
                            "Export filename extension does not match format; the writer will substitute",
                            "Align the filename extension with the export format.",
                            path=path,
                            category="exports",
                        )
                    )


_SNES_PETSC_KEYS = ("snes_atol", "snes_rtol", "snes_max_it")


def _normalize_element_immobile(value: Any) -> str | None:
    """Normalize an immobile-element choice; ``P``/``P→CG`` resolves to ``CG``.

    Mirrors the solver's ``element_immobile`` setter, which rewrites ``P``
    to ``CG``. Returns ``None`` when the value is not supported.
    """
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"[\s_>\-]+", "→", value.strip().upper())
    if normalized == "DG":
        return "DG"
    if normalized in ("CG", "P", "P→CG"):
        return "CG"
    return None


_MAX_MPI_PROCESSES = 128


def _check_run_config(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    """Validate the project run configuration (orchestration metadata)."""
    run = state.get("run")
    if run is None:
        return
    if not isinstance(run, dict):
        findings.append(
            _finding(
                "invalid-run-config",
                "error",
                "run must be an object with an optional process count and host list",
                'Use {"processes": 1} or remove the section.',
                path="run",
                category="run",
            )
        )
        return
    processes = _entry_get(run, "processes")
    if processes is not None and not (
        isinstance(processes, int)
        and not isinstance(processes, bool)
        and 1 <= processes <= _MAX_MPI_PROCESSES
    ):
        findings.append(
            _finding(
                "invalid-run-processes",
                "error",
                f"run.processes must be an integer between 1 and {_MAX_MPI_PROCESSES}",
                "Use 1 for a plain Python launch or a local MPI rank count up to 128.",
                path="run.processes",
                category="run",
            )
        )
    hosts = _entry_get(run, "hosts")
    if hosts is not None:
        if not isinstance(hosts, list):
            findings.append(
                _finding(
                    "invalid-run-hosts",
                    "error",
                    "run.hosts must be a list of host names",
                    "Use a list of trimmed, unique host names.",
                    path="run.hosts",
                    category="run",
                )
            )
        else:
            seen: set[str] = set()
            for host in hosts:
                if not isinstance(host, str) or not host.strip() or host != host.strip():
                    findings.append(
                        _finding(
                            "invalid-run-hosts",
                            "error",
                            "every run host must be a non-empty, trimmed host name",
                            "Remove empty entries and surrounding whitespace.",
                            path="run.hosts",
                            category="run",
                        )
                    )
                    continue
                if host in seen:
                    findings.append(
                        _finding(
                            "invalid-run-hosts",
                            "error",
                            f"host {host!r} is listed more than once",
                            "Keep each MPI host once.",
                            path="run.hosts",
                            category="run",
                        )
                    )
                else:
                    seen.add(host)


def _check_settings_and_scope(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    _check_run_config(state, findings)
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    if isinstance(settings, dict):
        for tolerance_key, tolerance_code in (("atol", "invalid-atol"), ("rtol", "invalid-rtol")):
            tolerance = _entry_get(settings, tolerance_key)
            if (
                tolerance is None
                or _is_positive_tolerance(tolerance)
                or _is_t_only_callable(tolerance)
            ):
                continue
            findings.append(
                _finding(
                    tolerance_code,
                    "error",
                    f"{tolerance_key} must be a positive number or a time-only callable",
                    "Use a positive tolerance or a t-only callable descriptor.",
                    path=f"settings.{tolerance_key}",
                    category="settings",
                )
            )
        stepsize = _entry_get(settings, "stepsize", "stepSize", "step_size")
        if stepsize is not None and not _is_number(stepsize):
            if isinstance(stepsize, dict):
                initial = _entry_get(stepsize, "initialValue", "initial_value", "initial", "value")
                if not _is_number(initial):
                    findings.append(
                        _finding(
                            "settings.stepsize",
                            "error",
                            "stepsize must be an of type int, float or festim.Stepsize",
                            "Set stepsize.initialValue to a number.",
                            path="settings.stepsize",
                            category="settings",
                        )
                    )
                growth = _entry_get(stepsize, "growthFactor", "growth_factor")
                if growth is not None and not (
                    _is_number(growth)
                    and math.isfinite(float(growth))  # type: ignore[arg-type]
                    and float(growth) > 1  # type: ignore[arg-type]
                ):
                    findings.append(
                        _finding(
                            "invalid-stepsize-growth",
                            "error",
                            "stepsize.growthFactor must be a finite number > 1",
                            "Use a growth factor above 1 (for example 1.2).",
                            path="settings.stepsize.growthFactor",
                            category="settings",
                        )
                    )
                cutback = _entry_get(stepsize, "cutbackFactor", "cutback_factor")
                if cutback is not None and not (
                    _is_number(cutback)
                    and math.isfinite(float(cutback))  # type: ignore[arg-type]
                    and 0 < float(cutback) < 1  # type: ignore[arg-type]
                ):
                    findings.append(
                        _finding(
                            "invalid-stepsize-cutback",
                            "error",
                            "stepsize.cutbackFactor must satisfy 0 < value < 1",
                            "Use a cutback factor between 0 and 1 (for example 0.5).",
                            path="settings.stepsize.cutbackFactor",
                            category="settings",
                        )
                    )
                target = _entry_get(stepsize, "targetNbIterations", "target_nb_iterations")
                if target is not None and not (
                    isinstance(target, int) and not isinstance(target, bool) and target >= 1
                ):
                    findings.append(
                        _finding(
                            "invalid-stepsize-target",
                            "error",
                            "stepsize.targetNbIterations must be an integer >= 1",
                            "Use a positive Newton-iteration target (for example 4).",
                            path="settings.stepsize.targetNbIterations",
                            category="settings",
                        )
                    )
                max_stepsize = _entry_get(stepsize, "maxStepsize", "max_stepsize")
                if max_stepsize is not None:
                    if _is_number(max_stepsize):
                        if float(max_stepsize) <= 0:  # type: ignore[arg-type]
                            findings.append(
                                _finding(
                                    "invalid-stepsize-max",
                                    "error",
                                    "stepsize.maxStepsize must be positive",
                                    "Use a positive maximum timestep.",
                                    path="settings.stepsize.maxStepsize",
                                    category="settings",
                                )
                            )
                        elif _is_number(initial) and float(max_stepsize) < float(initial):  # type: ignore[arg-type]
                            findings.append(
                                _finding(
                                    "stepsize.max-below-initial",
                                    "error",
                                    "stepsize.maxStepsize cannot be smaller than stepsize.initialValue",
                                    "Raise the maximum timestep or lower the initial timestep.",
                                    path="settings.stepsize.maxStepsize",
                                    category="settings",
                                )
                            )
                    elif not _is_t_only_callable(max_stepsize):
                        findings.append(
                            _finding(
                                "invalid-stepsize-max",
                                "error",
                                "stepsize.maxStepsize must be a positive number or a t-only callable",
                                "Use a constant maximum timestep or a t-only callable descriptor.",
                                path="settings.stepsize.maxStepsize",
                                category="settings",
                            )
                        )
                milestones = _entry_get(stepsize, "milestones")
                if milestones is not None:
                    if not isinstance(milestones, list):
                        findings.append(
                            _finding(
                                "invalid-stepsize-milestones",
                                "error",
                                "stepsize.milestones must be a list of positive times",
                                "Give positive milestone times in seconds.",
                                path="settings.stepsize.milestones",
                                category="settings",
                            )
                        )
                    else:
                        values: list[float] = []
                        for milestone in milestones:
                            if not (
                                _is_number(milestone)
                                and math.isfinite(float(milestone))  # type: ignore[arg-type]
                                and float(milestone) > 0  # type: ignore[arg-type]
                            ):
                                findings.append(
                                    _finding(
                                        "invalid-stepsize-milestones",
                                        "error",
                                        "every stepsize milestone must be a finite positive time",
                                        "Remove non-positive milestones; times are in seconds.",
                                        path="settings.stepsize.milestones",
                                        category="settings",
                                    )
                                )
                                continue
                            values.append(float(milestone))  # type: ignore[arg-type]
                        sorted_values = sorted(values)
                        for index in range(1, len(sorted_values)):
                            previous_value = sorted_values[index - 1]
                            current_value = sorted_values[index]
                            if current_value == previous_value:
                                findings.append(
                                    _finding(
                                        "stepsize.milestone-duplicate",
                                        "warning",
                                        f"milestone {current_value!r} is listed more than once",
                                        "Keep each milestone time once; the generator emits a "
                                        "sorted, unique list.",
                                        path="settings.stepsize.milestones",
                                        category="settings",
                                    )
                                )
                            elif current_value - previous_value <= 1e-5 * max(
                                abs(current_value), abs(previous_value), 1.0
                            ):
                                findings.append(
                                    _finding(
                                        "stepsize.milestone-overlap",
                                        "warning",
                                        f"milestones {previous_value!r} and {current_value!r} are "
                                        "within the 1e-5 matching tolerance",
                                        "Space milestones apart, or tighten the milestone "
                                        "tolerance if the solver must distinguish them.",
                                        path="settings.stepsize.milestones",
                                        category="settings",
                                    )
                                )
                        has_growth = _is_number(growth)
                        has_cutback = _is_number(cutback)
                        if values and not (has_growth and has_cutback):
                            findings.append(
                                _finding(
                                    "stepsize.milestones-not-adaptive",
                                    "error",
                                    "milestones require adaptive stepsize: set both growthFactor "
                                    "and cutbackFactor",
                                    "Set growthFactor > 1 and 0 < cutbackFactor < 1, or remove "
                                    "the milestones.",
                                    path="settings.stepsize.milestones",
                                    category="settings",
                                )
                            )
                adaptive = any(_is_number(item) for item in (growth, cutback, target))
                if adaptive and not (_is_number(growth) and _is_number(cutback)):
                    findings.append(
                        _finding(
                            "stepsize.partial-adaptive",
                            "warning",
                            "adaptive stepsize needs both growthFactor and cutbackFactor; FESTIM "
                            "cannot adapt with only one input",
                            "Set both factors (and optionally targetNbIterations) for a complete "
                            "adaptive controller.",
                            path="settings.stepsize",
                            category="settings",
                        )
                    )
                milestone_tolerance = _entry_get(
                    stepsize, "milestoneTolerance", "milestone_tolerance"
                )
                if milestone_tolerance is not None and not (
                    _is_number(milestone_tolerance)
                    and math.isfinite(float(milestone_tolerance))  # type: ignore[arg-type]
                    and float(milestone_tolerance) > 0  # type: ignore[arg-type]
                ):
                    findings.append(
                        _finding(
                            "invalid-milestone-tolerance",
                            "error",
                            "stepsize.milestoneTolerance must be a finite number > 0",
                            "Use the default 1e-5; tighten it when the solver must land exactly "
                            "on export times.",
                            path="settings.stepsize.milestoneTolerance",
                            category="settings",
                        )
                    )
            else:
                findings.append(
                    _finding(
                        "settings.stepsize",
                        "error",
                        "stepsize must be an of type int, float or festim.Stepsize",
                        "Set stepsize to a number or a stepsize object.",
                        path="settings.stepsize",
                        category="settings",
                    )
                )
        export_time_atol = _entry_get(settings, "exportTimeAtol", "export_time_atol")
        if export_time_atol is not None and not (
            _is_number(export_time_atol)
            and math.isfinite(float(export_time_atol))  # type: ignore[arg-type]
            and float(export_time_atol) >= 0  # type: ignore[arg-type]
        ):
            findings.append(
                _finding(
                    "invalid-export-time-atol",
                    "error",
                    "settings.exportTimeAtol must be a finite number >= 0",
                    "Use the default 0 for long runs, where a relative window can fire exports "
                    "early.",
                    path="settings.exportTimeAtol",
                    category="settings",
                )
            )
        export_time_rtol = _entry_get(settings, "exportTimeRtol", "export_time_rtol")
        if export_time_rtol is not None and not (
            _is_number(export_time_rtol)
            and math.isfinite(float(export_time_rtol))  # type: ignore[arg-type]
            and float(export_time_rtol) >= 0  # type: ignore[arg-type]
        ):
            findings.append(
                _finding(
                    "invalid-export-time-rtol",
                    "error",
                    "settings.exportTimeRtol must be a finite number >= 0",
                    "Use a non-negative relative tolerance (1e-5 by default).",
                    path="settings.exportTimeRtol",
                    category="settings",
                )
            )
        log_level = _entry_get(settings, "logLevel", "log_level")
        if log_level is not None and log_level not in ("INFO", "DEBUG"):
            findings.append(
                _finding(
                    "settings.log-level",
                    "error",
                    "log level must be INFO or DEBUG",
                    "Pick INFO for normal runs or DEBUG for solver troubleshooting.",
                    path="settings.logLevel",
                    category="settings",
                )
            )
        convergence = _entry_get(settings, "convergenceCriterion", "convergence_criterion")
        if convergence is not None and convergence not in ("residual", "incremental"):
            findings.append(
                _finding(
                    "settings.convergence-criterion",
                    "error",
                    "convergence_criterion must be 'residual' or 'incremental'",
                    "Pick a supported convergence criterion.",
                    path="settings.convergenceCriterion",
                    category="settings",
                )
            )
        element_immobile = _entry_get(settings, "elementImmobile", "element_immobile")
        if element_immobile is not None and _normalize_element_immobile(element_immobile) is None:
            findings.append(
                _finding(
                    "settings.element-immobile",
                    "error",
                    "element_immobile should be in ['DG', 'CG', 'P']",
                    "Pick a supported immobile element (P normalizes to CG).",
                    path="settings.elementImmobile",
                    category="settings",
                )
            )
        show_progress_bar = _entry_get(settings, "showProgressBar", "show_progress_bar")
        if show_progress_bar is not None and not isinstance(show_progress_bar, bool):
            findings.append(
                _finding(
                    "settings.show-progress-bar",
                    "error",
                    "show_progress_bar must be a bool",
                    "Set showProgressBar to true or false.",
                    path="settings.showProgressBar",
                    category="settings",
                )
            )
        petsc_options = _entry_get(settings, "petscOptions", "petsc_options")
        if petsc_options is not None:
            if not isinstance(petsc_options, dict):
                findings.append(
                    _finding(
                        "settings.petsc-options",
                        "error",
                        "petsc_options must be a dict of string, number, or boolean values",
                        "Provide a curated PETSc options object or empty for defaults.",
                        path="settings.petscOptions",
                        category="settings",
                    )
                )
            else:
                for option_key, option_value in petsc_options.items():
                    if not isinstance(option_key, str):
                        continue
                    if option_key in _SNES_PETSC_KEYS:
                        findings.append(
                            _finding(
                                "settings.petsc-snes-key",
                                "error",
                                f"'{option_key}' is always taken from Settings and cannot be "
                                "set in petsc_options",
                                "Remove the SNES key; set atol, rtol, or maxIterations instead.",
                                path=f"settings.petscOptions.{option_key}",
                                category="settings",
                            )
                        )
                    elif not (
                        isinstance(option_value, (str, bool))
                        or (_is_number(option_value) and math.isfinite(float(option_value)))  # type: ignore[arg-type]
                    ):
                        findings.append(
                            _finding(
                                "settings.petsc-options",
                                "error",
                                f"PETSc option '{option_key}' must be a string, number, or boolean",
                                "Use a string, number, or boolean value for PETSc options.",
                                path=f"settings.petscOptions.{option_key}",
                                category="settings",
                            )
                        )
        for settings_key in settings:
            if isinstance(settings_key, str) and (
                "openmc" in settings_key.lower() or settings_key.lower().startswith("tally")
            ):
                findings.append(
                    _finding(
                        "settings.handoff-field",
                        "error",
                        f"Settings field '{settings_key}' is not part of the FESTIM solver settings",
                        "Remove the field; neutronics handoff values arrive as sources, not as settings.",
                        path=f"settings.{settings_key}",
                        category="settings",
                    )
                )
    # Enclosures, interfaces and manifolds are validated by the discontinuous
    # checks below (problem routing + per-feature validators).


def _check_species_subdomains(
    entry: Any,
    path: str,
    prefix: str,
    problem_kind: str,
    volume_ids: set[int],
    findings: list[dict[str, Any]],
) -> None:
    """Check one species/implicit-species subdomain restriction for the family."""
    raw = _entry_get(
        entry, "subdomains", "subdomainIds", "subdomain_ids", "subdomainsList", "volumes"
    )
    name = str(_entry_get(entry, "name", default=path))
    kind_label = "Implicit species" if prefix.startswith("implicitSpecies") else "Species"
    if problem_kind != "discontinuous":
        if isinstance(raw, list) and raw:
            findings.append(
                _finding(
                    f"{prefix}.subdomains-require-discontinuous",
                    "error",
                    f"{name} restricts subdomains; only the discontinuous problem "
                    "family supports per-subdomain species.",
                    "Select the discontinuous problem family, or remove the subdomain restriction.",
                    path=f"{path}.subdomains",
                    category="species",
                )
            )
        return
    if raw is None:
        findings.append(
            _finding(
                f"{prefix}.subdomains-required",
                "error",
                f"{kind_label} {name} must have a list of subdomains defined "
                "in 'subdomains' attribute for discontinuous problem",
                "Give the species a subdomains list of volume subdomain ids.",
                path=path,
                category="species",
            )
        )
        return
    if not isinstance(raw, list):
        findings.append(
            _finding(
                f"{prefix}.subdomains-type",
                "error",
                "subdomains attribute in Species should be list",
                "Give subdomains as a list of volume subdomain ids.",
                path=f"{path}.subdomains",
                category="species",
            )
        )
        return
    if not raw:
        findings.append(
            _finding(
                f"{prefix}.subdomains-required",
                "error",
                f"{kind_label} {name} must have a list of subdomains defined "
                "in 'subdomains' attribute for discontinuous problem",
                "Give the species a subdomains list of volume subdomain ids.",
                path=f"{path}.subdomains",
                category="species",
            )
        )
        return
    seen: set[int] = set()
    for item in raw:
        if isinstance(item, dict):
            item = _entry_get(item, "id", "volumeId", "subdomainId")
        if not isinstance(item, int) or isinstance(item, bool) or item == 0:
            findings.append(
                _finding(
                    f"{prefix}.subdomains-type",
                    "error",
                    f"{name} has an invalid subdomain id {item!r}",
                    "Use non-zero integer volume subdomain ids.",
                    path=f"{path}.subdomains",
                    category="species",
                )
            )
            continue
        if item in seen:
            findings.append(
                _finding(
                    f"{prefix}.subdomains-duplicate",
                    "error",
                    f"{name} lists volume subdomain {item} more than once",
                    "Keep each volume subdomain id once.",
                    path=f"{path}.subdomains",
                    category="species",
                )
            )
        else:
            seen.add(item)
        if item not in volume_ids:
            findings.append(
                _finding(
                    f"{prefix}.subdomains-unknown",
                    "error",
                    f"{name} references unknown volume subdomain {item}",
                    "Pick defined volume subdomain ids.",
                    path=f"{path}.subdomains",
                    category="species",
                )
            )


def _check_problem_selection(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    kind = _raw_problem_kind(state)
    if kind == "changevar":
        findings.append(
            _finding(
                "problem.changevar-refused",
                "error",
                "HydrogenTransportProblemDiscontinuousChangeVar is not supported; "
                "it solves in the change-of-variable theta and is deprecated upstream",
                "Use HydrogenTransportProblemDiscontinuous (solving in concentration) "
                "for discontinuous problems.",
                path="problemKind",
                category="general",
            )
        )
        return
    has_enclosures = bool(_collect_enclosures(state))
    has_interfaces = bool(_collect_interfaces_entries(state))
    has_manifolds = bool(_manifold_volume_entries(state) or _codim2_surface_entries(state))
    discontinuous = kind == "discontinuous"
    if not discontinuous and (has_enclosures or has_interfaces or has_manifolds):
        if has_enclosures:
            findings.append(
                _finding(
                    "enclosures.requires-discontinuous",
                    "error",
                    "Gas enclosures are not supported by HydrogenTransportProblem. "
                    "Use festim.HydrogenTransportProblemDiscontinuous instead, which "
                    "solves a blocked system the enclosure pressures can be added to.",
                    "Select the discontinuous problem for enclosures.",
                    path="enclosures",
                    category="general",
                )
            )
        if has_interfaces:
            findings.append(
                _finding(
                    "interfaces.requires-discontinuous",
                    "error",
                    "Interfaces are not supported by HydrogenTransportProblem. "
                    "Use festim.HydrogenTransportProblemDiscontinuous instead, which "
                    "solves per-subdomain spaces with species subdomains restriction.",
                    "Select the discontinuous problem for interfaces.",
                    path="interfaces",
                    category="general",
                )
            )
        if has_manifolds:
            findings.append(
                _finding(
                    "subdomains.manifold-requires-discontinuous",
                    "error",
                    "Codimensional manifolds are not supported by HydrogenTransportProblem. "
                    "Use festim.HydrogenTransportProblemDiscontinuous instead, which "
                    "solves mixed-dimensional assembly with per-subdomain spaces.",
                    "Select the discontinuous problem for manifolds.",
                    path="subdomains",
                    category="subdomains",
                )
            )
    volumes, _surfaces = _collect_subdomains(state)
    volume_ids = {entry_id for entry_id in (_id_of(e) for e in volumes) if entry_id is not None}
    for idx, entry in enumerate(_entries(state, "species")):
        _check_species_subdomains(
            entry, f"species[{idx}]", "species", kind or "continuous", volume_ids, findings
        )
    for idx, entry in enumerate(
        _entries(state, "implicitSpecies", "implicit_species", "implicit", "implicitSpeciesSet")
    ):
        _check_species_subdomains(
            entry,
            f"implicitSpecies[{idx}]",
            "implicitSpecies",
            kind or "continuous",
            volume_ids,
            findings,
        )


def _check_enclosures(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    enclosures = _collect_enclosures(state)
    if not enclosures:
        return
    volumes, surfaces = _collect_subdomains(state)
    surface_ids = {entry_id for entry_id in (_id_of(e) for e in surfaces) if entry_id is not None}
    mesh_dim = _mesh_dimension(state)
    meshes = _collect_meshes(state)
    coord = _mesh_coordinate_system(meshes[0]) if meshes else None
    # dolfinx >= 0.11 probe (real function spaces); skip in minimal profile.
    if HAS_DOLFINX:
        try:
            import dolfinx as _dolfinx_mod  # noqa: F401

            version_text = str(getattr(_dolfinx_mod, "__version__", ""))
            parts = re.findall(r"\d+", version_text)
            major = int(parts[0]) if len(parts) > 0 else 0
            minor = int(parts[1]) if len(parts) > 1 else 0
            if (major, minor) < (0, 11) and version_text:
                findings.append(
                    _finding(
                        "enclosures.dolfinx-version",
                        "error",
                        f"Gas enclosures require dolfinx >= 0.11 (found {version_text}). "
                        "Enclosure pressures are solved in a real function space, which "
                        "is not implemented in older versions of dolfinx. "
                        "Please upgrade dolfinx, or remove the enclosures from your model.",
                        "Upgrade dolfinx to >= 0.11 for enclosures.",
                        path="enclosures",
                        category="enclosures",
                    )
                )
        except Exception:  # noqa: BLE001
            pass
    # Duplicate GasSpecies across enclosures and unresolved speciesIds references.
    top_level_gas_ids = {
        entry_id
        for entry in _top_level_gas_species(state)
        if isinstance((entry_id := _entry_get(entry, "id")), int) and not isinstance(entry_id, bool)
    }
    seen_names: set[str] = set()
    seen_ids: set[int] = set()
    for enc_idx, enclosure in enumerate(enclosures):
        enc_path = f"enclosures[{enc_idx}]"
        for name in _gas_species_names_in_enclosure(enclosure):
            if name in seen_names:
                findings.append(
                    _finding(
                        "enclosures.duplicate-gas-species",
                        "error",
                        f"{name} belongs to more than one enclosure. A GasSpecies has a "
                        "single partial pressure and can live in only one enclosure; "
                        "create a separate GasSpecies for each enclosure.",
                        "Keep each GasSpecies in a single enclosure.",
                        path=enc_path,
                        category="enclosures",
                    )
                )
            else:
                seen_names.add(name)
        for item in _enclosure_species_list(enclosure):
            if isinstance(item, bool):
                continue
            inner_id: Any = None
            if isinstance(item, int):
                inner_id = item
                if inner_id not in top_level_gas_ids:
                    findings.append(
                        _finding(
                            "enclosures.species-id",
                            "error",
                            f"speciesIds references GasSpecies {inner_id}, which is not in "
                            "the top-level gasSpecies collection.",
                            "Add the gas species to gasSpecies or use an inline enclosure species.",
                            path=enc_path,
                            category="enclosures",
                        )
                    )
            elif isinstance(item, dict):
                inner_id = _entry_get(item, "id")
            if isinstance(inner_id, int) and not isinstance(inner_id, bool):
                if inner_id in seen_ids:
                    findings.append(
                        _finding(
                            "enclosures.duplicate-gas-species",
                            "error",
                            f"GasSpecies {inner_id} belongs to more than one enclosure. "
                            "A GasSpecies has a single partial pressure and can live in "
                            "only one enclosure; create a separate GasSpecies for each.",
                            "Keep each GasSpecies in a single enclosure.",
                            path=enc_path,
                            category="enclosures",
                        )
                    )
                else:
                    seen_ids.add(inner_id)
    for enc_idx, enclosure in enumerate(enclosures):
        enc_path = f"enclosures[{enc_idx}]"
        enclosure_name = str(_entry_get(enclosure, "name", default=f"enclosure {enc_idx}"))
        volume = _enclosure_volume(enclosure)
        if not _is_number(volume):
            if isinstance(volume, dict):
                findings.append(
                    _finding(
                        "enclosures.volume",
                        "error",
                        f"Enclosure volume must be positive, got {volume!r}",
                        "Give a positive enclosure volume in m^3.",
                        path=enc_path,
                        category="enclosures",
                    )
                )
            else:
                findings.append(
                    _finding(
                        "enclosures.volume",
                        "error",
                        f"Enclosure volume must be positive, got {volume!r}",
                        "Give a positive enclosure volume in m^3.",
                        path=enc_path,
                        category="enclosures",
                    )
                )
        elif float(volume) <= 0:  # type: ignore[arg-type]
            findings.append(
                _finding(
                    "enclosures.volume",
                    "error",
                    f"Enclosure volume must be positive, got {volume}",
                    "Give a positive enclosure volume in m^3.",
                    path=enc_path,
                    category="enclosures",
                )
            )
        species_list = _enclosure_species_list(enclosure)
        if not species_list:
            findings.append(
                _finding(
                    "enclosures.species",
                    "error",
                    "Enclosure must have at least one GasSpecies",
                    "Give the enclosure at least one GasSpecies.",
                    path=enc_path,
                    category="enclosures",
                )
            )
        temp = _enclosure_temperature(enclosure)
        if temp is None:
            findings.append(
                _finding(
                    "enclosures.temperature",
                    "error",
                    "Enclosure requires a temperature in K (float or callable of time)",
                    "Give the enclosure gas temperature as a float or callable(t).",
                    path=enc_path,
                    category="enclosures",
                )
            )
        elif isinstance(temp, dict):
            args = _descriptor_args(temp)
            if args is not None and any(arg in ("x", "T") for arg in args):
                findings.append(
                    _finding(
                        "enclosures.temperature",
                        "error",
                        "Enclosure temperature must be float or callable(t); "
                        "space/temperature-dependent enclosed values are refused",
                        "Give the enclosure temperature as a float or callable(t).",
                        path=enc_path,
                        category="enclosures",
                    )
                )
            expr = _descriptor_expression(temp)
            if expr is not None and re.search(r"\b[xT]\b", expr) and not args:
                findings.append(
                    _finding(
                        "enclosures.temperature",
                        "error",
                        "Enclosure temperature must be float or callable(t); "
                        "space/temperature-dependent enclosed values are refused",
                        "Give the enclosure temperature as a float or callable(t).",
                        path=enc_path,
                        category="enclosures",
                    )
                )
        gas_constant = _entry_get(enclosure, *_GAS_CONSTANT_ALIASES)
        if isinstance(gas_constant, str) and gas_constant.strip():
            allowed = {"k_b_si", "k_bs_si", "r", "k_b", "kB_SI"}
            if (
                gas_constant.strip().lower().replace(" ", "") not in allowed
                and "k_b" not in gas_constant.lower()
                and gas_constant.strip() != "R"
            ):
                findings.append(
                    _finding(
                        "enclosures.gas-constant",
                        "error",
                        "gas_constant must be k_B_SI or R",
                        "Pick k_B_SI (particles/m^3) or R (mol/m^3).",
                        path=enc_path,
                        category="enclosures",
                    )
                )
        # Surfaces.
        surfaces_raw = _entry_get(enclosure, *_SURFACES_ENC_ALIASES)
        surface_refs: list[Any] = []
        areas_given = False
        area_by_id: dict[int, float] = {}
        if isinstance(surfaces_raw, dict):
            areas_given = True
            for key, area in surfaces_raw.items():
                try:
                    key_id = int(str(key).strip())
                except ValueError:
                    key_id = -1  # type: ignore[assignment]
                surface_refs.append(key_id)
                if _is_number(area) and float(area) > 0:  # type: ignore[arg-type]
                    area_by_id[int(key_id)] = float(area)  # type: ignore[arg-type]
                elif _is_number(area):
                    findings.append(
                        _finding(
                            "enclosures.area",
                            "error",
                            f"The area of surface {key_id} must be positive, got {area}",
                            "Give a positive physical area for the contact surface.",
                            path=enc_path,
                            category="enclosures",
                        )
                    )
                else:
                    findings.append(
                        _finding(
                            "enclosures.area",
                            "error",
                            f"The area of surface {key_id} must be positive, got {area!r}",
                            "Give a positive physical area for the contact surface.",
                            path=enc_path,
                            category="enclosures",
                        )
                    )
        elif isinstance(surfaces_raw, list):
            if surfaces_raw and all(isinstance(item, dict) for item in surfaces_raw):
                for item in surfaces_raw:
                    sid = _entry_get(item, "surfaceId", "surface_id", "id")
                    if isinstance(sid, int) and not isinstance(sid, bool):
                        surface_refs.append(sid)
                        area = _entry_get(item, "area", "value")
                        if _is_number(area) and float(area) > 0:  # type: ignore[arg-type]
                            area_by_id[sid] = float(area)  # type: ignore[arg-type]
                            areas_given = True
                        elif area is not None:
                            findings.append(
                                _finding(
                                    "enclosures.area",
                                    "error",
                                    f"The area of surface {sid} must be positive, got {area!r}",
                                    "Give a positive physical area for the contact surface.",
                                    path=enc_path,
                                    category="enclosures",
                                )
                            )
            elif surfaces_raw:
                for item in surfaces_raw:
                    if isinstance(item, int) and not isinstance(item, bool):
                        surface_refs.append(item)
                    elif isinstance(item, dict):
                        inner = _entry_get(item, "id", "surfaceId", "surface_id")
                        if isinstance(inner, int) and not isinstance(inner, bool):
                            surface_refs.append(inner)
        for surface_id in surface_refs:
            if surface_id not in surface_ids:
                findings.append(
                    _finding(
                        "enclosures.surface-in-model",
                        "error",
                        f"Surface {surface_id} of {enclosure_name} is not in the subdomains of the model",
                        "Give a surface subdomain that belongs to the model.",
                        path=enc_path,
                        category="enclosures",
                    )
                )
        if surface_refs and not areas_given:
            allowed_list = (
                (coord == "cartesian" and mesh_dim == 3)
                or (coord == "cylindrical" and mesh_dim == 2)
                or (coord == "spherical" and mesh_dim == 1)
            )
            if not allowed_list:
                missing = "area (m2) of the surface"
                if coord == "cartesian" and mesh_dim == 2:
                    missing = "out-of-plane depth (m) of the model"
                elif coord == "cylindrical" and mesh_dim == 1:
                    missing = "axial length (m) of the cylinder"
                dim_text = str(mesh_dim) if mesh_dim is not None else "?"
                findings.append(
                    _finding(
                        "enclosures.areas-required",
                        "error",
                        f"{enclosure_name} is attached to surfaces on a {dim_text}D "
                        f"{coord or 'cartesian'} mesh, so the areas of those surfaces "
                        "cannot be taken from the mesh and must be given: pass surfaces "
                        f"as a dict mapping each surface to the {missing}, "
                        "eg. surfaces={my_surface: 1e-4}.",
                        "Pass surfaces as a dict of surface -> physical area.",
                        path=enc_path,
                        category="enclosures",
                    )
                )
        # Openings.
        openings = _enclosure_openings_list(enclosure)
        for open_idx, opening in enumerate(openings):
            open_path = f"{enc_path}.openings[{open_idx}]"
            if not isinstance(opening, dict):
                continue
            kind = _opening_kind(opening)
            if kind == "connection":
                species_refs = _opening_species_list(opening)
                if len(species_refs) != 2:
                    findings.append(
                        _finding(
                            "enclosures.connection-species",
                            "error",
                            "EnclosureConnection needs exactly two gas species, one in each "
                            "connected enclosure, eg. species=(H2_a, H2_b)",
                            "Give exactly two GasSpecies, one per connected enclosure.",
                            path=open_path,
                            category="enclosures",
                        )
                    )
                else:
                    all_names = set(_all_gas_species_names(state))
                    for ref in species_refs:
                        gas_name = ""
                        if isinstance(ref, str):
                            gas_name = ref.strip()
                        elif isinstance(ref, dict):
                            raw_name = _entry_get(ref, "name")
                            gas_name = str(raw_name).strip() if isinstance(raw_name, str) else ""
                        if gas_name and all_names and gas_name not in all_names:
                            findings.append(
                                _finding(
                                    "enclosures.connection-species",
                                    "error",
                                    f"{gas_name} is connected by an EnclosureConnection but "
                                    "does not belong to any enclosure of the model",
                                    "Give GasSpecies that belong to the connected enclosures.",
                                    path=open_path,
                                    category="enclosures",
                                )
                            )
                conductance = _entry_get(opening, *_CONDUCTANCE_ALIASES)
                if conductance is None:
                    findings.append(
                        _finding(
                            "enclosures.opening-value",
                            "error",
                            "EnclosureConnection requires conductance (m^3/s)",
                            "Give the connection conductance as float or callable(t).",
                            path=open_path,
                            category="enclosures",
                        )
                    )
                findings.append(
                    _finding(
                        "enclosures.connection-mirror",
                        "info",
                        "EnclosureConnection only needs declaring on one side; the "
                        "mirrored term is added automatically",
                        "Declare the connection on one enclosure only.",
                        path=open_path,
                        category="enclosures",
                    )
                )
            elif kind == "pump":
                speed = _entry_get(opening, *_PUMP_SPEED_ALIASES)
                if speed is None:
                    findings.append(
                        _finding(
                            "enclosures.opening-value",
                            "error",
                            "Pump requires pumping_speed (m^3/s)",
                            "Give the pumping speed as float or callable(t).",
                            path=open_path,
                            category="enclosures",
                        )
                    )
            elif kind == "reservoir":
                conductance = _entry_get(opening, *_CONDUCTANCE_ALIASES)
                pressure = _entry_get(opening, "pressure", "reservoirPressure", "P")
                if conductance is None or pressure is None:
                    findings.append(
                        _finding(
                            "enclosures.opening-value",
                            "error",
                            "Reservoir requires conductance (m^3/s) and pressure (Pa)",
                            "Give both conductance and pressure as float or callable(t).",
                            path=open_path,
                            category="enclosures",
                        )
                    )
            elif kind == "prescribed-flow-rate":
                flow = _entry_get(opening, *_FLOW_RATE_ALIASES)
                if flow is None:
                    findings.append(
                        _finding(
                            "enclosures.opening-value",
                            "error",
                            "PrescribedFlowRate requires flow_rate (particles/s)",
                            "Give the flow rate as float or callable(t); "
                            "positive means into the enclosure.",
                            path=open_path,
                            category="enclosures",
                        )
                    )
            elif kind:
                findings.append(
                    _finding(
                        "enclosures.opening-kind",
                        "error",
                        f"Unknown opening kind {kind!r}; use pump, reservoir, "
                        "prescribed-flow-rate, or connection",
                        "Use a supported enclosure opening.",
                        path=open_path,
                        category="enclosures",
                    )
                )
            # Opening values must be float or callable(t) (Value path).
            for field in (
                "pumpingSpeed",
                "pumping_speed",
                "conductance",
                "pressure",
                "flowRate",
                "flow_rate",
            ):
                if field in opening:
                    value = opening[field]
                    if isinstance(value, dict):
                        args = _descriptor_args(value)
                        if args is not None and any(arg in ("x", "T") for arg in args):
                            findings.append(
                                _finding(
                                    "enclosures.opening-value",
                                    "error",
                                    f"Opening {field} must be float or callable(t); "
                                    "space/temperature-dependent enclosed values are refused",
                                    "Give the opening value as float or callable(t).",
                                    path=open_path,
                                    category="enclosures",
                                )
                            )
    # Steady-determined guard: lone PrescribedFlowRate does not determine pressure.
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    transient = False
    if isinstance(settings, dict):
        transient = bool(settings.get("transient", False))
    if not transient:
        boundary_entries = _entries(state, "boundaryConditions", "boundary_conditions")
        coupled_names: set[str] = set()
        for bc in boundary_entries:
            name = _bc_gas_species_name(bc, set(_all_gas_species_names(state)))
            if name is not None:
                coupled_names.add(name)
        for enclosure in enclosures:
            openings = _enclosure_openings_list(enclosure)
            kinds = [_opening_kind(op) for op in openings if isinstance(op, dict)]
            has_pressure_opening = any(k in ("pump", "reservoir", "connection") for k in kinds)
            for gas_name in _gas_species_names_in_enclosure(enclosure):
                if has_pressure_opening or gas_name in coupled_names:
                    continue
                findings.append(
                    _finding(
                        "enclosures.steady-undetermined",
                        "error",
                        f"The pressure of {gas_name} in {enclosure_name} is undetermined: "
                        "it does not appear in its own mass balance, so the problem has no "
                        "unique solution. This happens in steady state when nothing in the "
                        "balance depends on the pressure. Give the enclosure a surface "
                        "with a SurfaceReactionBC coupled to this species, or a "
                        "pressure-dependent opening (Pump, Reservoir or "
                        "EnclosureConnection), or run a transient simulation.",
                        "Add a pressure-dependent opening or surface coupling, or run "
                        "a transient simulation.",
                        path="enclosures",
                        category="enclosures",
                    )
                )


def _check_interfaces(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    interfaces = _collect_interfaces_entries(state)
    if not interfaces:
        return
    volumes, _surfaces = _collect_subdomains(state)
    volume_ids = {entry_id for entry_id in (_id_of(e) for e in volumes) if entry_id is not None}
    # Facet-overlap with manifolds is checked in the manifold validator.
    first_by_id: dict[int, list[int]] = {}
    for idx, entry in enumerate(interfaces):
        path = f"interfaces[{idx}]"
        raw_id = entry.get("id")
        if raw_id == 0:
            findings.append(
                _finding(
                    "interfaces.zero-id",
                    "error",
                    "Interface id cannot be 0",
                    "Assign a non-zero facet id to the interface.",
                    path=path,
                    category="interfaces",
                )
            )
            continue
        subdomains = _interface_subdomains_list(entry)
        if subdomains is None or len(subdomains) != 2:
            findings.append(
                _finding(
                    "interfaces.subdomains",
                    "error",
                    "Interface must have exactly two subdomains",
                    "Give exactly two volume subdomain ids.",
                    path=path,
                    category="interfaces",
                )
            )
            subdomains = [] if subdomains is None else subdomains
        else:
            for sub_id in subdomains:
                if sub_id not in volume_ids:
                    findings.append(
                        _finding(
                            "interfaces.unknown-volume",
                            "error",
                            f"Interface references unknown volume {sub_id}",
                            "Pick defined volume subdomain ids for the interface.",
                            path=path,
                            category="interfaces",
                        )
                    )
            if isinstance(raw_id, int) and not isinstance(raw_id, bool):
                if raw_id in first_by_id:
                    first_pair = first_by_id[raw_id]
                    if first_pair != subdomains and first_pair != subdomains[::-1]:
                        findings.append(
                            _finding(
                                "interfaces.facets-do-not-separate",
                                "error",
                                f"facets tagged {raw_id} do not all separate volume "
                                f"subdomain {first_pair[0]} from volume subdomain "
                                f'{first_pair[1]}; the "+"/"-" restrictions cannot be '
                                "ordered consistently",
                                "Interfaces sharing an id must separate the same pair of "
                                "subdomains.",
                                path=path,
                                category="interfaces",
                            )
                        )
                else:
                    first_by_id[raw_id] = list(subdomains)
        mode = _interface_mode(entry)
        if mode == "lte":
            method_raw = _entry_get(entry, *_METHOD_ALIASES)
            method_text = str(method_raw).lower().strip() if isinstance(method_raw, str) else None
            if method_text is not None and method_text not in ("nitsche", "penalty"):
                findings.append(
                    _finding(
                        "interfaces.method",
                        "error",
                        "interface_method must be one of 'nitsche' or 'penalty'",
                        "Pick the penalty or nitsche interface method.",
                        path=path,
                        category="interfaces",
                    )
                )
            elif method_raw is not None and not isinstance(method_raw, str):
                findings.append(
                    _finding(
                        "interfaces.method",
                        "error",
                        "method_interface must be of type str or InterfaceMethod",
                        "Give the method as 'penalty' or 'nitsche'.",
                        path=path,
                        category="interfaces",
                    )
                )
            penalty_term = _entry_get(entry, *_PENALTY_TERM_ALIASES)
            if penalty_term is not None:
                if not _is_number(penalty_term):
                    findings.append(
                        _finding(
                            "interfaces.penalty-term",
                            "error",
                            f"penalty_term must be a float or an int, not {type(penalty_term).__name__}",
                            "Give penalty_term as a positive number.",
                            path=path,
                            category="interfaces",
                        )
                    )
                elif float(penalty_term) <= 0:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "interfaces.penalty-term",
                            "error",
                            f"penalty_term must be positive, not {penalty_term}",
                            "Give a positive penalty_term.",
                            path=path,
                            category="interfaces",
                        )
                    )
        else:
            k_plus = _entry_get(entry, *_KPLUS_ALIASES)
            k_minus = _entry_get(entry, *_KMINUS_ALIASES)
            for label, value in (("k_plus", k_plus), ("k_minus", k_minus)):
                if value is None:
                    findings.append(
                        _finding(
                            "interfaces.rate-missing",
                            "error",
                            f"{label} is required for InterfaceReaction",
                            "Give both k_plus and k_minus as non-negative numbers.",
                            path=path,
                            category="interfaces",
                        )
                    )
                elif not isinstance(value, (int, float)) or isinstance(value, bool):
                    findings.append(
                        _finding(
                            "interfaces.rate-type",
                            "error",
                            f"{label} must be a float or an int, not {type(value).__name__}",
                            "Give the rate coefficient as a float or int.",
                            path=path,
                            category="interfaces",
                        )
                    )
                elif float(value) < 0:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "interfaces.rate-negative",
                            "error",
                            f"{label} must be non-negative, not {value}",
                            "Give a non-negative rate coefficient.",
                            path=path,
                            category="interfaces",
                        )
                    )
            reactants = _extract_id_list(entry, *_REACTANT_ALIASES)
            products = _extract_id_list(entry, *_PRODUCT_ALIASES)
            if reactants is None or len(reactants) == 0:
                findings.append(
                    _finding(
                        "interfaces.reactants-empty",
                        "error",
                        "reactants must contain at least one festim.Species",
                        "Give at least one reactant species.",
                        path=path,
                        category="interfaces",
                    )
                )
                reactants = []
            if len(subdomains) == 2:
                first_id, second_id = subdomains[0], subdomains[1]
                for ref in reactants or []:
                    resolved = _resolve_species_entry(state, ref)
                    if resolved is None:
                        findings.append(
                            _finding(
                                "interfaces.unknown-reactant",
                                "error",
                                f"InterfaceReaction references unknown reactant {ref}",
                                "Pick defined reactant species.",
                                path=path,
                                category="interfaces",
                            )
                        )
                        continue
                    subs = _species_subdomains_list(resolved)
                    if subs is None:
                        findings.append(
                            _finding(
                                "interfaces.reactant-side",
                                "error",
                                f"reactant {_species_name_of(state, ref)} of the reaction on "
                                f"interface {raw_id} must be defined in subdomain {first_id}",
                                "Declare the reactant species on the first interface subdomain.",
                                path=path,
                                category="interfaces",
                            )
                        )
                    elif first_id not in subs:
                        findings.append(
                            _finding(
                                "interfaces.reactant-side",
                                "error",
                                f"reactant {_species_name_of(state, ref)} of the reaction on "
                                f"interface {raw_id} must be defined in subdomain {first_id}",
                                "Declare the reactant species on the first interface subdomain.",
                                path=path,
                                category="interfaces",
                            )
                        )
                for ref in products or []:
                    resolved = _resolve_species_entry(state, ref)
                    if resolved is None:
                        findings.append(
                            _finding(
                                "interfaces.unknown-product",
                                "error",
                                f"InterfaceReaction references unknown product {ref}",
                                "Pick defined product species.",
                                path=path,
                                category="interfaces",
                            )
                        )
                        continue
                    subs = _species_subdomains_list(resolved)
                    if subs is None:
                        findings.append(
                            _finding(
                                "interfaces.product-side",
                                "error",
                                f"product {_species_name_of(state, ref)} of the reaction on "
                                f"interface {raw_id} must be defined in subdomain {second_id}",
                                "Declare the product species on the second interface subdomain.",
                                path=path,
                                category="interfaces",
                            )
                        )
                    elif second_id not in subs:
                        findings.append(
                            _finding(
                                "interfaces.product-side",
                                "error",
                                f"product {_species_name_of(state, ref)} of the reaction on "
                                f"interface {raw_id} must be defined in subdomain {second_id}",
                                "Declare the product species on the second interface subdomain.",
                                path=path,
                                category="interfaces",
                            )
                        )
            for side_name, refs in (("reactant", reactants), ("product", products)):
                if not refs:
                    continue
                counts: dict[str, int] = {}
                for ref in refs:
                    key = str(ref)
                    counts[key] = counts.get(key, 0) + 1
                duplicates = [key for key, count in counts.items() if count > 1]
                if duplicates:
                    findings.append(
                        _finding(
                            "interfaces.duplicate-species",
                            "warning",
                            f"A species listed twice as a {side_name} appears squared in the "
                            "rate and is consumed twice as fast (eg. 2 H -> H2).",
                            "Keep the duplicate to encode stoichiometry, or remove it.",
                            path=path,
                            category="interfaces",
                        )
                    )
            if _is_number(k_plus) and _is_number(k_minus) and float(k_minus) > 0:  # type: ignore[arg-type]
                if len(subdomains) == 2:
                    expected, note = _detailed_balance_expected(
                        state, subdomains[0], subdomains[1], reactants, products
                    )
                    if expected is not None and expected > 0:
                        actual = float(k_plus) / float(k_minus)  # type: ignore[arg-type]
                        if not math.isclose(actual, expected, rel_tol=0.1):
                            findings.append(
                                _finding(
                                    "interfaces.detailed-balance",
                                    "warning",
                                    f"Detailed balance requires k_plus/k_minus = K "
                                    f"({expected:.3g} {note}), got {actual:.3g}; FESTIM does "
                                    "not check k_+/k_-, so the reaction will not reach "
                                    "equilibrium. For Sievert<->Henry recombination "
                                    "K = K_H / K_S^2; for first-order exchange "
                                    "K = K_1 / K_0.",
                                    "Set k_minus = k_plus / K at the simulation temperature.",
                                    path=path,
                                    category="interfaces",
                                )
                            )


def _check_manifolds_and_mixed(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    mesh_dim = _mesh_dimension(state)
    volumes, surfaces = _collect_subdomains(state)
    bulk_volumes = [e for e in volumes if not _is_manifold_volume(e)]
    manifold_volumes = [e for e in volumes if _is_manifold_volume(e)]
    codim2_surfaces = [e for e in surfaces if _is_manifold_surface(e)]
    # Codim rules for volume manifolds.
    for entry in manifold_volumes:
        dim = entry.get("dim")
        entry_id = _id_of(entry)
        if not isinstance(dim, int) or isinstance(dim, bool):
            findings.append(
                _finding(
                    "subdomains.dim-type",
                    "error",
                    f"dim must be an integer or None, not {type(dim).__name__}",
                    "Give dim as an integer (mesh_dim-1 for a manifold).",
                    path="subdomains",
                    category="subdomains",
                )
            )
            continue
        if dim < 0:
            findings.append(
                _finding(
                    "subdomains.dim-negative",
                    "error",
                    f"dim must be non-negative, got {dim}",
                    "Give a non-negative dim.",
                    path="subdomains",
                    category="subdomains",
                )
            )
        if mesh_dim is not None:
            codim = mesh_dim - dim
            if codim not in (0, 1):
                findings.append(
                    _finding(
                        "subdomains.codim",
                        "error",
                        f"volume subdomain {entry_id} has dim={dim} in a mesh of "
                        f"dimension {mesh_dim}, ie. codimension {codim}. Only 0 and 1 "
                        "are supported.",
                        "Give dim as mesh_dim-1 for a codim-1 manifold.",
                        path="subdomains",
                        category="subdomains",
                    )
                )
    for entry in codim2_surfaces:
        dim = entry.get("dim")
        entry_id = _id_of(entry)
        if not isinstance(dim, int) or isinstance(dim, bool):
            findings.append(
                _finding(
                    "subdomains.dim-type",
                    "error",
                    f"dim must be an integer or None, not {type(dim).__name__}",
                    "Give dim as an integer (mesh_dim-2 for a manifold boundary).",
                    path="subdomains",
                    category="subdomains",
                )
            )
            continue
        if dim < 0:
            findings.append(
                _finding(
                    "subdomains.dim-negative",
                    "error",
                    f"dim must be positive, got {dim}",
                    "Give a non-negative dim.",
                    path="subdomains",
                    category="subdomains",
                )
            )
        if mesh_dim is not None:
            codim = mesh_dim - dim
            if codim not in (1, 2):
                findings.append(
                    _finding(
                        "subdomains.codim",
                        "error",
                        f"surface subdomain {entry_id} has dim={dim} in a mesh of "
                        f"dimension {mesh_dim}, ie. codimension {codim}. Only 1 and 2 are "
                        "supported.",
                        "Give dim as mesh_dim-2 for a codim-2 manifold boundary.",
                        path="subdomains",
                        category="subdomains",
                    )
                )
    # Facet uniqueness: manifolds, interfaces and surfaces share the facet namespace.
    facet_ids: dict[int, str] = {}
    for entry in [*surfaces, *manifold_volumes]:
        entry_id = _id_of(entry)
        if entry_id is not None:
            if entry_id in facet_ids:
                findings.append(
                    _finding(
                        "subdomains.facet-duplicate",
                        "error",
                        f"Surface ids [{entry_id}] are not unique; codim-1 manifolds, "
                        "interfaces and surfaces share the facet namespace",
                        "Make facet ids unique across manifolds, interfaces and surfaces.",
                        path="subdomains",
                        category="subdomains",
                    )
                )
            else:
                facet_ids[entry_id] = "facet"
    for entry in _collect_interfaces_entries(state):
        entry_id = _id_of(entry)
        if entry_id is not None and entry_id in facet_ids:
            findings.append(
                _finding(
                    "subdomains.facet-duplicate",
                    "error",
                    f"Surface ids [{entry_id}] are not unique; codim-1 manifolds, "
                    "interfaces and surfaces share the facet namespace",
                    "Make facet ids unique across manifolds, interfaces and surfaces.",
                    path="interfaces",
                    category="interfaces",
                )
            )
    # Interior/exterior placement guard.
    for entry in manifold_volumes:
        entry_id = _id_of(entry)
        placement = _entry_get(entry, "placement", "location")
        interior_flag = _entry_get(entry, "interior", "isInterior") is True
        exterior_flag = _entry_get(entry, "exterior", "isExterior") is True
        mixed = placement is not None and str(placement).strip().lower() == "mixed"
        if mixed or (interior_flag and exterior_flag):
            findings.append(
                _finding(
                    "subdomains.manifold-placement",
                    "error",
                    f"codim-1 volume subdomain {entry_id} has interior and exterior facets. "
                    "A manifold must lie wholly inside the mesh or wholly on its boundary; "
                    "split it into two subdomains.",
                    "Split mixed manifolds into wholly interior or wholly exterior parts.",
                    path="subdomains",
                    category="subdomains",
                )
            )
        interior_facets = _entry_get(entry, "interiorFacets", "interior_facets")
        exterior_facets = _entry_get(entry, "exteriorFacets", "exterior_facets")
        if _is_number(interior_facets) and _is_number(exterior_facets):  # type: ignore[arg-type]
            if float(interior_facets) > 0 and float(exterior_facets) > 0:  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "subdomains.manifold-placement",
                        "error",
                        f"codim-1 volume subdomain {entry_id} has {interior_facets} interior "
                        f"and {exterior_facets} exterior facets. A manifold must lie wholly "
                        "inside the mesh or wholly on its boundary; split it into two "
                        "subdomains.",
                        "Split mixed manifolds into wholly interior or wholly exterior parts.",
                        path="subdomains",
                        category="subdomains",
                    )
                )
    # Adjacency.
    if manifold_volumes and not bulk_volumes:
        for entry in manifold_volumes:
            findings.append(
                _finding(
                    "subdomains.manifold-adjacency",
                    "error",
                    f"codim-1 volume subdomain {_id_of(entry)} is not adjacent to any volume "
                    "subdomain; its facets must bound at least one of them",
                    "Give the manifold facets adjacent to a bulk volume subdomain.",
                    path="subdomains",
                    category="subdomains",
                )
            )
    # ft=None: strong Dirichlet on the manifold volume itself is refused.
    manifold_ids = {
        entry_id for entry_id in (_id_of(e) for e in manifold_volumes) if entry_id is not None
    }
    for idx, bc in enumerate(_entries(state, "boundaryConditions", "boundary_conditions")):
        kind_raw = _entry_get(bc, "kind", "type", "class")
        kind = str(kind_raw).lower().replace("_", "-") if kind_raw else ""
        target = _entry_get(bc, "subdomainId", "subdomain_id", "surfaceId", "subdomain")
        if isinstance(target, dict):
            target = _entry_get(target, "id")
        if kind in ("fixed-concentration", "fixedconcentration") and target in manifold_ids:
            findings.append(
                _finding(
                    "boundaryConditions.dirichlet-on-manifold",
                    "error",
                    "Strong Dirichlet boundary conditions are not supported on a codim-1 "
                    "manifold subdomain (ft is None for a manifold); use a codim-2 "
                    "SurfaceSubdomain on its boundary instead.",
                    "Move the Dirichlet BC to a codim-2 boundary surface of the manifold.",
                    path=f"boundaryConditions[{idx}]",
                    category="boundaryConditions",
                )
            )
    # Tangential transport note + point-manifold + outflow.
    for idx, drift in enumerate(
        _entries(state, "driftTerms", "drift_terms", "drift")
        + _entries(state, "advectionTerms", "advection_terms", "advection")
    ):
        target = _entry_get(drift, "subdomainId", "subdomain_id", "volumeId", "volume_id")
        if isinstance(target, dict):
            target = _entry_get(target, "id")
        if target in manifold_ids:
            manifold_entry = next((e for e in manifold_volumes if _id_of(e) == target), None)
            dim = manifold_entry.get("dim") if manifold_entry else None
            if dim == 0:
                findings.append(
                    _finding(
                        "drift.terms.point-manifold",
                        "error",
                        "Point manifolds (dim=0) carry storage and reactions but no "
                        "tangential transport; remove the drift term on a point manifold",
                        "Move the drift term to a higher-dimensional manifold, or remove it.",
                        path=f"driftTerms[{idx}]",
                        category="driftTerms",
                    )
                )
            else:
                findings.append(
                    _finding(
                        "drift.terms.manifold-tangential",
                        "info",
                        "Tangential transport on a manifold: only the tangential component "
                        "of velocity acts; the normal component is ignored.",
                        "Keep the velocity tangential, or project it.",
                        path=f"driftTerms[{idx}]",
                        category="driftTerms",
                    )
                )
    # ImplicitSpecies on manifolds.
    implicit_entries = _entries(
        state, "implicitSpecies", "implicit_species", "implicit", "implicitSpeciesSet"
    )
    if manifold_volumes and implicit_entries:
        per_subdomain: dict[int, int] = {}
        for idx, entry in enumerate(implicit_entries):
            path = f"implicitSpecies[{idx}]"
            n_value = _entry_get(entry, "n", "density", "value")
            if isinstance(n_value, dict):
                kind = _descriptor_kind(n_value)
                if kind is not None and "fem" in kind.lower():
                    findings.append(
                        _finding(
                            "species.implicit-manifold-n",
                            "error",
                            "ImplicitSpecies density on a manifold must be float or "
                            "callable(x, t), not a ready-made fem.Function "
                            "(defined on another mesh)",
                            "Give n as a float or a callable over x and t.",
                            path=path,
                            category="species",
                        )
                    )
                args = _descriptor_args(n_value)
                if args is not None and any(arg in ("T", "temperature") for arg in args):
                    findings.append(
                        _finding(
                            "species.implicit-manifold-n",
                            "error",
                            "ImplicitSpecies density on a manifold must be float or "
                            "callable(x, t); callable(x, T) is not supported",
                            "Give n as a float or a callable over x and t.",
                            path=path,
                            category="species",
                        )
                    )
            subs = _species_subdomains_list(entry) or []
            vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume")
            if isinstance(vol_ref, int) and not isinstance(vol_ref, bool):
                subs = [vol_ref]
            for sub_id in subs:
                if sub_id in manifold_ids:
                    per_subdomain[sub_id] = per_subdomain.get(sub_id, 0) + 1
        for sub_id, count in per_subdomain.items():
            if count > 1:
                findings.append(
                    _finding(
                        "species.implicit-manifold-shared",
                        "error",
                        "a separate implicit species for each subdomain is required; "
                        f"manifold {sub_id} has {count} implicit species",
                        "Give one implicit species per manifold subdomain.",
                        path="implicitSpecies",
                        category="species",
                    )
                )
        implicit_entries_needed: list[Any] = implicit_entries
        del implicit_entries_needed
    # Manifold <-> interface facet overlap.
    for idx, ifc in enumerate(_collect_interfaces_entries(state)):
        path = f"interfaces[{idx}]"
        ifc_id = _id_of(ifc)
        ifc_subs = _interface_subdomains_list(ifc) or []
        if ifc_id is not None and ifc_id in manifold_ids:
            findings.append(
                _finding(
                    "interfaces.manifold-overlap",
                    "error",
                    f"Interface {ifc_id} and manifold {ifc_id} share facets; a concentration "
                    "jump or a manifold equation across a pair of volumes, not both",
                    "Give the interface facets distinct ids from manifold ids.",
                    path=path,
                    category="interfaces",
                )
            )
        for sub_id in ifc_subs:
            if sub_id in manifold_ids:
                findings.append(
                    _finding(
                        "interfaces.manifold-overlap",
                        "error",
                        f"Interface {ifc_id} lists manifold {sub_id} as a coupled volume; "
                        "a manifold and an interface on the same facets would be ambiguous",
                        "Give interfaces bulk volume subdomains only.",
                        path=path,
                        category="interfaces",
                    )
                )
                break
    # Mixed assembly: Profile1D rank warning with manifolds (already in exports).
    # Empty grouped-residual blocks: a manifold species with no source/reaction/BC.
    if manifold_volumes:
        sources = _entries(state, "sources", "source")
        reactions = _entries(state, "reactions", "reaction")
        bcs = _entries(state, "boundaryConditions", "boundary_conditions")
        for entry in manifold_volumes:
            entry_id = _id_of(entry)
            has_source = any(
                _entry_get(s, "volumeId", "volume_id", "volume") == entry_id
                or (isinstance(_entry_get(s, "volumeId"), dict) and False)
                for s in sources
            )
            has_reaction = any(
                _entry_get(r, "volumeId", "volume_id", "volume") == entry_id for r in reactions
            )
            has_bc = any(
                _entry_get(b, "subdomainId", "subdomain_id", "surfaceId") == entry_id for b in bcs
            )
            if not (has_source or has_reaction or has_bc):
                findings.append(
                    _finding(
                        "subdomains.manifold-empty-block",
                        "warning",
                        f"codim-1 volume subdomain {entry_id} has no source, reaction or "
                        "boundary condition; its grouped-residual block is empty "
                        "(prune_empty_blocks replaces it by None)",
                        "Give the manifold a source, reaction or exchange term, or remove it.",
                        path="subdomains",
                        category="subdomains",
                    )
                )
        # Single source reading both sides of a manifold.
        for idx, source in enumerate(sources):
            volume_ref = _entry_get(source, "volumeId", "volume_id", "volume")
            if volume_ref not in manifold_ids:
                continue
            dep_map = _entry_get(source, *_SPECIES_DEPENDENT_ALIASES)
            if not isinstance(dep_map, dict):
                continue
            bulk_species_ids: list[int] = []
            for ref in dep_map.values():
                resolved = _resolve_species_entry(state, ref)
                if resolved is None:
                    continue
                subs = _species_subdomains_list(resolved) or []
                if any(sub in manifold_ids for sub in subs):
                    continue
                if subs:
                    bulk_species_ids.append(subs[0])
            bulk_species_ids = list(dict.fromkeys(bulk_species_ids))
            if len(bulk_species_ids) > 1:
                findings.append(
                    _finding(
                        "sources.manifold-both-sides",
                        "error",
                        "A single manifold source cannot read both of its sides; it has "
                        "no single restriction. Declare one term per side.",
                        "Split the manifold source into one term per side.",
                        path=f"sources[{idx}]",
                        category="sources",
                    )
                )
    # Exchange-pair note: paired bulk<->manifold flux/source with species_dependent_value.
    if manifold_volumes:
        manifold_species_ids: set[int] = set()
        bulk_species_ids: set[int] = set()
        for entry in _entries(state, "species"):
            subs = _species_subdomains_list(entry) or []
            sid = _id_of(entry)
            if sid is None:
                continue
            if any(sub in manifold_ids for sub in subs):
                manifold_species_ids.add(sid)
            elif subs:
                bulk_species_ids.add(sid)
        has_flux_exchange = False
        has_source_exchange = False
        for bc in _entries(state, "boundaryConditions", "boundary_conditions"):
            target = _entry_get(bc, "subdomainId", "subdomain_id", "surfaceId")
            if target in manifold_ids:
                dep = _entry_get(bc, *_SPECIES_DEPENDENT_ALIASES)
                if isinstance(dep, dict) and any(
                    (
                        "c_bulk" in dep
                        or "c_man" in dep
                        or "c_g" in str(key)
                        or "c_o" in str(key)
                        or "c_b" in str(key)
                    )
                    for key in dep.keys()
                ):
                    has_flux_exchange = True
        for source in _entries(state, "sources", "source"):
            vol = _entry_get(source, "volumeId", "volume_id", "volume")
            if vol in manifold_ids:
                dep = _entry_get(source, *_SPECIES_DEPENDENT_ALIASES)
                if isinstance(dep, dict):
                    has_source_exchange = True
        if (
            manifold_species_ids
            and bulk_species_ids
            and not (has_flux_exchange and has_source_exchange)
        ):
            findings.append(
                _finding(
                    "subdomains.manifold-exchange-pair",
                    "warning",
                    "Paired bulk<->manifold exchange needs a ParticleFluxBC and a "
                    "ParticleSource with species_dependent_value={'c_bulk': …, "
                    "'c_man': …}; the flux is H/m^2/s vs H/m^3/s (convert with J=lambda)",
                    "Give both the flux BC and the manifold source with the paired mapping.",
                    path="subdomains",
                    category="subdomains",
                )
            )


def _check_heat_and_coupled(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    heat_entries = _heat_entries(state)
    coupled_entries = _coupled_entries(state)
    if not heat_entries and not coupled_entries:
        # Plain hydrogen cases keep the earlier behaviour: heat BC kinds are
        # allowed as standalone entries and heat sources are validated for
        # temperature dependence only.
        return
    # A standalone heat-only case is restricted to heat sources/BCs. A
    # hydrogen case that hands the temperature to a steady heat solve keeps its
    # hydrogen sources and boundary conditions (the generators split them).
    heat_only = _is_heat_only(state)
    heat_handoff = any(_entry_get(entry, "handoff") is True for entry in heat_entries)
    for idx, entry in enumerate(heat_entries):
        path = f"heatProblem[{idx}]"
        kind_raw = _entry_get(entry, "kind", "type", "class", "problemKind", "problem_kind")
        kind_text = str(kind_raw).lower() if kind_raw is not None else ""
        if "discontinuous" in kind_text or "changevar" in kind_text:
            findings.append(
                _finding(
                    "heatProblem.discontinuous-refused",
                    "error",
                    "Coupled heat transfer - hydrogen transport simulations with "
                    "HydrogenTransportProblemDiscontinuousChangeVar or"
                    "HydrogenTransportProblemDiscontinuous not currently supported",
                    "Use the continuous HydrogenTransportProblem for the coupled run.",
                    path=path,
                    category="heatProblem",
                )
            )
    for idx, entry in enumerate(coupled_entries):
        path = f"coupledProblem[{idx}]"
        for key in (
            "kind",
            "type",
            "class",
            "problemKind",
            "problem_kind",
            "hydrogenKind",
            "hydrogen_kind",
        ):
            raw = entry.get(key) if isinstance(entry, dict) else None
            text = str(raw).lower() if raw is not None else ""
            if "discontinuous" in text or "changevar" in text:
                findings.append(
                    _finding(
                        "coupledProblem.discontinuous-refused",
                        "error",
                        "Coupled heat transfer - hydrogen transport simulations with "
                        "HydrogenTransportProblemDiscontinuousChangeVar or"
                        "HydrogenTransportProblemDiscontinuous not currently supported",
                        "Use the continuous HydrogenTransportProblem for the coupled run.",
                        path=path,
                        category="coupledProblem",
                    )
                )
                break
        raw_problem = _entry_get(
            state, "problemKind", "problem_kind", "hydrogenProblemKind", "hydrogen_problem_kind"
        )
        if isinstance(raw_problem, str) and (
            "discontinuous" in raw_problem.lower() or "changevar" in raw_problem.lower()
        ):
            findings.append(
                _finding(
                    "coupledProblem.discontinuous-refused",
                    "error",
                    "Coupled heat transfer - hydrogen transport simulations with "
                    "HydrogenTransportProblemDiscontinuousChangeVar or"
                    "HydrogenTransportProblemDiscontinuous not currently supported",
                    "Use the continuous HydrogenTransportProblem for the coupled run.",
                    path="coupledProblem",
                    category="coupledProblem",
                )
            )
    sources = _entries(state, "sources", "source")
    boundaries = _entries(state, "boundaryConditions", "boundary_conditions")
    if heat_entries and not coupled_entries and (heat_only or not heat_handoff):
        for entry in sources:
            kind_raw = _entry_get(entry, "kind", "type", "class")
            kind = str(kind_raw).lower() if kind_raw is not None else ""
            if "heat" not in kind:
                findings.append(
                    _finding(
                        "heatProblem.sources-type",
                        "error",
                        "sources must be a list of festim.HeatSource objects",
                        "Give the heat problem HeatSource sources only.",
                        path="heatProblem",
                        category="heatProblem",
                    )
                )
                break
        for entry in boundaries:
            kind_raw = _entry_get(entry, "kind", "type", "class")
            kind = str(kind_raw).lower().replace("_", "-") if kind_raw is not None else ""
            allowed = (
                "fixed-temperature" in kind
                or "fixedtemperature" in kind
                or "heat-flux" in kind
                or "heatflux" in kind
            )
            if not allowed:
                findings.append(
                    _finding(
                        "heatProblem.bcs-type",
                        "error",
                        "boundary_conditions must be a list of festim.FixedTemperatureBC "
                        "or festim.HeatFluxBC objects",
                        "Give the heat problem FixedTemperatureBC or HeatFluxBC only.",
                        path="heatProblem",
                        category="heatProblem",
                    )
                )
                break
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    transient = False
    final_time: float | None = None
    if isinstance(settings, dict):
        transient = bool(settings.get("transient", False))
        raw_final = _entry_get(settings, "finalTime", "final_time", "finaltime")
        if _is_number(raw_final):
            final_time = float(raw_final)  # type: ignore[arg-type]
    for entry in heat_entries:
        entry_transient = _entry_get(entry, "transient")
        if entry_transient is not None:
            transient = bool(entry_transient)
        entry_final = _entry_get(entry, "finalTime", "final_time")
        if _is_number(entry_final):
            if final_time is not None and not math.isclose(float(entry_final), final_time):  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "coupledProblem.final-time",
                        "error",
                        "Final time values in the heat transfer and hydrogen transport "
                        "model must be the same",
                        "Use the same final_time for heat and hydrogen.",
                        path="heatProblem",
                        category="coupledProblem",
                    )
                )
            else:
                final_time = float(entry_final)  # type: ignore[arg-type]
    for entry in coupled_entries:
        for key in ("finalTime", "final_time", "heatFinalTime", "hydrogenFinalTime"):
            raw = _entry_get(entry, key)
            if _is_number(raw):
                candidate = float(raw)  # type: ignore[arg-type]
                if final_time is not None and not math.isclose(candidate, final_time):
                    findings.append(
                        _finding(
                            "coupledProblem.final-time",
                            "error",
                            "Final time values in the heat transfer and hydrogen transport "
                            "model must be the same",
                            "Use the same final_time for heat and hydrogen.",
                            path="coupledProblem",
                            category="coupledProblem",
                        )
                    )
                else:
                    final_time = candidate
        heat_final = _entry_get(entry, "heatFinalTime", "heat_final_time")
        hydro_final = _entry_get(entry, "hydrogenFinalTime", "hydrogen_final_time")
        if _is_number(heat_final) and _is_number(hydro_final):
            if not math.isclose(float(heat_final), float(hydro_final)):  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "coupledProblem.final-time",
                        "error",
                        "Final time values in the heat transfer and hydrogen transport "
                        "model must be the same",
                        "Use the same final_time for heat and hydrogen.",
                        path="coupledProblem",
                        category="coupledProblem",
                    )
                )
    # A standalone heat-only case has a single problem: it may be steady and
    # has no hydrogen final time to agree with. Coupled cases and hydrogen
    # cases without a handoff still require transient settings.
    if (coupled_entries or (heat_entries and not heat_handoff and not heat_only)) and not transient:
        findings.append(
            _finding(
                "coupledProblem.transient-required",
                "error",
                "Both the heat and hydrogen problems must be set to transient",
                "Set transient=true with a final_time and stepsize for coupled runs.",
                path="coupledProblem" if coupled_entries else "heatProblem",
                category="coupledProblem" if coupled_entries else "heatProblem",
            )
        )


VISUALISATION_FORMATS = ("vtx", "vtkhdf", "xdmf")
CHECKPOINT_BACKENDS = ("adios2", "h5py")


def _locator_of(entry: dict[str, Any]) -> dict[str, Any] | None:
    raw = _entry_get(entry, "locator")
    return raw if isinstance(raw, dict) else None


def _check_locator_shape(
    locator: dict[str, Any], findings: list[dict[str, Any]], path: str
) -> None:
    kind_raw = _entry_get(locator, "kind", "type", "predicate")
    kind = str(kind_raw).lower() if kind_raw is not None else ""
    if kind not in ("x-le", "x-ge", "x-eq", "x-between", "isclose", "custom"):
        findings.append(
            _finding(
                "subdomains.invalid-locator",
                "error",
                f"Locator kind {kind_raw!r} is not supported; use x-le, x-ge, x-eq, x-between, isclose, or custom",
                "Use a coordinate predicate over x.",
                path=path,
                category="subdomains",
            )
        )
        return
    if kind == "x-between":
        low = _entry_get(locator, "min")
        high = _entry_get(locator, "max")
        if not _is_number(low) or not _is_number(high) or not low < high:
            findings.append(
                _finding(
                    "subdomains.invalid-locator",
                    "error",
                    "x-between locator needs min < max",
                    "Use finite bounds with min < max.",
                    path=path,
                    category="subdomains",
                )
            )
    elif kind == "custom":
        expr = _entry_get(locator, "expr", "expression")
        if not isinstance(expr, str) or not expr.strip():
            findings.append(
                _finding(
                    "subdomains.invalid-locator",
                    "error",
                    "Custom locator needs a non-empty expression",
                    "Provide a coordinate predicate over x.",
                    path=path,
                    category="subdomains",
                )
            )
    elif not _is_number(_entry_get(locator, "value")):
        findings.append(
            _finding(
                "subdomains.invalid-locator",
                "error",
                "Locator threshold must be a finite number in metres",
                "Use a finite threshold in metres.",
                path=path,
                category="subdomains",
            )
        )


def _check_locators(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    volumes, surfaces = _collect_subdomains(state)
    for idx, entry in enumerate([*volumes, *surfaces]):
        locator = _locator_of(entry)
        if locator is not None:
            _check_locator_shape(locator, findings, f"subdomains[{idx}].locator")
    meshes = _collect_meshes(state)
    kind_raw = _entry_get(meshes[0], "kind", "type", "class") if meshes else None
    kind = str(kind_raw).lower() if kind_raw is not None else ""
    if kind != "dolfinx":
        return
    bare_volumes = [
        entry for entry in volumes if _locator_of(entry) is None and _borders_of(entry) is None
    ]
    bare_surfaces = [
        entry for entry in surfaces if _locator_of(entry) is None and _x_of(entry) is None
    ]
    if len(bare_volumes) > 1:
        findings.append(
            _finding(
                "subdomains.missing-locator",
                "error",
                "Volume subdomain must have a locator if several subdomains are defined",
                "Give every volume but one a locator predicate over x.",
                path="subdomains",
                category="subdomains",
            )
        )
    if len(bare_surfaces) > 1:
        findings.append(
            _finding(
                "subdomains.missing-locator",
                "error",
                "Surface subdomain must have a locator if several subdomains are defined",
                "Give every surface but one a locator predicate over x.",
                path="subdomains",
                category="subdomains",
            )
        )


def _check_region_links(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    links_raw = state.get("regionLinks") if isinstance(state, dict) else None
    if links_raw is None:
        return
    if not isinstance(links_raw, list):
        findings.append(
            _finding(
                "mesh.invalid-region-links",
                "error",
                "Section 'regionLinks' must be an array",
                "Repair the project file or reset the section.",
                path="regionLinks",
                category="mesh",
            )
        )
        return
    volumes, surfaces = _collect_subdomains(state)
    volume_ids = {_id_of(entry) for entry in volumes if _id_of(entry) is not None}
    surface_ids = {_id_of(entry) for entry in surfaces if _id_of(entry) is not None}
    seen_selectors: set[str] = set()
    seen_ids: set[str] = set()
    previous = ""
    unsorted = False
    for idx, link in enumerate(links_raw):
        path = f"regionLinks[{idx}]"
        if not isinstance(link, dict):
            continue
        selector = _entry_get(link, "selector", "name")
        raw_id = link.get("id")
        if not isinstance(selector, str) or not selector.strip():
            findings.append(
                _finding(
                    "mesh.invalid-region-link",
                    "error",
                    f"Region link {path} is missing a selector",
                    "Use the CAD selector or region-manifest name.",
                    path=path,
                    category="mesh",
                )
            )
            continue
        if not isinstance(raw_id, int) or isinstance(raw_id, bool) or raw_id == 0:
            findings.append(
                _finding(
                    "mesh.invalid-region-link",
                    "error",
                    f"Region link {selector!r} has an invalid id",
                    "Use a non-zero subdomain id.",
                    path=path,
                    category="mesh",
                )
            )
            continue
        namespace = str(_entry_get(link, "kind", default="volume") or "volume").lower()
        key = f"{namespace}.{raw_id}"
        if selector in seen_selectors:
            findings.append(
                _finding(
                    "mesh.duplicate-region-link",
                    "error",
                    f"Duplicate region selector {selector!r}",
                    "Make selectors unique.",
                    path=path,
                    category="mesh",
                )
            )
        else:
            seen_selectors.add(selector)
        if key in seen_ids:
            findings.append(
                _finding(
                    "mesh.duplicate-region-link",
                    "error",
                    f"Duplicate region id {raw_id} in the {namespace} namespace",
                    "Make region ids unique within the namespace.",
                    path=path,
                    category="mesh",
                )
            )
        else:
            seen_ids.add(key)
        known = surface_ids if namespace == "surface" else volume_ids
        if known and raw_id not in known:
            findings.append(
                _finding(
                    "mesh.unknown-region-link-id",
                    "warning",
                    f"Region selector {selector!r} points at unknown {namespace} {raw_id}",
                    "Create the subdomain the selector links to.",
                    path=path,
                    category="mesh",
                )
            )
        if selector < previous:
            unsorted = True
        previous = selector
    if unsorted:
        findings.append(
            _finding(
                "mesh.unsorted-region-links",
                "warning",
                "Region links are not in sorted selector order; a remesh assigns ids by sorted order",
                "Order region links by selector so ids stay stable across remeshes.",
                path="regionLinks",
                category="mesh",
            )
        )


def _mesh_spacing(state: dict[str, Any]) -> float | None:
    meshes = _collect_meshes(state)
    if not meshes:
        return None
    blocks = _mesh_blocks(meshes[0])
    if not blocks:
        return None
    points = sorted({point for block in blocks for point in block})
    if len(points) < 2:
        return None
    deltas = [b - a for a, b in zip(points[:-1], points[1:], strict=False) if b > a]
    return min(deltas) if deltas else None


def _estimate_diffusion(state: dict[str, Any]) -> float | None:
    materials = _entries(state, "materials", "material")
    if not materials:
        return None
    d0 = _material_field(materials[0], *_D0_ALIASES)
    return float(d0) if _is_number(d0) else None  # type: ignore[arg-type]


def _check_spatial_velocity_expression(
    velocity: dict[str, Any],
    path: str,
    mesh_dimension: int | None,
    findings: list[dict[str, Any]],
) -> None:
    """Validate a static spatial velocity expression (2D/3D, per-axis, no t)."""
    if mesh_dimension == 1:
        findings.append(
            _finding(
                "drift.terms.unsupported-velocity-dimension",
                "error",
                "Spatial velocity expressions need a 2D or 3D mesh; 1D advection is not supported",
                "Use a 2D or 3D mesh, or a constant/callable velocity for 1D advection.",
                path=path,
                category="driftTerms",
            )
        )
        return
    args = _entry_get(velocity, "args", "arguments")
    if isinstance(args, list) and args != ["x"]:
        findings.append(
            _finding(
                "drift.terms.invalid-velocity-args",
                "error",
                "Spatial velocity args must be exactly ('x',)",
                "Spatial velocity components are expressions over x only.",
                path=path,
                category="driftTerms",
            )
        )
    components = _entry_get(velocity, "components")
    if not isinstance(components, list):
        findings.append(
            _finding(
                "drift.terms.invalid-velocity-components",
                "error",
                "Spatial velocity is missing its components",
                "Give one scalar expression per mesh dimension (2 or 3).",
                path=path,
                category="driftTerms",
            )
        )
        return
    expected = mesh_dimension if mesh_dimension in (2, 3) else None
    if expected is not None and len(components) != expected:
        findings.append(
            _finding(
                "drift.terms.invalid-velocity-components",
                "error",
                f"Spatial velocity has {len(components)} components for a {expected}D mesh",
                f"Give exactly {expected} components, one per ambient dimension.",
                path=path,
                category="driftTerms",
            )
        )
    elif expected is None and len(components) not in (2, 3):
        findings.append(
            _finding(
                "drift.terms.invalid-velocity-components",
                "error",
                f"Spatial velocity has {len(components)} components; give 2 or 3",
                "Give one scalar expression per ambient dimension (2 or 3).",
                path=path,
                category="driftTerms",
            )
        )
    for index, component in enumerate(components):
        if not isinstance(component, str) or not component.strip():
            findings.append(
                _finding(
                    "drift.terms.invalid-velocity-components",
                    "error",
                    f"Spatial velocity component {index} is empty",
                    "Write 0.0 for a zero component; empty expressions are refused.",
                    path=path,
                    category="driftTerms",
                )
            )
        elif re.search(r"\bt\b", component):
            findings.append(
                _finding(
                    "drift.terms.invalid-velocity-expression",
                    "error",
                    f"Spatial velocity component {index} references t; spatial velocity expressions are static",
                    "Remove t from the component; use a callable(t) velocity for time dependence.",
                    path=path,
                    category="driftTerms",
                )
            )


def _check_drift_terms(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    canonical = _entries(state, "driftTerms", "drift_terms", "drift")
    legacy = _entries(state, "advectionTerms", "advection_terms", "advection")
    if legacy:
        findings.append(
            _finding(
                "drift.terms.deprecated",
                "warning",
                "advection_terms is deprecated; use drift_terms",
                "Move advection terms into driftTerms.",
                path="advectionTerms",
                category="driftTerms",
            )
        )
    terms = [*canonical, *legacy]
    if not terms:
        return
    species_ids = {
        entry_id
        for entry_id in (_id_of(entry) for entry in _entries(state, "species"))
        if entry_id is not None
    }
    volumes, _surfaces = _collect_subdomains(state)
    volume_ids = {
        entry_id for entry_id in (_id_of(entry) for entry in volumes) if entry_id is not None
    }
    temperature_entries = _entries(state, "temperature")
    temperature_is_constant = (
        bool(temperature_entries)
        and str(_entry_get(temperature_entries[0], "kind", "type") or "").lower() == "constant"
    )
    spacing = _mesh_spacing(state)
    diffusion = _estimate_diffusion(state)
    mesh_dimension = _mesh_dimension(state)
    for idx, entry in enumerate(terms):
        path = f"driftTerms[{idx}]"
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = (
            str(kind_raw).lower().replace("-", "").replace("_", "") if kind_raw is not None else ""
        )
        species_id = _entry_get(entry, "speciesId", "species_id", "species")
        if (
            isinstance(species_id, int)
            and not isinstance(species_id, bool)
            and species_ids
            and species_id not in species_ids
        ):
            findings.append(
                _finding(
                    "drift.terms.unknown-species",
                    "error",
                    f"Drift term references unknown species {species_id}",
                    "Pick a defined species.",
                    path=path,
                    category="driftTerms",
                )
            )
        subdomain_id = _entry_get(
            entry, "subdomainId", "subdomain_id", "volumeId", "volume_id", "volume"
        )
        if isinstance(subdomain_id, dict):
            subdomain_id = _entry_get(subdomain_id, "id")
        if (
            isinstance(subdomain_id, int)
            and not isinstance(subdomain_id, bool)
            and volume_ids
            and subdomain_id not in volume_ids
        ):
            findings.append(
                _finding(
                    "drift.terms.unknown-volume",
                    "error",
                    f"Drift term references unknown volume {subdomain_id}",
                    "Pick a defined volume subdomain.",
                    path=path,
                    category="driftTerms",
                )
            )
        if "soret" in kind:
            q_star = _entry_get(entry, "Q_star", "qStar", "q_star", "qstar")
            if q_star is None:
                findings.append(
                    _finding(
                        "drift.terms.missing-q-star",
                        "error",
                        "SoretTerm requires Q_star (heat of transport in eV)",
                        "Provide Q_star in eV.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif _is_number(q_star) and float(q_star) == 0:  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "drift.terms.zero-velocity",
                        "warning",
                        "SoretTerm has zero drift velocity (Q_star = 0)",
                        "Use a non-zero heat of transport.",
                        path=path,
                        category="driftTerms",
                    )
                )
            if temperature_is_constant:
                findings.append(
                    _finding(
                        "drift.terms.uniform-temperature",
                        "warning",
                        "SoretTerm vanishes when the temperature is spatially uniform, so grad(T) is zero",
                        "Give the temperature as a function of x, or couple a heat problem.",
                        path=path,
                        category="driftTerms",
                    )
                )
        elif "electromigration" in kind:
            charge = _entry_get(entry, "charge", "z")
            if charge is None:
                findings.append(
                    _finding(
                        "drift.terms.missing-charge",
                        "error",
                        "ElectromigrationTerm requires a charge number z",
                        "Provide z (+1 for a proton, -1 for an electron).",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif _is_number(charge) and float(charge) == 0:  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "drift.terms.zero-velocity",
                        "warning",
                        "ElectromigrationTerm has zero drift velocity (charge = 0)",
                        "Use a non-zero charge number.",
                        path=path,
                        category="driftTerms",
                    )
                )
            potential = _entry_get(entry, "potential", "phi", "varphi")
            if potential is None:
                findings.append(
                    _finding(
                        "drift.terms.missing-potential",
                        "error",
                        "ElectromigrationTerm requires a potential in volts",
                        "Provide the electric potential in V.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif _is_number(potential):
                findings.append(
                    _finding(
                        "drift.terms.uniform-potential",
                        "warning",
                        "ElectromigrationTerm vanishes when the potential is spatially uniform, so grad(phi) is zero",
                        "Give the potential as a function of x.",
                        path=path,
                        category="driftTerms",
                    )
                )
        elif "stress" in kind:
            partial_molar_volume = _entry_get(
                entry, "partialMolarVolume", "partial_molar_volume", "V_H", "v_h"
            )
            if partial_molar_volume is None:
                findings.append(
                    _finding(
                        "missing-partial-molar-volume",
                        "error",
                        "StressDriftTerm requires the partial molar volume V_H (m3/mol)",
                        "Provide V_H in m3/mol (for example 2.0e-6 for hydrogen in iron).",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif not _stress_field_ok(partial_molar_volume):
                findings.append(
                    _finding(
                        "invalid-partial-molar-volume",
                        "error",
                        "StressDriftTerm has an invalid partial molar volume V_H",
                        "Use a finite V_H in m3/mol or a callable of x, t, and/or T.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif _is_number(partial_molar_volume) and float(partial_molar_volume) == 0:  # type: ignore[arg-type]
                findings.append(
                    _finding(
                        "zero-velocity",
                        "warning",
                        "StressDriftTerm has zero drift velocity (V_H = 0)",
                        "Use a non-zero partial molar volume.",
                        path=path,
                        category="driftTerms",
                    )
                )
            hydrostatic_stress = _entry_get(
                entry, "hydrostaticStress", "hydrostatic_stress", "sigma_h", "sigmaH"
            )
            if hydrostatic_stress is None:
                findings.append(
                    _finding(
                        "missing-hydrostatic-stress",
                        "error",
                        "StressDriftTerm requires the hydrostatic stress sigma_h (Pa)",
                        "Provide sigma_h in Pa, positive in tension, from a mechanics solve or a callable.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif not _stress_field_ok(hydrostatic_stress):
                findings.append(
                    _finding(
                        "invalid-hydrostatic-stress",
                        "error",
                        "StressDriftTerm has an invalid hydrostatic stress sigma_h",
                        "Use a finite sigma_h in Pa or a callable of x, t, and/or T.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif _stress_is_uniform(hydrostatic_stress):
                findings.append(
                    _finding(
                        "uniform-stress",
                        "warning",
                        "StressDriftTerm has no stress gradient (sigma_h is spatially uniform); "
                        "the term is inert",
                        "Give sigma_h as a function of x, or pass the hydrostatic part of a "
                        "mechanics stress field.",
                        path=path,
                        category="driftTerms",
                    )
                )
        elif "advection" in kind:
            velocity = _entry_get(entry, "velocity", "velocityField", "velocity_field", "vel")
            if velocity is None:
                findings.append(
                    _finding(
                        "drift.terms.missing-velocity",
                        "error",
                        "AdvectionTerm requires a velocity field (fem.Function or callable(t))",
                        "Upload a fem.Function velocity field or give a callable of t.",
                        path=path,
                        category="driftTerms",
                    )
                )
            elif isinstance(velocity, dict):
                kind_value = _entry_get(velocity, "kind", "type", "source")
                if kind_value is not None and str(kind_value).lower() == "expression":
                    _check_spatial_velocity_expression(velocity, path, mesh_dimension, findings)
                elif kind_value is not None and "fem" in str(kind_value).lower():
                    checkpoint = _entry_get(velocity, "checkpoint")
                    if checkpoint is not None:
                        _check_checkpoint_import(
                            checkpoint,
                            findings,
                            path,
                            "driftTerms",
                            require_name=True,
                        )
                        if isinstance(checkpoint, dict):
                            mesh_entries = _entries(state, "mesh")
                            first_mesh_id = (
                                _entry_get(mesh_entries[0], "id") if mesh_entries else None
                            )
                            checkpoint_mesh_id = _entry_get(checkpoint, "meshId", "mesh_id")
                            if (
                                isinstance(first_mesh_id, int)
                                and isinstance(checkpoint_mesh_id, int)
                                and not isinstance(checkpoint_mesh_id, bool)
                                and checkpoint_mesh_id != first_mesh_id
                            ):
                                findings.append(
                                    _finding(
                                        "velocity-checkpoint-mesh",
                                        "error",
                                        "Uploaded velocity checkpoints must be on the model mesh",
                                        "Velocity fields are not interpolated across meshes; upload a checkpoint on the model mesh.",
                                        path=path,
                                        category="driftTerms",
                                    )
                                )
                    else:
                        filename = _entry_get(velocity, "filename", "file", "path")
                        if not isinstance(filename, str) or not filename.strip():
                            findings.append(
                                _finding(
                                    "drift.terms.missing-velocity-file",
                                    "error",
                                    "fem.Function velocity requires a file",
                                    "Upload the fem.Function velocity field.",
                                    path=path,
                                    category="driftTerms",
                                )
                            )
                else:
                    args = _descriptor_args(velocity)
                    expr = _descriptor_expression(velocity)
                    if args is not None and args != ["t"]:
                        findings.append(
                            _finding(
                                "drift.terms.invalid-callable",
                                "error",
                                "velocity function can only be a function of time arg t",
                                "Use exactly callable(t); x-bearing velocity callables are not allowed.",
                                path=path,
                                category="driftTerms",
                            )
                        )
                    elif args is None and expr is not None and re.search(r"\bx\b", expr):
                        findings.append(
                            _finding(
                                "drift.terms.invalid-callable",
                                "error",
                                "velocity function can only be a function of time arg t",
                                "Use exactly callable(t); x-bearing velocity callables are not allowed.",
                                path=path,
                                category="driftTerms",
                            )
                        )
            magnitude = _entry_get(entry, "velocityMagnitude", "velocity_magnitude", "magnitude")
            if _is_number(magnitude):
                if float(magnitude) == 0:  # type: ignore[arg-type]
                    findings.append(
                        _finding(
                            "drift.terms.zero-velocity",
                            "warning",
                            "AdvectionTerm has zero drift velocity",
                            "Use a non-zero velocity magnitude.",
                            path=path,
                            category="driftTerms",
                        )
                    )
                elif spacing is not None and diffusion is not None and diffusion > 0:
                    pe = (float(magnitude) * spacing) / diffusion  # type: ignore[arg-type]
                    if pe > 1:
                        findings.append(
                            _finding(
                                "drift.terms.high-peclet",
                                "warning",
                                f"Cell Peclet Pe = |v|h/D is {pe:.2g}; high Pe oscillates, refine the mesh",
                                "Refine the mesh where velocity is large.",
                                path=path,
                                category="driftTerms",
                            )
                        )
        else:
            findings.append(
                _finding(
                    "drift.terms.unsupported-kind",
                    "error",
                    f"Drift term kind {kind_raw!r} is not supported; use soret, electromigration, or advection",
                    "Use a supported drift term kind.",
                    path=path,
                    category="driftTerms",
                )
            )
    boundaries = _entries(state, "boundaryConditions", "boundary_conditions")
    has_outflow = False
    for entry in boundaries:
        kind_value = str(_entry_get(entry, "kind", "type", "class") or "").lower().replace("_", "-")
        if "outflow" in kind_value:
            has_outflow = True
    if not has_outflow:
        findings.append(
            _finding(
                "boundaryConditions.missing-outflow",
                "warning",
                "OutflowBC keeps a drift outlet open; an untagged outlet is a closed end",
                "Add an OutflowBC on the outlet surface that carries the species out.",
                path="boundaryConditions",
                category="boundaryConditions",
            )
        )


def _check_checkpoint_import(
    checkpoint: Any,
    findings: list[dict[str, Any]],
    path: str,
    category: str,
    source_format: Any = None,
    require_name: bool = False,
) -> None:
    if not isinstance(checkpoint, dict):
        return
    filename = _entry_get(checkpoint, "filename", "file")
    if not isinstance(filename, str) or not filename.strip():
        findings.append(
            _finding(
                "checkpoint.missing-file",
                "error",
                "Checkpoint import requires a filename",
                "Pick a checkpoint file (.bp or .h5).",
                path=path,
                category=category,
            )
        )
        return
    name = _entry_get(checkpoint, "name", "functionName", "function_name")
    if require_name and (not isinstance(name, str) or not name.strip()):
        findings.append(
            _finding(
                "checkpoint.missing-name",
                "error",
                "Checkpoint import requires the stored function name",
                "Use the name the checkpoint function was written with.",
                path=path,
                category=category,
            )
        )
    fmt = str(source_format).lower().strip() if isinstance(source_format, str) else ""
    lowered = filename.strip().lower()
    if fmt in VISUALISATION_FORMATS or lowered.endswith((".xdmf", ".vtkhdf", ".vtx")):
        findings.append(
            _finding(
                "checkpoint.viz-format",
                "error",
                "Visualisation formats cannot be read back: they store values interpolated onto mesh nodes, not a dofmap; "
                "write a checkpoint export with format='checkpoint' instead",
                "Use a checkpoint export (.bp or .h5), not a visualisation file.",
                path=path,
                category=category,
            )
        )
        return
    if not lowered.endswith((".bp", ".h5")):
        findings.append(
            _finding(
                "invalid-checkpoint-file",
                "error",
                "Checkpoint import does not point at a .bp or .h5 file",
                "Use the checkpoint file written by a format='checkpoint' export (.bp or .h5).",
                path=path,
                category=category,
            )
        )
    name = _entry_get(checkpoint, "name")
    if require_name and (not isinstance(name, str) or not name.strip()):
        findings.append(
            _finding(
                "missing-checkpoint-name",
                "error",
                "Checkpoint import requires the stored function name",
                "Enter the name the function was written under "
                "(the species name for concentration restarts).",
                path=f"{path}.name",
                category=category,
            )
        )
    backend = _entry_get(checkpoint, "backend")
    if backend is not None and str(backend).lower() not in CHECKPOINT_BACKENDS:
        findings.append(
            _finding(
                "checkpoint.backend",
                "error",
                f"Unknown backend {backend!r}, expected one of ['adios2', 'h5py']",
                "Use adios2 (.bp) or h5py (.h5).",
                path=path,
                category=category,
            )
        )
    else:
        inferred = (
            "adios2" if lowered.endswith(".bp") else "h5py" if lowered.endswith(".h5") else None
        )
        if backend is not None and inferred is not None and str(backend).lower() != inferred:
            findings.append(
                _finding(
                    "checkpoint-backend-mismatch",
                    "error",
                    f"Checkpoint backend {str(backend)!r} does not match a "
                    f"{'.h5' if inferred == 'h5py' else '.bp'} file",
                    f"Use {inferred} for this file, or change the filename extension.",
                    path=f"{path}.backend",
                    category=category,
                )
            )
    timestamp = _entry_get(checkpoint, "timestamp")
    if timestamp is not None and (
        not _is_number(timestamp) or float(timestamp) < 0  # type: ignore[arg-type]
    ):
        findings.append(
            _finding(
                "invalid-checkpoint-timestamp",
                "error",
                "Checkpoint timestamp must be a finite non-negative number of seconds",
                "Use a finite timestamp in seconds (>= 0).",
                path=f"{path}.timestamp",
                category=category,
            )
        )
    order = _entry_get(checkpoint, "order")
    if order is not None and (not isinstance(order, int) or isinstance(order, bool) or order < 0):
        findings.append(
            _finding(
                "checkpoint.order",
                "error",
                "Checkpoint function-space order must be a non-negative integer",
                "Use the order the checkpoint was written with.",
                path=path,
                category=category,
            )
        )
    family = _entry_get(checkpoint, "family")
    if family is not None and (not isinstance(family, str) or not family.strip()):
        findings.append(
            _finding(
                "checkpoint.family",
                "error",
                "Checkpoint function-space family must be a non-empty string",
                "Use the family the checkpoint was written with (P by default).",
                path=path,
                category=category,
            )
        )


def _check_checkpoints(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    for idx, entry in enumerate(_entries(state, "temperature")):
        kind_raw = _entry_get(entry, "kind", "type", "class")
        if str(kind_raw).lower() != "checkpoint":
            continue
        path = f"temperature[{idx}]"
        filename = _entry_get(entry, "file", "filename")
        source_format = _entry_get(
            entry, "checkpointSourceFormat", "checkpoint_source_format", "format", "sourceFormat"
        )
        checkpoint = {
            "filename": filename if isinstance(filename, str) else "",
            "name": _entry_get(entry, "checkpointName", "checkpoint_name", default="f"),
            "timestamp": _entry_get(entry, "checkpointTimestamp", "checkpoint_timestamp"),
            "backend": _entry_get(entry, "checkpointBackend", "checkpoint_backend", "backend"),
            "family": _entry_get(entry, "checkpointFamily", "checkpoint_family", "family"),
            "order": _entry_get(entry, "checkpointOrder", "checkpoint_order", "order"),
        }
        _check_checkpoint_import(checkpoint, findings, path, "temperature", source_format)
    for idx, entry in enumerate(_entries(state, "initialConditions", "initial_conditions")):
        checkpoint = _entry_get(entry, "checkpoint")
        if checkpoint is None:
            continue
        _check_checkpoint_import(
            checkpoint,
            findings,
            f"initialConditions[{idx}]",
            "initialConditions",
            require_name=True,
        )
    for idx, entry in enumerate(_entries(state, "sources", "source")):
        checkpoint = _entry_get(entry, "checkpoint")
        if checkpoint is None:
            continue
        _check_checkpoint_import(
            checkpoint,
            findings,
            f"sources[{idx}]",
            "sources",
            require_name=True,
        )


def _is_absolute_project_path(value: str) -> bool:
    """Return True when a persisted project path is absolute."""
    return (
        value.startswith("/") or value.startswith("\\") or bool(re.match(r"^[A-Za-z]:[\\/]", value))
    )


def _material_diffusion_value(
    material: dict[str, Any], aliases: tuple[str, ...], species_name: Any
) -> float | None:
    """Read one Arrhenius diffusion value (scalar material or per-species map)."""
    value = _material_field(material, *aliases)
    if _is_number(value):
        return float(value)  # type: ignore[arg-type]
    if isinstance(value, dict) and isinstance(species_name, str):
        entry = value.get(species_name)
        if _is_number(entry):
            return float(entry)  # type: ignore[arg-type]
    return None


def _material_volume_ids(state: dict[str, Any], material: dict[str, Any]) -> set[int]:
    """Volume subdomain ids a material is bound to."""
    volumes, _surfaces = _collect_subdomains(state)
    material_id = _id_of(material)
    material_name = _entry_get(material, "name")
    ids: set[int] = set()
    for volume in volumes:
        if _entry_get(volume, "dim") is not None:
            continue
        volume_id = _id_of(volume)
        if volume_id is None:
            continue
        bound_by_id = (
            material_id is not None
            and _entry_get(volume, "materialId", "material_id") == material_id
        )
        bound_by_name = (
            _entry_get(volume, "materialId", "material_id") is None
            and isinstance(material_name, str)
            and material_name.strip() != ""
            and _entry_get(volume, "material") == material_name
        )
        if bound_by_id or bound_by_name:
            ids.add(volume_id)
    return ids


def _material_mobile_species(
    state: dict[str, Any], material: dict[str, Any]
) -> list[dict[str, Any]]:
    """Mobile species that resolve to a material (validator parity)."""
    mobile = [entry for entry in _entries(state, "species") if entry.get("mobile") is True]
    volume_ids = _material_volume_ids(state, material)
    if not _is_discontinuous_intent(state) or not volume_ids:
        return mobile
    applicable: list[dict[str, Any]] = []
    for species in mobile:
        subs = species.get("subdomains")
        if not isinstance(subs, list) or not subs:
            applicable.append(species)
        elif any(isinstance(sid, int) and sid in volume_ids for sid in subs):
            applicable.append(species)
    return applicable


def _cfd_species_by_id(state: dict[str, Any], species_id: Any) -> dict[str, Any] | None:
    if not isinstance(species_id, int) or isinstance(species_id, bool):
        return None
    for species in _entries(state, "species"):
        if _id_of(species) == species_id:
            return species
    return None


def _push_cfd_issue(
    findings: list[dict[str, Any]],
    category: str,
    code: str,
    path: str,
    message: str,
    fix: str,
) -> None:
    findings.append(_finding(code, "error", message, fix, path=path, category=category))


def _check_cfd_diffusivity(
    state: dict[str, Any], entry: dict[str, Any], cfd_path: str, findings: list[dict[str, Any]]
) -> None:
    """Validate one CFD diffusivity mapping."""
    diffusivity = entry.get("diffusivity")
    if not isinstance(diffusivity, dict):
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.invalid-diffusivity",
            f"{cfd_path}.diffusivity",
            "The CFD diffusivity mapping is missing.",
            "Re-import the case and select a material, a mobile species, and the diffusivity options.",
        )
        return
    material_id = diffusivity.get("materialId", diffusivity.get("material_id"))
    material = None
    if isinstance(material_id, int) and not isinstance(material_id, bool):
        material = next(
            (item for item in _entries(state, "materials") if _id_of(item) == material_id),
            None,
        )
    species_id = diffusivity.get("speciesId", diffusivity.get("species_id"))
    species = _cfd_species_by_id(state, species_id)
    if material is None:
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.material-species",
            f"{cfd_path}.diffusivity.materialId",
            f"The CFD diffusivity references unknown material {material_id!s}.",
            "Pick a defined material.",
        )
    if species is None:
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.material-species",
            f"{cfd_path}.diffusivity.speciesId",
            f"The CFD diffusivity references unknown species {species_id!s}.",
            "Pick a defined species.",
        )
    elif species.get("mobile") is not True:
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.material-species",
            f"{cfd_path}.diffusivity.speciesId",
            f"The CFD diffusivity species '{species.get('name', '?')}' is not mobile.",
            "Pick a mobile species.",
        )
    if material is not None and species is not None and species.get("mobile") is True:
        applicable = _material_mobile_species(state, material)
        if len(applicable) > 1:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.multiple-mobile-species",
                f"{cfd_path}.diffusivity.speciesId",
                f"Material '{material.get('name', '?')}' carries {len(applicable)} mobile species; "
                "the CFD diffusivity is single-species.",
                "Restrict the material to one mobile species, or split it per species.",
            )
        elif not applicable:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                f"{cfd_path}.diffusivity.materialId",
                f"Material '{material.get('name', '?')}' carries no mobile species.",
                "Bind a mobile species to the material volumes.",
            )
        elif _id_of(applicable[0]) != _id_of(species):
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                f"{cfd_path}.diffusivity.speciesId",
                f"Species '{species.get('name', '?')}' is not the mobile species of "
                f"material '{material.get('name', '?')}'.",
                "Pick the mobile species bound to the material.",
            )
        species_name = species.get("name")
        if (
            _material_diffusion_value(material, _D0_ALIASES, species_name) is None
            or _material_diffusion_value(material, _ED_ALIASES, species_name) is None
        ):
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.invalid-diffusivity",
                f"{cfd_path}.diffusivity.materialId",
                f"Material '{material.get('name', '?')}' has no D_0/E_D for species "
                f"'{species.get('name', '?')}'.",
                "Complete the Arrhenius pair before computing the CFD diffusivity.",
            )
    schmidt = diffusivity.get("turbulentSchmidtNumber", diffusivity.get("turbulent_schmidt_number"))
    if not _is_number(schmidt) or float(schmidt) <= 0:  # type: ignore[arg-type]
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.invalid-diffusivity",
            f"{cfd_path}.diffusivity.turbulentSchmidtNumber",
            "The turbulent Schmidt number must be a finite number > 0.",
            "Use a positive Sc_t (0.5 is a common starting point).",
        )
    delta = diffusivity.get("stabilizationDelta", diffusivity.get("stabilization_delta"))
    if not _is_number(delta) or float(delta) < 0:  # type: ignore[arg-type]
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.invalid-diffusivity",
            f"{cfd_path}.diffusivity.stabilizationDelta",
            "The stabilization delta must be a finite number >= 0.",
            "Use a non-negative delta, or disable the stabilization term.",
        )
    include = diffusivity.get("includeStabilization", diffusivity.get("include_stabilization"))
    if not isinstance(include, bool):
        _push_cfd_issue(
            findings,
            "materials",
            "cfd.invalid-diffusivity",
            f"{cfd_path}.diffusivity.includeStabilization",
            "includeStabilization must be a boolean.",
            "Set includeStabilization to true or false.",
        )


def _check_cfd_mesh_wiring(
    state: dict[str, Any], entry: dict[str, Any], cfd_path: str, findings: list[dict[str, Any]]
) -> None:
    """Validate the mesh wiring an imported CFD case requires."""
    meshes = _collect_meshes(state)
    if not meshes:
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.missing-path",
            f"{cfd_path}.meshFile",
            "The CFD import is not attached to a mesh; mesh[0] is missing.",
            "Re-import the CFD case so it writes and attaches its XDMF volume/facet pair.",
        )
        return
    if len(meshes) > 1:
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.mesh-mismatch",
            "mesh",
            f"The CFD import owns the only mesh, but the case holds {len(meshes)} mesh entries.",
            "Keep the imported XDMF mesh as the single mesh entry.",
        )
    mesh = meshes[0]
    mesh_kind = str(_entry_get(mesh, "kind", "type", "class") or "").lower()
    if mesh_kind not in ("xdmf", "meshfromxdmf", "mesh_from_xdmf"):
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.mesh-mismatch",
            "mesh.0",
            "Mesh 0 must be the imported XDMF mesh.",
            "Attach the XDMF volume/facet pair written by the CFD import.",
        )
    else:
        mesh_file = entry.get("meshFile", entry.get("mesh_file"))
        facet_file = entry.get("facetFile", entry.get("facet_file"))
        if (
            isinstance(mesh_file, str)
            and mesh_file.strip()
            and _entry_get(mesh, "volumeFile", "volume_file") != mesh_file
        ):
            _push_cfd_issue(
                findings,
                "mesh",
                "cfd.mesh-mismatch",
                f"{cfd_path}.meshFile",
                f"Mesh 0 uses volume file '{_entry_get(mesh, 'volumeFile', 'volume_file') or ''}' "
                f"instead of the imported '{mesh_file}'.",
                "Re-import the case or restore the imported XDMF volume file.",
            )
        if (
            isinstance(facet_file, str)
            and facet_file.strip()
            and _entry_get(mesh, "facetFile", "facet_file") != facet_file
        ):
            _push_cfd_issue(
                findings,
                "mesh",
                "cfd.mesh-mismatch",
                f"{cfd_path}.facetFile",
                f"Mesh 0 uses facet file '{_entry_get(mesh, 'facetFile', 'facet_file') or ''}' "
                f"instead of the imported '{facet_file}'.",
                "Re-import the case or restore the imported XDMF facet file.",
            )
    volumes, surfaces = _collect_subdomains(state)
    bulk_volume_ids = {
        _id_of(item)
        for item in volumes
        if _entry_get(item, "dim") is None and _id_of(item) is not None
    }
    surface_ids = {
        _id_of(item)
        for item in surfaces
        if _entry_get(item, "dim") is None and _id_of(item) is not None
    }
    if 1 not in bulk_volume_ids:
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.mesh-mismatch",
            "subdomains",
            "The CFD import expects volume subdomain 1 (the imported volume tag).",
            "Re-import the case so the volume tag and its subdomain are created together.",
        )
    patches = entry.get("patches")
    if isinstance(patches, list):
        for patch in patches:
            if not isinstance(patch, dict):
                continue
            tag = patch.get("tag")
            if not isinstance(tag, int) or isinstance(tag, bool) or tag <= 0:
                continue
            if tag not in surface_ids:
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.mesh-mismatch",
                    f"{cfd_path}.patches.{tag}",
                    f"Patch '{patch.get('name', tag)}' has tag {tag}, but no surface subdomain uses it.",
                    "Re-import the case so every patch tag becomes a surface subdomain.",
                )


def _check_cfd_source(
    state: dict[str, Any], entry: dict[str, Any], cfd_path: str, findings: list[dict[str, Any]]
) -> None:
    """Validate the optional CFD source mapping."""
    source = entry.get("source")
    if source is None:
        return
    if not isinstance(source, dict):
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source",
            "The CFD source mapping is not an object.",
            "Re-import the case with a source field or clear the source.",
        )
        return
    kind = source.get("kind")
    if kind not in ("particle", "heat"):
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source.kind",
            f"The CFD source kind '{kind!s}' is not supported.",
            "Use 'particle' or 'heat'.",
        )
    name = source.get("name")
    if not isinstance(name, str) or not name.strip():
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source.name",
            "The CFD source has no checkpoint name.",
            "Give the source a stored checkpoint name.",
        )
    unit = source.get("unit")
    if not isinstance(unit, str) or not unit.strip():
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source.unit",
            "The CFD source has no unit.",
            "Give the source its target unit (for example 1/m^3/s or W/m^3).",
        )
    scale = source.get("scale")
    if not _is_number(scale) or float(scale) <= 0:  # type: ignore[arg-type]
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source.scale",
            "The CFD source scale must be a finite number > 0.",
            "Use a positive multiplier from the case field to the target unit.",
        )
    volumes, _surfaces = _collect_subdomains(state)
    volume_ids = {_id_of(item) for item in volumes if _id_of(item) is not None}
    volume_id = source.get("volumeId", source.get("volume_id"))
    if not isinstance(volume_id, int) or isinstance(volume_id, bool) or volume_id not in volume_ids:
        _push_cfd_issue(
            findings,
            "sources",
            "cfd.invalid-source",
            f"{cfd_path}.source.volumeId",
            f"The CFD source references unknown volume {volume_id!s}.",
            "Pick a defined volume subdomain.",
        )
    if kind == "particle":
        species_id = source.get("speciesId", source.get("species_id"))
        species = _cfd_species_by_id(state, species_id)
        if species is None or species.get("mobile") is not True:
            _push_cfd_issue(
                findings,
                "sources",
                "cfd.material-species",
                f"{cfd_path}.source.speciesId",
                f"The particle CFD source references unknown or immobile species {species_id!s}.",
                "Pick a defined mobile species.",
            )


def _check_cfd_entry(
    state: dict[str, Any], entry: dict[str, Any], findings: list[dict[str, Any]]
) -> None:
    """Validate one CFD import entry (paths, fields, source, diffusivity, patches, mesh)."""
    cfd_path = f"cfd.{_id_of(entry) if _id_of(entry) is not None else '?'}"
    for field, label in (
        ("casePath", "Case path"),
        ("meshFile", "Mesh file"),
        ("facetFile", "Facet file"),
        ("checkpointFile", "Checkpoint file"),
    ):
        value = entry.get(field)
        if not isinstance(value, str) or not value.strip():
            _push_cfd_issue(
                findings,
                "mesh",
                "cfd.missing-path",
                f"{cfd_path}.{field}",
                f"{label} is missing.",
                "Re-import the CFD case; every path is stored project-relative.",
            )
        elif _is_absolute_project_path(value.strip()):
            _push_cfd_issue(
                findings,
                "mesh",
                "cfd.missing-path",
                f"{cfd_path}.{field}",
                f"{label} '{value}' is absolute; project files store project-relative paths.",
                "Re-import the case from inside the project so the path is project-relative.",
            )
    source_time = entry.get("sourceTime", entry.get("source_time"))
    if not _is_number(source_time) or float(source_time) < 0:  # type: ignore[arg-type]
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.invalid-source-time",
            f"{cfd_path}.sourceTime",
            "The CFD source time must be a finite number >= 0.",
            "Pick an available case time (0 or later).",
        )
    cell_type = entry.get("cellType", entry.get("cell_type"))
    if cell_type not in ("hexahedron", "tetrahedron"):
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.invalid-cell-type",
            f"{cfd_path}.cellType",
            f"The CFD mesh cell type '{cell_type!s}' is not supported.",
            "Use a case with a single hexahedron or tetrahedron cell type.",
        )
    cell_count = entry.get("cellCount", entry.get("cell_count"))
    if not isinstance(cell_count, int) or isinstance(cell_count, bool) or cell_count <= 0:
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.invalid-cell-count",
            f"{cfd_path}.cellCount",
            "The CFD mesh cell count must be a positive integer.",
            "Re-import the case so the inspected cell count is stored.",
        )
    fields = entry.get("fields")
    if not isinstance(fields, dict):
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.invalid-fields",
            f"{cfd_path}.fields",
            "The CFD checkpoint field names are missing.",
            "Re-import the case so U, T, nut, and D_eff are mapped.",
        )
    else:
        mismatched: list[str] = []
        if fields.get("velocity") != "U":
            mismatched.append("velocity (expected 'U')")
        if fields.get("temperature") != "T":
            mismatched.append("temperature (expected 'T')")
        if fields.get("turbulentViscosity", fields.get("turbulent_viscosity")) != "nut":
            mismatched.append("turbulentViscosity (expected 'nut')")
        if fields.get("diffusivity") != "D_eff":
            mismatched.append("diffusivity (expected 'D_eff')")
        source_field = fields.get("source")
        if source_field is not None and (
            not isinstance(source_field, str) or not source_field.strip()
        ):
            mismatched.append("source (expected a non-empty checkpoint name)")
        if mismatched:
            _push_cfd_issue(
                findings,
                "mesh",
                "cfd.invalid-fields",
                f"{cfd_path}.fields",
                "The CFD checkpoint field names do not match the import contract: "
                + ", ".join(mismatched)
                + ".",
                "Re-import the case so the checkpoint names are U, T, nut, and D_eff.",
            )
    patches = entry.get("patches")
    if not isinstance(patches, list):
        _push_cfd_issue(
            findings,
            "mesh",
            "cfd.duplicate-patches",
            f"{cfd_path}.patches",
            "The CFD patches must be a list of named patches with unique positive integer tags.",
            "Re-import the case so every boundary patch is recorded once.",
        )
    else:
        names: set[str] = set()
        tags: set[int] = set()
        for patch in patches:
            if not isinstance(patch, dict):
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.duplicate-patches",
                    f"{cfd_path}.patches",
                    "A CFD patch entry is not an object.",
                    "Re-import the case so every patch carries a name, type, and tag.",
                )
                continue
            name = patch.get("name")
            trimmed = name.strip() if isinstance(name, str) else ""
            if not trimmed:
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.duplicate-patches",
                    f"{cfd_path}.patches",
                    "A CFD patch has no name.",
                    "Re-import the case so every patch is named.",
                )
            elif trimmed in names:
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.duplicate-patches",
                    f"{cfd_path}.patches",
                    f"CFD patch name '{trimmed}' is used more than once.",
                    "Keep each patch name unique.",
                )
            else:
                names.add(trimmed)
            tag = patch.get("tag")
            if not isinstance(tag, int) or isinstance(tag, bool) or tag <= 0:
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.duplicate-patches",
                    f"{cfd_path}.patches",
                    f"CFD patch '{trimmed or '?'}' has an invalid tag '{tag!s}'.",
                    "Use a unique positive integer tag per patch.",
                )
            elif tag in tags:
                _push_cfd_issue(
                    findings,
                    "mesh",
                    "cfd.duplicate-patches",
                    f"{cfd_path}.patches.{tag}",
                    f"CFD patch tag {tag} is used more than once.",
                    "Keep each patch tag unique.",
                )
            else:
                tags.add(tag)
    _check_cfd_source(state, entry, cfd_path, findings)
    _check_cfd_diffusivity(state, entry, cfd_path, findings)
    _check_cfd_mesh_wiring(state, entry, cfd_path, findings)


def _check_cfd_material_overrides(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    """Validate CFD-derived material diffusivity overrides against their import."""
    imports = _entries(state, "cfd")
    for material in _entries(state, "materials"):
        if "diffusivity" not in material:
            continue
        override = material.get("diffusivity")
        material_id = _id_of(material)
        override_path = f"materials.{material_id if material_id is not None else '?'}.diffusivity"
        if not isinstance(override, dict):
            _push_cfd_issue(
                findings,
                "materials",
                "materials.cfd-diffusivity-reference",
                override_path,
                "The material diffusivity override is not an object.",
                "Re-import the CFD case or clear the override.",
            )
            continue
        if override.get("kind") != "checkpoint" or override.get("source") != "cfd":
            _push_cfd_issue(
                findings,
                "materials",
                "materials.cfd-diffusivity-reference",
                override_path,
                "The material diffusivity override must use kind 'checkpoint' and source 'cfd'.",
                "Re-import the CFD case so the override is written with its provenance.",
            )
        import_id = override.get("cfdImportId", override.get("cfd_import_id"))
        cfd = next(
            (entry for entry in imports if _id_of(entry) == import_id),
            None,
        )
        if cfd is None:
            _push_cfd_issue(
                findings,
                "materials",
                "materials.cfd-diffusivity-reference",
                f"{override_path}.cfdImportId",
                f"The material diffusivity override references CFD import {import_id!s}, "
                "which is not in the case.",
                "Re-import the CFD case, or remove the override.",
            )
            continue
        override_material = override.get("materialId", override.get("material_id"))
        if override_material != material_id:
            _push_cfd_issue(
                findings,
                "materials",
                "materials.cfd-diffusivity-reference",
                f"{override_path}.materialId",
                f"The material diffusivity override references material {override_material!s} "
                f"but is stored on material {material_id!s}.",
                "Re-import the case so the override matches its host material.",
            )
        species_id = override.get("speciesId", override.get("species_id"))
        selected = _cfd_species_by_id(state, species_id)
        if selected is None:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                f"{override_path}.speciesId",
                f"The material diffusivity override references unknown species {species_id!s}.",
                "Re-import the case with a defined mobile species.",
            )
        elif selected.get("mobile") is not True:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                f"{override_path}.speciesId",
                f"The material diffusivity override species '{selected.get('name', '?')}' is not mobile.",
                "Re-import the case with a mobile species.",
            )
        import_diffusivity = cfd.get("diffusivity")
        if isinstance(import_diffusivity, dict):
            if (
                import_diffusivity.get("materialId", import_diffusivity.get("material_id"))
                != override_material
                or import_diffusivity.get("speciesId", import_diffusivity.get("species_id"))
                != species_id
            ):
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    override_path,
                    "The material diffusivity override does not match the import material/species selection.",
                    "Re-import the case so the override and the import select the same material and species.",
                )
        applicable = _material_mobile_species(state, material)
        if len(applicable) > 1:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.multiple-mobile-species",
                override_path,
                f"Material '{material.get('name', '?')}' carries {len(applicable)} mobile species; "
                "the CFD diffusivity is single-species.",
                "Restrict the material to one mobile species, or split it per species.",
            )
        elif not applicable:
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                override_path,
                f"Material '{material.get('name', '?')}' carries no mobile species.",
                "Bind a mobile species to the material volumes.",
            )
        elif selected is not None and _id_of(applicable[0]) != _id_of(selected):
            _push_cfd_issue(
                findings,
                "materials",
                "cfd.material-species",
                override_path,
                f"Species '{selected.get('name', '?')}' is not the mobile species of "
                f"material '{material.get('name', '?')}'.",
                "Re-import the case with the mobile species bound to the material.",
            )
        checkpoint = override.get("checkpoint")
        if not isinstance(checkpoint, dict):
            _push_cfd_issue(
                findings,
                "materials",
                "materials.cfd-diffusivity-reference",
                f"{override_path}.checkpoint",
                "The material diffusivity override has no checkpoint descriptor.",
                "Re-import the CFD case so the D_eff checkpoint is recorded.",
            )
        else:
            if checkpoint.get("name") != "D_eff":
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    f"{override_path}.checkpoint.name",
                    f"The material diffusivity checkpoint name '{checkpoint.get('name')!s}' must be 'D_eff'.",
                    "Write the CFD diffusivity field as D_eff.",
                )
            if checkpoint.get("timestamp") != 0:
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    f"{override_path}.checkpoint.timestamp",
                    f"The material diffusivity checkpoint timestamp '{checkpoint.get('timestamp')!s}' must be 0.",
                    "Write the frozen CFD snapshot at timestamp 0.",
                )
            if checkpoint.get("backend") != "h5py":
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    f"{override_path}.checkpoint.backend",
                    f"The material diffusivity checkpoint backend '{checkpoint.get('backend')!s}' must be 'h5py'.",
                    "Write the CFD field checkpoint as HDF5 (h5py).",
                )
            filename = checkpoint.get("filename")
            if not isinstance(filename, str) or not filename.strip():
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    f"{override_path}.checkpoint.filename",
                    "The material diffusivity checkpoint has no filename.",
                    "Re-import the CFD case so the checkpoint file is recorded.",
                )
        if selected is not None and selected.get("mobile") is True:
            species_name = selected.get("name")
            if (
                _material_diffusion_value(material, _D0_ALIASES, species_name) is None
                or _material_diffusion_value(material, _ED_ALIASES, species_name) is None
            ):
                _push_cfd_issue(
                    findings,
                    "materials",
                    "materials.cfd-diffusivity-reference",
                    override_path,
                    f"Material '{material.get('name', '?')}' lost its D_0/E_D for species "
                    f"'{selected.get('name', '?')}'; the CFD import keeps them for the D_eff "
                    "calculation and provenance.",
                    "Restore the Arrhenius pair on the material.",
                )


def _check_cfd(state: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    """Validate the optional CFD import collection and material overrides."""
    if "cfd" not in state:
        _check_cfd_material_overrides(state, findings)
        return
    raw = state.get("cfd")
    if raw is None:
        _check_cfd_material_overrides(state, findings)
        return
    if not isinstance(raw, list):
        findings.append(
            _finding(
                "invalid-collection",
                "error",
                "Section 'cfd' must be an array.",
                "Repair the project file or clear the CFD import.",
                path="cfd",
                category="general",
            )
        )
        return
    if len(raw) > 1:
        _push_cfd_issue(
            findings,
            "general",
            "cfd.multiple-imports",
            "cfd",
            f"The case holds {len(raw)} CFD imports; a case imports at most one.",
            "Remove the extra imports; re-importing updates the existing entry.",
        )
    if raw:
        entry = raw[0]
        if not isinstance(entry, dict):
            _push_cfd_issue(
                findings,
                "general",
                "cfd.invalid-fields",
                "cfd.0",
                "The first CFD import entry is not an object.",
                "Repair the project file or clear the CFD import.",
            )
        else:
            _check_cfd_entry(state, entry, findings)
    _check_cfd_material_overrides(state, findings)


def _validate_state(state: Any) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    if not isinstance(state, dict):
        findings.append(
            _finding(
                "state.shape",
                "error",
                "Case state must be a JSON object.",
                "Provide the .nuke-festim project state object.",
                path="state",
                category="general",
            )
        )
        return findings
    _check_zero_and_duplicate_ids(state, findings)
    _check_mesh_and_tiling(state, findings)
    _check_locators(state, findings)
    _check_region_links(state, findings)
    _check_materials(state, findings)
    _check_cfd(state, findings)
    _check_species_and_sources(state, findings)
    _check_problem_selection(state, findings)
    _check_enclosures(state, findings)
    _check_interfaces(state, findings)
    _check_manifolds_and_mixed(state, findings)
    _check_boundary_conditions(state, findings)
    _check_drift_terms(state, findings)
    _check_checkpoints(state, findings)
    _check_exports(state, findings)
    _check_heat_and_coupled(state, findings)
    _check_settings_and_scope(state, findings)
    return findings


def _structural_findings(state: Any) -> list[dict[str, Any]]:
    """Return structural findings for a case state (no solver needed)."""
    return _validate_state(state)


def _resolve_state(request: dict[str, Any]) -> tuple[Any, str | None]:
    """Resolve ``state`` from the request without touching solver deps.

    Cheap shape checks (key presence, referenced file presence) run here so
    minimal-profile failures never depend on the solver stack.
    """
    if "state" in request:
        return request.get("state"), None
    for key in ("stateFile", "statePath", "state_file", "file", "path"):
        raw = request.get(key)
        if isinstance(raw, str) and raw:
            candidate = Path(raw).expanduser()
            if not candidate.is_file():
                return None, f"State file not found: {raw}"
            try:
                return json.loads(candidate.read_text(encoding="utf-8")), None
            except Exception as exc:  # noqa: BLE001
                return None, f"Could not read state file: {exc}"
    return None, "Request must include a 'state' object."


def validate_case(request: dict[str, Any]) -> dict[str, Any]:
    """Validate a case state structurally (no solver execution)."""
    state, error = _resolve_state(request)
    if error is not None:
        return {
            "success": False,
            "error": error,
            "findings": [_finding("state.missing", "error", error, "Provide the state object.")],
        }
    _print_progress("Validating FESTIM case state")
    findings = _validate_state(state)
    success = all(finding.get("severity") != "error" for finding in findings)
    return {"success": success, "valid": success, "findings": findings}


# ---------------------------------------------------------------------------
# Model script generation (1D permeation shape)
# ---------------------------------------------------------------------------


def _format_list(numbers: list[float]) -> str:
    return "[" + ", ".join(repr(number) for number in numbers) + "]"


def _stepsize_milestones(settings: dict[str, Any], exports: list[Any]) -> list[float]:
    """Sorted, unique milestones: authored times plus adaptive export times.

    Mirrors the TypeScript ``mergeFestimMilestones`` helper. Export ``times``
    register as milestones only when the controller is adaptive, because
    ``F.Stepsize`` refuses milestones without both growth and cutback factors.
    """
    stepsize = _entry_get(settings, "stepsize", "stepSize", "step_size")
    values: list[float] = []
    if isinstance(stepsize, dict):
        authored = _entry_get(stepsize, "milestones")
        if isinstance(authored, list):
            values.extend(authored)
        growth = _entry_get(stepsize, "growthFactor", "growth_factor")
        cutback = _entry_get(stepsize, "cutbackFactor", "cutback_factor")
        if _is_number(growth) and _is_number(cutback):
            for entry in exports:
                times = _entry_get(entry, "times")
                if isinstance(times, list):
                    values.extend(times)
    unique: set[float] = set()
    for value in values:
        if (
            _is_number(value)
            and math.isfinite(float(value))  # type: ignore[arg-type]
            and float(value) > 0  # type: ignore[arg-type]
        ):
            unique.add(float(value))  # type: ignore[arg-type]
    return sorted(unique)


def _tolerance_to_python(value: Any, fallback: str) -> str:
    """Format an atol/rtol value; numeric values keep their existing repr."""
    if _is_number(value):
        return repr(value)
    if value is None:
        return fallback
    return _value_to_python(value, default_args="t")


def _sanitize_var(name: str, fallback: str) -> str:
    if name and name.isidentifier() and not keyword.iskeyword(name):
        return name
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", name or "")
    if cleaned and cleaned.isidentifier() and not keyword.iskeyword(cleaned):
        return cleaned
    return fallback


def _parse_constant_vector_literal(expr: Any) -> list[float] | None:
    """Parse a constant numeric vector literal (``[0.001, 0.0]``).

    FESTIM's ``VelocityField`` accepts a ``fem.Function`` or a ``callable(t)``
    that returns one, not a bare vector. The generators turn a literal vector
    into a function on the problem mesh; any other expression stays with the
    author.
    """
    if not isinstance(expr, str):
        return None
    text = expr.strip()
    if not (text.startswith("[") and text.endswith("]")):
        return None
    components = [part.strip() for part in text[1:-1].split(",")]
    if len(components) < 2 or len(components) > 3 or any(not part for part in components):
        return None
    try:
        values = [float(part) for part in components]
    except ValueError:
        return None
    return values if all(math.isfinite(value) for value in values) else None


_CONSTANT_VELOCITY_HELPER = "_festim_constant_velocity"


def _constant_velocity_helper_lines() -> list[str]:
    """Emit the shared constant-vector velocity helper (once per script)."""
    return [
        "# Constant vector velocity: build the fem.Function on the problem mesh",
        f"def {_CONSTANT_VELOCITY_HELPER}(dx_mesh, values):",
        "    import basix",
        "    import dolfinx.fem",
        "    import numpy as np",
        '    element = basix.ufl.element("Lagrange", dx_mesh.topology.cell_name(), 1, shape=(dx_mesh.geometry.dim,))',
        "    space = dolfinx.fem.functionspace(dx_mesh, element)",
        "    velocity = dolfinx.fem.Function(space)",
        "    velocity.interpolate(lambda x: np.array([",
        "        np.full(x.shape[1], value, dtype=x.dtype) for value in values",
        "    ]))",
        "    return velocity",
    ]


def _velocity_checkpoint_helper_lines() -> list[str]:
    """Emit the uploaded-vector-velocity checkpoint reader (once per script)."""
    return [
        "# Uploaded vector velocity checkpoint: read on the model mesh",
        "def _festim_velocity_from_checkpoint(mesh, filename, name, timestamp, family, order, backend):",
        "    import io4dolfinx",
        "    import basix.ufl",
        "    import dolfinx.fem",
        "    element = basix.ufl.element(family, mesh.topology.cell_name(), order, shape=(mesh.geometry.dim,))",
        "    space = dolfinx.fem.functionspace(mesh, element)",
        "    velocity = dolfinx.fem.Function(space)",
        "    io4dolfinx.read_function(filename, velocity, time=timestamp, name=name, backend=backend)",
        "    return velocity",
    ]


def _uses_velocity_checkpoint(state: dict[str, Any]) -> bool:
    """Return True when an advection term uploads a fem.Function velocity checkpoint."""
    entries = _entries(state, "driftTerms", "drift_terms", "drift") + _entries(
        state, "advectionTerms", "advection_terms", "advection"
    )
    for entry in entries:
        kind = str(_entry_get(entry, "kind", "type", "class") or "").lower()
        if "advection" not in kind:
            continue
        velocity = _entry_get(entry, "velocity", "velocityField", "velocity_field", "vel")
        if not isinstance(velocity, dict):
            continue
        kind_value = str(_entry_get(velocity, "kind", "type", "source") or "").lower()
        if kind_value not in ("fem-function", "femfunction"):
            continue
        checkpoint = _entry_get(velocity, "checkpoint")
        if isinstance(checkpoint, dict):
            filename = _entry_get(checkpoint, "filename", "file")
            if isinstance(filename, str) and filename.strip():
                return True
        filename = _entry_get(velocity, "filename", "file", "path")
        if isinstance(filename, str) and filename.strip():
            return True
    return False


def _spatial_velocity_components(velocity: Any) -> list[str] | None:
    """Components of a spatial velocity descriptor (None when it is not an expression)."""
    if not isinstance(velocity, dict):
        return None
    kind_value = str(_entry_get(velocity, "kind", "type", "source") or "").lower()
    if kind_value != "expression":
        return None
    raw_components = _entry_get(velocity, "components")
    return [
        component.strip()
        for component in (raw_components if isinstance(raw_components, list) else [])
        if isinstance(component, str) and component.strip()
    ]


def _uses_spatial_velocity(state: dict[str, Any]) -> bool:
    """Return True when an advection term authors a static spatial expression."""
    entries = _entries(state, "driftTerms", "drift_terms", "drift") + _entries(
        state, "advectionTerms", "advection_terms", "advection"
    )
    for entry in entries:
        velocity = _entry_get(entry, "velocity", "velocityField", "velocity_field", "vel")
        if isinstance(velocity, dict):
            kind_value = str(_entry_get(velocity, "kind", "type", "source") or "").lower()
            if kind_value == "expression":
                return True
    return False


def _value_to_python(value: Any, default_args: str = "t") -> str:
    if _is_number(value):
        return repr(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return "0"
        if text.startswith("lambda"):
            return text
        try:
            parsed = float(text)
            return repr(parsed)
        except ValueError:
            return f"lambda {default_args}: {text}"
    if isinstance(value, dict):
        inner_value = _entry_get(value, "value", "val", "amount", "constant")
        if inner_value is not None and not isinstance(inner_value, (dict, str)):
            return _value_to_python(inner_value, default_args=default_args)
        kind = _descriptor_kind(value)
        lowered = kind.lower() if kind is not None else ""
        if "constant" in lowered or lowered in ("value", "number", "float", "const"):
            if inner_value is not None:
                return _value_to_python(inner_value, default_args=default_args)
            return "0"
        expr = _descriptor_expression(value)
        args = _descriptor_args(value)
        arg_text = ", ".join(args) if args else default_args
        if expr is not None:
            if expr.strip().startswith("lambda"):
                return expr.strip()
            return f"lambda {arg_text}: {expr.strip()}"
        if inner_value is not None:
            return _value_to_python(inner_value, default_args=default_args)
        return "0"
    if isinstance(value, list) and len(value) == 1:
        return _value_to_python(value[0], default_args=default_args)
    return "0"


def _pressure_to_python(pressure: Any) -> str:
    if _is_number(pressure):
        return repr(pressure)
    if isinstance(pressure, dict):
        inner = _entry_get(pressure, "value", "val", "amount", "pressure")
        if _is_number(inner):
            return repr(inner)
        return _value_to_python(pressure, default_args="t")
    return _value_to_python(pressure, default_args="t")


def _material_value_to_python(value: Any) -> str:
    if _is_per_species_dict(value):
        items = sorted(value.items(), key=lambda kv: str(kv[0]))  # type: ignore[union-attr]
        inner = ", ".join(f"{str(k)!r}: {repr(v)}" for k, v in items)
        return "{" + inner + "}"
    return _value_to_python(value)


def _law_to_python(law_value: Any) -> str | None:
    normalized = _normalize_solubility_law(law_value)
    if normalized is None:
        return None
    return repr(normalized)


def _species_dependent_to_python(mapping: Any, species_var_for: Any) -> str | None:
    if not isinstance(mapping, dict) or not mapping:
        return None
    try:
        items = sorted(mapping.items(), key=lambda kv: str(kv[0]))
    except Exception:  # noqa: BLE001
        return None
    parts: list[str] = []
    for key, ref in items:
        parts.append(f"{str(key)!r}: {species_var_for(ref)}")
    return "{" + ", ".join(parts) + "}"


def _settings_of(state: dict[str, Any]) -> dict[str, Any]:
    settings = _entry_get(state, "settings", "setting", "solverSettings", "solver_settings")
    return settings if isinstance(settings, dict) else {}


def _heat_settings_of(state: dict[str, Any]) -> dict[str, Any]:
    """Return the heat problem's settings, falling back to the project settings.

    Matches the TypeScript generator's ``heatProblem[0].settings`` preference.
    When the heat entry has no nested ``settings`` (for example a case authored
    through the Temperature & Heat tab), merge its entry-level ``transient`` and
    ``finalTime`` over the project settings so those edits are not ignored.
    """
    entries = _heat_entries(state)
    if entries:
        entry = entries[0]
        settings = _entry_get(entry, "settings")
        if isinstance(settings, dict):
            return settings
        fallback = dict(_settings_of(state))
        transient = _entry_get(entry, "transient")
        if isinstance(transient, bool):
            fallback["transient"] = transient
        final_time = _entry_get(entry, "finalTime", "final_time")
        if _is_number(final_time):
            fallback["finalTime"] = final_time
        return fallback
    return _settings_of(state)


def _locator_code(locator: dict[str, Any]) -> str:
    kind_raw = _entry_get(locator, "kind", "type", "predicate")
    kind = str(kind_raw).lower() if kind_raw is not None else ""
    axis = _entry_get(locator, "axis", default=0)
    axis_value = axis if isinstance(axis, int) and not isinstance(axis, bool) and axis >= 0 else 0
    coordinate = f"x[{axis_value}]"
    if kind == "x-le":
        return f"lambda x: {coordinate} <= {repr(float(_entry_get(locator, 'value') or 0))}"
    if kind == "x-ge":
        return f"lambda x: {coordinate} >= {repr(float(_entry_get(locator, 'value') or 0))}"
    if kind in ("x-eq", "isclose"):
        return (
            f"lambda x: np.isclose({coordinate}, {repr(float(_entry_get(locator, 'value') or 0))})"
        )
    if kind == "x-between":
        low = float(_entry_get(locator, "min") or 0)
        high = float(_entry_get(locator, "max") or 0)
        return f"lambda x: np.logical_and({coordinate} >= {low!r}, {coordinate} <= {high!r})"
    expr = _entry_get(locator, "expr", "expression") or "True"
    return f"lambda x: ({str(expr).strip()})"


def _infer_checkpoint_backend(filename: str) -> str | None:
    """Infer the io4dolfinx backend from a checkpoint filename."""
    lowered = filename.strip().lower()
    if lowered.endswith(".bp"):
        return "adios2"
    if lowered.endswith(".h5"):
        return "h5py"
    return None


def _export_times(entry: Any) -> list[float]:
    """Sorted, unique, finite, positive export times (empty means every step)."""
    raw = _entry_get(entry, "times")
    if not isinstance(raw, list):
        return []
    values = {time for time in raw if _is_number(time) and time > 0}  # type: ignore[arg-type]
    return sorted(values)  # type: ignore[type-var]


def _export_times_text(entry: Any) -> str:
    """Render the authored export times keyword (empty when every step)."""
    export_times = _export_times(entry)
    return f", times={export_times!r}" if export_times else ""


def _checkpoint_backend_text(entry: Any, fmt_text: str | None) -> str:
    """Render the inferred checkpoint backend keyword when the format is checkpoint."""
    if fmt_text != "checkpoint":
        return ""
    filename = _entry_get(entry, "filename", "file")
    inferred = _infer_checkpoint_backend(str(filename)) if isinstance(filename, str) else None
    backend_value = inferred or "adios2"
    return f", backend={backend_value!r}"


def _temperature_export_code(entry: Any) -> str:
    """Render a ``TemperatureExport`` constructor (heat and hydrogen paths)."""
    filename = _entry_get(entry, "filename", "file")
    fmt_raw = _entry_get(entry, "format", "fileFormat", "file_format")
    fmt_text = str(fmt_raw).lower() if isinstance(fmt_raw, str) and fmt_raw else "vtkhdf"
    fname = str(filename) if isinstance(filename, str) and filename else "temperature.vtkhdf"
    return (
        f"F.TemperatureExport(filename={fname!r}, format={fmt_text!r}"
        f"{_export_times_text(entry)}{_checkpoint_backend_text(entry, fmt_text)})"
    )


def _custom_field_export_code(entry: Any, volume_var: str) -> str:
    """Render a ``CustomFieldExport`` constructor (heat and hydrogen paths)."""
    filename = _entry_get(entry, "filename", "file")
    fname = str(filename) if isinstance(filename, str) and filename else "custom_field.vtkhdf"
    expr_raw = _entry_get(entry, "expr", "expression", "code")
    if isinstance(expr_raw, dict):
        expr_code = _value_to_python(expr_raw, default_args="x")
    elif isinstance(expr_raw, str) and expr_raw.strip():
        expr_code = expr_raw.strip()
    else:
        expr_code = "lambda x: x[0]"
    fmt_raw = _entry_get(entry, "format", "fileFormat", "file_format")
    fmt_text = str(fmt_raw).lower() if isinstance(fmt_raw, str) and fmt_raw else None
    format_text = f", format={fmt_text!r}" if fmt_text is not None else ""
    subdomain_id = _entry_get(entry, "subdomainId", "volumeId")
    export_subdomain_text = (
        f", subdomain={volume_var}"
        if isinstance(subdomain_id, int) and not isinstance(subdomain_id, bool)
        else ""
    )
    return (
        f"F.CustomFieldExport(filename={fname!r}, expression={expr_code}"
        f"{format_text}{export_subdomain_text}{_export_times_text(entry)}"
        f"{_checkpoint_backend_text(entry, fmt_text)})"
    )


def _stepsize_expression(settings: dict[str, Any], exports: list[Any]) -> str | None:
    """Render the ``F.Stepsize`` constructor for a settings dict, if authored."""
    stepsize = _entry_get(settings, "stepsize", "stepSize", "step_size")
    if stepsize is None:
        return None
    if _is_number(stepsize):
        return f"F.Stepsize(initial_value={stepsize!r})"
    if not isinstance(stepsize, dict):
        return None
    initial = _entry_get(stepsize, "initialValue", "initial_value", "initial", "value")
    if not _is_number(initial):
        return None
    step_args = [f"initial_value={initial!r}"]
    growth = _entry_get(stepsize, "growthFactor", "growth_factor")
    if _is_number(growth):
        step_args.append(f"growth_factor={growth!r}")
    cutback = _entry_get(stepsize, "cutbackFactor", "cutback_factor")
    if _is_number(cutback):
        step_args.append(f"cutback_factor={cutback!r}")
    target = _entry_get(stepsize, "targetNbIterations", "target_nb_iterations")
    if isinstance(target, int) and not isinstance(target, bool):
        step_args.append(f"target_nb_iterations={target!r}")
    max_stepsize = _entry_get(stepsize, "maxStepsize", "max_stepsize")
    if max_stepsize is not None:
        step_args.append(f"max_stepsize={_value_to_python(max_stepsize, default_args='t')}")
    milestones = _stepsize_milestones(settings, exports)
    if milestones:
        step_args.append(f"milestones={milestones!r}")
    milestone = _entry_get(stepsize, "milestoneTolerance", "milestone_tolerance")
    if _is_number(milestone):
        step_args.append(f"milestone_tolerance={float(milestone)!r}")
    return f"F.Stepsize({', '.join(step_args)})"


def _heat_settings_lines(settings: dict[str, Any], exports: list[Any]) -> list[str]:
    """Render the standalone heat settings (degree-1, heat problem settings)."""
    atol_text = _tolerance_to_python(settings.get("atol"), "10000000000.0")
    rtol_text = _tolerance_to_python(settings.get("rtol"), "1e-10")
    max_it = _entry_get(settings, "maxIterations", "max_iterations")
    if not isinstance(max_it, int) or isinstance(max_it, bool):
        max_it = 30
    transient = bool(settings.get("transient", False))
    final_time = settings.get("finalTime", settings.get("final_time"))
    final_part = f", final_time={final_time!r}" if transient and _is_number(final_time) else ""
    convergence = _entry_get(settings, "convergenceCriterion", "convergence_criterion")
    convergence_text = (
        f", convergence_criterion={str(convergence)!r}" if isinstance(convergence, str) else ""
    )
    export_time_atol = _entry_get(settings, "exportTimeAtol", "export_time_atol")
    if not (
        _is_number(export_time_atol)
        and math.isfinite(float(export_time_atol))  # type: ignore[arg-type]
        and float(export_time_atol) >= 0  # type: ignore[arg-type]
    ):
        export_time_atol = 0.0
    export_time_rtol = _entry_get(settings, "exportTimeRtol", "export_time_rtol")
    if not (
        _is_number(export_time_rtol)
        and math.isfinite(float(export_time_rtol))  # type: ignore[arg-type]
        and float(export_time_rtol) >= 0  # type: ignore[arg-type]
    ):
        export_time_rtol = 1e-5
    export_times_parts: list[str] = []
    if float(export_time_atol) != 0.0:  # type: ignore[arg-type]
        export_times_parts.append(f"export_time_atol={float(export_time_atol)!r}")  # type: ignore[arg-type]
    if float(export_time_rtol) != 1e-5:  # type: ignore[arg-type]
        export_times_parts.append(f"export_time_rtol={float(export_time_rtol)!r}")  # type: ignore[arg-type]
    export_times_text = f", {', '.join(export_times_parts)}" if export_times_parts else ""
    lines = [
        "heat_settings = F.Settings("
        f"atol={atol_text}, rtol={rtol_text}, max_iterations={max_it}, "
        f"transient={transient!r}{final_part}, element_degree=1"
        f"{convergence_text}{export_times_text})"
    ]
    stepsize = _stepsize_expression(settings, exports)
    if stepsize is not None:
        lines.append(f"heat_settings.stepsize = {stepsize}")
    return lines


def _read_function_code(
    filename: str,
    name: str,
    timestamp: float,
    family: Any,
    order: Any,
    mesh_id: Any,
    backend: Any,
) -> str:
    parts = [f"filename={filename!r}", f"name={name!r}", f"timestamp={timestamp!r}"]
    if isinstance(family, str) and family:
        parts.append(f"family={family!r}")
    if isinstance(order, int) and not isinstance(order, bool):
        parts.append(f"order={order}")
    if isinstance(mesh_id, int) and not isinstance(mesh_id, bool):
        parts.append("mesh=mesh.mesh")
    backend_value = (
        backend if isinstance(backend, str) and backend else _infer_checkpoint_backend(filename)
    )
    if backend_value:
        parts.append(f"backend={backend_value!r}")
    return "F.read_function_from_file(" + ", ".join(parts) + ")"


def _state_uses_ufl(state: dict[str, Any]) -> bool:
    """Return True when any authored expression references ``ufl``."""

    def visit(value: Any) -> bool:
        if isinstance(value, str):
            return "ufl." in value
        if isinstance(value, dict):
            return any(visit(key) or visit(item) for key, item in value.items())
        if isinstance(value, (list, tuple)):
            return any(visit(item) for item in value)
        return False

    return visit(state)


def _is_heat_handoff(state: dict[str, Any]) -> bool:
    """Return True when the hydrogen problem takes T from a steady heat handoff."""
    entries = _entries(state, "temperature")
    if not entries:
        return False
    kind = str(_entry_get(entries[0], "kind", "type", "class") or "").lower()
    return kind in ("heat-handoff", "heat_handoff", "handoff")


def _is_heat_only(state: dict[str, Any]) -> bool:
    """Return True when the case solves only a standalone heat problem.

    Mirrors the TypeScript ``isHeatOnlyProject`` predicate: a heat problem is
    authored, no hydrogen species are defined, and no coupled heat + hydrogen
    problem exists. A hydrogen case without species is therefore not heat-only.
    """
    return (
        bool(_heat_entries(state))
        and not _entries(state, "species")
        and not _coupled_entries(state)
    )


def _temperature_code(state: dict[str, Any]) -> str:
    entries = _entries(state, "temperature")
    if not entries:
        return "500"
    entry = entries[0]
    kind_raw = _entry_get(entry, "kind", "type", "class")
    if str(kind_raw).lower() in ("heat-handoff", "heat_handoff", "handoff"):
        return "heat_model.u"
    if str(kind_raw).lower() == "checkpoint":
        filename = _entry_get(entry, "file", "filename", default="")
        name = _entry_get(entry, "checkpointName", "checkpoint_name", default="f") or "f"
        timestamp = _entry_get(entry, "checkpointTimestamp", "checkpoint_timestamp", default=0)
        timestamp_value = float(timestamp) if _is_number(timestamp) else 0.0
        return _read_function_code(
            str(filename),
            str(name),
            timestamp_value,
            _entry_get(entry, "checkpointFamily", "checkpoint_family", "family"),
            _entry_get(entry, "checkpointOrder", "checkpoint_order", "order"),
            _entry_get(entry, "checkpointMeshId", "checkpoint_mesh_id", "meshId"),
            _entry_get(entry, "checkpointBackend", "checkpoint_backend", "backend"),
        )
    raw = _value_to_python(_unwrap_value(entry) if _unwrap_value(entry) is not None else entry)
    if "lambda" in raw:
        return raw
    number = _entry_get(entry, "value", "val", "amount", "constant")
    if _is_number(number):
        return repr(number)
    return "500"


def generate_model_py(request: dict[str, Any]) -> dict[str, Any]:
    """Emit the standalone model script for a case state."""
    state, error = _resolve_state(request)
    if error is not None:
        return {"success": False, "error": error}
    if not isinstance(state, dict):
        return {"success": False, "error": "Case state must be a JSON object."}
    _print_progress("Generating FESTIM model script")
    include_comments = bool(request.get("includeComments", True))
    include_shebang = bool(request.get("includeShebang", True))
    metadata = state.get("metadata") if isinstance(state.get("metadata"), dict) else {}
    project_name = str(metadata.get("name", "Untitled FESTIM Project"))
    meshes = _collect_meshes(state)
    volumes, surfaces = _collect_subdomains(state)
    materials = _entries(state, "materials", "material")
    species_entries = _entries(state, "species")
    reactions = _entries(state, "reactions", "reaction")
    traps = _entries(state, "traps", "trap", "Trap", "TRAPS")
    implicit_species = _entries(
        state, "implicitSpecies", "implicit_species", "implicit", "implicitSpeciesSet"
    )
    sources = _entries(state, "sources", "source")
    initial_conditions = _entries(
        state, "initialConditions", "initial_conditions", "initialCondition", "ics"
    )
    boundaries = _entries(state, "boundaryConditions", "boundary_conditions")
    exports = _entries(state, "exports", "export")
    settings = _settings_of(state)
    heat_entries = _heat_entries(state)
    coupled_entries = _coupled_entries(state)
    drift_entries = _entries(state, "driftTerms", "drift_terms", "drift") + _entries(
        state, "advectionTerms", "advection_terms", "advection"
    )
    enclosure_entries = _collect_enclosures(state)
    interface_entries = _collect_interfaces_entries(state)
    discontinuous = _is_discontinuous_intent(state)
    mesh_kind_raw = _entry_get(meshes[0], "kind", "type", "class") if meshes else None
    mesh_kind = str(mesh_kind_raw).lower() if mesh_kind_raw is not None else "mesh1d"
    heat_handoff = _is_heat_handoff(state) and bool(heat_entries)
    heat_only = _is_heat_only(state)

    lines: list[str] = []
    if include_shebang:
        lines.append("#!/usr/bin/env python3")
        lines.append("")
    if include_comments:
        lines.append("# FESTIM project - generated model")
        lines.append(f"# Project: {project_name}")
        lines.append("")
    lines.append("import festim as F")
    if _state_uses_ufl(state):
        lines.append("import ufl")
    if (
        any(_locator_of(entry) is not None for entry in [*volumes, *surfaces])
        or any(
            isinstance(entry, dict) and entry.get("dim") is not None
            for entry in [*volumes, *surfaces]
        )
        or _uses_spatial_velocity(state)
    ):
        lines.append("import numpy as np")
    if _uses_spatial_velocity(state):
        lines.append("import basix")
        lines.append("import dolfinx.fem")
    if heat_handoff:
        lines.append("from heat_model import heat_model")
    lines.append("")

    is_empty = not meshes and not volumes and not surfaces and not materials
    is_empty = is_empty and not species_entries and not sources and not boundaries
    is_empty = is_empty and not reactions and not traps and not implicit_species
    is_empty = is_empty and not initial_conditions and not heat_entries and not coupled_entries
    is_empty = is_empty and not drift_entries
    is_empty = is_empty and not enclosure_entries and not interface_entries
    if is_empty:
        if include_comments:
            lines.append("# Mesh")
        lines.append("# No mesh defined (empty project)")
        lines.append("")
        return {
            "success": True,
            "modelPy": "\n".join(lines),
            "message": "Generated empty-case model script",
        }

    # Mesh, subdomains, and materials are shared with the standalone heat
    # script; keep their generated lines so the heat model never re-slices the
    # hydrogen text (which may suppress section comments).
    shared_body_start = len(lines)

    # Mesh
    if include_comments:
        lines.append("# Mesh")
    mesh_var: str | None = None
    if meshes:
        mesh = meshes[0]
        coord = _mesh_coordinate_system(mesh) or "cartesian"
        if mesh_kind in ("xdmf", "meshfromxdmf", "mesh_from_xdmf"):
            volume_file = _entry_get(mesh, "volumeFile", "volume_file") or ""
            facet_file = _entry_get(mesh, "facetFile", "facet_file") or ""
            mesh_name = _entry_get(mesh, "meshName", "mesh_name") or "Grid"
            volume_tags = _entry_get(mesh, "volumeMeshtagsName", "volume_meshtags_name") or "Grid"
            surface_tags = (
                _entry_get(mesh, "surfaceMeshtagsName", "surface_meshtags_name") or "Grid"
            )
            lines.append(
                "mesh = F.MeshFromXDMF(volume_file="
                + repr(volume_file)
                + ", facet_file="
                + repr(facet_file)
                + ", mesh_name="
                + repr(mesh_name)
                + ", volume_meshtags_name="
                + repr(volume_tags)
                + ", surface_meshtags_name="
                + repr(surface_tags)
                + ")"
            )
            lines.append(f"mesh.coordinate_system = {coord!r}")
            mesh_var = "mesh"
        elif mesh_kind == "dolfinx":
            dolfinx_mesh = _entry_get(mesh, "dolfinxMesh", "dolfinx_mesh")
            if isinstance(dolfinx_mesh, str) and dolfinx_mesh.strip():
                lines.append(
                    f"mesh = F.Mesh(mesh={dolfinx_mesh.strip()}, coordinate_system={coord!r})"
                )
                mesh_var = "mesh"
            else:
                lines.append(
                    "# Build the DOLFINx mesh externally and assign it before initialise()"
                )
                lines.append("mesh = None  # F.Mesh requires a dolfinx.mesh.Mesh object")
                mesh_var = "mesh"
        else:
            blocks = _mesh_blocks(mesh)
            if len(blocks) == 1:
                vertices_text = _format_list(blocks[0])
            elif len(blocks) > 1:
                vertices_text = "[" + ", ".join(_format_list(block) for block in blocks) + "]"
            else:
                vertices_text = "[]"
            lines.append(f"mesh = F.Mesh1D(vertices={vertices_text}, coordinate_system={coord!r})")
            mesh_var = "mesh"
    else:
        lines.append("# No mesh defined (empty project)")
    lines.append("")

    # Subdomains (materials are assigned after the materials section so the
    # fixed order mesh -> subdomains -> materials stays runnable).
    if include_comments:
        lines.append("# Subdomains")
    volume_vars: list[tuple[int, str]] = []
    seen_vol_vars: set[str] = set()
    for idx, entry in enumerate(volumes):
        raw_id = _id_of(entry)
        var = f"vol_{raw_id}" if raw_id is not None else f"vol_{idx}"
        while var in seen_vol_vars:
            var = f"{var}_x"
        seen_vol_vars.add(var)
        ident = raw_id if raw_id is not None else idx
        dim = entry.get("dim") if isinstance(entry, dict) else None
        dim_text = f", dim={dim!r}" if isinstance(dim, int) and not isinstance(dim, bool) else ""
        if mesh_kind == "mesh1d" or mesh_kind == "":
            if dim is not None:
                x_point = _x_of(entry)
                if x_point is None:
                    borders = _borders_of(entry)
                    x_point = borders[0] if borders is not None else 0.0
                lines.append(
                    f"{var} = F.VolumeSubdomain(id={ident}, material=None{dim_text}, "
                    f"locator=lambda x: np.isclose(x[0], {x_point!r}))"
                )
            else:
                borders = _borders_of(entry)
                if borders is None:
                    borders = [0.0, 1.0]
                borders_text = _format_list(borders)
                lines.append(
                    f"{var} = F.VolumeSubdomain1D(id={ident}, borders={borders_text}, material=None)"
                )
        else:
            locator = _locator_of(entry)
            locator_text = ""
            if mesh_kind == "dolfinx" and locator is not None:
                locator_text = f", locator={_locator_code(locator)}"
            name = _entry_get(entry, "name")
            name_text = f", name={str(name)!r}" if isinstance(name, str) and name else ""
            lines.append(
                f"{var} = F.VolumeSubdomain(id={ident}, material=None{dim_text}{locator_text}{name_text})"
            )
        volume_vars.append((ident, var))
    surface_vars: list[tuple[int, str]] = []
    seen_surf_vars: set[str] = set()
    for idx, entry in enumerate(surfaces):
        raw_id = _id_of(entry)
        var = f"surf_{raw_id}" if raw_id is not None else f"surf_{idx}"
        while var in seen_surf_vars:
            var = f"{var}_x"
        seen_surf_vars.add(var)
        ident = raw_id if raw_id is not None else idx
        dim = entry.get("dim") if isinstance(entry, dict) else None
        dim_text = f", dim={dim!r}" if isinstance(dim, int) and not isinstance(dim, bool) else ""
        if mesh_kind == "mesh1d" or mesh_kind == "":
            if dim is not None:
                x_value = _x_of(entry)
                if x_value is None:
                    x_value = 0.0
                lines.append(
                    f"{var} = F.SurfaceSubdomain(id={ident}{dim_text}, "
                    f"locator=lambda x: np.isclose(x[0], {x_value!r}))"
                )
            else:
                x_value = _x_of(entry)
                if x_value is None:
                    x_value = 0.0
                lines.append(f"{var} = F.SurfaceSubdomain1D(id={ident}, x={x_value!r})")
        else:
            locator = _locator_of(entry)
            locator_text = ""
            if mesh_kind == "dolfinx" and locator is not None:
                locator_text = f", locator={_locator_code(locator)}"
            lines.append(f"{var} = F.SurfaceSubdomain(id={ident}{dim_text}{locator_text})")
        surface_vars.append((ident, var))
    if not volumes and not surfaces:
        lines.append("# No subdomains defined")
    lines.append("")

    # Materials
    if include_comments:
        lines.append("# Materials")
    material_vars: list[tuple[int | None, str | None, str]] = []
    seen_mat_vars: set[str] = set()
    cfd_diffusivity_vars: set[str] = set()
    for idx, entry in enumerate(materials):
        raw_id = _id_of(entry)
        var = f"mat_{raw_id}" if raw_id is not None else f"mat_{idx}"
        while var in seen_mat_vars:
            var = f"{var}_x"
        seen_mat_vars.add(var)
        name = str(_entry_get(entry, "name", default=f"mat_{idx}"))
        law_value = _material_field(entry, *_LAW_ALIASES)
        law_code = _law_to_python(law_value)
        thermal_cond = _entry_get(entry, *_THERMAL_CONDUCTIVITY_ALIASES)
        density = _entry_get(entry, *_DENSITY_ALIASES)
        heat_cap = _entry_get(entry, *_HEAT_CAPACITY_ALIASES)
        d0_value = _material_field(entry, *_D0_ALIASES)
        ed_value = _material_field(entry, *_ED_ALIASES)
        override = _entry_get(entry, "diffusivity")
        cfd_var: str | None = None
        if isinstance(override, dict):
            cfd_var = (
                "cfd_D_eff"
                if not cfd_diffusivity_vars
                else f"cfd_D_eff_{len(cfd_diffusivity_vars) + 1}"
            )
            checkpoint = _entry_get(override, "checkpoint")
            if isinstance(checkpoint, dict):
                filename = _entry_get(checkpoint, "filename", default="")
                checkpoint_name = _entry_get(checkpoint, "name", default="D_eff") or "D_eff"
                timestamp_raw = _entry_get(checkpoint, "timestamp", default=0)
                timestamp = float(timestamp_raw) if _is_number(timestamp_raw) else 0.0
                mesh_id = _entry_get(checkpoint, "meshId", "mesh_id")
                if not (isinstance(mesh_id, int) and not isinstance(mesh_id, bool)):
                    mesh_id = _id_of(meshes[0]) if meshes else None
                code = _read_function_code(
                    str(filename),
                    str(checkpoint_name),
                    timestamp,
                    _entry_get(checkpoint, "family"),
                    _entry_get(checkpoint, "order"),
                    mesh_id,
                    _entry_get(checkpoint, "backend") or "h5py",
                )
            else:
                code = "None  # missing CFD diffusivity checkpoint"
            if include_comments:
                lines.append("# CFD-derived diffusivity (same-mesh checkpoint D_eff)")
            lines.append(f"{cfd_var} = {code}")
            cfd_diffusivity_vars.add(cfd_var)
            d0_part = f"D={cfd_var}"
            ed_part = None
        else:
            # FESTIM requires both diffusion arguments even when only the heat
            # problem solves on this material; the heat-only path supplies the
            # neutral zero placeholder.
            d0_part = (
                f"D_0={_material_value_to_python(d0_value)}"
                if d0_value is not None
                else ("D_0=0.0" if heat_only else None)
            )
            ed_part = (
                f"E_D={_material_value_to_python(ed_value)}"
                if ed_value is not None
                else ("E_D=0.0" if heat_only else None)
            )
        parts = [
            d0_part,
            ed_part,
            f"K_S_0={_material_value_to_python(_material_field(entry, *_KS0_ALIASES))}"
            if _material_field(entry, *_KS0_ALIASES) is not None
            else None,
            f"E_K_S={_material_value_to_python(_material_field(entry, *_EKS_ALIASES))}"
            if _material_field(entry, *_EKS_ALIASES) is not None
            else None,
            f"solubility_law={law_code}" if law_code is not None else None,
            f"thermal_conductivity={_value_to_python(thermal_cond)}"
            if thermal_cond is not None
            else None,
            f"density={_value_to_python(density)}" if density is not None else None,
            f"heat_capacity={_value_to_python(heat_cap)}" if heat_cap is not None else None,
            f"name={name!r}",
        ]
        parts = [part for part in parts if part is not None]
        args = ", ".join(parts)
        lines.append(f"{var} = F.Material({args})")
        material_vars.append((raw_id, name, var))
    if not materials:
        lines.append("# No materials defined")
    else:
        by_name = {var_name: var for _id, var_name, var in material_vars if var_name}
        by_id = {mat_id: var for mat_id, _name, var in material_vars if mat_id is not None}
        default_mat_var = material_vars[0][2] if material_vars else None
        for idx, entry in enumerate(volumes):
            if idx >= len(volume_vars):
                continue
            mat_ref = _entry_get(entry, "materialId", "material_id", "material", "materialName")
            mat_var: str | None = None
            if isinstance(mat_ref, int) and not isinstance(mat_ref, bool):
                mat_var = by_id.get(mat_ref)
            elif isinstance(mat_ref, str):
                mat_var = by_name.get(mat_ref)
                if mat_var is None and mat_ref.isdigit():
                    mat_var = by_id.get(int(mat_ref))
            if mat_var is None:
                mat_var = default_mat_var
            if mat_var is not None:
                lines.append(f"{volume_vars[idx][1]}.material = {mat_var}")
    lines.append("")
    shared_body = list(lines[shared_body_start:])

    # Species
    if include_comments:
        lines.append("# Species")
    species_info: list[dict[str, Any]] = []
    seen_species_vars: set[str] = set(cfd_diffusivity_vars)
    for idx, entry in enumerate(species_entries):
        raw_id = _id_of(entry)
        name = str(_entry_get(entry, "name", default=f"H{idx}" if idx == 0 else f"Species{idx}"))
        var = _sanitize_var(name, f"species_{raw_id if raw_id is not None else idx}")
        while var in seen_species_vars:
            var = f"{var}_x"
        seen_species_vars.add(var)
        mobile = entry.get("mobile", True)
        subs = _species_subdomains_list(entry)
        if discontinuous and subs is not None and len(subs) > 0:
            subs_text = (
                "["
                + ", ".join(
                    next(
                        (v for ident, v in volume_vars if ident == sid),
                        f"vol_{sid}",
                    )
                    for sid in subs
                )
                + "]"
            )
            lines.append(
                f"{var} = F.Species({name!r}, mobile={bool(mobile)!r}, subdomains={subs_text})"
            )
        else:
            lines.append(f"{var} = F.Species({name!r}, mobile={bool(mobile)!r})")
        species_info.append({"var": var, "id": raw_id, "name": name})
    if not species_entries:
        lines.append("# No species defined")
    lines.append("")
    # Gas species are defined early so boundary conditions can reference them.
    gas_species_vars: dict[str, str] = {}
    gas_species_vars_by_id: dict[int, str] = {}
    defined_gas_names: set[str] = set()
    defined_gas_ids: set[int] = set()

    def _define_gas_species(
        gas_name: str,
        raw_gas_id: Any,
        initial_pressure: Any,
        fallback_idx: int,
    ) -> None:
        """Emit one GasSpecies once and register both reference maps."""
        if isinstance(raw_gas_id, int) and not isinstance(raw_gas_id, bool):
            gas_var = f"gas_species_{raw_gas_id}"
        else:
            gas_var = _sanitize_var(gas_name, f"gas_{fallback_idx}")
        if _is_number(initial_pressure):
            lines.append(
                f"{gas_var} = F.GasSpecies(name={gas_name!r}, "
                f"initial_pressure={initial_pressure!r})"
            )
        else:
            lines.append(f"{gas_var} = F.GasSpecies(name={gas_name!r})")
        gas_species_vars[gas_name] = gas_var
        defined_gas_names.add(gas_name)
        if isinstance(raw_gas_id, int) and not isinstance(raw_gas_id, bool):
            gas_species_vars_by_id[raw_gas_id] = gas_var
            defined_gas_ids.add(raw_gas_id)

    if enclosure_entries and include_comments:
        lines.append("# Gas species")
    if enclosure_entries:
        # Top-level gas species are the target of enclosure.speciesIds; define
        # them first so both reference styles share one variable.
        for _gidx, gas in enumerate(_top_level_gas_species(state)):
            _define_gas_species(
                str(_entry_get(gas, "name", default=f"H2_{_gidx}")),
                _entry_get(gas, "id"),
                _entry_get(
                    gas, "initialPressure", "initial_pressure", "pressure0", "P0", "pressure"
                ),
                _gidx,
            )
        for _gidx, _enc in enumerate(enclosure_entries):
            for gas in _enclosure_species_list(_enc):
                if isinstance(gas, bool):
                    continue
                if isinstance(gas, int):
                    # A speciesIds reference; the top-level entry defined it above.
                    continue
                if isinstance(gas, str) and gas.strip():
                    gas_name = gas.strip()
                    if gas_name in defined_gas_names:
                        continue
                    _define_gas_species(gas_name, None, None, _gidx)
                elif isinstance(gas, dict):
                    gas_name = str(_entry_get(gas, "name", default=f"H2_{_gidx}"))
                    raw_gas_id = _entry_get(gas, "id")
                    if gas_name in defined_gas_names:
                        continue
                    if (
                        isinstance(raw_gas_id, int)
                        and not isinstance(raw_gas_id, bool)
                        and raw_gas_id in defined_gas_ids
                    ):
                        continue
                    _define_gas_species(
                        gas_name,
                        raw_gas_id,
                        _entry_get(
                            gas,
                            "initialPressure",
                            "initial_pressure",
                            "pressure0",
                            "P0",
                            "pressure",
                        ),
                        _gidx,
                    )
    if enclosure_entries:
        lines.append("")

    def volume_var_for(ref: Any, fallback_idx: int = 0) -> str:  # noqa: ARG001
        if isinstance(ref, int) and not isinstance(ref, bool):
            for ident, var in volume_vars:
                if ident == ref:
                    return var
        if volume_vars:
            return volume_vars[0][1]
        return "None"

    def surface_var_for(ref: Any) -> str:
        if isinstance(ref, int) and not isinstance(ref, bool):
            for ident, var in surface_vars:
                if ident == ref:
                    return var
            for ident, var in volume_vars:
                if ident == ref:
                    return var
        if surface_vars:
            return surface_vars[0][1]
        if volume_vars:
            return volume_vars[0][1]
        return "None"

    def species_var_for(ref: Any) -> str:
        if species_info:
            if isinstance(ref, int) and not isinstance(ref, bool):
                for info in species_info:
                    if info["id"] == ref:
                        return str(info["var"])
            if isinstance(ref, str):
                for info in species_info:
                    if info["name"] == ref:
                        return str(info["var"])
            return str(species_info[0]["var"])
        return "None"

    # Implicit species (trap sites: c = n - others, no governing equation)
    implicit_info: dict[int | None, str] = {}
    if include_comments:
        lines.append("# Implicit species")
    for idx, entry in enumerate(implicit_species):
        raw_id = _id_of(entry)
        name = str(
            _entry_get(entry, "name", default=f"implicit_{raw_id if raw_id is not None else idx}")
        )
        var = _sanitize_var(name, f"implicit_{raw_id if raw_id is not None else idx}")
        n_value = _entry_get(entry, "n", "density", "value")
        n_code = _value_to_python(n_value)
        others = _extract_id_list(entry, "others")
        others_text = (
            "[" + ", ".join(species_var_for(ref) for ref in others) + "]" if others else "[]"
        )
        lines.append(f"{var} = F.ImplicitSpecies(n={n_code}, others={others_text})")
        implicit_info[raw_id] = var
    if not implicit_species:
        lines.append("# No implicit species defined")
    lines.append("")

    def reaction_species_var_for(ref: Any) -> str:
        if isinstance(ref, int) and not isinstance(ref, bool) and ref in implicit_info:
            return implicit_info[ref]
        return species_var_for(ref)

    # Reactions
    if include_comments:
        lines.append("# Reactions")
    reaction_lines: list[str] = []
    for _idx, entry in enumerate(reactions):
        kind = _normalize_reaction_kind(entry)
        reactants = _extract_id_list(entry, *_REACTANT_ALIASES)
        products = _extract_id_list(entry, *_PRODUCT_ALIASES)
        reactant_text = (
            "[" + ", ".join(reaction_species_var_for(ref) for ref in reactants) + "]"
            if reactants is not None and len(reactants) > 0
            else "None"
        )
        if reactants is not None and len(reactants) == 1:
            reactant_text = reaction_species_var_for(reactants[0])
        product_text = "None"
        if products is not None and len(products) > 0:
            if len(products) == 1:
                product_text = reaction_species_var_for(products[0])
            else:
                product_text = (
                    "[" + ", ".join(reaction_species_var_for(ref) for ref in products) + "]"
                )
        vol_ref = _entry_get(entry, *_VOLUME_ALIASES)
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id", "volumeId")
        vol_var = volume_var_for(vol_ref)
        arg_map = _extract_arg_to_species(entry)
        arg_text = None
        if arg_map:
            arg_parts = [
                f"{str(k)!r}: {reaction_species_var_for(v)}"
                for k, v in sorted(arg_map.items(), key=lambda kv: str(kv[0]))
            ]
            arg_text = "{" + ", ".join(arg_parts) + "}"
        arg_part = f", arg_to_species={arg_text}" if arg_text is not None else ""
        if kind == "arrhenius":
            k0 = _entry_get(entry, *_K0_ALIASES)
            ek = _entry_get(entry, *_EK_ALIASES)
            p0 = _entry_get(entry, *_P0_ALIASES)
            ep = _entry_get(entry, *_EP_ALIASES)
            k0_code = _value_to_python(k0 if k0 is not None else 0)
            ek_code = _value_to_python(ek if ek is not None else 0)
            p0_code = _value_to_python(p0) if p0 is not None else "None"
            ep_code = _value_to_python(ep) if ep is not None else "None"
            reaction_lines.append(
                f"F.ArrheniusReaction(reactant={reactant_text}, product={product_text}, "
                f"k_0={k0_code}, E_k={ek_code}, p_0={p0_code}, E_p={ep_code}, volume={vol_var})"
            )
        elif kind == "generic":
            forward = _entry_get(entry, *_FORWARD_RATE_ALIASES)
            backward = _entry_get(entry, *_BACKWARD_RATE_ALIASES)
            forward_code = _value_to_python(forward if forward is not None else 0)
            backward_code = _value_to_python(backward) if backward is not None else "None"
            reaction_lines.append(
                f"F.GenericReaction(volume={vol_var}, reactant={reactant_text}, "
                f"product={product_text}, forward_rate={forward_code}, "
                f"backward_rate={backward_code}{arg_part})"
            )
        elif kind == "decay":
            half_life = _entry_get(entry, *_HALF_LIFE_ALIASES)
            half_code = _value_to_python(half_life if half_life is not None else 1.0)
            reaction_lines.append(
                f"F.DecayReaction(reactant={reactant_text}, half_life={half_code}, "
                f"volume={vol_var}, product={product_text})"
            )
        elif kind == "base":
            rate = _entry_get(entry, *_REACTION_RATE_ALIASES)
            rate_code = _value_to_python(rate if rate is not None else 0)
            reaction_lines.append(
                f"F.ReactionBase(reaction_rate={rate_code}, volume={vol_var}, "
                f"reactant={reactant_text}, product={product_text}{arg_part})"
            )
        else:
            reaction_lines.append(f"# Unknown reaction kind {kind!r} skipped")
    if reaction_lines:
        lines.append("reactions = [" + ", ".join(reaction_lines) + "]")
    else:
        lines.append("reactions = []")
    lines.append("")

    # Traps (McNabb-Foster convenience: one per volume)
    if include_comments:
        lines.append("# Traps")
    trap_lines: list[str] = []
    for idx, entry in enumerate(traps):
        name = str(_entry_get(entry, "name", default=f"trap_{idx}"))
        mobile_ref = _entry_get(
            entry, "mobileSpeciesId", "mobile_species_id", "mobileSpecies", "mobile_species"
        )
        mobile_var = species_var_for(mobile_ref)
        k0 = _entry_get(entry, *_K0_ALIASES)
        ek = _entry_get(entry, *_EK_ALIASES)
        p0 = _entry_get(entry, *_P0_ALIASES)
        ep = _entry_get(entry, *_EP_ALIASES)
        n_value = _entry_get(entry, "n", "density")
        vol_ref = _entry_get(entry, *_VOLUME_ALIASES)
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id")
        vol_var = volume_var_for(vol_ref)
        trap_lines.append(
            f"F.Trap(name={name!r}, mobile_species={mobile_var}, "
            f"k_0={_value_to_python(k0 if k0 is not None else 0)}, "
            f"E_k={_value_to_python(ek if ek is not None else 0)}, "
            f"p_0={_value_to_python(p0 if p0 is not None else 0)}, "
            f"E_p={_value_to_python(ep if ep is not None else 0)}, "
            f"n={_value_to_python(n_value if n_value is not None else 0)}, volume={vol_var})"
        )
    if trap_lines:
        lines.append("traps = [" + ", ".join(trap_lines) + "]")
    else:
        lines.append("traps = []")
    lines.append("")

    # Sources
    if include_comments:
        lines.append("# Sources")
    source_lines: list[str] = []
    for entry in sources:
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower() if kind_raw is not None else "particle"
        # HeatSource belongs to HeatTransferProblem; the hydrogen problem only
        # accepts ParticleSource entries (the heat model emits its own list).
        if "heat" in kind:
            continue
        vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume", "subdomainId")
        # volume may be a nested dict or id; resolve via id if possible
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id", "volumeId")
        vol_var = volume_var_for(vol_ref)
        species_ref = _entry_get(entry, "speciesId", "species_id", "species", "speciesName")
        species_var = species_var_for(species_ref)
        checkpoint = _entry_get(entry, "checkpoint")
        checkpoint_code: str | None = None
        if isinstance(checkpoint, dict):
            cp_filename = _entry_get(checkpoint, "filename", "file", default="")
            if isinstance(cp_filename, str) and cp_filename.strip():
                cp_timestamp = _entry_get(checkpoint, "timestamp", default=0)
                checkpoint_code = _read_function_code(
                    cp_filename,
                    str(_entry_get(checkpoint, "name", default="f") or "f"),
                    float(cp_timestamp) if _is_number(cp_timestamp) else 0.0,
                    _entry_get(checkpoint, "family"),
                    _entry_get(checkpoint, "order"),
                    _entry_get(checkpoint, "meshId", "mesh_id"),
                    _entry_get(checkpoint, "backend"),
                )
        implantation = _entry_get(entry, "implantation")
        if checkpoint_code is not None:
            source_lines.append(
                f"F.HeatSource(value={checkpoint_code}, volume={vol_var})"
                if "heat" in kind
                else f"F.ParticleSource(value={checkpoint_code}, volume={vol_var}, species={species_var})"
            )
            continue
        if isinstance(implantation, dict) and "heat" not in kind:
            phi = _entry_get(implantation, "phi")
            rp = _entry_get(implantation, "rP", "rp", "Rp", "R_p")
            sigma = _entry_get(implantation, "sigma")
            phi_code = _value_to_python(phi if phi is not None else 0)
            rp_code = _value_to_python(rp if rp is not None else 0)
            sigma_code = _value_to_python(sigma if sigma is not None else 1.0)
            source_lines.append(
                f"F.ParticleSource(value=lambda x: {phi_code} / ({sigma_code} * 2.5066282746310002) "
                f"* __import__('ufl').exp(-((x[0] - {rp_code}) / {sigma_code})**2 / 2), "
                f"volume={vol_var}, species={species_var})"
            )
            continue
        value_code = _value_to_python(_unwrap_value(entry))
        dep_map = _entry_get(entry, *_SPECIES_DEPENDENT_ALIASES)
        dep_text = None
        if isinstance(dep_map, dict) and dep_map and not _looks_like_callable_descriptor(dep_map):
            dep_text = _species_dependent_to_python(dep_map, species_var_for)
        if "heat" in kind:
            source_lines.append(f"F.HeatSource(value={value_code}, volume={vol_var})")
        elif dep_text is not None:
            source_lines.append(
                f"F.ParticleSource(value={value_code}, volume={vol_var}, "
                f"species={species_var}, species_dependent_value={dep_text})"
            )
        else:
            source_lines.append(
                f"F.ParticleSource(value={value_code}, volume={vol_var}, species={species_var})"
            )
    if source_lines:
        lines.append("sources = [" + ", ".join(source_lines) + "]")
    else:
        lines.append("sources = []")
    lines.append("")

    # Initial conditions
    if include_comments:
        lines.append("# Initial conditions")
    ic_lines: list[str] = []
    for entry in initial_conditions:
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower() if kind_raw is not None else "concentration"
        vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume", "subdomainId")
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id", "volumeId")
        vol_var = volume_var_for(vol_ref)
        checkpoint = _entry_get(entry, "checkpoint")
        if isinstance(checkpoint, dict):
            filename = _entry_get(checkpoint, "filename", "file", default="")
            name = _entry_get(checkpoint, "name", default="f") or "f"
            timestamp = _entry_get(checkpoint, "timestamp", default=0)
            timestamp_value = float(timestamp) if _is_number(timestamp) else 0.0
            value_code = _read_function_code(
                str(filename),
                str(name),
                timestamp_value,
                _entry_get(checkpoint, "family"),
                _entry_get(checkpoint, "order"),
                _entry_get(checkpoint, "meshId", "mesh_id"),
                _entry_get(checkpoint, "backend"),
            )
        else:
            value_code = _value_to_python(_unwrap_value(entry))
        if "temperature" in kind:
            ic_lines.append(f"F.InitialTemperature(value={value_code}, volume={vol_var})")
        else:
            species_ref = _entry_get(entry, "speciesId", "species_id", "species", "speciesName")
            species_var = species_var_for(species_ref)
            ic_lines.append(
                f"F.InitialConcentration(value={value_code}, volume={vol_var}, species={species_var})"
            )
    if ic_lines:
        lines.append("initial_conditions = [" + ", ".join(ic_lines) + "]")
    else:
        lines.append("initial_conditions = []")
    lines.append("")

    # Boundary conditions
    if include_comments:
        lines.append("# Boundary conditions")
    bc_lines: list[str] = []

    def _pressure_code_for(value: Any) -> str:
        resolved = _gas_species_var_from_reference(value, gas_species_vars, gas_species_vars_by_id)
        if resolved is not None:
            return resolved
        gas_name = _bc_gas_species_name(
            {"pressure": value, "gasPressure": value}, set(gas_species_vars.keys())
        )
        if gas_name is not None and gas_name in gas_species_vars:
            return gas_species_vars[gas_name]
        if _is_gas_species_reference(value):
            if isinstance(value, dict):
                raw_name = _entry_get(value, "name", "gasSpecies")
                if isinstance(raw_name, str) and raw_name.strip() in gas_species_vars:
                    return gas_species_vars[raw_name.strip()]
            # Fallback: the live gas pressure unknown.
            if gas_species_vars:
                return next(iter(gas_species_vars.values()), "0")
        return _pressure_to_python(value if value is not None else 0)

    for entry in boundaries:
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower().replace("_", "-") if kind_raw is not None else ""
        # Heat-transfer boundary conditions belong to heat_model.py, not the hydrogen problem.
        if "heat-flux" in kind or "heatflux" in kind or "temperature" in kind:
            continue
        surf_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain_id", "subdomain")
        if isinstance(surf_ref, dict):
            surf_ref = _entry_get(surf_ref, "id")
        surf_var = surface_var_for(surf_ref)
        species_ref = _entry_get(entry, "speciesId", "species_id", "species", "speciesName")
        species_var = species_var_for(species_ref)
        enforce = _entry_get(entry, "enforceWeakly", "enforce_weakly", "enforceWeak")
        penalty = _entry_get(entry, "penalty")
        weak_args = ""
        if enforce is True:
            weak_args += ", enforce_weakly=True"
        if penalty is not None and _is_number(penalty):
            weak_args += f", penalty={repr(float(penalty))}"
        if "surface" in kind and "reaction" in kind:
            gas_pressure = _entry_get(entry, "gasPressure", "gas_pressure", "pressure")
            pressure_code = _pressure_code_for(gas_pressure if gas_pressure is not None else 0)
            k_r0 = _entry_get(entry, "kR0", "k_r0", "kr0", "kR0")
            e_kr = _entry_get(entry, "eKr", "E_kr", "ekr", "Ekr")
            k_d0 = _entry_get(entry, "kD0", "k_d0", "kd0")
            e_kd = _entry_get(entry, "eKd", "E_kd", "ekd")
            reactant_ids = _extract_id_list(entry, "reactantIds", "speciesIds", "reactants")
            reactant_text = (
                "[" + ", ".join(species_var_for(ref) for ref in reactant_ids) + "]"
                if reactant_ids
                else f"[{species_var}]"
            )
            bc_lines.append(
                f"F.SurfaceReactionBC(reactant={reactant_text}, gas_pressure={pressure_code}, "
                f"k_r0={_value_to_python(k_r0 if k_r0 is not None else 0)}, "
                f"E_kr={_value_to_python(e_kr if e_kr is not None else 0)}, "
                f"k_d0={_value_to_python(k_d0 if k_d0 is not None else 0)}, "
                f"E_kd={_value_to_python(e_kd if e_kd is not None else 0)}, "
                f"subdomain={surf_var})"
            )
        elif "sievert" in kind:
            s0 = _value_to_python(_material_field(entry, "S_0", "s0", "S0"))
            es = _value_to_python(_material_field(entry, "E_S", "eS", "ES"))
            pressure = _entry_get(entry, "pressure", "gasPressure", "gas_pressure")
            pressure_code = _pressure_code_for(pressure if pressure is not None else 0)
            bc_lines.append(
                f"F.SievertsBC(subdomain={surf_var}, S_0={s0}, E_S={es}, "
                f"pressure={pressure_code}, species={species_var}{weak_args})"
            )
        elif "henry" in kind:
            h0 = _value_to_python(_material_field(entry, "H_0", "h0", "H0"))
            eh = _value_to_python(_material_field(entry, "E_H", "eH", "EH"))
            pressure = _entry_get(entry, "pressure", "gasPressure", "gas_pressure")
            pressure_code = _pressure_code_for(pressure if pressure is not None else 0)
            bc_lines.append(
                f"F.HenrysBC(subdomain={surf_var}, H_0={h0}, E_H={eh}, "
                f"pressure={pressure_code}, species={species_var}{weak_args})"
            )
        elif "heat-flux" in kind or "heatflux" in kind:
            value_code = _value_to_python(_unwrap_value(entry))
            bc_lines.append(f"F.HeatFluxBC(subdomain={surf_var}, value={value_code})")
        elif "particle-flux" in kind or "particleflux" in kind:
            value_code = _value_to_python(_unwrap_value(entry))
            dep_map = _entry_get(entry, *_SPECIES_DEPENDENT_ALIASES)
            dep_text = None
            if isinstance(dep_map, dict) and dep_map:
                if not _looks_like_callable_descriptor(dep_map):
                    dep_text = _species_dependent_to_python(dep_map, species_var_for)
            if dep_text is not None:
                bc_lines.append(
                    f"F.ParticleFluxBC(subdomain={surf_var}, value={value_code}, "
                    f"species={species_var}, species_dependent_value={dep_text})"
                )
            else:
                bc_lines.append(
                    f"F.ParticleFluxBC(subdomain={surf_var}, value={value_code}, species={species_var})"
                )
        elif "flux" in kind:
            value_code = _value_to_python(_unwrap_value(entry))
            bc_lines.append(
                f"F.ParticleFluxBC(subdomain={surf_var}, value={value_code}, species={species_var})"
            )
        elif "outflow" in kind:
            bc_lines.append(f"F.OutflowBC(subdomain={surf_var}, species={species_var})")
        elif "temperature" in kind:
            value_code = _value_to_python(_unwrap_value(entry))
            bc_lines.append(
                f"F.FixedTemperatureBC(subdomain={surf_var}, value={value_code}{weak_args})"
            )
        else:
            value_code = _value_to_python(_unwrap_value(entry))
            bc_lines.append(
                f"F.FixedConcentrationBC(subdomain={surf_var}, value={value_code}, "
                f"species={species_var}{weak_args})"
            )
    if bc_lines:
        lines.append("boundary_conditions = [" + ", ".join(bc_lines) + "]")
    else:
        lines.append("boundary_conditions = []")
    lines.append("")

    # Drift terms (divergence form: J = -D grad(c) + c v; flux BCs constrain the total flux)
    if include_comments:
        lines.append("# Drift terms")
    drift_lines: list[str] = []
    spatial_velocity_lines: list[str] = []
    constant_velocity_used = False
    constant_velocity_mesh = f"{mesh_var or 'mesh'}.mesh"
    if _uses_velocity_checkpoint(state):
        lines.extend(_velocity_checkpoint_helper_lines())
        lines.append("")
    expression_velocity_count = sum(
        1
        for entry in drift_entries
        if _spatial_velocity_components(
            _entry_get(entry, "velocity", "velocityField", "velocity_field", "vel")
        )
        is not None
    )
    for entry_index, entry in enumerate(drift_entries):
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = (
            str(kind_raw).lower().replace("-", "").replace("_", "") if kind_raw is not None else ""
        )
        species_ref = _entry_get(entry, "speciesId", "species_id", "species", "speciesName")
        species_var = species_var_for(species_ref)
        vol_ref = _entry_get(
            entry, "subdomainId", "subdomain_id", "volumeId", "volume_id", "volume"
        )
        if isinstance(vol_ref, dict):
            vol_ref = _entry_get(vol_ref, "id")
        vol_var = volume_var_for(vol_ref)
        if "soret" in kind:
            q_star = _entry_get(entry, "Q_star", "qStar", "q_star", "qstar", default=0)
            drift_lines.append(
                f"F.SoretTerm(species={species_var}, Q_star={_value_to_python(q_star)}, subdomain={vol_var})"
            )
        elif "electromigration" in kind:
            charge = _entry_get(entry, "charge", "z", default=0)
            potential = _entry_get(entry, "potential", "phi")
            potential_code = _value_to_python(potential if potential is not None else 0)
            drift_lines.append(
                f"F.ElectromigrationTerm(species={species_var}, charge={_value_to_python(charge)}, "
                f"potential={potential_code}, subdomain={vol_var})"
            )
        elif "stress" in kind:
            partial_molar_volume = _entry_get(
                entry, "partialMolarVolume", "partial_molar_volume", "V_H", "v_h"
            )
            hydrostatic_stress = _entry_get(
                entry, "hydrostaticStress", "hydrostatic_stress", "sigma_h", "sigmaH"
            )
            drift_lines.append(
                f"F.StressDriftTerm(species={species_var}, "
                f"partial_molar_volume={_value_to_python(partial_molar_volume if partial_molar_volume is not None else 0)}, "
                f"hydrostatic_stress={_value_to_python(hydrostatic_stress if hydrostatic_stress is not None else 0)}, "
                f"subdomain={vol_var})"
            )
        elif "advection" in kind:
            velocity = _entry_get(entry, "velocity", "velocityField", "velocity_field", "vel")
            velocity_kind_value = (
                str(_entry_get(velocity, "kind", "type", "source") or "").lower()
                if isinstance(velocity, dict)
                else ""
            )
            if isinstance(velocity, dict) and velocity_kind_value == "expression":
                raw_components = _entry_get(velocity, "components")
                components = [
                    component.strip()
                    for component in (raw_components if isinstance(raw_components, list) else [])
                    if isinstance(component, str) and component.strip()
                ]
                if not components:
                    velocity_code = "None  # missing spatial velocity components"
                else:
                    velocity_var = (
                        "velocity" if expression_velocity_count <= 1 else f"velocity_{entry_index}"
                    )
                    velocity_space_var = (
                        "velocity_space"
                        if expression_velocity_count <= 1
                        else f"velocity_space_{entry_index}"
                    )
                    spatial_velocity_lines.append("# Spatial velocity expression")
                    spatial_velocity_lines.append(
                        f"{velocity_space_var} = dolfinx.fem.functionspace({constant_velocity_mesh}, "
                        f'basix.ufl.element("Lagrange", {constant_velocity_mesh}.topology.cell_name(), 2, '
                        f"shape=({constant_velocity_mesh}.geometry.dim,)))"
                    )
                    spatial_velocity_lines.append(
                        f"{velocity_var} = dolfinx.fem.Function({velocity_space_var})"
                    )
                    spatial_velocity_lines.append(
                        "# Broadcast each component so constant entries (0.0) match the coordinate shape"
                    )
                    spatial_velocity_lines.append(
                        f"{velocity_var}.interpolate(lambda x: np.array([np.broadcast_to(component, "
                        f"x.shape[1]) for component in ({', '.join(components)})]))"
                    )
                    velocity_code = velocity_var
            elif (
                isinstance(velocity, dict)
                and velocity_kind_value not in ("fem-function", "femfunction")
                and _looks_like_callable_descriptor(velocity)
            ):
                vector_values = _parse_constant_vector_literal(_descriptor_expression(velocity))
                if vector_values is not None:
                    constant_velocity_used = True
                    velocity_code = (
                        f"lambda t: {_CONSTANT_VELOCITY_HELPER}("
                        f"{constant_velocity_mesh}, {vector_values!r})"
                    )
                else:
                    velocity_code = _value_to_python(velocity, default_args="t")
            elif isinstance(velocity, dict):
                kind_value = _entry_get(velocity, "kind", "type", "source")
                if kind_value is not None and "fem" in str(kind_value).lower():
                    checkpoint = _entry_get(velocity, "checkpoint")
                    filename = str(_entry_get(velocity, "filename", "file") or "").strip()
                    if not isinstance(checkpoint, dict) and filename:
                        checkpoint = {"filename": filename, "name": "velocity", "timestamp": 0}
                    if isinstance(checkpoint, dict):
                        checkpoint_filename = str(
                            _entry_get(checkpoint, "filename", "file") or filename
                        ).strip()
                        if checkpoint_filename:
                            timestamp = _entry_get(checkpoint, "timestamp", default=0)
                            timestamp_value = float(timestamp) if _is_number(timestamp) else 0.0
                            family = _entry_get(checkpoint, "family")
                            if not isinstance(family, str) or not family.strip():
                                family = "P"
                            order = _entry_get(checkpoint, "order")
                            if not isinstance(order, int) or isinstance(order, bool):
                                order = 1
                            backend = _entry_get(checkpoint, "backend")
                            if not isinstance(backend, str) or not backend:
                                backend = _infer_checkpoint_backend(checkpoint_filename) or "h5py"
                            velocity_code = (
                                f"_festim_velocity_from_checkpoint({constant_velocity_mesh}, "
                                f"{checkpoint_filename!r}, "
                                f"{str(_entry_get(checkpoint, 'name', default='velocity') or 'velocity')!r}, "
                                f"{timestamp_value!r}, {family!r}, {order}, {backend!r})"
                            )
                        else:
                            velocity_code = "None  # missing velocity checkpoint file"
                    else:
                        velocity_code = (
                            f"None  # fem.Function velocity from {filename or 'upload'}; "
                            "add a checkpoint file"
                        )
                else:
                    vector_values = _parse_constant_vector_literal(_descriptor_expression(velocity))
                    if vector_values is not None:
                        constant_velocity_used = True
                        velocity_code = (
                            f"lambda t: {_CONSTANT_VELOCITY_HELPER}("
                            f"{constant_velocity_mesh}, {vector_values!r})"
                        )
                    else:
                        velocity_code = _value_to_python(velocity, default_args="t")
            elif velocity is not None:
                velocity_code = _value_to_python(velocity)
            else:
                velocity_code = "None  # missing velocity field"
            drift_lines.append(
                f"F.AdvectionTerm(velocity={velocity_code}, subdomain={vol_var}, species={species_var})"
            )
        else:
            drift_lines.append(f"# Unknown drift kind {kind_raw!r} skipped")
    if constant_velocity_used:
        lines.extend(_constant_velocity_helper_lines())
        lines.append("")
    if spatial_velocity_lines:
        lines.extend(spatial_velocity_lines)
        lines.append("")
    if drift_lines:
        lines.append("drift_terms = [" + ", ".join(drift_lines) + "]")
    else:
        lines.append("drift_terms = []")
    lines.append("")

    # Temperature
    if include_comments:
        lines.append("# Temperature")
    lines.append(f"temperature = {_temperature_code(state)}")
    lines.append("")

    # Interfaces (discontinuous LTE + kinetics)
    if include_comments:
        lines.append("# Interfaces")
    interface_lines: list[str] = []
    for _idx, entry in enumerate(interface_entries):
        raw_id = _id_of(entry)
        ident = raw_id if raw_id is not None else _idx
        subs = _interface_subdomains_list(entry) or []
        if len(subs) != 2:
            interface_lines.append(f"# Interface {ident} skipped: needs exactly two subdomains")
            continue
        first_var = next((v for i, v in volume_vars if i == subs[0]), f"vol_{subs[0]}")
        second_var = next((v for i, v in volume_vars if i == subs[1]), f"vol_{subs[1]}")
        mode = _interface_mode(entry)
        if mode == "lte":
            method_raw = _entry_get(entry, *_METHOD_ALIASES)
            method_text = (
                str(method_raw).lower().strip()
                if isinstance(method_raw, str) and str(method_raw).strip()
                else "penalty"
            )
            penalty_term = _entry_get(entry, *_PENALTY_TERM_ALIASES)
            penalty_code = _value_to_python(penalty_term if penalty_term is not None else 10.0)
            interface_lines.append(
                f"F.Interface(id={ident}, subdomains=[{first_var}, {second_var}], "
                f"penalty_term={penalty_code}, method=F.InterfaceMethod.{method_text})"
            )
        else:
            k_plus = _entry_get(entry, *_KPLUS_ALIASES)
            k_minus = _entry_get(entry, *_KMINUS_ALIASES)
            k_plus_code = _value_to_python(k_plus if k_plus is not None else 0)
            k_minus_code = _value_to_python(k_minus if k_minus is not None else 0)
            reactants = _extract_id_list(entry, *_REACTANT_ALIASES) or []
            products = _extract_id_list(entry, *_PRODUCT_ALIASES) or []
            reactants_text = "[" + ", ".join(species_var_for(ref) for ref in reactants) + "]"
            products_text = "[" + ", ".join(species_var_for(ref) for ref in products) + "]"
            interface_lines.append(
                f"F.InterfaceReaction(id={ident}, subdomains=[{first_var}, {second_var}], "
                f"k_plus={k_plus_code}, k_minus={k_minus_code}, "
                f"reactants={reactants_text}, products={products_text or 'None'})"
            )
    if interface_lines:
        lines.append("interfaces = [" + ", ".join(interface_lines) + "]")
    else:
        lines.append("interfaces = []")
    lines.append("")

    # Enclosures (gas species are defined above; openings live here)
    if include_comments:
        lines.append("# Enclosures")
    enclosure_lines: list[str] = []
    for _idx, entry in enumerate(enclosure_entries):
        volume = _enclosure_volume(entry)
        volume_code = _value_to_python(volume if volume is not None else 0)
        temp = _enclosure_temperature(entry)
        temp_code = _value_to_python(temp if temp is not None else 500)
        species_list = _enclosure_species_list(entry)
        species_vars_list: list[str] = []
        for gas in species_list:
            if isinstance(gas, bool):
                continue
            if isinstance(gas, int):
                # speciesIds reference to a top-level gas species.
                species_vars_list.append(gas_species_vars_by_id.get(gas, f"gas_species_{gas}"))
            elif isinstance(gas, str) and gas.strip():
                species_vars_list.append(gas_species_vars.get(gas.strip(), f"gas_{_idx}"))
            elif isinstance(gas, dict):
                raw_gas_id = _entry_get(gas, "id")
                if (
                    isinstance(raw_gas_id, int)
                    and not isinstance(raw_gas_id, bool)
                    and raw_gas_id in gas_species_vars_by_id
                ):
                    species_vars_list.append(gas_species_vars_by_id[raw_gas_id])
                    continue
                gas_name = str(_entry_get(gas, "name", default=""))
                species_vars_list.append(gas_species_vars.get(gas_name, f"gas_{_idx}"))
        species_text = "[" + ", ".join(species_vars_list) + "]"
        surfaces_raw = _entry_get(entry, *_SURFACES_ENC_ALIASES)
        surfaces_text = "None"
        if isinstance(surfaces_raw, dict):
            parts = []
            for key, area in surfaces_raw.items():
                try:
                    key_id = int(str(key).strip())
                except ValueError:
                    continue
                surf_var = next((v for i, v in surface_vars if i == key_id), f"surf_{key_id}")
                parts.append(f"{surf_var}: {area!r}")
            surfaces_text = "{" + ", ".join(parts) + "}"
        elif isinstance(surfaces_raw, list) and surfaces_raw:
            if all(isinstance(item, dict) for item in surfaces_raw):
                parts = []
                for item in surfaces_raw:
                    sid = _entry_get(item, "surfaceId", "surface_id", "id")
                    area = _entry_get(item, "area", "value")
                    if isinstance(sid, int):
                        surf_var = next((v for i, v in surface_vars if i == sid), f"surf_{sid}")
                        parts.append(f"{surf_var}: {area!r}")
                surfaces_text = "{" + ", ".join(parts) + "}"
            else:
                surf_vars = []
                for item in surfaces_raw:
                    sid = item if isinstance(item, int) else None
                    if sid is None and isinstance(item, dict):
                        inner = _entry_get(item, "id", "surfaceId")
                        sid = inner if isinstance(inner, int) else None
                    if sid is not None:
                        surf_vars.append(
                            next((v for i, v in surface_vars if i == sid), f"surf_{sid}")
                        )
                surfaces_text = "[" + ", ".join(surf_vars) + "]"
        opening_lines: list[str] = []
        for opening in _enclosure_openings_list(entry):
            if not isinstance(opening, dict):
                continue
            kind = _opening_kind(opening)
            if kind == "pump":
                speed = _entry_get(opening, *_PUMP_SPEED_ALIASES)
                opening_lines.append(
                    f"F.Pump(pumping_speed={_value_to_python(speed if speed is not None else 0)})"
                )
            elif kind == "reservoir":
                cond = _entry_get(opening, *_CONDUCTANCE_ALIASES)
                pres = _entry_get(opening, "pressure", "reservoirPressure", "P")
                opening_lines.append(
                    f"F.Reservoir(conductance={_value_to_python(cond if cond is not None else 0)}, "
                    f"pressure={_value_to_python(pres if pres is not None else 0)})"
                )
            elif kind == "prescribed-flow-rate":
                flow = _entry_get(opening, *_FLOW_RATE_ALIASES)
                opening_lines.append(
                    f"F.PrescribedFlowRate(flow_rate={_value_to_python(flow if flow is not None else 0)})"
                )
            elif kind == "connection":
                cond = _entry_get(opening, *_CONDUCTANCE_ALIASES)
                refs = _opening_species_list(opening)
                ref_vars: list[str] = []
                for ref in refs:
                    if isinstance(ref, str) and ref.strip():
                        ref_vars.append(gas_species_vars.get(ref.strip(), ref.strip()))
                    elif isinstance(ref, dict):
                        raw_name = _entry_get(ref, "name")
                        if isinstance(raw_name, str):
                            ref_vars.append(gas_species_vars.get(raw_name, raw_name))
                ref_text = "(" + ", ".join(ref_vars) + ")"
                opening_lines.append(
                    f"F.EnclosureConnection(conductance={_value_to_python(cond if cond is not None else 0)}, species={ref_text})"
                )
        openings_text = "[" + ", ".join(opening_lines) + "]"
        enclosure_name = _entry_get(entry, "name")
        name_text = (
            f", name={str(enclosure_name)!r}"
            if isinstance(enclosure_name, str) and enclosure_name
            else ""
        )
        gas_constant = _entry_get(entry, *_GAS_CONSTANT_ALIASES)
        gas_constant_text = (
            "F.R" if isinstance(gas_constant, str) and gas_constant.strip() == "R" else "F.k_B_SI"
        )
        if surfaces_text != "None":
            enclosure_lines.append(
                f"F.Enclosure(volume={volume_code}, species={species_text}, "
                f"temperature={temp_code}, surfaces={surfaces_text}, "
                f"openings={openings_text}, gas_constant={gas_constant_text}{name_text})"
            )
        else:
            enclosure_lines.append(
                f"F.Enclosure(volume={volume_code}, species={species_text}, "
                f"temperature={temp_code}, openings={openings_text}, "
                f"gas_constant={gas_constant_text}{name_text})"
            )
    if enclosure_lines:
        lines.append("enclosures = [" + ", ".join(enclosure_lines) + "]")
    else:
        lines.append("enclosures = []")
    lines.append("")

    # Settings
    if include_comments:
        lines.append("# Settings")
    atol_text = _tolerance_to_python(settings.get("atol"), "10000000000.0")
    rtol_text = _tolerance_to_python(settings.get("rtol"), "1e-10")
    max_it = _entry_get(settings, "maxIterations", "max_iterations", "max_iterations")
    if not isinstance(max_it, int) or isinstance(max_it, bool):
        max_it = 30
    transient = bool(settings.get("transient", False))
    final_time = settings.get("finalTime", settings.get("final_time"))
    degree = _entry_get(settings, "elementDegree", "element_degree")
    if not isinstance(degree, int) or isinstance(degree, bool):
        degree = 1
    convergence = _entry_get(settings, "convergenceCriterion", "convergence_criterion")
    convergence_text = (
        f", convergence_criterion={str(convergence)!r}" if isinstance(convergence, str) else ""
    )
    export_time_atol = _entry_get(settings, "exportTimeAtol", "export_time_atol")
    if not (
        _is_number(export_time_atol)
        and math.isfinite(float(export_time_atol))  # type: ignore[arg-type]
        and float(export_time_atol) >= 0  # type: ignore[arg-type]
    ):
        export_time_atol = 0.0
    export_time_rtol = _entry_get(settings, "exportTimeRtol", "export_time_rtol")
    if not (
        _is_number(export_time_rtol)
        and math.isfinite(float(export_time_rtol))  # type: ignore[arg-type]
        and float(export_time_rtol) >= 0  # type: ignore[arg-type]
    ):
        export_time_rtol = 1e-5
    # Emit only non-default tolerances so a default case still runs on FESTIM
    # builds that predate the export-time keywords.
    export_times_parts: list[str] = []
    if float(export_time_atol) != 0.0:  # type: ignore[arg-type]
        export_times_parts.append(f"export_time_atol={float(export_time_atol)!r}")  # type: ignore[arg-type]
    if float(export_time_rtol) != 1e-5:  # type: ignore[arg-type]
        export_times_parts.append(f"export_time_rtol={float(export_time_rtol)!r}")  # type: ignore[arg-type]
    export_times_text = f", {', '.join(export_times_parts)}" if export_times_parts else ""
    petsc_options = _entry_get(settings, "petscOptions", "petsc_options")
    petsc_options_line = (
        f"    petsc_options={petsc_options!r},"
        if isinstance(petsc_options, dict) and petsc_options
        else None
    )
    show_progress_bar = _entry_get(settings, "showProgressBar", "show_progress_bar")
    show_progress_bar = show_progress_bar if isinstance(show_progress_bar, bool) else True
    final_part = f", final_time={final_time!r}" if _is_number(final_time) else ""
    lines.append(
        f"settings = F.Settings(atol={atol_text}, rtol={rtol_text}, "
        f"max_iterations={max_it}, transient={transient!r}{final_part}, "
        f"element_degree={degree}{convergence_text}{export_times_text})"
    )
    stepsize = _entry_get(settings, "stepsize", "stepSize", "step_size")
    if stepsize is not None:
        if _is_number(stepsize):
            lines.append(f"settings.stepsize = F.Stepsize(initial_value={stepsize!r})")
        elif isinstance(stepsize, dict):
            initial = _entry_get(stepsize, "initialValue", "initial_value", "initial", "value")
            if _is_number(initial):
                step_args = [f"initial_value={initial!r}"]
                growth = _entry_get(stepsize, "growthFactor", "growth_factor")
                if _is_number(growth):
                    step_args.append(f"growth_factor={growth!r}")
                cutback = _entry_get(stepsize, "cutbackFactor", "cutback_factor")
                if _is_number(cutback):
                    step_args.append(f"cutback_factor={cutback!r}")
                target = _entry_get(stepsize, "targetNbIterations", "target_nb_iterations")
                if isinstance(target, int) and not isinstance(target, bool):
                    step_args.append(f"target_nb_iterations={target!r}")
                max_stepsize = _entry_get(stepsize, "maxStepsize", "max_stepsize")
                if max_stepsize is not None:
                    step_args.append(
                        f"max_stepsize={_value_to_python(max_stepsize, default_args='t')}"
                    )
                milestones = _stepsize_milestones(settings, exports)
                if milestones:
                    step_args.append(f"milestones={milestones!r}")
                milestone = _entry_get(stepsize, "milestoneTolerance", "milestone_tolerance")
                if _is_number(milestone):
                    step_args.append(f"milestone_tolerance={float(milestone)!r}")  # type: ignore[arg-type]
                lines.append(f"settings.stepsize = F.Stepsize({', '.join(step_args)})")
    log_level = _entry_get(settings, "logLevel", "log_level")
    if log_level in ("INFO", "DEBUG"):
        lines.append("import dolfinx.log")
        lines.append(f"dolfinx.log.set_log_level(dolfinx.log.LogLevel.{log_level})")
    if include_comments:
        lines.append(
            "# Solver troubleshooting: SNES diverge -> reduce dt / refine mesh; "
            "zero solution -> check atol (start 1e10/1e-10)"
        )
    lines.append("")

    # Exports
    if include_comments:
        lines.append("# Exports")
    export_lines: list[str] = []
    for entry in exports:
        kind_raw = _entry_get(entry, "kind", "type", "class")
        kind = str(kind_raw).lower().replace("-", "").replace("_", "") if kind_raw else ""
        filename = _entry_get(entry, "filename", "file")
        species_ref = _entry_get(entry, "field", "speciesId", "species")
        species_var = species_var_for(species_ref)
        volume_ref = _entry_get(entry, "volumeId", "volume", "subdomainId", "subdomain")
        if isinstance(volume_ref, dict):
            volume_ref = _entry_get(volume_ref, "id")
        volume_var = volume_var_for(volume_ref)
        fmt_raw = _entry_get(entry, "format", "fileFormat", "file_format")
        fmt_text = str(fmt_raw).lower() if isinstance(fmt_raw, str) and fmt_raw else None
        title = _entry_get(entry, "title")
        export_times = _export_times(entry)
        times_text = f", times={export_times!r}" if export_times else ""
        title_text = f", title={str(title)!r}" if isinstance(title, str) and title else ""
        checkpoint_backend_text = ""
        if fmt_text == "checkpoint":
            inferred_backend = (
                _infer_checkpoint_backend(str(filename)) if isinstance(filename, str) else None
            )
            backend_value = inferred_backend or "adios2"
            checkpoint_backend_text = f", backend={backend_value!r}"
        subdomain_id = _entry_get(entry, "subdomainId", "volumeId")
        export_subdomain_text = (
            f", subdomain={volume_var}"
            if isinstance(subdomain_id, int) and not isinstance(subdomain_id, bool)
            else ""
        )
        if kind == "totalvolume":
            fname = str(filename) if isinstance(filename, str) and filename else "inventory.csv"
            export_lines.append(
                f"F.TotalVolume(field={species_var}, volume={volume_var}, filename={fname!r})"
            )
        elif kind == "averagevolume":
            fname = str(filename) if isinstance(filename, str) and filename else "average.csv"
            export_lines.append(
                f"F.AverageVolume(field={species_var}, volume={volume_var}, filename={fname!r})"
            )
        elif kind in ("maximumvolume", "maxvolume"):
            fname = str(filename) if isinstance(filename, str) and filename else "maximum.csv"
            export_lines.append(
                f"F.MaximumVolume(field={species_var}, volume={volume_var}, filename={fname!r})"
            )
        elif kind in ("minimumvolume", "minvolume"):
            fname = str(filename) if isinstance(filename, str) and filename else "minimum.csv"
            export_lines.append(
                f"F.MinimumVolume(field={species_var}, volume={volume_var}, filename={fname!r})"
            )
        elif kind == "totalsurface":
            fname = str(filename) if isinstance(filename, str) and filename else "total_surface.csv"
            surface_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain")
            if isinstance(surface_ref, dict):
                surface_ref = _entry_get(surface_ref, "id")
            surface_var = surface_var_for(surface_ref)
            export_lines.append(
                f"F.TotalSurface(field={species_var}, surface={surface_var}, filename={fname!r})"
            )
        elif kind == "averagesurface":
            fname = (
                str(filename) if isinstance(filename, str) and filename else "average_surface.csv"
            )
            surface_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain")
            if isinstance(surface_ref, dict):
                surface_ref = _entry_get(surface_ref, "id")
            surface_var = surface_var_for(surface_ref)
            export_lines.append(
                f"F.AverageSurface(field={species_var}, surface={surface_var}, filename={fname!r})"
            )
        elif kind in ("maximumsurface", "maxsurface"):
            fname = (
                str(filename) if isinstance(filename, str) and filename else "maximum_surface.csv"
            )
            surface_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain")
            if isinstance(surface_ref, dict):
                surface_ref = _entry_get(surface_ref, "id")
            surface_var = surface_var_for(surface_ref)
            export_lines.append(
                f"F.MaximumSurface(field={species_var}, surface={surface_var}, filename={fname!r})"
            )
        elif kind in ("minimumsurface", "minsurface"):
            fname = (
                str(filename) if isinstance(filename, str) and filename else "minimum_surface.csv"
            )
            surface_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain")
            if isinstance(surface_ref, dict):
                surface_ref = _entry_get(surface_ref, "id")
            surface_var = surface_var_for(surface_ref)
            export_lines.append(
                f"F.MinimumSurface(field={species_var}, surface={surface_var}, filename={fname!r})"
            )
        elif kind == "surfaceflux":
            fname = str(filename) if isinstance(filename, str) and filename else "surface_flux.csv"
            surface_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain")
            if isinstance(surface_ref, dict):
                surface_ref = _entry_get(surface_ref, "id")
            surface_var = surface_var_for(surface_ref)
            export_lines.append(
                f"F.SurfaceFlux(field={species_var}, surface={surface_var}, filename={fname!r})"
            )
        elif kind in ("profile1d", "profile", "profile1dexport"):
            subdomain_id = _entry_get(entry, "subdomainId", "volumeId")
            if isinstance(subdomain_id, int) and not isinstance(subdomain_id, bool):
                export_lines.append(
                    f"F.Profile1DExport(field={species_var}, subdomain={volume_var}{times_text})"
                )
            else:
                export_lines.append(f"F.Profile1DExport(field={species_var}{times_text})")
        elif kind in ("speciesexport", "species"):
            fname = str(filename) if isinstance(filename, str) and filename else "field.vtkhdf"
            subdomain_id = _entry_get(entry, "subdomainId", "volumeId")
            subdomain_text = (
                f", subdomain={volume_var}"
                if isinstance(subdomain_id, int) and not isinstance(subdomain_id, bool)
                else ""
            )
            export_lines.append(
                f"F.SpeciesExport(filename={fname!r}, field=[{species_var}], "
                f"format={fmt_text!r}{subdomain_text}{times_text}{checkpoint_backend_text})"
                if fmt_text is not None
                else f"F.SpeciesExport(filename={fname!r}, field=[{species_var}], "
                f"format='vtkhdf'{subdomain_text}{times_text})"
            )
        elif kind == "temperatureexport":
            export_lines.append(_temperature_export_code(entry))
        elif kind in ("customquantity", "custom"):
            fname = str(filename) if isinstance(filename, str) and filename else "custom.csv"
            expr_raw = _entry_get(entry, "expr", "expression", "code")
            if isinstance(expr_raw, dict):
                expr_code = _value_to_python(expr_raw, default_args="kwargs")
                if "kwargs" not in expr_code and "lambda" in expr_code:
                    expr_code = expr_code.replace("lambda t:", "lambda **kwargs:", 1)
            elif isinstance(expr_raw, str) and expr_raw.strip():
                expr_code = expr_raw.strip()
                if not expr_code.startswith("lambda"):
                    expr_code = f"lambda **kwargs: {expr_code}"
            elif isinstance(entry.get("expression"), str):
                expr_code = f"lambda **kwargs: {str(entry.get('expression')).strip()}"
            else:
                expr_code = "lambda **kwargs: kwargs.get('H', 0)"
            export_lines.append(
                f"F.CustomQuantity(expr={expr_code}, subdomain={volume_var}, "
                f"filename={fname!r}{title_text})"
            )
        elif kind in ("customfieldexport", "customfield"):
            export_lines.append(_custom_field_export_code(entry, volume_var))
        elif kind in ("gaspressure", "gaspressureexport"):
            field_var = None
            for key in ("name", "field", "speciesId", "species", "gasSpecies", "gas_species"):
                raw = _entry_get(entry, key)
                if raw is None:
                    continue
                resolved = _gas_species_var_from_reference(
                    raw, gas_species_vars, gas_species_vars_by_id
                )
                if resolved is not None:
                    field_var = resolved
                    break
            if field_var is None and gas_species_vars:
                field_var = next(iter(gas_species_vars.values()))
            if field_var is None:
                field_var = species_var
            fname = str(filename) if isinstance(filename, str) and filename else "gas_pressure.csv"
            export_lines.append(f"F.GasPressure(field={field_var}, filename={fname!r})")
        elif kind in ("reactionrateexport", "reactionrate"):
            direction = _entry_get(entry, "direction")
            direction_text = (
                str(direction).lower() if isinstance(direction, str) and direction else "both"
            )
            reaction_ref = _entry_get(entry, "reactionId", "reaction_id", "reaction")
            reaction_var = "reactions[0]" if reactions else "None"
            if isinstance(reaction_ref, int) and not isinstance(reaction_ref, bool):
                reaction_var = f"reactions[{reaction_ref}]" if reactions else "None"
            fname = (
                str(filename) if isinstance(filename, str) and filename else "reaction_rate.vtkhdf"
            )
            format_text = f", format={fmt_text!r}" if fmt_text is not None else ""
            export_lines.append(
                f"F.ReactionRateExport(reaction={reaction_var}, direction={direction_text!r}, "
                f"filename={fname!r}{format_text}{export_subdomain_text}{times_text}"
                f"{checkpoint_backend_text})"
            )
        elif kind:
            export_lines.append(f"# Unknown export kind {kind_raw!r} skipped")
    if export_lines:
        lines.append("exports = [" + ", ".join(export_lines) + "]")
    else:
        lines.append("exports = []")
    lines.append("")

    # Problem
    if include_comments:
        lines.append("# Problem")
    subdomain_vars = [var for _ident, var in volume_vars] + [var for _ident, var in surface_vars]
    species_vars = [str(info["var"]) for info in species_info]
    mesh_arg = mesh_var if mesh_var is not None else "None"
    element_immobile = _entry_get(settings, "elementImmobile", "element_immobile")
    problem_class = (
        "F.HydrogenTransportProblemDiscontinuous" if discontinuous else "F.HydrogenTransportProblem"
    )
    lines.append(f"model = {problem_class}(")
    lines.append(f"    mesh={mesh_arg},")
    lines.append(f"    subdomains=[{', '.join(subdomain_vars)}],")
    lines.append(f"    species=[{', '.join(species_vars)}],")
    lines.append("    reactions=reactions,")
    lines.append("    traps=traps,")
    lines.append("    initial_conditions=initial_conditions,")
    lines.append("    temperature=temperature,")
    lines.append("    sources=sources,")
    lines.append("    boundary_conditions=boundary_conditions,")
    lines.append("    drift_terms=drift_terms,")
    if discontinuous:
        lines.append("    interfaces=interfaces,")
        lines.append("    enclosures=enclosures,")
    lines.append("    settings=settings,")
    lines.append("    exports=exports,")
    if petsc_options_line is not None:
        lines.append(petsc_options_line)
    normalized_element_immobile = _normalize_element_immobile(element_immobile)
    if not discontinuous and normalized_element_immobile is not None:
        lines.append(f"    element_immobile={normalized_element_immobile!r},")
    lines.append(")")
    lines.append(f"model.show_progress_bar = {show_progress_bar!r}")
    lines.append("model.initialise()")
    lines.append("model.run()")
    lines.append("for _export in exports:")
    lines.append("    _close = getattr(_export, 'close', None)")
    lines.append("    if callable(_close):")
    lines.append("        _close()")
    lines.append("")
    model_py = "\n".join(lines)
    result: dict[str, Any] = {
        "success": True,
        "modelPy": model_py,
        "message": "Generated model script",
        "files": ["model.py"],
    }
    # Heat-only branch: standalone HeatTransferProblem (degree-1 hard-coded).
    if heat_entries:
        heat_lines: list[str] = []
        if include_shebang:
            heat_lines.append("#!/usr/bin/env python3")
            heat_lines.append("")
        if include_comments:
            heat_lines.append("# FESTIM project - generated heat model")
            heat_lines.append(f"# Project: {project_name}")
            heat_lines.append("")
        heat_lines.append("import festim as F")
        if _state_uses_ufl(state):
            heat_lines.append("import ufl")
        if any(_locator_of(entry) is not None for entry in [*volumes, *surfaces]) or any(
            isinstance(entry, dict) and entry.get("dim") is not None
            for entry in [*volumes, *surfaces]
        ):
            heat_lines.append("import numpy as np")
        heat_lines.append("")
        # Mesh, subdomains, and material binding are shared with the hydrogen
        # script; the standalone heat script reuses the same definitions.
        heat_lines.extend(shared_body)
        heat_lines.append("# Heat sources")
        heat_sources: list[str] = []
        for entry in sources:
            k = str(_entry_get(entry, "kind", "type", "class") or "").lower()
            if "heat" not in k:
                continue
            vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume", "subdomainId")
            if isinstance(vol_ref, dict):
                vol_ref = _entry_get(vol_ref, "id", "volumeId")
            heat_sources.append(
                f"F.HeatSource(value={_value_to_python(_unwrap_value(entry))}, "
                f"volume={volume_var_for(vol_ref)})"
            )
        heat_lines.append(
            "heat_sources = [" + ", ".join(heat_sources) + "]"
            if heat_sources
            else "heat_sources = []"
        )
        heat_lines.append("")
        heat_lines.append("# Heat boundary conditions")
        heat_bcs: list[str] = []
        for entry in boundaries:
            k = str(_entry_get(entry, "kind", "type", "class") or "").lower().replace("_", "-")
            surf_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain_id")
            if isinstance(surf_ref, dict):
                surf_ref = _entry_get(surf_ref, "id")
            surf_var = surface_var_for(surf_ref)
            if "temperature" in k or "fixed-temperature" in k:
                heat_bcs.append(
                    f"F.FixedTemperatureBC(subdomain={surf_var}, "
                    f"value={_value_to_python(_unwrap_value(entry))})"
                )
            elif "heat" in k and "flux" in k:
                heat_bcs.append(
                    f"F.HeatFluxBC(subdomain={surf_var}, "
                    f"value={_value_to_python(_unwrap_value(entry))})"
                )
        heat_lines.append(
            "heat_boundary_conditions = [" + ", ".join(heat_bcs) + "]"
            if heat_bcs
            else "heat_boundary_conditions = []"
        )
        heat_lines.append("")
        heat_temp_ics = [
            e
            for e in initial_conditions
            if "temperature" in str(_entry_get(e, "kind", "type", "class") or "").lower()
        ]
        if heat_temp_ics:
            first = heat_temp_ics[0]
            vol_ref = _entry_get(first, "volumeId", "volume_id", "volume")
            if isinstance(vol_ref, dict):
                vol_ref = _entry_get(vol_ref, "id")
            heat_lines.append("# Initial temperature")
            heat_lines.append(
                f"heat_initial_condition = F.InitialTemperature("
                f"value={_value_to_python(_unwrap_value(first))}, "
                f"volume={volume_var_for(vol_ref)})"
            )
            heat_lines.append("")
        else:
            heat_lines.append("# No initial temperature defined")
            heat_lines.append("heat_initial_condition = None")
            heat_lines.append("")
        heat_lines.append("# Settings (heat)")
        heat_lines.extend(_heat_settings_lines(_heat_settings_of(state), exports))
        heat_lines.append("")
        heat_lines.append("# Heat problem")
        heat_lines.append(
            "# HeatTransferProblem has no petsc_options argument in the supported 2.2 line."
        )
        heat_lines.append("heat_model = F.HeatTransferProblem(")
        heat_lines.append(f"    mesh={mesh_arg},")
        heat_lines.append(f"    subdomains=[{', '.join(subdomain_vars)}],")
        heat_lines.append("    sources=heat_sources,")
        heat_lines.append("    boundary_conditions=heat_boundary_conditions,")
        if heat_temp_ics:
            heat_lines.append("    initial_condition=heat_initial_condition,")
        heat_lines.append("    settings=heat_settings,")
        heat_lines.append(")")
        heat_export_lines: list[str] = []
        for entry in exports:
            kind_raw = _entry_get(entry, "kind", "type", "class")
            kind = str(kind_raw).lower().replace("-", "").replace("_", "") if kind_raw else ""
            if kind == "temperatureexport":
                heat_export_lines.append(_temperature_export_code(entry))
            elif kind in ("customfieldexport", "customfield"):
                volume_ref = _entry_get(entry, "volumeId", "volume", "subdomainId", "subdomain")
                if isinstance(volume_ref, dict):
                    volume_ref = _entry_get(volume_ref, "id")
                heat_export_lines.append(
                    _custom_field_export_code(entry, volume_var_for(volume_ref))
                )
        if heat_export_lines:
            heat_lines.append("# Exports (heat)")
            heat_lines.append("heat_exports = [" + ", ".join(heat_export_lines) + "]")
            heat_lines.append("heat_model.exports = heat_exports")
        else:
            heat_lines.append("# No temperature or custom-field exports")
        heat_lines.append("")
        heat_lines.append(f"heat_model.show_progress_bar = {show_progress_bar!r}")
        heat_lines.append("heat_model.initialise()")
        heat_lines.append("heat_model.run()")
        heat_lines.append("")
        if _is_heat_only(state):
            # The heat script is the primary runnable model; no hydrogen model
            # is emitted and no separate heat_model.py is written.
            result["modelPy"] = "\n".join(heat_lines)
            result["files"] = ["model.py"]
            result["message"] = "Generated heat-only model script"
            return result
        result["heatModelPy"] = "\n".join(heat_lines)
        result["files"] = ["model.py", "heat_model.py"]
    # Coupled branch: sequential heat then hydrogen per step.
    if coupled_entries:
        non_matching = False
        for entry in coupled_entries:
            flag = _entry_get(entry, "nonMatchingMeshes", "non_matching_meshes", "nonMatching")
            if flag is True:
                non_matching = True
        coupled_lines: list[str] = []
        # Reuse the hydrogen script body up to exports, then build both problems.
        preamble_end = model_py.index("# Problem")
        preamble = model_py[:preamble_end]
        preamble_lines = preamble.splitlines()
        # Rename the header to the coupled model and note non-matching transfer.
        for line in preamble_lines:
            if line == "# FESTIM project - generated model":
                coupled_lines.append("# FESTIM project - generated coupled model")
            elif line.startswith("# Project:"):
                coupled_lines.append(line)
                if non_matching:
                    coupled_lines.append(
                        "# Non-matching meshes: temperature is transferred via "
                        "nmm_interpolate per step."
                    )
            else:
                coupled_lines.append(line)
        if coupled_lines and coupled_lines[-1].strip() != "":
            coupled_lines.append("")
        coupled_lines.append("# Heat problem")
        heat_sources2: list[str] = []
        for entry in sources:
            k = str(_entry_get(entry, "kind", "type", "class") or "").lower()
            if "heat" not in k:
                continue
            vol_ref = _entry_get(entry, "volumeId", "volume_id", "volume", "subdomainId")
            if isinstance(vol_ref, dict):
                vol_ref = _entry_get(vol_ref, "id", "volumeId")
            heat_sources2.append(
                f"F.HeatSource(value={_value_to_python(_unwrap_value(entry))}, "
                f"volume={volume_var_for(vol_ref)})"
            )
        heat_bcs2: list[str] = []
        for entry in boundaries:
            k = str(_entry_get(entry, "kind", "type", "class") or "").lower().replace("_", "-")
            surf_ref = _entry_get(entry, "surfaceId", "subdomainId", "subdomain_id")
            if isinstance(surf_ref, dict):
                surf_ref = _entry_get(surf_ref, "id")
            surf_var = surface_var_for(surf_ref)
            if "temperature" in k or "fixed-temperature" in k:
                heat_bcs2.append(
                    f"F.FixedTemperatureBC(subdomain={surf_var}, "
                    f"value={_value_to_python(_unwrap_value(entry))})"
                )
            elif "heat" in k and "flux" in k:
                heat_bcs2.append(
                    f"F.HeatFluxBC(subdomain={surf_var}, "
                    f"value={_value_to_python(_unwrap_value(entry))})"
                )
        coupled_lines.append(
            "heat_sources = [" + ", ".join(heat_sources2) + "]"
            if heat_sources2
            else "heat_sources = []"
        )
        coupled_lines.append(
            "heat_boundary_conditions = [" + ", ".join(heat_bcs2) + "]"
            if heat_bcs2
            else "heat_boundary_conditions = []"
        )
        coupled_lines.append(
            "heat_settings = F.Settings("
            f"atol={atol_text}, rtol={rtol_text}, max_iterations={max_it}, "
            f"transient={transient!r}{final_part}, element_degree={degree}"
            f"{export_times_text})"
        )
        coupled_lines.append("# Hydrogen problem reuses mesh/subdomains/materials above")
        coupled_lines.append(
            "# HeatTransferProblem has no petsc_options argument in the supported 2.2 line."
        )
        coupled_lines.append("heat_model = F.HeatTransferProblem(")
        coupled_lines.append(f"    mesh={mesh_arg},")
        coupled_lines.append(f"    subdomains=[{', '.join(subdomain_vars)}],")
        coupled_lines.append("    sources=heat_sources,")
        coupled_lines.append("    boundary_conditions=heat_boundary_conditions,")
        coupled_lines.append("    settings=heat_settings,")
        coupled_lines.append(")")
        coupled_lines.append(f"heat_model.show_progress_bar = {show_progress_bar!r}")
        coupled_lines.append("hydrogen_model = F.HydrogenTransportProblem(")
        coupled_lines.append(f"    mesh={mesh_arg},")
        coupled_lines.append(f"    subdomains=[{', '.join(subdomain_vars)}],")
        coupled_lines.append(f"    species=[{', '.join(species_vars)}],")
        coupled_lines.append("    reactions=reactions,")
        coupled_lines.append("    traps=traps,")
        coupled_lines.append("    initial_conditions=initial_conditions,")
        coupled_lines.append("    temperature=temperature,")
        coupled_lines.append("    sources=sources,")
        coupled_lines.append("    boundary_conditions=boundary_conditions,")
        coupled_lines.append("    drift_terms=drift_terms,")
        coupled_lines.append("    settings=settings,")
        coupled_lines.append("    exports=exports,")
        if petsc_options_line is not None:
            coupled_lines.append(petsc_options_line)
        coupled_lines.append(")")
        coupled_lines.append(f"hydrogen_model.show_progress_bar = {show_progress_bar!r}")
        coupled_lines.append(
            "coupled_model = F.CoupledTransientHeatTransferHydrogenTransport("
            "heat_problem=heat_model, hydrogen_problem=hydrogen_model)"
        )
        coupled_lines.append("coupled_model.initialise()")
        coupled_lines.append("coupled_model.run()")
        coupled_lines.append("for _export in exports:")
        coupled_lines.append("    _close = getattr(_export, 'close', None)")
        coupled_lines.append("    if callable(_close):")
        coupled_lines.append("        _close()")
        coupled_lines.append("")
        result["coupledModelPy"] = "\n".join(coupled_lines)
        if "heat_model.py" in result["files"]:
            result["files"] = ["model.py", "heat_model.py", "coupled_model.py"]
        else:
            result["files"] = ["model.py", "coupled_model.py"]
    if heat_handoff and not coupled_entries:
        model_py = result.get("modelPy", "")
        mesh_start = model_py.find("# Mesh\n")
        subdomains_start = model_py.find("# Subdomains\n")
        if mesh_start != -1 and subdomains_start > mesh_start:
            model_py = (
                model_py[:mesh_start]
                + "# Mesh (shared with the steady heat solve)\n"
                + "mesh = heat_model.mesh\n\n"
                + model_py[subdomains_start:]
            )
        if "from heat_model import heat_model" not in model_py:
            model_py = model_py.replace(
                "import festim as F\n",
                "import festim as F\nfrom heat_model import heat_model\n",
                1,
            )
        if _state_uses_ufl(state) and "import ufl" not in model_py:
            model_py = model_py.replace(
                "import festim as F\n",
                "import festim as F\nimport ufl\n",
                1,
            )
        result["modelPy"] = model_py
    return result


def fold_duplicate_csv_rows(text: str) -> tuple[str, int]:
    """Fold one derived-CSV body that holds repeated per-rank rows.

    Under ``mpirun`` every rank writes the same derived filename. Depending
    on the writer, the file holds either N copies of the header-plus-rows
    block or one header followed by each rank's rows. Both are collapsed to
    the first canonical copy; the number of removed lines is returned
    (unchanged when nothing repeats).
    """
    trailing_newline = text.endswith("\n")
    lines = text.split("\n")
    while lines and lines[-1] == "":
        lines.pop()
    if len(lines) < 2:
        return text, 0
    total = len(lines)
    header = lines[0]
    for block_size in range(2, total // 2 + 1):
        if total % block_size != 0 or lines[block_size] != header:
            continue
        block = "\n".join(lines[:block_size])
        if all(
            "\n".join(lines[offset : offset + block_size]) == block
            for offset in range(block_size, total, block_size)
        ):
            kept = "\n".join(lines[:block_size]) + ("\n" if trailing_newline else "")
            return kept, total - block_size
    # One header, then identical rows repeated once per rank.
    seen: set[str] = set()
    kept_lines = [header]
    for line in lines[1:]:
        if line in seen:
            continue
        seen.add(line)
        kept_lines.append(line)
    if len(kept_lines) == len(lines):
        return text, 0
    kept = "\n".join(kept_lines) + ("\n" if trailing_newline else "")
    return kept, total - len(kept_lines)


def _collect_artifacts(root: Path, patterns: list[str]) -> list[str]:
    found: list[str] = []
    for pattern in patterns:
        if not pattern:
            continue
        candidates = list(root.rglob(pattern)) if root.is_dir() else []
        for candidate in candidates:
            if candidate.is_file():
                found.append(str(candidate.resolve()))
    unique: list[str] = []
    seen: set[str] = set()
    for path_text in found:
        if path_text not in seen:
            seen.add(path_text)
            unique.append(path_text)
    return unique


def run_case(request: dict[str, Any]) -> dict[str, Any]:
    """Run a case (staging: validate, then write the generated script).

    Solver execution is performed by the backend runner on the generated
    script; this handler never executes FESTIM in the request. The project
    ``run`` config supplies the process count when ``mpi`` is omitted.
    """
    state, error = _resolve_state(request)
    if error is not None:
        return {"success": False, "error": error}
    _print_progress("Staging FESTIM case")
    findings = _validate_state(state)
    has_errors = any(finding.get("severity") == "error" for finding in findings)
    if has_errors:
        return {
            "success": False,
            "error": "Validation failed before staging the run.",
            "findings": findings,
        }
    mpi = request.get("mpi") if isinstance(request.get("mpi"), dict) else None
    if mpi is None and isinstance(state, dict):
        run_config = _entry_get(state, "run")
        if isinstance(run_config, dict):
            mpi = run_config
    processes = mpi.get("processes") if mpi is not None else None
    parallel_notes: list[str] = []
    if isinstance(processes, int) and not isinstance(processes, bool) and processes > 1:
        has_interior_manifold = any(
            _is_interior_manifold_entry(entry) for entry in _manifold_volume_entries(state)
        )
        if has_interior_manifold:
            return {
                "success": False,
                "error": (
                    "Interior manifolds cannot be used in parallel: initialise() raises "
                    "an error under mpirun. Manifolds lying on the outer boundary are "
                    "not affected. Run serially (processes=1)."
                ),
                "findings": findings,
            }
        has_profile = any(
            str(_entry_get(entry, "kind", "type", "class") or "")
            .lower()
            .replace("-", "")
            .replace("_", "")
            == "profile1d"
            for entry in _entries(state, "exports", "export")
        )
        if has_profile:
            profile_warning = _finding(
                "exports.profile1d-parallel",
                "warning",
                "Profile1DExport only collects the part of the profile owned by each process "
                "under mpirun; parallel profiles are silently truncated",
                "Prefer the serial run for profiles; under mpirun only the local rank's portion is collected.",
                path="exports",
                category="exports",
            )
            findings.append(profile_warning)
        parallel_notes.append(
            "Derived-quantity CSVs are written by every rank under mpirun; the runner "
            "folds duplicated rows to one canonical CSV after the run (the export value stays correct)."
        )
    generated = generate_model_py(request)
    model_py = generated.get("modelPy", "") if generated.get("success") else ""
    heat_py = generated.get("heatModelPy", "") if generated.get("success") else ""
    coupled_py = generated.get("coupledModelPy", "") if generated.get("success") else ""
    output_dir_raw = request.get("outputDirectory") or request.get("workingDirectory")
    filename = str(request.get("filename") or "model.py")
    artifacts: list[str] = []
    output_dir_text = str(output_dir_raw) if isinstance(output_dir_raw, str) else ""
    if isinstance(output_dir_raw, str) and output_dir_raw:
        output_dir = Path(output_dir_raw).resolve()
        output_dir.mkdir(parents=True, exist_ok=True)
        model_path = output_dir / filename
        if isinstance(model_py, str) and model_py:
            model_path.write_text(model_py, encoding="utf-8")
        artifacts = [str(model_path)]
        if isinstance(heat_py, str) and heat_py:
            heat_path = output_dir / "heat_model.py"
            heat_path.write_text(heat_py, encoding="utf-8")
            artifacts.append(str(heat_path))
        if isinstance(coupled_py, str) and coupled_py:
            coupled_path = output_dir / "coupled_model.py"
            coupled_path.write_text(coupled_py, encoding="utf-8")
            artifacts.append(str(coupled_path))
        artifacts.extend(_collect_artifacts(output_dir, ["*.csv", "*.vtkhdf", "*.log"]))
    message = (
        "Execution is staged: generated model script is ready; the backend "
        "runs it locally via the generated script."
    )
    if parallel_notes:
        message = (
            f"Execution is staged: generated model script is ready; the backend "
            f"runs it under mpirun -np {processes} (derived CSVs fold to one canonical file)."
        )
    if not HAS_FESTIM:
        message += " FESTIM is not installed, so no solver was attempted."
    staged_return: dict[str, Any] = {
        "success": True,
        "message": message,
        "staged": True,
        "festimAvailable": HAS_FESTIM,
        "modelPy": model_py,
        "artifacts": artifacts,
        "outputDirectory": output_dir_text,
        "findings": findings,
    }
    if isinstance(heat_py, str) and heat_py:
        staged_return["heatModelPy"] = heat_py
    if isinstance(coupled_py, str) and coupled_py:
        staged_return["coupledModelPy"] = coupled_py
    return staged_return


def health_check(request: dict[str, Any]) -> dict[str, Any]:  # noqa: ARG001
    """Probe the solver stack without requiring a case state."""
    _print_progress("Checking FESTIM environment")
    import importlib
    import importlib.metadata as importlib_metadata

    required = ["festim", "dolfinx", "scifem", "io4dolfinx", "h5py", "tqdm"]
    optional = ["meshio", "scipy"]
    missing: list[str] = []
    versions: dict[str, str] = {}
    for name in [*required, *optional]:
        try:
            module = importlib.import_module(name)
            version = getattr(module, "__version__", None)
            if not isinstance(version, str) or not version:
                try:
                    version = importlib_metadata.version(name)
                except Exception:
                    version = "installed"
            versions[name] = version
        except Exception:
            if name in required:
                missing.append(name)
    return {
        "success": True,
        "festim": "festim" in versions,
        "dolfinx": "dolfinx" in versions,
        "festimVersion": versions.get("festim"),
        "dolfinxVersion": versions.get("dolfinx"),
        "missingPackages": missing,
        "versions": versions,
        "python": sys.version.split()[0],
        "ready": len(missing) == 0,
    }


_VALIDATE_OPERATIONS = {"validate", "validateState", "validateCase"}
_GENERATE_OPERATIONS = {"generate", "generateModelPy", "generate_model_py", "generateModel"}
_RUN_OPERATIONS = {"run", "runCase", "run_case", "run_case_request"}
_HEALTH_OPERATIONS = {"health", "healthCheck", "health_check"}


def main() -> int:
    """CLI entry point: read a JSON request file and dispatch on operation."""
    parser = argparse.ArgumentParser(description="FESTIM case service for festim-studio.")
    parser.add_argument("--request", required=False, help="Path to JSON request file.")
    parser.add_argument("--state", required=False, help="Path to a JSON state file.")
    args = parser.parse_args()

    if not args.request and not args.state:
        parser.error("--request or --state is required")

    request: dict[str, Any] = {}
    if args.request:
        request_path = Path(args.request).resolve()
        try:
            with open(request_path, encoding="utf-8") as handle:
                file_request = json.load(handle)
        except Exception as exc:  # noqa: BLE001
            print(
                json.dumps(
                    {"success": False, "error": str(exc), "traceback": traceback.format_exc()}
                )
            )
            return 1
        if not isinstance(file_request, dict):
            print(
                json.dumps(
                    {
                        "success": False,
                        "error": "Request file must contain a JSON object.",
                        "traceback": traceback.format_exc(),
                    }
                )
            )
            return 1
        request = file_request
    if args.state:
        try:
            with open(Path(args.state).resolve(), encoding="utf-8") as handle:
                state_data = json.load(handle)
        except Exception as exc:  # noqa: BLE001
            print(
                json.dumps(
                    {"success": False, "error": str(exc), "traceback": traceback.format_exc()}
                )
            )
            return 1
        request["state"] = state_data

    operation = str(request.get("operation", "validate"))
    try:
        if operation in _VALIDATE_OPERATIONS:
            result = validate_case(request)
        elif operation in _GENERATE_OPERATIONS:
            result = generate_model_py(request)
        elif operation in _RUN_OPERATIONS:
            result = run_case(request)
        elif operation in _HEALTH_OPERATIONS:
            result = health_check(request)
        else:
            result = {"success": False, "error": f"Unknown operation: {operation}"}
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        result = {"success": False, "error": str(exc), "traceback": traceback.format_exc()}

    print(json.dumps(result))
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
