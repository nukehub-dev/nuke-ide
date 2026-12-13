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
"""OpenMC domain discovery tests for the OpenFOAM Studio handoff."""

from __future__ import annotations

import sys
from pathlib import Path

_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402

MATERIALS_XML = """<?xml version="1.0"?>
<materials>
  <material id="1" name="Fuel">
    <density units="g/cm3" value="10.4"/>
    <nuclide ao="0.045" name="U235"/>
    <nuclide ao="0.955" name="U238"/>
  </material>
  <material id="2" name="Water">
    <density units="g/cm3" value="1.0"/>
    <nuclide ao="2" name="H1"/>
    <nuclide ao="1" name="O16"/>
  </material>
  <material id="3" name="Control">
    <density units="g/cm3" value="1.8"/>
    <nuclide ao="1" name="B10"/>
  </material>
</materials>
"""

GEOMETRY_XML = """<?xml version="1.0"?>
<geometry>
  <surface id="1" type="z-cylinder" coeffs="0 0 0.5"/>
  <surface id="2" type="z-cylinder" coeffs="0 0 1.0"/>
  <cell id="1" name="Fuel Pellet" material="1" universe="0" volume="1.5" region="-1"/>
  <cell id="2" name="Water Gap" material="2" universe="0" region="+1 -2"/>
  <cell id="3" name="Control Rod" material="3" universe="1" region="+2"/>
  <universe id="0" name="Root"/>
  <universe id="1" name="Control Universe"/>
</geometry>
"""


def _write_model(tmp_path: Path) -> Path:
    model = tmp_path / "model.xml"
    model.write_text(
        f'<?xml version="1.0"?>\n<model>{MATERIALS_XML.split("?>", 1)[1]}'
        f"{GEOMETRY_XML.split('?>', 1)[1]}</model>\n",
        encoding="utf-8",
    )
    return model


def test_discover_domains_from_model_xml(tmp_path: Path) -> None:
    """A model.xml yields cells, materials, and universes with fuel estimates."""
    model = _write_model(tmp_path)
    result = ffn_service.discover_openmc_domains({"modelDirectory": str(model)})
    assert result["success"] is True
    assert result["source"] == str(model)
    domains = {(row["domainType"], row["domain"]): row for row in result["domains"]}
    assert ("cell", "Fuel Pellet") in domains
    assert ("cell", "Water Gap") in domains
    assert ("material", "Fuel") in domains
    assert ("material", "Water") in domains
    assert ("universe", "Root") in domains
    assert domains[("cell", "Fuel Pellet")]["fuelFraction"] == 1.0
    assert domains[("cell", "Fuel Pellet")]["fissile"] is True
    assert domains[("cell", "Water Gap")]["fuelFraction"] == 0.0
    assert domains[("material", "Control")]["fuelFraction"] == 0.0
    assert domains[("cell", "Fuel Pellet")]["zone"] == "fuel-pellet"
    zones = [row["zone"] for row in result["domains"]]
    assert len(zones) == len(set(zones))
    order = [row["domainType"] for row in result["domains"]]
    assert order == sorted(order, key={"cell": 0, "material": 1, "universe": 2}.get)


def test_discover_domains_from_legacy_xml_directory(tmp_path: Path) -> None:
    """A directory with materials.xml and geometry.xml is accepted."""
    (tmp_path / "materials.xml").write_text(MATERIALS_XML, encoding="utf-8")
    (tmp_path / "geometry.xml").write_text(GEOMETRY_XML, encoding="utf-8")
    result = ffn_service.discover_openmc_domains({"modelDirectory": str(tmp_path)})
    assert result["success"] is True
    assert any(row["domain"] == "Fuel Pellet" for row in result["domains"])
    assert any(row["domainType"] == "material" for row in result["domains"])


def test_discover_domains_dispatch_operation(tmp_path: Path) -> None:
    """The bridge operation routes to domain discovery."""
    model = _write_model(tmp_path)
    result = ffn_service.dispatch(
        {"operation": "discoverOpenMcDomains", "modelDirectory": str(model)}
    )
    assert result["success"] is True
    assert result["domains"]


def test_discover_domains_requires_a_model_or_statepoint() -> None:
    """An empty request returns a structured finding."""
    result = ffn_service.discover_openmc_domains({})
    assert result["success"] is False
    assert result["findings"][0]["code"] == "openfoam.missing-openmc-model"


def test_discover_domains_rejects_missing_path(tmp_path: Path) -> None:
    """A missing model path is an inline finding, not an exception."""
    result = ffn_service.discover_openmc_domains({"modelDirectory": str(tmp_path / "missing")})
    assert result["success"] is False
    assert "openfoam.openmc-model" in [finding["code"] for finding in result["findings"]]


def test_discover_domains_handles_materials_only(tmp_path: Path) -> None:
    """A materials-only model still returns material candidates."""
    materials = tmp_path / "materials.xml"
    materials.write_text(MATERIALS_XML, encoding="utf-8")
    result = ffn_service.discover_openmc_domains({"modelDirectory": str(materials)})
    assert result["success"] is True
    assert {row["domainType"] for row in result["domains"]} == {"material"}
    assert {row["domain"] for row in result["domains"]} == {"Fuel", "Water", "Control"}
