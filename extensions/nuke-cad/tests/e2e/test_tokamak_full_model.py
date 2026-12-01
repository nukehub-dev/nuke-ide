#!/usr/bin/env python3
"""End-to-end: the full 360-degree tokamak fixture builds the complete torus.

The full fixture is the GUI-authored 180-degree sector with every revolve at
360 degrees, a 12-coil TF pattern, no symmetry wedge, and a 2x 360-degree
pattern on each of the six TF inner-leg ribbons. This suite checks:

* the committed fixture's structural invariants (22 bodies, 15 full revolves,
  six inner-leg patterns, no wedge/clip);
* a real backend build at the sample's 0.04 display tolerance: 22 bodies,
  twice the sector's volume, the full +/-910 x/y and +/-570 z bounding box, no
  cross-body overlap warnings, and a mesh under the 1.3M-triangle budget.

The sample decorator's four trims live in TypeScript
(``src/common/sample-projects.ts``); ``_decorate_full`` mirrors them so the
build exercises the same document the sample card clones. The canonical
fixture itself stays raw and un-trimmed.

The test is skipped in the minimal pytest profile and only executes in a
full-dependency environment.
"""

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

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

if not os.environ.get("NUKE_TEST_PYTHON"):
    pytest.skip(
        "NUKE_TEST_PYTHON not set — full-model tests require the full-dependency "
        "Python environment",
        allow_module_level=True,
    )

pytest.importorskip("build123d", reason="full-model tests require build123d")

import feature_builder  # noqa: E402
import geometry_service  # noqa: E402

