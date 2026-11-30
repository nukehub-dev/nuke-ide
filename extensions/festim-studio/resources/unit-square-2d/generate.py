#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************

"""Regenerate the bundled 2D unit-square XDMF volume/facet pair.

The mesh is a 20 x 20 structured triangulation of [0, 1]^2 in metres. Volume
cells carry tag 1; boundary segments carry bottom=1, top=2, left=3, right=4.
Run this script from any directory (it writes next to itself):

    python extensions/festim-studio/resources/unit-square-2d/generate.py

Requires ``numpy`` and ``meshio``. The generated HDF5/XDMF files are
deterministic for a fixed meshio release.
"""

from pathlib import Path

import meshio
import numpy as np

DIVISIONS = 20
OUTPUT_DIR = Path(__file__).resolve().parent


def main() -> None:
    steps = DIVISIONS + 1
    coordinates = np.array(
        [[x, y] for y in np.linspace(0.0, 1.0, steps) for x in np.linspace(0.0, 1.0, steps)],
        dtype=np.float64,
    )

    def node(column: int, row: int) -> int:
        return row * steps + column

    triangles: list[list[int]] = []
    for row in range(DIVISIONS):
        for column in range(DIVISIONS):
            lower_left = node(column, row)
            lower_right = node(column + 1, row)
            upper_right = node(column + 1, row + 1)
            upper_left = node(column, row + 1)
            triangles.append([lower_left, lower_right, upper_right])
            triangles.append([lower_left, upper_right, upper_left])

    lines: list[list[int]] = []
    facet_tags: list[int] = []
    for column in range(DIVISIONS):
        lines.append([node(column, 0), node(column + 1, 0)])
        facet_tags.append(1)  # bottom, y = 0
        lines.append([node(column, DIVISIONS), node(column + 1, DIVISIONS)])
        facet_tags.append(2)  # top, y = 1
    for row in range(DIVISIONS):
        lines.append([node(0, row), node(0, row + 1)])
        facet_tags.append(3)  # left, x = 0
        lines.append([node(DIVISIONS, row), node(DIVISIONS, row + 1)])
        facet_tags.append(4)  # right, x = 1

    triangle_cells = np.array(triangles, dtype=np.int64)
    line_cells = np.array(lines, dtype=np.int64)
    volume_tags = np.ones(len(triangle_cells), dtype=np.int64)
    surface_tags = np.array(facet_tags, dtype=np.int64)

    meshio.write(
        OUTPUT_DIR / "volume.xdmf",
        meshio.Mesh(
            coordinates,
            [("triangle", triangle_cells)],
            cell_data={"Grid": [volume_tags]},
        ),
        data_format="HDF",
    )
    meshio.write(
        OUTPUT_DIR / "facet.xdmf",
        meshio.Mesh(
            coordinates,
            [("line", line_cells)],
            cell_data={"Grid": [surface_tags]},
        ),
        data_format="HDF",
    )

    print(f"nodes: {len(coordinates)}")
    print(f"triangles: {len(triangle_cells)}")
    print(f"boundary segments: {len(line_cells)}")
    print(f"volume tags: {sorted(set(volume_tags.tolist()))}")
    print(f"facet tags: {sorted(set(surface_tags.tolist()))}")


if __name__ == "__main__":
    main()
