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
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
# AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
# IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
# ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
# LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
# CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
# SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
# INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
# CONTRACT, STRICT LIABILITY, TORT OR OTHERWISE) ARISING IN ANY WAY OUT OF THE
# USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************

"""Split the ARC blanket-sector facet tags by geometry.

The committed geometry/topology arrive with a single facet tag (``1``) on
every triangle, which cannot tell the 10-degree wedge cut planes from the
plasma-facing and outer surfaces. This script rewrites only the tag dataset
(``facet.h5:/data2``) and ``report.json``; coordinates, connectivity, and the
volume mesh are untouched:

- wedge cuts (tag ``2``): facets whose normal is toroidal
  (``|normal . e_phi| > 0.99``); equivalently all three nodes lie on one
  ``phi = 0`` / ``phi = 10`` degree plane. These are the sector periodicity
  planes and carry no boundary condition (no-flux) in the starter.
- plasma-facing (tag ``1``): remaining facets whose outward normal points
  toward the plasma cavity centre in the ``(R, Z)`` plane, i.e.
  ``normal . (centroid - centre) < 0``.
- outer (tag ``3``): remaining facets with the opposite sign.

The cavity centre is derived from the volume mesh itself: the largest empty
``R`` gap between tetrahedron centroids near ``Z = 0`` (then the largest
empty ``Z`` gap near that ``R``). The script asserts the wide separation
gaps in both classifiers, so a future mesh that does not separate cleanly
fails loudly instead of being mis-tagged.

Run from any directory (it writes next to itself):

    python extensions/festim-studio/resources/arc-blanket-sector/generate_facet_tags.py

Requires ``numpy`` and ``h5py``. Then refresh the embedded payload with
``node scripts/generate-festim-template-mesh.js``.
"""

import json
from pathlib import Path

import h5py
import numpy as np

OUTPUT_DIR = Path(__file__).resolve().parent
PLASMA_TAG = 1
WEDGE_CUT_TAG = 2
OUTER_TAG = 3
# Cut facets are toroidal to machine precision (|n . e_phi| ~ 1) while every
# revolved-surface facet stays below ~0.012, so 0.99 sits in a wide empty gap.
TOROIDAL_NORMAL_MIN = 0.99


def _cavity_centre_rz(points: np.ndarray, tetrahedra: np.ndarray) -> tuple[float, float]:
    """Plasma-cavity centre ``(R, Z)`` from the largest centroid gaps in the volume."""
    centroids = points[tetrahedra].mean(axis=1)
    major = np.hypot(centroids[:, 0], centroids[:, 1])
    axial = centroids[:, 2]
    near_midplane = np.abs(axial) < 0.3
    radii = np.sort(major[near_midplane])
    gap = int(np.argmax(np.diff(radii)))
    centre_r = float(0.5 * (radii[gap] + radii[gap + 1]))
    near_centre = np.abs(major - centre_r) < 0.3
    heights = np.sort(axial[near_centre])
    gap = int(np.argmax(np.diff(heights)))
    centre_z = float(0.5 * (heights[gap] + heights[gap + 1]))
    return centre_r, centre_z


