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
"""Convert a conformal two-volume Gmsh mesh into checked OpenFOAM regions."""

from __future__ import annotations

import re
import tempfile
from pathlib import Path

from openfoam_boundaries import mesh_revision
from openfoam_cht import FLUID, INTERFACE, SOLID

_GROUP_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,62}")
_RESERVED = {*INTERFACE, "defaultFaces"}


def _write_normalized_mesh(source, target, units, selection, require_selection):
    try:
        import gmsh
    except (ImportError, OSError) as error:
        raise ValueError(
            "The project's Python environment needs Gmsh to read the named volumes."
        ) from error

    gmsh.initialize()
    try:
        import numpy as np

        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.open(str(source))
        groups = []
        for dimension in (3, 2):
            names = {}
            for _, tag in gmsh.model.getPhysicalGroups(dimension):
                name = gmsh.model.getPhysicalName(dimension, tag)
                if not _GROUP_NAME.fullmatch(name) or name in _RESERVED or name in names:
                    raise ValueError(
                        "Use distinct names for all physical groups and reserve the generated interface patch names."
                    )
                names[name] = tag
            groups.append(names)
        volumes, surfaces = groups
        catalog = {"volumes": sorted(volumes), "surfaces": sorted(surfaces)}
        if len(volumes) != 2 or not surfaces:
            raise ValueError("Export exactly two named volume groups and named physical surfaces.")
        if tuple(gmsh.model.mesh.getElementTypes(3)) != (4,):
            raise ValueError("Export a volume mesh with first-order tetrahedra.")
        cells = gmsh.model.mesh.getElements(3)[1][0]
        if not 0 < len(cells) <= 2_000_000:
            raise ValueError("Keep both imported regions within two million tetrahedra.")
        determinants = gmsh.model.mesh.getElementQualities(cells, "minDetJac")
        if not np.all(np.isfinite(determinants) & (determinants > 0)):
            raise ValueError("The imported mesh contains inverted or degenerate tetrahedra.")

        def entities(dimension, tag):
            return set(gmsh.model.getEntitiesForPhysicalGroup(dimension, tag))

        first, second = (entities(3, tag) for tag in volumes.values())
        if first & second or first | second != {tag for _, tag in gmsh.model.getEntities(3)}:
            raise ValueError("Give every volume entity exactly one physical volume group.")
        fluid, solid, interface = (selection.get(key) for key in ("fluid", "solid", "interface"))
        if (
            fluid not in volumes
            or solid not in volumes
            or fluid == solid
            or interface not in surfaces
        ):
            if not require_selection:
                return catalog, None
            raise ValueError(
                "Choose different fluid and solid volume groups and a named interface surface."
            )
        faces = 0
        for tag in entities(2, surfaces[interface]):
            kinds, elements, _ = gmsh.model.mesh.getElements(2, tag)
            if tuple(kinds) != (2,):
                raise ValueError("Use first-order triangles on the named shared interface.")
            faces += len(elements[0])
        if not faces:
            raise ValueError("The selected interface surface is empty.")
        assignments = [
            (volumes[name], sorted(entities(3, volumes[name])), region)
            for name, region in ((fluid, FLUID), (solid, SOLID))
        ]
        gmsh.model.removePhysicalGroups([(3, tag) for tag, _, _ in assignments])
        for tag, volume_tags, region in assignments:
            gmsh.model.addPhysicalGroup(3, volume_tags, tag)
            gmsh.model.setPhysicalName(3, tag, region)
        gmsh.option.setNumber("Mesh.MshFileVersion", 2.2)
        gmsh.option.setNumber("Mesh.Binary", 0)
        gmsh.option.setNumber("Mesh.ScalingFactor", {"mm": 0.001, "cm": 0.01, "m": 1}[units])
        gmsh.write(str(target))
        return catalog, faces
    finally:
        gmsh.finalize()


def prepare_regional_mesh(case: Path, mesh: dict, project: Path, *, require_selection: bool):
    from openfoam_custom import _command, read_boundary

    file = mesh.get("file")
    selection = mesh.get("regional")
    units = mesh.get("units", "m")
    if not isinstance(file, str) or not file or units not in ("m", "cm", "mm"):
        raise ValueError("Choose a Gmsh mesh and its source coordinate units.")
    if not isinstance(selection, dict):
        selection = {}
    origin = mesh.get("origin")
    if origin is not None and (not isinstance(origin, dict) or origin.get("units") != units):
        raise ValueError("The mesh units must agree with the CAD handoff.")
    source = (project / file).resolve(strict=True)
    if not source.is_file() or source.suffix.lower() != ".msh":
        raise ValueError("Choose a Gmsh .msh file.")
    revision = mesh_revision(source, units)
    if require_selection and revision != mesh.get("revision"):
        raise ValueError("Read the named patches again before building this fluid–solid mesh.")
    with tempfile.TemporaryDirectory(prefix="nuke-regional-gmsh-") as staging:
        normalized = Path(staging) / "regional.msh"
        catalog, face_count = _write_normalized_mesh(
            source, normalized, units, selection, require_selection
        )
        if mesh_revision(source, units) != revision:
            raise ValueError(
                "The source mesh changed during conversion. Read the named patches again."
            )
        if face_count is None:
            return catalog, []
        converted = _command(case, "gmshToFoam", str(normalized))
    split = _command(case, "splitMeshRegions", "-cellZonesOnly", "-useFaceZones", "-overwrite")
    names = tuple(f"{selection['interface']}_{name}" for name in INTERFACE)
    for region, imported in zip((FLUID, SOLID), names, strict=True):
        patches = read_boundary(case, region)
        outer = [patch for patch in patches if patch["name"] != imported]
        interface = [patch for patch in patches if patch["name"] == imported]
        if (
            len(interface) != 1
            or interface[0]["type"] != "mappedWall"
            or interface[0]["faces"] != face_count
            or not outer
            or any(
                patch["name"] not in catalog["surfaces"] or patch["type"] != "patch"
                for patch in outer
            )
        ):
            raise ValueError(
                "The named interface must cover every shared fluid–solid face. Name all exterior patches and use a conformal mesh."
            )
        boundary = case / "constant" / region / "polyMesh/boundary"
        content = boundary.read_text(encoding="utf-8")
        for old, new in zip(names, INTERFACE, strict=True):
            content = re.sub(r"(?<![\w.-])" + re.escape(old) + r"(?![\w.-])", new, content)
        boundary.write_text(content, encoding="utf-8")
        (case / "0" / region / "cellToRegion").unlink(missing_ok=True)
    return catalog, [converted, split]
