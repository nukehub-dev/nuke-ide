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

"""Real OCP fixtures proving repair candidates map to tessellation rows.

These tests exercise the Python-side fingerprint extraction, document build
provenance (failed feature keeps its predecessor display geometry), and the
tessellation rows consumed by the TypeScript repair-preview resolver. They
skip cleanly in the minimal pytest profile without OCP/build123d.
"""

from __future__ import annotations

import json
import math
from typing import Any

import feature_builder as fb
import geometry_service as gs
import pytest


def _tiny_sketch() -> dict[str, Any]:
    return {
        "id": "tiny",
        "name": "tiny",
        "datumId": "dxy",
        "primitives": [
            {"id": "pa", "type": "point", "x": 0.075, "y": -0.025},
            {"id": "pb", "type": "point", "x": 0.125, "y": -0.025},
            {"id": "pc", "type": "point", "x": 0.125, "y": 0.025},
            {"id": "pd", "type": "point", "x": 0.075, "y": 0.025},
            {"id": "la1", "type": "line", "p1_id": "pa", "p2_id": "pb"},
            {"id": "la2", "type": "line", "p1_id": "pb", "p2_id": "pc"},
            {"id": "la3", "type": "line", "p1_id": "pc", "p2_id": "pd"},
            {"id": "la4", "type": "line", "p1_id": "pd", "p2_id": "pa"},
            {"id": "qa", "type": "point", "x": -0.125, "y": -0.025},
            {"id": "qb", "type": "point", "x": -0.075, "y": -0.025},
            {"id": "qc", "type": "point", "x": -0.075, "y": 0.025},
            {"id": "qd", "type": "point", "x": -0.125, "y": 0.025},
            {"id": "lb1", "type": "line", "p1_id": "qa", "p2_id": "qb"},
            {"id": "lb2", "type": "line", "p1_id": "qb", "p2_id": "qc"},
            {"id": "lb3", "type": "line", "p1_id": "qc", "p2_id": "qd"},
            {"id": "lb4", "type": "line", "p1_id": "qd", "p2_id": "qa"},
        ],
        "constraints": [],
    }


def _top_sketch() -> dict[str, Any]:
    return {
        "id": "top",
        "name": "top",
        "datumId": "face",
        "primitives": [
            {"id": "p1", "type": "point", "x": 0.0, "y": 0.0},
            {"id": "p2", "type": "point", "x": 0.05, "y": 0.0},
            {"id": "p3", "type": "point", "x": 0.05, "y": 0.05},
            {"id": "p4", "type": "point", "x": 0.0, "y": 0.05},
            {"id": "l1", "type": "line", "p1_id": "p1", "p2_id": "p2"},
            {"id": "l2", "type": "line", "p1_id": "p2", "p2_id": "p3"},
            {"id": "l3", "type": "line", "p1_id": "p3", "p2_id": "p4"},
            {"id": "l4", "type": "line", "p1_id": "p4", "p2_id": "p1"},
        ],
        "constraints": [],
    }


def _base_doc(
    features: list[dict[str, Any]],
    sketches: list[dict[str, Any]],
    datums: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "version": 3,
        "name": "repair-preview",
        "parameters": {},
        "datums": datums or [{"id": "dxy", "kind": "XY", "name": "XY"}],
        "bodies": [{"id": "body-1", "name": "Body 1"}],
        "sketches": sketches,
        "features": features,
    }


def _close(a: float, b: float, abs_tol: float, rel_tol: float) -> bool:
    return (
        math.isfinite(a)
        and math.isfinite(b)
        and abs(a - b) <= max(abs_tol, rel_tol * max(abs(a), abs(b)))
    )


def _point_close(a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]) -> bool:
    return len(a) == 3 and len(b) == 3 and all(_close(a[i], b[i], 1e-6, 1e-6) for i in range(3))


def _face_matches(candidate_fp: dict[str, Any], row_fp: dict[str, Any] | None) -> bool:
    if row_fp is None:
        return False
    if candidate_fp.get("surfaceType") != row_fp.get("surfaceType"):
        return False
    if not _close(float(candidate_fp["area"]), float(row_fp["area"]), 1e-8, 1e-5):
        return False
    if not _point_close(candidate_fp["center"], row_fp["center"]):
        return False
    if candidate_fp.get("normal") is not None or row_fp.get("normal") is not None:
        if candidate_fp.get("normal") is None or row_fp.get("normal") is None:
            return False
        if any(abs(candidate_fp["normal"][i] - row_fp["normal"][i]) > 1e-5 for i in range(3)):
            return False
    return True


