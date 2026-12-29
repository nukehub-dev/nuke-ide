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
# CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
# ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
# POSSIBILITY OF SUCH DAMAGE.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************

"""Native IPython entry point with deferred CadQuery display support."""

from __future__ import annotations

import math
import sys
from itertools import islice
from typing import Any

# Match Notebook's validated Plotly trace and sample budgets.
MAX_PARTS = 16
MAX_SAMPLES = 50_000


def _parts(model: Any, cq: Any):
    if isinstance(model, cq.Assembly):
        # CadQuery composes nested locations and inherited colors in this iterator.
        for shape, _, location, color in model:
            yield shape.moved(location), color
    elif isinstance(model, cq.Workplane):
        for shape in model.vals():
            if not isinstance(shape, cq.Shape):
                raise ValueError("workplane contains non-shape values")
            yield shape, None
    else:
        yield model, None


def cadquery_bundle(model: Any) -> dict[str, Any]:
    """Build an inert portable figure only when the user displays a CAD object."""
    try:
        import cadquery as cq

        parts = list(islice(_parts(model, cq), MAX_PARTS + 1))
        if len(parts) > MAX_PARTS:
            return {"text/plain": "CadQuery preview supports up to 16 parts. Display a subset."}
        traces = []
        samples = 0
        for number, (shape, color) in enumerate(parts, 1):
            # Meshing caches triangulation on the shape. Leave the original untouched.
            vertices, faces = shape.copy().tessellate(0.05, 0.2)
            if not faces:
                break
            samples += len(vertices) + len(faces)
            if samples > MAX_SAMPLES:
                return {
                    "text/plain": "CadQuery preview exceeds 50,000 vertices and triangles "
                    "combined. Display a smaller part or export the model."
                }
            # Kernel targets include Python 3.9, before zip(strict=...).
            x, y, z = zip(*(v.toTuple() for v in vertices))  # noqa: B905
            if not all(math.isfinite(c) for axis in (x, y, z) for c in axis):
                raise ValueError("non-finite coordinate")
            i, j, k = zip(*faces)  # noqa: B905
            fill = "#3988c6"
            if color is not None:
                fill = "#" + "".join(f"{round(c * 255):02x}" for c in color.toTuple()[:3])
            traces.append(
                {
                    "type": "mesh3d",
                    "name": f"Part {number}",
                    "color": fill,
                    "x": x,
                    "y": y,
                    "z": z,
                    "i": i,
                    "j": j,
                    "k": k,
                }
            )
        if not traces or len(traces) != len(parts):
            return {"text/plain": "CadQuery preview needs faces. Display a solid or surface."}
        count = len(traces)
        return {
            "text/plain": f"CadQuery · {count} {'part' if count == 1 else 'parts'}",
            "application/vnd.plotly.v1+json": {
                "data": traces,
                "layout": {"title": {"text": "CadQuery"}, "scene": {"aspectmode": "data"}},
            },
        }
    except Exception:
        # Optional display must never turn successful modeling into a failed cell.
        return {"text/plain": "CadQuery preview unavailable. Display a solid or export the model."}


def register_cadquery(formatter: Any) -> None:
    """Use normal IPython display precedence, without importing optional CAD packages."""
    javascript = formatter.formatters.get("application/javascript")
    for module, name in (
        ("cadquery.cq", "Workplane"),
        ("cadquery.occ_impl.shapes", "Shape"),
        ("cadquery.assembly", "Assembly"),
    ):
        bundle = formatter.mimebundle_formatter
        if bundle.for_type_by_name(module, name) is None:
            bundle.for_type_by_name(module, name, cadquery_bundle)
        # Avoid a second tessellation for CadQuery's blocked VTK.js representation.
        if javascript is not None and javascript.for_type_by_name(module, name) is None:
            javascript.for_type_by_name(module, name, lambda obj: None)


if __name__ == "__main__":
    # Match ipykernel_launcher: IPython restores the notebook cwd during initialization.
    if not getattr(sys.flags, "safe_path", False):
        del sys.path[0]
    from ipykernel.kernelapp import IPKernelApp

    app = IPKernelApp.instance()
    app.initialize()
    register_cadquery(app.shell.display_formatter)
    app.start()
