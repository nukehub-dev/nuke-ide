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
"""Integrate fixed-source mesh-bin power over first-order tetrahedral CFD cells."""

from itertools import combinations

_PLANES = tuple(combinations(range(10), 3))


def _overlap(vertices, lower, faces, face_offsets):
    import numpy as np
    from scipy.spatial import ConvexHull, QhullError

    if np.all(vertices >= lower) and np.all(vertices <= lower + 1):
        return abs(float(np.linalg.det(vertices[1:] - vertices[0]))) / 6
    basis = np.eye(3)
    normals = np.concatenate((faces, basis, -basis))
    offsets = np.concatenate((face_offsets, lower + 1, -lower))
    triples = np.asarray(_PLANES)
    systems = normals[triples]
    nonsingular = np.abs(np.linalg.det(systems)) > 1e-11
    intersections = np.linalg.solve(
        systems[nonsingular], offsets[triples[nonsingular], None]
    ).squeeze(-1)
    inside = intersections[np.all(intersections @ normals.T <= offsets + 1e-9, axis=1)]
    if len(inside) < 4:
        return 0.0
    try:
        return float(ConvexHull(inside).volume)
    except QhullError:
        return 0.0


def map_tetra_heating(heating, mesh):
    """Apply source cell-average heating to real CFD cell volumes by exact overlap."""
    import math

    import numpy as np

    try:
        import scipy.spatial  # noqa: F401
    except ImportError as error:
        raise ValueError(
            "Install SciPy in the heating preview and OpenFOAM Python environments."
        ) from error
    if set(mesh.cells_dict) != {10}:
        raise ValueError("Spatial heating requires an all-tetrahedral first-order Gmsh mesh.")
    indices = mesh.cells_dict[10]
    bounds = np.asarray([heating.get("lower"), heating.get("upper")], dtype=float)
    shape = np.asarray(heating.get("dimensions"))
    watts = np.asarray(heating.get("watts"), dtype=float)
    if (
        bounds.shape != (2, 3)
        or not np.isfinite(bounds).all()
        or np.any(bounds[1] <= bounds[0])
        or shape.shape != (3,)
        or shape.dtype.kind not in "iu"
        or np.any(shape <= 0)
        or math.prod(shape) > 200_000
        or watts.shape != (math.prod(shape),)
        or not np.isfinite(watts).all()
        or np.any(watts < 0)
    ):
        raise ValueError("The OpenMC heating map contains invalid regular mesh bins.")
    density = watts.reshape(tuple(shape), order="F")
    positions = (mesh.points.astype(float) - bounds[0]) / ((bounds[1] - bounds[0]) / shape)
    cells = positions[indices]
    starts = np.floor(np.clip(cells.min(axis=1), 0, shape)).astype(int)
    ends = np.ceil(np.clip(cells.max(axis=1), 0, shape)).astype(int)
    if int(np.prod(ends - starts, axis=1).sum()) > 250_000:
        raise ValueError(
            "The mapping has more than 250,000 cell and tally-bin intersections. Use a coarser tally mesh or a smaller CFD region."
        )
    power = np.zeros(len(cells))
    covered = np.zeros(tuple(shape))
    tetra_faces = np.array(((1, 2, 3), (0, 2, 3), (0, 1, 3), (0, 1, 2)))
    for cell_index, (vertices, start, end) in enumerate(zip(cells, starts, ends, strict=True)):
        if np.any(end <= start):
            continue
        points = vertices[tetra_faces]
        normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
        lengths = np.linalg.norm(normals, axis=1)
        if np.any(lengths <= 0):
            raise ValueError("The CFD mesh contains a degenerate tetrahedron.")
        normals /= lengths[:, None]
        sign = np.einsum("ij,ij->i", normals, vertices - points[:, 0])
        normals[sign > 0] *= -1
        offsets = np.einsum("ij,ij->i", normals, points[:, 0])
        for i in range(start[0], end[0]):
            for j in range(start[1], end[1]):
                for k in range(start[2], end[2]):
                    voxel = (i, j, k)
                    if density[voxel] <= 0:
                        continue
                    fraction = _overlap(vertices, np.asarray(voxel), normals, offsets)
                    covered[voxel] += fraction
                    power[cell_index] += density[voxel] * fraction
    if np.any(covered > 1 + 1e-7):
        raise ValueError("The CFD cells overlap inside one or more heating bins.")
    source = float(watts.sum())
    mapped = float(power.sum())
    if not math.isfinite(source) or not math.isfinite(mapped):
        raise ValueError("The heating transfer produced nonfinite power.")
    if source > 0 and mapped <= 0:
        raise ValueError("The CFD mesh and the heated OpenMC bins do not overlap.")
    volumes = mesh.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
    if not np.all(np.isfinite(volumes) & (volumes > 0)):
        raise ValueError("The CFD mesh contains a nonpositive or invalid cell volume.")
    zones = {
        name.removeprefix("nukeZone_"): float(power[np.asarray(mask, dtype=bool)].sum())
        for name, mask in mesh.cell_data.items()
        if name.startswith("nukeZone_")
    }
    return {
        "sourceWatts": source,
        "mappedWatts": mapped,
        "unmappedWatts": max(0.0, source - mapped),
        "coverage": min(1.0, mapped / source) if source > 0 else 1.0,
        "cells": len(cells),
        **({"zoneWatts": zones} if zones else {}),
    }, power / volumes