def _edge_matches(candidate_fp: dict[str, Any], row_fp: dict[str, Any] | None) -> bool:
    if row_fp is None:
        return False
    if candidate_fp.get("curveType") != row_fp.get("curveType"):
        return False
    if not _close(float(candidate_fp["length"]), float(row_fp["length"]), 1e-6, 1e-5):
        return False
    direct = _point_close(candidate_fp["start"], row_fp["start"]) and _point_close(
        candidate_fp["end"], row_fp["end"]
    )
    reversed_ = _point_close(candidate_fp["start"], row_fp["end"]) and _point_close(
        candidate_fp["end"], row_fp["start"]
    )
    return direct or reversed_


def _paths_match(a: list[list[float]], b: list[list[float]]) -> bool:
    if len(a) != len(b) or len(a) < 2:
        return False
    direct = all(_point_close(a[i], b[i]) for i in range(len(a)))
    reversed_ = all(_point_close(a[i], b[len(a) - 1 - i]) for i in range(len(a)))
    return direct or reversed_


def _tessellate_result(result: dict[str, Any]) -> list[dict[str, Any]]:
    shape = result["shape"]
    wrapped = getattr(shape, "wrapped", shape)
    return gs._tessellate_shape(wrapped, 0.01, body_ids=result.get("solidBodyIds"))


@pytest.mark.skipif(not gs.HAS_REFERENCE_RESOLVER, reason="reference resolver/OCP unavailable")
def test_ambiguous_face_candidates_map_to_unique_live_tessellation_rows() -> None:
    pytest.importorskip("build123d", reason="build123d not installed")
    import reference_resolver as rr

    base_doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            }
        ],
        [_tiny_sketch()],
    )
    base_result = fb.build_document_shape(base_doc)
    faces = rr.extract_face_fingerprints(base_result["shape"].wrapped)
    right = next(
        face
        for face in faces
        if face.surface_type == "plane"
        and face.normal is not None
        and abs(face.normal[2] - 1.0) < 1e-9
        and face.center[0] > 0
    )
    top_ref = {"featureId": "base", "kind": "face", "fingerprint": right.to_dict()}
    datums = [
        {"id": "dxy", "kind": "XY", "name": "XY"},
        {"id": "face", "kind": "face", "name": "Top face", "reference": top_ref},
    ]
    doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            },
            {
                "id": "top",
                "name": "top",
                "type": "pad",
                "body": "body-1",
                "sketchId": "top",
                "params": {"length": 1},
                "dependsOn": ["base"],
                "suppressed": False,
            },
        ],
        [_tiny_sketch(), _top_sketch()],
        datums,
    )
    result = fb.build_document_shape(doc)
    by_id = {row["featureId"]: row for row in result["featureResults"]}
    assert by_id["top"]["status"] == "failed"
    assert "ambiguous" in by_id["top"]["error"].lower()
    ref_results = [
        row for row in result["referenceResults"] if row["path"] == "datum.face.reference"
    ]
    assert len(ref_results) == 1 and ref_results[0]["status"] == "ambiguous"
    candidates = ref_results[0]["candidates"]
    assert candidates is not None and len(candidates) >= 2

    tess = _tessellate_result(result)
    assert tess and all(solid.get("bodyId") == "body-1" for solid in tess)
    targets: list[tuple[int, int]] = []
    for candidate in candidates[:2]:
        fp = candidate["fingerprint"]
        matches = [
            (solid["solidId"], face["faceId"])
            for solid in tess
            for face in solid["faces"]
            if _face_matches(fp, face.get("fingerprint"))
        ]
        assert len(matches) == 1, (candidate["candidateId"], matches)
        targets.append(matches[0])
        ordinal = int(candidate["candidateId"].rsplit("_", 1)[1])
        assert matches[0][1] != ordinal or ordinal > len(tess[0]["faces"])
    assert targets[0] != targets[1]


