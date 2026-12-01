#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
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
# 3. Neither the name of the copyright holder nor the names of its
#    contributors may be used to endorse or promote products derived from
#    this software without specific prior written permission.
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
"""Material-card service over the upstream ``h_transport_materials`` database.

The database is optional: it is imported lazily on the first request, and a
missing package returns a structured ``missingPackage`` result instead of a
traceback. Property entries keep their upstream citation and isotope, and
pre-exponential factors / activation energies are normalized to the app's
canonical units (m^2/s, eV, m^-3 Pa^-0.5 or m^-3 Pa^-1, W/m/K).

When a material or property has more than one upstream entry, the service
returns the candidates and refuses to build a card until the caller selects
one. Measured ranges are never averaged and values are never invented.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import traceback
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MISSING_PACKAGE = "h_transport_materials"
PACKAGE_RANGE = ">=0.18,<0.19"
INSTALL_HINT = f'python -m pip install "h-transport-materials{PACKAGE_RANGE}"'
CATALOG_VERSION = "0.18"

_KINDS = ("diffusivity", "solubility", "permeability")
_MAX_MATERIALS = 200
_MAX_ENTRIES = 200

_UNSET = object()

_HTM: Any = _UNSET
_HTM_ERROR: str | None = None
_CATALOG: Catalog | None = None


class HtmUnavailable(RuntimeError):
    """The optional ``h_transport_materials`` package cannot be imported."""


class AmbiguousSelection(ValueError):
    """More than one upstream entry matches and the caller must choose."""

    def __init__(self, message: str, property_kind: str, candidates: list[dict[str, Any]]) -> None:
        super().__init__(message)
        self.property_kind = property_kind
        self.candidates = candidates


class CardError(ValueError):
    """A card cannot be built from the selected entries."""


@dataclass(frozen=True)
class PropertyRecord:
    """One upstream Arrhenius property normalized to app units."""

    kind: str
    id: str
    material: str
    source: str
    author: str
    year: int | None
    isotope: str
    law: str | None
    pre_exp: float | None
    act_energy: float | None
    pre_exp_units: str
    upstream_pre_exp_units: str
    upstream_act_energy_units: str
    citation: str
    doi: str | None
    temperature_range: list[float] | None

    def to_entry(self) -> dict[str, Any]:
        """Return the bounded JSON entry shown by the Materials tab."""
        return {
            "id": self.id,
            "property": self.kind,
            "material": self.material,
            "source": self.source,
            "author": self.author,
            "year": self.year,
            "isotope": self.isotope,
            "law": self.law,
            "preExp": self.pre_exp,
            "actEnergy": self.act_energy,
            "units": {"preExp": self.pre_exp_units, "actEnergy": "eV"},
            "upstreamUnits": {
                "preExp": self.upstream_pre_exp_units,
                "actEnergy": self.upstream_act_energy_units,
            },
            "citation": self.citation,
            "doi": self.doi,
            "temperatureRange": self.temperature_range,
        }


@dataclass(frozen=True)
class Catalog:
    """Process-local cache of the static upstream database."""

    version: str
    by_material: dict[str, dict[str, tuple[PropertyRecord, ...]]]

    def property_group(self, material: str, kind: str) -> tuple[PropertyRecord, ...]:
        """Return one material's records for a property kind."""
        return self.by_material.get(_normalize_name(material), {}).get(kind, ())

    def material_names(self) -> list[str]:
        """Return every material name known to the database."""
        return sorted(self.by_material)


def _unavailable(message: str) -> dict[str, Any]:
    return {
        "success": False,
        "missingPackage": MISSING_PACKAGE,
        "error": message,
        "installHint": INSTALL_HINT,
        "packageRange": PACKAGE_RANGE,
    }


def _load_htm() -> Any:
    """Import the optional package once; cache the failure for the process."""
    global _HTM, _HTM_ERROR
    if _HTM is not _UNSET:
        return _HTM
    if _HTM_ERROR is not None:
        raise HtmUnavailable(_HTM_ERROR)
    try:
        import h_transport_materials as htm  # noqa: PLC0415 - lazy optional dependency
    except Exception as exc:  # noqa: BLE001 - missing package is a UI state
        _HTM_ERROR = str(exc) or exc.__class__.__name__
        raise HtmUnavailable(_HTM_ERROR) from None
    _HTM = htm
    return htm