def _classify(points: np.ndarray, triangles: np.ndarray, centre_rz: tuple[float, float]) -> dict:
    vertices = points[triangles]
    centroids = vertices.mean(axis=1)
    cross = np.cross(vertices[:, 1] - vertices[:, 0], vertices[:, 2] - vertices[:, 0])
    areas = 0.5 * np.linalg.norm(cross, axis=1)
    normals = cross / (2.0 * areas)[:, None]
    phi = np.arctan2(centroids[:, 1], centroids[:, 0])
    radial = np.stack([np.cos(phi), np.sin(phi), np.zeros_like(phi)], axis=1)
    toroidal = np.stack([-np.sin(phi), np.cos(phi), np.zeros_like(phi)], axis=1)
    normal_r = np.einsum("ij,ij->i", normals, radial)
    normal_phi = np.einsum("ij,ij->i", normals, toroidal)
    normal_z = normals[:, 2]

    is_cut = np.abs(normal_phi) > TOROIDAL_NORMAL_MIN
    # Every cut facet has all nodes on one toroidal plane; no other facet does.
    node_phi = np.degrees(np.arctan2(points[:, 1], points[:, 0]))
    node_spread = node_phi[triangles].max(axis=1) - node_phi[triangles].min(axis=1)
    assert node_spread[is_cut].max() < 1e-6, "cut facet nodes are not coplanar in phi"
    assert node_spread[~is_cut].min() > 0.1, "a non-cut facet lies on a phi plane"

    centre_r, centre_z = centre_rz
    major = np.hypot(centroids[:, 0], centroids[:, 1])
    axial = centroids[:, 2]
    delta_r = major - centre_r
    delta_z = axial - centre_z
    distance = np.hypot(delta_r, delta_z)
    radial_dot = normal_r * (delta_r / distance) + normal_z * (delta_z / distance)
    is_plasma = ~is_cut & (radial_dot < 0)
    is_outer = ~is_cut & (radial_dot > 0)
    assert (radial_dot[is_plasma] < 0).all() and (radial_dot[is_outer] > 0).all()
    # The sign must be decisive: no revolved facet is tangential to the centre ray.
    assert np.abs(radial_dot[~is_cut]).min() > 0.1, "plasma/outer separation is not clean"

    tags = np.where(is_plasma, PLASMA_TAG, np.where(is_cut, WEDGE_CUT_TAG, OUTER_TAG))
    groups = {"plasma_facing": is_plasma, "wedge_cut": is_cut, "outer": is_outer}
    return {
        "tags": tags.astype(np.int32),
        "groups": groups,
        "areas": areas,
        "radial_dot": radial_dot,
    }


def main() -> None:
    with h5py.File(OUTPUT_DIR / "volume.h5") as volume:
        volume_points = volume["/data0"][:].astype(np.float64)
        tetrahedra = volume["/data1"][:]
        volume_tags = volume["/data2"][:]
    with h5py.File(OUTPUT_DIR / "facet.h5") as facet:
        facet_points = facet["/data0"][:].astype(np.float64)
        triangles = facet["/data1"][:]

    assert bool((volume_tags == 1).all()), "expected the single blanket volume tag"
    centre_rz = _cavity_centre_rz(volume_points, tetrahedra)
    result = _classify(facet_points, triangles, centre_rz)
    tags = result["tags"]
    groups: dict[str, object] = result["groups"]
    areas = result["areas"]
    radial_dot = result["radial_dot"]

    with h5py.File(OUTPUT_DIR / "facet.h5", "r+") as facet:
        dataset = facet["/data2"]
        assert dataset.dtype == np.int32
        dataset[:] = tags

    def group_area(mask: object) -> float:
        return round(float(areas[mask].sum()), 6)  # type: ignore[index]

    report = {
        "nodes": int(len(facet_points)),
        "tetrahedra": int(len(tetrahedra)),
        "triangles": int(len(triangles)),
        "volumeTags": {"blanket": 1},
        "facetTags": {
            "plasma_facing": PLASMA_TAG,
            "wedge_cut": WEDGE_CUT_TAG,
            "outer": OUTER_TAG,
        },
        "facetCounts": {name: int(mask.sum()) for name, mask in groups.items()},  # type: ignore[attr-defined]
        "facetAreasM2": {name: group_area(mask) for name, mask in groups.items()},
        "extent": {
            "majorRadiusM": [
                round(float(np.hypot(facet_points[:, 0], facet_points[:, 1]).min()), 6),
                round(float(np.hypot(facet_points[:, 0], facet_points[:, 1]).max()), 6),
            ],
            "axialM": [
                round(float(facet_points[:, 2].min()), 6),
                round(float(facet_points[:, 2].max()), 6),
            ],
            "sectorDegrees": [0.0, 10.0],
        },
        "classification": {
            "method": (
                "wedge_cut: |normal toroidal component| > 0.99 (phi = 0/10 degree planes); "
                "plasma_facing vs outer: sign of normal . (centroid - cavity centre) in the "
                "(R, Z) plane"
            ),
            "cavityCentreRZ": [round(centre_rz[0], 6), round(centre_rz[1], 6)],
            "maxPlasmaRadialDot": round(float(radial_dot[groups["plasma_facing"]].max()), 6),  # type: ignore[index]
            "minOuterRadialDot": round(float(radial_dot[groups["outer"]].min()), 6),  # type: ignore[index]
        },
    }
    (OUTPUT_DIR / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"cavity centre (R, Z): {centre_rz}")
    for name, mask in groups.items():
        print(f"{name}: {int(mask.sum())} facets, {group_area(mask)} m^2")


if __name__ == "__main__":
    main()
