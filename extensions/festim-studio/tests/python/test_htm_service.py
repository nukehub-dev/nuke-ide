#!/usr/bin/env python3
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Tests for the optional h_transport_materials material-card service."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import htm_service  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_service_cache():
    htm_service._reset_cache()
    yield
    htm_service._reset_cache()


def _require_htm():
    return pytest.importorskip("h_transport_materials")


def test_missing_package_returns_structured_error(monkeypatch):
    monkeypatch.setitem(sys.modules, "h_transport_materials", None)
    htm_service._reset_cache()

    result = htm_service.handle_request({"operation": "list", "query": "tungsten"})

    assert result["success"] is False
    assert result["missingPackage"] == "h_transport_materials"
    assert "pip install" in result["installHint"]
    assert "Traceback" not in result
    assert "traceback" not in result


def test_missing_package_is_checked_before_request_details(monkeypatch):
    monkeypatch.setitem(sys.modules, "h_transport_materials", None)
    htm_service._reset_cache()

    result = htm_service.handle_request({"operation": "card", "material": "tungsten"})

    assert result["success"] is False
    assert result["missingPackage"] == "h_transport_materials"


def test_list_materials_search_and_bounded_summary():
    _require_htm()

    result = htm_service.handle_request({"operation": "list", "query": "eurofer", "limit": 5})

    assert result["success"] is True
    names = [material["name"] for material in result["materials"]]
    assert "eurofer_97" in names
    assert all("eurofer" in name for name in names)
    assert result["total"] >= 1


def test_tungsten_card_matches_upstream_values_and_normalizes_units():
    htm = _require_htm()

    properties = htm_service.handle_request({"operation": "properties", "material": "tungsten"})
    assert properties["success"] is True
    diffusivity = next(
        entry
        for entry in properties["diffusivities"]
        if entry["source"] == "frauenfelder_solution_1969"
    )
    solubility = next(
        entry
        for entry in properties["solubilities"]
        if entry["source"] == "frauenfelder_solution_1969"
    )
    assert diffusivity["units"]["preExp"] == "m^2/s"
    assert solubility["units"]["preExp"] == "m^-3 Pa^-0.5"
    assert solubility["law"] == "sievert"
    assert diffusivity["citation"]
    assert solubility["citation"]

    upstream_diffusivity = next(
        prop
        for prop in htm.diffusivities.filter(material="tungsten")
        if prop.source == "frauenfelder_solution_1969"
    )
    upstream_solubility = next(
        prop
        for prop in htm.solubilities.filter(material="tungsten")
        if prop.source == "frauenfelder_solution_1969"
    )

    result = htm_service.handle_request(
        {
            "operation": "card",
            "material": "tungsten",
            "diffusivityId": diffusivity["id"],
            "solubilityId": solubility["id"],
        }
    )

    assert result["success"] is True
    card = result["card"]
    assert card["name"] == "tungsten"
    assert card["d0"] == pytest.approx(float(upstream_diffusivity.pre_exp.to("m**2/s").magnitude))
    assert card["eD"] == pytest.approx(
        float(upstream_diffusivity.act_energy.to("eV/particle").magnitude)
    )
    assert card["kS0"] == pytest.approx(
        float((upstream_solubility.pre_exp / htm.ureg.particle).magnitude)
    )
    assert card["eKS"] == pytest.approx(
        float(upstream_solubility.act_energy.to("eV/particle").magnitude)
    )
    # Known upstream card: D_0 = 4.1e-7 m^2/s, E_D = 0.3903 eV,
    # K_S_0 = 8.8839e23 m^-3 Pa^-0.5, E_K_S = 1.0407 eV (Frauenfelder 1969).
    assert card["d0"] == pytest.approx(4.1e-7, rel=1e-3)
    assert card["eD"] == pytest.approx(0.3903, abs=1e-3)
    assert card["kS0"] == pytest.approx(8.8839e23, rel=1e-4)
    assert card["eKS"] == pytest.approx(1.0407, abs=1e-3)
    assert card["solubilityLaw"] == "sievert"
    assert card["citations"]
    assert "h_transport_materials" in card["source"]
    assert card.get("thermalConductivity") is None or card["thermalConductivity"] > 0
    assert math.isfinite(card["eD"]) and card["d0"] > 0


def test_multiple_entries_require_an_explicit_choice():
    _require_htm()

    result = htm_service.handle_request({"operation": "card", "material": "tungsten"})

    assert result["success"] is False
    assert result["code"] == "ambiguous"
    assert result["property"] in ("diffusivity", "solubility")
    assert len(result["candidates"]) > 1


def test_henry_solubility_keeps_henry_units_and_law():
    _require_htm()

    properties = htm_service.handle_request({"operation": "properties", "material": "flibe"})
    assert properties["success"] is True
    henry = next(entry for entry in properties["solubilities"] if entry["law"] == "henry")
    assert henry["units"]["preExp"] == "m^-3 Pa^-1"

    result = htm_service.handle_request(
        {
            "operation": "card",
            "material": "flibe",
            "diffusivityId": properties["diffusivities"][0]["id"],
            "solubilityId": henry["id"],
        }
    )
    assert result["success"] is True
    assert result["card"]["solubilityLaw"] == "henry"


def test_unknown_selection_and_material_return_invalid_request():
    _require_htm()

    unknown_material = htm_service.handle_request(
        {"operation": "properties", "material": "not-a-material"}
    )
    assert unknown_material["success"] is False
    assert unknown_material["code"] == "invalid-request"

    unknown_entry = htm_service.handle_request(
        {
            "operation": "card",
            "material": "tungsten",
            "diffusivityId": "diffusivity:missing",
            "solubilityId": "solubility:missing",
        }
    )
    assert unknown_entry["success"] is False
    assert unknown_entry["code"] == "invalid-request"


def test_catalog_is_cached_per_process():
    _require_htm()

    first = htm_service.get_catalog()
    second = htm_service.get_catalog()
    assert first is second