def _normalize_name(name: str) -> str:
    """Normalize separators so ``EUROFER 97`` matches ``eurofer_97``."""
    return "".join(character for character in name.lower() if character.isalnum())


def _display_name(kind: str) -> str:
    return kind.replace("_", " ").capitalize()


def _clean_text(value: Any) -> str:
    """Strip pybtex brace protection from a bibliography field."""
    return str(value).replace("{", "").replace("}", "").strip()


def _author_text(persons: list[Any]) -> str:
    names = [str(person) for person in persons if str(person).strip()]
    if not names:
        return ""
    if len(names) > 3:
        return f"{', '.join(names[:3])} et al."
    return ", ".join(names)


def _citation_of(prop: Any) -> str:
    """Build a human-readable citation from the bibsource, with a safe fallback."""
    entry = getattr(prop, "bibsource", None)
    fields = getattr(entry, "fields", None)
    persons = getattr(entry, "persons", None)
    if fields is None:
        fields = {}
    if persons is None:
        persons = {}

    title = _clean_text(fields.get("title", ""))
    journal = _clean_text(fields.get("journal", ""))
    volume = _clean_text(fields.get("volume", ""))
    pages = _clean_text(fields.get("pages", ""))
    year = _clean_text(fields.get("year", "")) or str(getattr(prop, "year", "") or "")
    doi = _clean_text(fields.get("doi", "")) or _clean_text(getattr(prop, "doi", "") or "")

    parts: list[str] = []
    authors = _author_text(list(persons.get("author", []) or []))
    head = " ".join(piece for piece in (authors, f"({year})" if year else "") if piece)
    if head:
        parts.append(head)
    if title:
        parts.append(f"{title}.")
    publication = journal
    if volume:
        publication = f"{publication} {volume}".strip()
    if pages:
        publication = f"{publication}, {pages}".strip()
    if publication:
        parts.append(f"{publication}.")
    if doi:
        parts.append(f"doi:{doi}")
    if not parts:
        source = _clean_text(getattr(prop, "source", "") or "upstream h_transport_materials entry")
        return f"{source} ({year})" if year else source
    return " ".join(parts)


def _safe_float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _activation_energy(prop: Any) -> float | None:
    quantity = getattr(prop, "act_energy", None)
    if quantity is None:
        return None
    try:
        return _safe_float(quantity.to("eV/particle").magnitude)
    except Exception:  # noqa: BLE001 - unitless upstream values
        return _safe_float(getattr(quantity, "magnitude", quantity))


def _solubility_law(units: str) -> str | None:
    compact = units.replace(" ", "")
    if "pascal**0.5" in compact:
        return "sievert"
    if "pascal" in compact:
        return "henry"
    return None


def _pre_exponential(htm: Any, prop: Any, kind: str) -> tuple[float | None, str, str | None]:
    """Normalize one pre-exponential factor; return (value, app unit, law)."""
    quantity = getattr(prop, "pre_exp", None)
    if quantity is None:
        return None, "", None
    upstream_units = str(getattr(quantity, "units", getattr(prop, "units", "")))
    law: str | None = None
    try:
        if kind == "diffusivity":
            target = "m**2/s"
            value = quantity.to(target)
            return _safe_float(value.magnitude), "m^2/s", None
        if kind == "solubility":
            law = _solubility_law(upstream_units)
            target = "m**-3 * Pa**-1" if law == "henry" else "m**-3 * Pa**-0.5"
            unit = "m^-3 Pa^-1" if law == "henry" else "m^-3 Pa^-0.5"
            value = (quantity / htm.ureg.particle).to(target)
            return _safe_float(value.magnitude), unit, law
        if kind == "permeability":
            law = _solubility_law(upstream_units)
            target = "m**-1 * s**-1 * Pa**-1" if law == "henry" else "m**-1 * s**-1 * Pa**-0.5"
            unit = "m^-1 s^-1 Pa^-1" if law == "henry" else "m^-1 s^-1 Pa^-0.5"
            value = (quantity / htm.ureg.particle).to(target)
            return _safe_float(value.magnitude), unit, law
    except Exception:  # noqa: BLE001 - an unconvertible upstream unit stays explicit
        return None, "", law
    return None, "", law


