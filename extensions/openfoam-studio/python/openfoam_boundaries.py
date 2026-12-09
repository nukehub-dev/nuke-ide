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
"""Tagged surface previews for verified OpenFOAM boundary patches."""

from __future__ import annotations

import hashlib
import tempfile
from pathlib import Path

from ffn_fields import _owned_directory, read_case_blocks
from openfoam_cht import FLUID, INTERFACE, SOLID

TAG_ARRAY = "boundaryId"
MAX_TRIANGLES = 500_000
MAX_BYTES = 64 * 1024 * 1024


def mesh_revision(source: Path, units: str) -> str:
    with source.open("rb") as handle:
        return f"{hashlib.file_digest(handle, 'sha256').hexdigest()}:{units}"


def boundary_inventory(case: Path, regions: tuple[str, ...]) -> list[dict]:
    from openfoam_custom import read_boundary

    coupled = {
        (FLUID, INTERFACE[0]): {"region": SOLID, "name": INTERFACE[1]},
        (SOLID, INTERFACE[1]): {"region": FLUID, "name": INTERFACE[0]},
    }
    entries = []
    for region in regions:
        for patch in sorted(read_boundary(case, region), key=lambda item: item["name"]):
            key = (region, patch["name"])
            pair = coupled.get(key) if regions == (FLUID, SOLID) else None
            locked = pair is not None or (regions == (FLUID, SOLID) and region == SOLID)
            entries.append(
                {
                    **patch,
                    "region": region,
                    "tag": len(entries) + 1,
                    "locked": locked,
                    **({"pair": pair} if pair is not None else {}),
                }
            )
    return entries


def boundary_preview(case: Path, folder: Path, regions: tuple[str, ...], units: str) -> dict:
    """Keep the boundary inventory usable even when a surface export cannot render."""
    catalog = boundary_inventory(case, regions)
    result = {"boundaries": catalog, "boundarySourceUnits": units}
    try:
        import numpy as np

        if not catalog:
            raise ValueError("This mesh has no nonempty boundary patches.")
        if sum(patch["faces"] for patch in catalog) > MAX_TRIANGLES:
            raise ValueError("The boundary preview exceeds its surface budget.")
        paths = tuple(
            ("" if item["region"] == "default" else "/" + item["region"] + "/")
            + "patch/"
            + item["name"]
            for item in catalog
        )
        blocks = read_case_blocks(case, [case], 0, paths, (), read_only=True, double_precision=True)
        surfaces = []
        triangles = 0
        for item in catalog:
            region = item["region"]
            patches = blocks["boundary"] if region == "default" else blocks[region]["boundary"]
            surface = patches[item["name"]]
            if surface is None or surface.n_cells != item["faces"]:
                raise ValueError(
                    f"The geometry for {region}/{item['name']} does not match the boundary file."
                )
            mesh = surface.triangulate()
            triangles += mesh.n_cells
            if mesh.n_cells < 1 or triangles > MAX_TRIANGLES:
                raise ValueError(
                    "The boundary preview exceeds its surface budget or contains an empty patch."
                )
            digest = hashlib.sha256()
            digest.update(np.asarray(mesh.points, dtype="<f8", order="C").tobytes())
            digest.update(np.asarray(mesh.faces, dtype="<i8", order="C").tobytes())
            item["signature"] = digest.hexdigest()
            mesh.clear_data()
            mesh.cell_data[TAG_ARRAY] = np.full(mesh.n_cells, item["tag"], dtype=np.int32)
            surfaces.append(mesh)
        mesh = surfaces[0].append_polydata(*surfaces[1:]) if len(surfaces) > 1 else surfaces[0]
        folder.mkdir(exist_ok=True)
        if not _owned_directory(folder):
            raise ValueError("The boundary preview directory must belong to the project.")
        artifact = folder / "boundaries.vtk"
        with tempfile.TemporaryDirectory(prefix=".boundary-", dir=folder) as staging:
            candidate = Path(staging) / artifact.name
            mesh.save(candidate, binary=False)
            if candidate.stat().st_size > MAX_BYTES:
                raise ValueError("The boundary surface exceeds the viewer file size budget.")
            candidate.replace(artifact)
        result["boundaryArtifact"] = str(artifact)
    except Exception as error:
        result["boundaryWarning"] = (
            f"Boundary inventory is available. The 3D preview could not be exported: {error}"
        )
    return result


def export_run_patch_surface(case: Path, request: dict) -> dict:
    from ffn_fields import _shards
    from openfoam_analysis import _patch_surface, _written_time
    from openfoam_custom import read_boundary

    region, patch = request["region"], request["patch"]
    if not any(item["name"] == patch for item in read_boundary(case, region)):
        raise ValueError("The named patch is absent from the saved region.")
    shards = _shards(case, request.get("processes"))
    time_id = request["timeId"]
    time = _written_time(shards, time_id)
    surface = _patch_surface(case, shards, region, time, patch, ()).triangulate()
    if not 0 < surface.n_cells <= MAX_TRIANGLES:
        raise ValueError("The selected patch is empty or exceeds the surface budget.")
    surface.clear_data()
    surface.cell_data[TAG_ARRAY] = [1] * surface.n_cells
    folder = Path(request["fieldOutputDirectory"])
    folder.mkdir(exist_ok=True)
    if not _owned_directory(folder) or folder.parent != case.parent:
        raise ValueError("The surface export directory must belong to the saved attempt.")
    key = hashlib.sha256(repr((region, patch, time_id)).encode()).hexdigest()[:20]
    artifact = folder / f"patch-{key}.vtk"
    with tempfile.TemporaryDirectory(prefix=".patch-", dir=folder) as staging:
        candidate = Path(staging) / artifact.name
        surface.save(candidate, binary=False)
        if candidate.stat().st_size > MAX_BYTES:
            raise ValueError("The patch surface exceeds the viewer file size budget.")
        candidate.replace(artifact)
    return {"artifact": str(artifact)}