_ASSETS = Path(__file__).parent / "assets"
_FULL_FIXTURE = _ASSETS / "tokamak_full.nuke-cad"
_SECTOR_FIXTURE = _ASSETS / "tokamak_with_divertor.nuke-cad"
_DISPLAY_TOLERANCE = 0.04
_TRIANGLE_BUDGET = 1_300_000
_NOMINAL_RADIUS = 910.0
_NOMINAL_HALF_HEIGHT = 570.0
# 22 document bodies: 15 revolves, 7 pads, one TF pattern, six inner-leg
# patterns. The two 180-degree-opposed ribbons in each inner-leg body are
# disjoint, so those six bodies tessellate two solids each.
_EXPECTED_BODIES = 22
_EXPECTED_SOLIDS = 28


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _decorate_full(document: dict) -> dict:
    """Mirror ``decorateTokamakFull``: 0.04 display tolerance + four trims."""
    decorated = json.loads(json.dumps(document))
    decorated["displayTolerance"] = _DISPLAY_TOLERANCE
    decorated["features"].extend(
        [
            {
                "id": "sample-trim-inboard-blanket",
                "name": "trim inboard blanket overlap",
                "type": "booleanCut",
                "body": "body-18",
                "params": {
                    "targetBody": "body-18",
                    "toolBodies": ["body-19"],
                    "keepTools": True,
                },
                "dependsOn": ["inboard_blanket", "first_wall_inboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-outboard-wall",
                "name": "trim outboard first-wall overlap",
                "type": "booleanCut",
                "body": "body-20",
                "params": {
                    "targetBody": "body-20",
                    "toolBodies": ["body-19"],
                    "keepTools": True,
                },
                "dependsOn": ["first_wall_outboard", "first_wall_inboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-outboard-blanket",
                "name": "trim outboard blanket overlap",
                "type": "booleanCut",
                "body": "body-21",
                "params": {
                    "targetBody": "body-21",
                    "toolBodies": ["body-20"],
                    "keepTools": True,
                },
                "dependsOn": ["outboard_blanket", "first_wall_outboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-tf-inner-legs",
                "name": "trim TF inner-leg contacts",
                "type": "booleanCut",
                "body": "body-1",
                "params": {
                    "targetBody": "body-1",
                    "toolBodies": [
                        "body-11",
                        "body-12",
                        "body-13",
                        "body-14",
                        "body-15",
                        "body-16",
                    ],
                    "keepTools": True,
                },
                "dependsOn": [
                    "tf-coil-pattern",
                    "inner-leg-1-pattern",
                    "inner-leg-2-pattern",
                    "inner-leg-3-pattern",
                    "inner-leg-4-pattern",
                    "inner-leg-5-pattern",
                    "inner-leg-6-pattern",
                ],
                "suppressed": False,
            },
        ]
    )
    return decorated


def _decorate_sector(document: dict) -> dict:
    """Mirror ``decorateTokamak``: 0.015 display tolerance + four trims."""
    decorated = json.loads(json.dumps(document))
    decorated["displayTolerance"] = 0.015
    decorated["features"].extend(
        [
            {
                "id": "sample-trim-inboard-blanket",
                "name": "trim inboard blanket overlap",
                "type": "booleanCut",
                "body": "body-18",
                "params": {
                    "targetBody": "body-18",
                    "toolBodies": ["body-19"],
                    "keepTools": True,
                },
                "dependsOn": ["inboard_blanket", "first_wall_inboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-outboard-wall",
                "name": "trim outboard first-wall overlap",
                "type": "booleanCut",
                "body": "body-20",
                "params": {
                    "targetBody": "body-20",
                    "toolBodies": ["body-19"],
                    "keepTools": True,
                },
                "dependsOn": ["first_wall_outboard", "first_wall_inboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-outboard-blanket",
                "name": "trim outboard blanket overlap",
                "type": "booleanCut",
                "body": "body-21",
                "params": {
                    "targetBody": "body-21",
                    "toolBodies": ["body-20"],
                    "keepTools": True,
                },
                "dependsOn": ["outboard_blanket", "first_wall_outboard"],
                "suppressed": False,
            },
            {
                "id": "sample-trim-tf-inner-legs",
                "name": "trim TF inner-leg contacts",
                "type": "booleanCut",
                "body": "body-1",
                "params": {
                    "targetBody": "body-1",
                    "toolBodies": ["body-12", "body-15"],
                    "keepTools": True,
                },
                "dependsOn": ["tf-coil-clip", "inner-leg-2", "inner-leg-5"],
                "suppressed": False,
            },
        ]
    )
    return decorated


def _shape_volume(document: dict) -> float:
    result = feature_builder.build_document_shape(document)
    shape = result["shape"]
    assert shape is not None
    return float(shape.volume)


def test_full_fixture_structure() -> None:
    """The committed fixture is a full-turn tokamak with patterned inner legs."""
    document = _load(_FULL_FIXTURE)
    assert len(document["bodies"]) == _EXPECTED_BODIES
    assert not [body for body in document["bodies"] if body["name"] == "cutting_wedge"]

    features = document["features"]
    revolves = [feature for feature in features if feature["type"] == "revolve"]
    assert len(revolves) == 15
    assert {feature["params"]["angle"] for feature in revolves} == {360.0}

    tf_pattern = next(feature for feature in features if feature["id"] == "tf-coil-pattern")
    assert tf_pattern["params"] == {
        "source": "tf-coil-pad",
        "count": 12,
        "angle": 360,
        "axis": "z",
    }

    inner_leg_patterns = [
        feature
        for feature in features
        if feature["type"] == "circularPattern" and feature["id"].startswith("inner-leg-")
    ]
    assert len(inner_leg_patterns) == 6
    assert all(
        feature["params"]["count"] == 2
        and feature["params"]["angle"] == 360
        and feature["params"]["axis"] == "z"
        for feature in inner_leg_patterns
    )

    assert not [
        feature
        for feature in features
        if feature["id"] in ("wedge-pad", "tf-coil-clip") or feature["type"] == "booleanCommon"
    ]


def test_full_document_builds_complete_torus(tmp_path: Path) -> None:
    """The decorated full sample builds 2x the sector with no overlap warnings."""
    full_document = _decorate_full(_load(_FULL_FIXTURE))
    document_path = tmp_path / "tokamak_full.nuke-cad"
    document_path.write_text(json.dumps(full_document), encoding="utf-8")

    sector_volume = _shape_volume(_decorate_sector(_load(_SECTOR_FIXTURE)))
    full_volume = _shape_volume(full_document)
    assert full_volume == pytest.approx(2.0 * sector_volume, rel=1e-5)

    start = time.perf_counter()
    result = geometry_service.build_document(
        str(document_path),
        output_dir=str(tmp_path),
        export_dagmc=False,
        export_mesh=False,
        tolerance=_DISPLAY_TOLERANCE,
        auto_adjust_tolerance=False,
    )
    elapsed = time.perf_counter() - start
    assert result["success"] is True, result.get("error", "")
    assert len(full_document["bodies"]) == _EXPECTED_BODIES
    assert result["consumedBodies"] == []
    assert all(entry["status"] == "built" for entry in result["featureResults"])
    assert result["solidCount"] == _EXPECTED_SOLIDS
    assert result["triangleCount"] < _TRIANGLE_BUDGET

    bbox = result["boundingBox"]
    for axis in (0, 1):
        assert bbox["min"][axis] == pytest.approx(-_NOMINAL_RADIUS, abs=1.0)
        assert bbox["max"][axis] == pytest.approx(_NOMINAL_RADIUS, abs=1.0)
    assert bbox["min"][2] == pytest.approx(-_NOMINAL_HALF_HEIGHT, abs=1.0)
    assert bbox["max"][2] == pytest.approx(_NOMINAL_HALF_HEIGHT, abs=1.0)

    overlap_warnings = [warning for warning in result.get("warnings", []) if "overlap" in warning]
    assert overlap_warnings == []

    print(f"full tokamak triangles: {result['triangleCount']}")
    print(f"full tokamak solids:    {result['solidCount']}")
    print(f"full/sector volume:     {full_volume / sector_volume:.6f}")
    print(f"full tokamak build:     {elapsed:.1f}s")