def _temperature_range(prop: Any) -> list[float] | None:
    interval = getattr(prop, "range", None)
    if not interval:
        return None
    try:
        low, high = interval
        low_k = _safe_float(low.to("kelvin").magnitude)
        high_k = _safe_float(high.to("kelvin").magnitude)
    except Exception:  # noqa: BLE001 - optional metadata only
        return None
    if low_k is None or high_k is None:
        return None
    return sorted([low_k, high_k])


def _make_record(htm: Any, kind: str, index: int, prop: Any) -> PropertyRecord:
    pre_exp, pre_exp_units, law = _pre_exponential(htm, prop, kind)
    material = getattr(prop, "material", None)
    material_name = str(getattr(material, "name", material) or "").strip().lower()
    isotope = str(getattr(prop, "isotope", "") or "").strip()
    raw_act_energy = getattr(prop, "act_energy", None)
    return PropertyRecord(
        kind=kind,
        id=f"{kind}:{index}",
        material=material_name,
        source=str(getattr(prop, "source", "") or ""),
        author=str(getattr(prop, "author", "") or ""),
        year=_safe_float_as_int(getattr(prop, "year", None)),
        isotope=isotope,
        law=law,
        pre_exp=pre_exp,
        act_energy=_activation_energy(prop),
        pre_exp_units=pre_exp_units,
        upstream_pre_exp_units=str(getattr(prop, "units", "") or ""),
        upstream_act_energy_units=str(getattr(raw_act_energy, "units", "") or ""),
        citation=_citation_of(prop),
        doi=str(getattr(prop, "doi", "") or "") or None,
        temperature_range=_temperature_range(prop),
    )


def _safe_float_as_int(value: Any) -> int | None:
    number = _safe_float(value)
    return int(number) if number is not None else None


def _build_catalog(htm: Any) -> Catalog:
    grouped: dict[str, dict[str, list[PropertyRecord]]] = {}
    attributes = {
        "diffusivity": "diffusivities",
        "solubility": "solubilities",
        "permeability": "permeabilities",
    }
    for kind in _KINDS:
        group = getattr(htm, attributes[kind], None)
        if group is None:
            continue
        for index, prop in enumerate(group):
            record = _make_record(htm, kind, index, prop)
            if not record.material:
                continue
            material = grouped.setdefault(record.material, {})
            material.setdefault(kind, []).append(record)
    frozen = {
        material: {kind: tuple(records) for kind, records in kinds.items()}
        for material, kinds in grouped.items()
    }
    version = str(getattr(htm, "__version__", "") or "unknown")
    return Catalog(version=version, by_material=frozen)


def get_catalog() -> Catalog:
    """Return the process-local catalog, building it on first use."""
    global _CATALOG
    if _CATALOG is None:
        _CATALOG = _build_catalog(_load_htm())
    return _CATALOG


def _reset_cache() -> None:
    """Clear the import/catalog cache (tests and interpreter probes)."""
    global _HTM, _HTM_ERROR, _CATALOG
    _HTM = _UNSET
    _HTM_ERROR = None
    _CATALOG = None


def _material_summary(catalog: Catalog, material: str) -> dict[str, Any]:
    counts = {kind: len(catalog.property_group(material, kind)) for kind in _KINDS}
    return {
        "name": material,
        "diffusivities": counts["diffusivity"],
        "solubilities": counts["solubility"],
        "permeabilities": counts["permeability"],
        "cardable": counts["diffusivity"] > 0 and counts["solubility"] > 0,
    }


def _clamp_limit(value: Any) -> int:
    limit = _safe_float_as_int(value)
    if limit is None:
        return _MAX_MATERIALS
    return max(1, min(limit, _MAX_MATERIALS))