@pytest.mark.skipif(not gs.HAS_REFERENCE_RESOLVER, reason="reference resolver/OCP unavailable")
def test_ambiguous_edge_candidates_collapse_duplicate_live_rows() -> None:
    pytest.importorskip("build123d", reason="build123d not installed")
    import reference_resolver as rr

    base_doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            }
        ],
        [_tiny_sketch()],
    )
    base_result = fb.build_document_shape(base_doc)
    edges = rr.extract_edge_fingerprints(base_result["shape"].wrapped)
    vertical = [
        edge
        for edge in edges
        if edge.curve_type == "line"
        and abs(edge.length - 5.0) < 1e-6
        and (edge.start[0] + edge.end[0]) / 2 > 0
        and abs((edge.start[2] + edge.end[2]) / 2 - 2.5) < 1e-6
    ]
    assert vertical
    edge_ref = {"featureId": "base", "kind": "edge", "fingerprint": vertical[0].to_dict()}
    doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            },
            {
                "id": "fillet1",
                "name": "fillet1",
                "type": "fillet",
                "body": "body-1",
                "params": {"edges": [edge_ref], "radius": 0.005},
                "dependsOn": ["base"],
                "suppressed": False,
            },
        ],
        [_tiny_sketch()],
    )
    result = fb.build_document_shape(doc)
    by_id = {row["featureId"]: row for row in result["featureResults"]}
    assert by_id["fillet1"]["status"] == "failed"
    assert "ambiguous" in by_id["fillet1"]["error"].lower()
    ref_results = [
        row
        for row in result["referenceResults"]
        if row["path"] == "feature.fillet1.params.edges[0]"
    ]
    assert len(ref_results) == 1 and ref_results[0]["status"] == "ambiguous"
    candidates = ref_results[0]["candidates"]
    assert candidates is not None and len(candidates) >= 2

    tess = _tessellate_result(result)
    collapsed: list[tuple[int, int]] = []
    for candidate in candidates:
        fp = candidate["fingerprint"]
        matches = [
            (solid["solidId"], edge["edgeId"], edge)
            for solid in tess
            for edge in solid["edges"]
            if edge.get("bodyId") == "body-1" and _edge_matches(fp, edge.get("fingerprint"))
        ]
        assert matches, candidate["candidateId"]
        # Duplicate traversal rows share one solid/fingerprint and identical or reversed sampled paths.
        solid_ids = {item[0] for item in matches}
        assert len(solid_ids) == 1
        primary = matches[0][2]
        assert all(_paths_match(primary["points"], item[2]["points"]) for item in matches)
        assert len(matches) >= 2
        target_edge_id = min(item[1] for item in matches)
        assert primary["fingerprint"] is not None
        ordinal = int(candidate["candidateId"].rsplit("_", 1)[1])
        assert target_edge_id != ordinal or len(matches) > 1
        collapsed.append((matches[0][0], target_edge_id))
    assert len(set(collapsed)) == len(collapsed)


@pytest.mark.skipif(not gs.HAS_REFERENCE_RESOLVER, reason="reference resolver/OCP unavailable")
def test_failed_feature_keeps_predecessor_display_geometry_for_live_mapping() -> None:
    """A failed reference feature does not replace its predecessor's displayed B-rep."""
    pytest.importorskip("build123d", reason="build123d not installed")

    base_doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            }
        ],
        [_tiny_sketch()],
    )
    base_result = fb.build_document_shape(base_doc)
    base_tess = _tessellate_result(base_result)
    failed_ref = {
        "featureId": "base",
        "kind": "face",
        "fingerprint": {
            "surfaceType": "cylinder",
            "area": 1000.0,
            "center": [500.0, 500.0, 500.0],
            "radius": 10.0,
        },
    }
    doc = _base_doc(
        [
            {
                "id": "base",
                "name": "base",
                "type": "pad",
                "body": "body-1",
                "sketchId": "tiny",
                "params": {"length": 5},
                "dependsOn": [],
                "suppressed": False,
            },
            {
                "id": "later",
                "name": "later",
                "type": "pad",
                "body": "body-1",
                "sketchId": "top",
                "params": {"length": 1},
                "dependsOn": ["base"],
                "suppressed": False,
            },
        ],
        [_tiny_sketch(), _top_sketch()],
        [
            {"id": "dxy", "kind": "XY", "name": "XY"},
            {"id": "face", "kind": "face", "name": "Missing face", "reference": failed_ref},
        ],
    )
    result = fb.build_document_shape(doc)
    by_id = {row["featureId"]: row for row in result["featureResults"]}
    assert by_id["later"]["status"] in ("failed", "stale")
    # Displayed tessellation remains the failed feature's predecessor geometry.
    tess = _tessellate_result(result)
    assert len(tess) == len(base_tess)
    assert [(solid["solidId"], len(solid["faces"]), len(solid["edges"])) for solid in tess] == [
        (solid["solidId"], len(solid["faces"]), len(solid["edges"])) for solid in base_tess
    ]

    def fingerprint_multiset(solids: list[dict[str, Any]]) -> list[str]:
        return sorted(
            json.dumps(item.get("fingerprint"), sort_keys=True)
            for solid in solids
            for kind in ("faces", "edges")
            for item in solid[kind]
            if item.get("fingerprint") is not None
        )

    assert fingerprint_multiset(tess) == fingerprint_multiset(base_tess)