def _list_materials(request: dict[str, Any]) -> dict[str, Any]:
    catalog = get_catalog()
    query = _normalize_name(str(request.get("query", "") or ""))
    limit = _clamp_limit(request.get("limit"))
    matches = [
        _material_summary(catalog, name)
        for name in catalog.material_names()
        if not query or query in _normalize_name(name)
    ]
    return {
        "success": True,
        "operation": "list",
        "version": catalog.version,
        "total": len(matches),
        "materials": matches[:limit],
        "truncated": len(matches) > limit,
    }


def _resolve_material(request: dict[str, Any], catalog: Catalog) -> str:
    requested = str(request.get("material", "") or "").strip()
    if not requested:
        raise CardError("A material name is required.")
    normalized = _normalize_name(requested)
    for name in catalog.material_names():
        if _normalize_name(name) == normalized:
            return name
    raise CardError(f"Material '{requested}' is not present in h_transport_materials.")


def _properties(request: dict[str, Any]) -> dict[str, Any]:
    catalog = get_catalog()
    material = _resolve_material(request, catalog)
    groups = {
        kind: [record.to_entry() for record in catalog.property_group(material, kind)][
            :_MAX_ENTRIES
        ]
        for kind in _KINDS
    }
    return {
        "success": True,
        "operation": "properties",
        "version": catalog.version,
        "material": material,
        "diffusivities": groups["diffusivity"],
        "solubilities": groups["solubility"],
        "permeabilities": groups["permeability"],
        "cardReady": bool(groups["diffusivity"] and groups["solubility"]),
    }


def _select_entry(
    entries: tuple[PropertyRecord, ...],
    requested_id: Any,
    kind: str,
    material: str,
) -> PropertyRecord:
    label = _display_name(kind)
    if not entries:
        raise CardError(f"No {kind} entry exists for '{material}'.")
    if requested_id is None or str(requested_id).strip() == "":
        if len(entries) == 1:
            return entries[0]
        raise AmbiguousSelection(
            f"{len(entries)} {label.lower()} entries exist for '{material}'; select one before using the card.",
            kind,
            [entry.to_entry() for entry in entries],
        )
    wanted = str(requested_id).strip()
    for entry in entries:
        if entry.id == wanted:
            return entry
    raise CardError(f"Unknown {kind} entry '{wanted}' for '{material}'.")


def _finite_positive(value: float | None, label: str) -> float:
    if value is None or not math.isfinite(value) or value <= 0:
        raise CardError(f"{label} must be a positive finite number from the upstream database.")
    return value


def _finite_non_negative(value: float | None, label: str) -> float:
    if value is None or not math.isfinite(value) or value < 0:
        raise CardError(f"{label} must be a non-negative finite number from the upstream database.")
    return value


def _thermal_conductivity(htm: Any, material: str) -> float | None:
    """Return a single scalar conductivity when the database provides one."""
    wanted = _normalize_name(material)
    for attribute in ("thermal_conductivities", "thermal_conductivity"):
        group = getattr(htm, attribute, None)
        if group is None:
            continue
        try:
            entries = list(group)
        except TypeError:  # noqa: BLE001 - optional upstream attribute
            continue
        for prop in entries:
            owner = _normalize_name(str(getattr(prop, "material", "") or ""))
            if owner != wanted:
                continue
            quantity = getattr(prop, "value", None)
            if quantity is None:
                quantity = getattr(prop, "pre_exp", None)
            if quantity is None:
                continue
            try:
                value = _safe_float(quantity.to("W/m/K").magnitude)
            except Exception:  # noqa: BLE001 - raw numeric upstream value
                value = _safe_float(getattr(quantity, "magnitude", quantity))
            if value is not None and value > 0:
                return value
    return None


def _build_card(request: dict[str, Any]) -> dict[str, Any]:
    catalog = get_catalog()
    htm = _load_htm()
    material = _resolve_material(request, catalog)

    diffusivities = catalog.property_group(material, "diffusivity")
    solubilities = catalog.property_group(material, "solubility")
    diffusivity = _select_entry(
        diffusivities, request.get("diffusivityId"), "diffusivity", material
    )
    solubility = _select_entry(solubilities, request.get("solubilityId"), "solubility", material)

    law = solubility.law
    if law not in ("sievert", "henry"):
        raise CardError(
            f"Solubility entry '{solubility.id}' does not declare a Sievert or Henry law; "
            "the card would need an assumed law."
        )

    warnings: list[str] = []
    if diffusivity.isotope and solubility.isotope and diffusivity.isotope != solubility.isotope:
        warnings.append(
            f"Diffusivity is measured for {diffusivity.isotope} but solubility for {solubility.isotope}."
        )
    if law == "henry":
        warnings.append("Henry law: K_H is per molecule; FESTIM applies it as P = c/K_H.")
    else:
        warnings.append("Sievert law: K_S is in atoms m^-3 Pa^-0.5; FESTIM applies P = (c/K_S)^2.")

    citations: list[str] = []
    for entry in (diffusivity, solubility):
        if entry.citation and entry.citation not in citations:
            citations.append(entry.citation)

    conductivity = _thermal_conductivity(htm, material)
    card: dict[str, Any] = {
        "name": material,
        "d0": _finite_positive(diffusivity.pre_exp, "D_0"),
        "eD": _finite_non_negative(diffusivity.act_energy, "E_D"),
        "kS0": _finite_positive(solubility.pre_exp, "K_S_0"),
        "eKS": _finite_non_negative(solubility.act_energy, "E_K_S"),
        "solubilityLaw": law,
        "citations": citations,
        "source": f"h_transport_materials {catalog.version}",
        "htmVersion": catalog.version,
        "entries": {
            "diffusivity": diffusivity.to_entry(),
            "solubility": solubility.to_entry(),
        },
        "warnings": warnings,
    }
    if conductivity is not None:
        card["thermalConductivity"] = conductivity
    return {
        "success": True,
        "operation": "card",
        "version": catalog.version,
        "card": card,
        "warnings": warnings,
    }


def handle_request(request: dict[str, Any]) -> dict[str, Any]:
    """Dispatch one JSON request, returning a structured result."""
    operation = str(request.get("operation", "list") or "list")
    if operation not in ("list", "properties", "card"):
        return {
            "success": False,
            "error": f"Unknown h_transport_materials operation '{operation}'.",
        }
    try:
        get_catalog()
    except HtmUnavailable:
        return _unavailable(
            "h_transport_materials is not installed in the selected Python environment. "
            "Install it with the suggested pip command to browse upstream material cards."
        )
    try:
        if operation == "list":
            return _list_materials(request)
        if operation == "properties":
            return _properties(request)
        return _build_card(request)
    except AmbiguousSelection as exc:
        return {
            "success": False,
            "operation": operation,
            "code": "ambiguous",
            "error": str(exc),
            "property": exc.property_kind,
            "candidates": exc.candidates,
        }
    except CardError as exc:
        return {
            "success": False,
            "operation": operation,
            "code": "invalid-request",
            "error": str(exc),
        }
    except Exception as exc:  # noqa: BLE001 - keep one JSON result for the backend
        print(traceback.format_exc(), file=sys.stderr)
        return {"success": False, "operation": operation, "error": str(exc)}


def _load_request(path: str) -> dict[str, Any]:
    with open(Path(path).resolve(), encoding="utf-8") as handle:
        request = json.load(handle)
    if not isinstance(request, dict):
        raise ValueError("Request file must contain a JSON object.")
    return request


def main() -> int:
    """CLI entry point: read one JSON request and print one JSON result."""
    parser = argparse.ArgumentParser(
        description="h_transport_materials card service for festim-studio."
    )
    parser.add_argument("--request", required=True, help="Path to the JSON request file.")
    args = parser.parse_args()
    try:
        request = _load_request(args.request)
    except Exception as exc:  # noqa: BLE001 - malformed request is a structured error
        print(json.dumps({"success": False, "error": str(exc)}))
        return 1
    result = handle_request(request)
    print(json.dumps(result))
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
