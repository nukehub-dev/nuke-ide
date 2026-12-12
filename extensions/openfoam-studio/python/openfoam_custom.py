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
"""Structured single-region OpenFOAM case generation and mesh checks."""

from __future__ import annotations

import contextlib
import gzip
import hashlib
import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from time import time as _wall_time

from ffn_fields import _owned_directory, read_case_blocks
from openfoam_boundaries import boundary_preview, mesh_revision
from openfoam_cht import SOLVER as CHT_SOLVER
from openfoam_cht import build_cht_case
from openfoam_mesh_inspection import (
    CELL_ID_ARRAY,
    MAX_ARTIFACT_BYTES,
    check_status_from_log,
    check_status_from_report,
    count_artifact_selection,
    expected_checker_masks,
    input_revision,
    inspect_mesh_artifacts,
    mesh_fingerprint,
    read_check_report,
    read_evidence,
    region_artifact_name,
    write_cell_id_field,
    write_evidence,
)
from openfoam_thermal import SOLVER as HEATED_SOLVER
from openfoam_thermal import write_thermal_case

_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
_GMSH_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_.-]*")
_BOUNDARY = re.compile(r"(?m)^\s*([A-Za-z][\w.-]*)\s*\{([^{}]*)\}")
_ROLES = {"inlet": "patch", "outlet": "patch", "wall": "wall", "symmetry": "symmetryPlane"}
_BLOCK_FACES = ("(0 4 7 3)", "(1 2 6 5)", "(0 1 5 4) (3 7 6 2) (0 3 2 1) (4 5 6 7)")
_QUALITY_FIELDS = ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio")
_QUALITY_METRICS = {
    "maxAspectRatio": r"Max aspect ratio = (\S+)",
    "maxNonOrthogonality": r"Mesh non-orthogonality Max: (\S+)",
    "maxSkewness": r"Max skewness = (\S+)",
    "minCellVolume": r"Min volume = (\S+)",
    "maxCellVolume": r"Max volume = (\S+)",
}


def environment() -> dict:
    return {
        name: shutil.which(name) is not None
        for name in (
            "blockMesh",
            "gmshToFoam",
            "checkMesh",
            "icoFoam",
            HEATED_SOLVER,
            "decomposePar",
            "reconstructPar",
            CHT_SOLVER,
            "splitMeshRegions",
            "mpirun",
        )
    }


def _numeric(value, *, positive=False):
    if type(value) not in (float, int) or not math.isfinite(value) or (positive and value <= 0):
        raise ValueError(
            "Enter finite values and positive dimensions, viscosity, and time controls."
        )
    return value


def _vector(value, *, positive=False):
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError("A vector requires three components.")
    return tuple(_numeric(n, positive=positive) for n in value)


def _word(value, pattern=_NAME):
    if not isinstance(value, str) or pattern.fullmatch(value) is None:
        raise ValueError(
            "Patch names must start with a letter and use supported OpenFOAM name characters."
        )
    return value


def _tuple(values):
    return "(" + " ".join(map(str, values)) + ")"


def _write(case, relative, body, cls="dictionary"):
    target = case / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        f"FoamFile\n{{\n    version 2.0;\n    format ascii;\n    class {cls};\n"
        f"    object {target.name};\n}}\n\n{body}\n",
        encoding="utf-8",
    )


def _quality_from_text(text: str) -> dict:
    quality = {}
    for name, pattern in _QUALITY_METRICS.items():
        match = re.search(pattern, text)
        if match is None:
            continue
        try:
            value = float(match[1].rstrip("."))
        except ValueError:
            continue
        if math.isfinite(value):
            quality[name] = value
    return quality


def _command(case, tool, *args):
    if shutil.which(tool) is None:
        raise ValueError(f"{tool} is missing from the configured OpenFOAM runtime.")
    log = case / f"log.{tool}"
    with log.open("wb") as handle:
        result = subprocess.run(
            [tool, *args], cwd=case, stdout=handle, stderr=subprocess.STDOUT, check=False
        )
    if result.returncode != 0:
        tail = log.read_text(errors="replace")[-2500:].strip()
        raise ValueError(f"{tool} failed (exit {result.returncode}).\n{tail}")
    return log


def _block(case, spec, patches):
    x, y, z = _vector(spec.get("size"), positive=True)
    cells = _vector(spec.get("cells"), positive=True)
    if any(type(n) is not int for n in cells) or math.prod(cells) > 2_000_000 or len(patches) != 3:
        raise ValueError(
            "Specify three integer cell counts, at most two million cells, and three patches."
        )
    vertices = " ".join(
        _tuple(point)
        for point in (
            (0, 0, 0),
            (x, 0, 0),
            (x, y, 0),
            (0, y, 0),
            (0, 0, z),
            (x, 0, z),
            (x, y, z),
            (0, y, z),
        )
    )
    boundary = "\n".join(
        f"    {name} {{ type {_ROLES[role]}; faces ({faces}); }}"
        for (name, role), faces in zip(patches.items(), _BLOCK_FACES, strict=True)
    )
    _write(
        case,
        "system/blockMeshDict",
        (
            f"scale 1;\nvertices ({vertices});\n"
            f"blocks (hex (0 1 2 3 4 5 6 7) {_tuple(cells)} simpleGrading (1 1 1));\n"
            f"edges ();\nboundary\n(\n{boundary}\n);"
        ),
    )
    _command(case, "blockMesh")


def read_boundary(case: Path, region: str = "default") -> list[dict]:
    folder = case / "constant"
    if region != "default":
        folder /= region
    folder /= "polyMesh"
    file = folder / "boundary"
    if not file.is_file():
        file = file.with_suffix(".gz")
    opener = gzip.open if file.suffix == ".gz" else open
    with opener(file, "rt", encoding="utf-8") as handle:
        text = handle.read()
    return [
        {"name": name, "type": kind[1], "faces": int(count[1])}
        for name, block in _BOUNDARY.findall(text)
        if (kind := re.search(r"\btype\s+(\w+)\s*;", block)) is not None
        and (count := re.search(r"\bnFaces\s+(\d+)\s*;", block)) is not None
        and int(count[1]) > 0
    ]


def gmsh_needs_conversion(source: Path, units: str) -> bool:
    if not source.is_file() or source.suffix.lower() != ".msh" or units not in ("m", "cm", "mm"):
        raise ValueError("Choose a Gmsh .msh file and specify its coordinate units.")
    with source.open("rb") as handle:
        marker, fmt = handle.readline(100).strip(), handle.readline(100).split()
    if marker != b"$MeshFormat":
        raise ValueError("The file does not contain a Gmsh mesh header.")
    return fmt[:2] != [b"2.2", b"0"] or units != "m"


def _convert_gmsh(case: Path, source: Path, units: str) -> None:
    if not gmsh_needs_conversion(source, units):
        _command(case, "gmshToFoam", str(source))
        return
    try:
        import gmsh
    except (ImportError, OSError) as error:
        raise ValueError(
            "Select a Python environment with Gmsh to convert this mesh or supply ASCII Gmsh 2.2 in metres."
        ) from error
    with tempfile.TemporaryDirectory(prefix="nuke-gmsh-") as folder:
        mesh = Path(folder) / "mesh.msh"
        gmsh.initialize()
        try:
            gmsh.option.setNumber("General.Terminal", 0)
            gmsh.open(str(source))
            if any(
                gmsh.model.mesh.getElementProperties(kind)[2] != 1
                for kind in gmsh.model.mesh.getElementTypes(3)
            ):
                raise ValueError("Export first-order volume elements from the CAD mesher.")
            gmsh.option.setNumber("Mesh.MshFileVersion", 2.2)
            gmsh.option.setNumber("Mesh.Binary", 0)
            gmsh.option.setNumber("Mesh.ScalingFactor", {"mm": 0.001, "cm": 0.01, "m": 1}[units])
            gmsh.write(str(mesh))
        finally:
            gmsh.finalize()
        _command(case, "gmshToFoam", str(mesh))


def inspect_gmsh(state: dict, project_directory: Path, root: Path | None = None) -> dict:
    from openfoam_cht import FLUID, INTERFACE, SOLID
    from openfoam_regional import prepare_regional_mesh

    mesh = state.get("mesh")
    if (
        not isinstance(mesh, dict)
        or mesh.get("kind") != "gmsh"
        or not isinstance(mesh.get("file"), str)
    ):
        raise ValueError("Choose a Gmsh .msh file first.")
    source = (project_directory / mesh["file"]).resolve(strict=True)
    if not source.is_file() or source.suffix.lower() != ".msh":
        raise ValueError("Choose a Gmsh .msh file.")
    units = mesh.get("units", "m")
    revision = mesh_revision(source, units)
    conjugate = state.get("solver") == CHT_SOLVER
    with tempfile.TemporaryDirectory(prefix="nuke-openfoam-gmsh-") as staging:
        case = Path(staging)
        _write(
            case,
            "system/controlDict",
            "application icoFoam; startTime 0; endTime 1; deltaT 1; writeInterval 1;",
        )
        result = {"meshRevision": revision}
        if conjugate:
            _control(
                case,
                {
                    "solver": CHT_SOLVER,
                    "viscosity": 1e-6,
                    "endTime": 1,
                    "deltaT": 1,
                    "writeInterval": 1,
                },
            )
            groups, logs = prepare_regional_mesh(
                case, mesh, project_directory, require_selection=False
            )
            result["regionalGroups"] = groups
            if not logs:
                return result
        else:
            _convert_gmsh(case, source, units)
        if mesh_revision(source, units) != revision:
            raise ValueError(
                "The Gmsh source changed while reading its patches. Read the patches again."
            )
        patches = (
            [patch for patch in read_boundary(case, FLUID) if patch["name"] != INTERFACE[0]]
            if conjugate
            else read_boundary(case)
        )
        if not patches:
            raise ValueError("The mesh does not contain boundary patches.")
        result["patches"] = patches
        if root is not None:
            root.mkdir(exist_ok=True)
            if not _owned_directory(root):
                raise ValueError("The build directory must belong to this project.")
            (case / "0").mkdir(exist_ok=True)
            folder = root / ("boundary-" + revision.replace(":", "-"))
            if conjugate:
                selected = "\0".join(
                    mesh["regional"][key] for key in ("fluid", "solid", "interface")
                )
                folder = folder.with_name(
                    f"{folder.name}-{hashlib.sha256(selected.encode()).hexdigest()[:12]}"
                )
            result.update(
                boundary_preview(case, folder, (FLUID, SOLID) if conjugate else ("default",), units)
            )
        return result


def _gmsh(case, mesh_path, units, patches, revision=None):
    source = Path(mesh_path).expanduser().resolve(strict=True)
    if revision is not None and mesh_revision(source, units) != revision:
        raise ValueError(
            "The Gmsh source or coordinate units changed. Read its patches again before building."
        )
    _convert_gmsh(case, source, units)
    if revision is not None and mesh_revision(source, units) != revision:
        raise ValueError("The Gmsh source changed while building. Read its patches again.")
    found = {entry["name"] for entry in read_boundary(case)}
    if found != set(patches):
        expected = ", ".join(sorted(found)) or "none"
        raise ValueError(f"Assign a role to every non-empty mesh patch. Mesh patches: {expected}.")
    _set_patch_types(case / "constant/polyMesh/boundary", patches)


def _set_patch_types(boundary: Path, patches: dict) -> None:
    original = boundary.read_text(encoding="utf-8")

    def patch_type(match):
        name, block = match.groups()
        if name not in patches:
            return match[0]
        return (
            f"\n{name}\n{{"
            + re.sub(r"\btype\s+\w+\s*;", f"type {_ROLES[patches[name]]};", block)
            + "}"
        )

    boundary.write_text(_BOUNDARY.sub(patch_type, original), encoding="utf-8")


def _control(case, state):
    end = _numeric(state.get("endTime"), positive=True)
    dt = _numeric(state.get("deltaT"), positive=True)
    interval = _numeric(state.get("writeInterval"), positive=True)
    if dt > end or interval > end:
        raise ValueError("The time step and write interval must fit within the run duration.")
    _write(
        case,
        "system/controlDict",
        f"""application {state["solver"]};
startFrom startTime;
startTime 0;
stopAt endTime;
endTime {end};
deltaT {dt};
writeControl runTime;
writeInterval {interval};
writeFormat ascii;
writePrecision 10;
writeCompression off;
timeFormat general;
timePrecision 12;
runTimeModifiable false;""",
    )
    _write(
        case,
        "system/fvSchemes",
        """ddtSchemes { default Euler; }
gradSchemes { default Gauss linear; }
divSchemes { default none; div(phi,U) Gauss upwind; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }""",
    )
    _write(
        case,
        "system/fvSolution",
        """solvers
{
    p { solver PCG; preconditioner DIC; tolerance 1e-8; relTol 0.05; }
    pFinal { $p; relTol 0; }
    U { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0; }
}
PISO { nCorrectors 2; nNonOrthogonalCorrectors 1; pRefCell 0; pRefValue 0; }""",
    )
    nu = _numeric(state.get("viscosity"), positive=True)
    _write(case, "constant/transportProperties", f"nu [0 2 -1 0 0 0 0] {nu};")


def _fields(case, state, patches):
    inlet = _tuple(_vector(state.get("inletVelocity")))
    outlet = _numeric(state.get("outletPressure"))
    velocity = {
        "inlet": f"fixedValue; value uniform {inlet};",
        "outlet": "zeroGradient;",
        "wall": "noSlip;",
        "symmetry": "symmetryPlane;",
    }
    pressure = {
        "inlet": "zeroGradient;",
        "outlet": f"fixedValue; value uniform {outlet};",
        "wall": "zeroGradient;",
        "symmetry": "symmetryPlane;",
    }
    for name, cls, dimensions, initial, values in (
        (
            "U",
            "volVectorField",
            "[0 1 -1 0 0 0 0]",
            _tuple(_vector(state.get("initialVelocity"))),
            velocity,
        ),
        (
            "p",
            "volScalarField",
            "[0 2 -2 0 0 0 0]",
            _numeric(state.get("initialPressure")),
            pressure,
        ),
    ):
        assignments = "\n".join(
            f"    {patch} {{ type {values[role]} }}" for patch, role in patches.items()
        )
        _write(
            case,
            f"0/{name}",
            f"dimensions {dimensions};\ninternalField uniform {initial};\nboundaryField\n{{\n{assignments}\n}}",
            cls,
        )


def write_decomposition(case, solver, ranks):
    data = (
        f"numberOfSubdomains {ranks};\nmethod simple;\n"
        f"simpleCoeffs {{ n ({ranks} 1 1); delta 0.001; }}"
    )
    _write(case, "system/decomposeParDict", data)
    if solver == CHT_SOLVER:
        for region in ("fluid", "solid"):
            _write(case, f"system/{region}/decomposeParDict", data)


def build_custom_case(
    state: dict, case: Path, project_directory: Path, *, inspect_quality: bool = False
) -> dict:
    if state.get("solver") not in ("icoFoam", HEATED_SOLVER, CHT_SOLVER):
        raise ValueError(
            "Choose icoFoam, buoyantPimpleFoam or chtMultiRegionFoam for the custom case."
        )
    mesh = state.get("mesh")
    if not isinstance(mesh, dict) or mesh.get("kind") not in ("block", "gmsh"):
        raise ValueError("Choose a rectangular block or Gmsh mesh.")
    entries = state.get("patches")
    if not isinstance(entries, list):
        raise ValueError("Assign inlet, outlet, wall, or symmetry roles to the mesh patches.")
    if mesh["kind"] == "gmsh":
        if mesh.get("needsReview"):
            raise ValueError("Read the selected Gmsh patches before building.")
        for entry in entries:
            if isinstance(entry, dict) and entry.get("review"):
                raise ValueError(
                    f"Review the assignment for Gmsh patch {entry.get('name')} before building."
                )
    pattern = _GMSH_NAME if mesh["kind"] == "gmsh" else _NAME
    patches = {
        _word(entry.get("name"), pattern): entry.get("role")
        for entry in entries
        if isinstance(entry, dict)
    }
    if (
        len(patches) != len(entries)
        or not {"inlet", "outlet"} <= set(patches.values())
        or not set(patches.values()) <= _ROLES.keys()
    ):
        raise ValueError("Assign unique patch names with an inlet and an outlet.")
    case.mkdir(parents=True, exist_ok=True)
    if not _owned_directory(case) or any(case.iterdir()):
        raise ValueError("Build into a new empty case directory.")
    args = (
        ("-writeFields", "(" + " ".join(_QUALITY_FIELDS) + ")", "-writeChecks", "json")
        if inspect_quality
        else ()
    )
    if state["solver"] == CHT_SOLVER and state.get("thermalBenchmark") is not None:
        from openfoam_thermal_benchmark import build_thermal_benchmark_case

        return build_thermal_benchmark_case(case, state)
    if state["solver"] == CHT_SOLVER:
        if mesh["kind"] == "gmsh" and state.get("processes", 1) != 1:
            raise ValueError("Named fluid–solid meshes use one OpenFOAM process.")
        return build_cht_case(case, state, patches, args, project_directory)
    _control(case, state)
    if mesh["kind"] == "block":
        _block(case, mesh, patches)
    else:
        file = mesh.get("file")
        if not isinstance(file, str) or not file.strip():
            raise ValueError("Choose a Gmsh .msh file.")
        _gmsh(case, project_directory / file, mesh.get("units", "m"), patches, mesh.get("revision"))
    actual = read_boundary(case)
    if set(patches) != {entry["name"] for entry in actual}:
        raise ValueError("The mesher did not preserve every assigned patch.")
    log = _command(case, "checkMesh", *args)
    text = log.read_text(encoding="utf-8", errors="replace")
    if "Mesh OK." not in text:
        raise ValueError(f"The mesh did not pass checkMesh. Inspect {log}.")
    _fields(case, state, patches)
    if state["solver"] == HEATED_SOLVER:
        write_thermal_case(case, state, patches)
    return {"patches": actual, "log": str(log), "quality": _quality_from_text(text)}


def _attach_cell_zones(case, mesh, region: str | None = None):
    import numpy as np

    file = case / "constant" / (region or "") / "polyMesh/cellZones"
    if not file.is_file():
        return
    text = file.read_text(encoding="utf-8")
    for match in re.finditer(
        r"(?m)^([A-Za-z][A-Za-z0-9_.-]*)\s*\{\s*type\s+cellZone;\s*cellLabels\s+(?:List<label>\s+)?(\d+)\s*\(([\s\d]+)\)",
        text,
    ):
        name, count, labels = match.groups()
        ids = np.fromstring(labels, sep=" ", dtype=np.intp)
        if len(ids) != int(count) or np.any(ids >= mesh.n_cells):
            raise ValueError("A named Gmsh cell zone does not match the checked mesh.")
        mask = np.zeros(mesh.n_cells, dtype=np.uint8)
        mask[ids] = 1
        mesh.cell_data[f"nukeZone_{name}"] = mask


def _build_log_paths(case: Path) -> list[str]:
    return [
        str(file) for file in sorted(case.glob("log.*")) if file.is_file() and not file.is_symlink()
    ]


def _primary_build_log(logs: list[str], state: dict) -> str | None:
    names = {Path(log).name: log for log in logs}
    preferred = (
        ("log.checkMesh.fluid", "log.checkMesh", "log.blockMesh", "log.splitMeshRegions")
        if state.get("solver") == CHT_SOLVER
        else ("log.checkMesh", "log.blockMesh", "log.gmshToFoam")
    )
    for name in preferred:
        if name in names:
            return names[name]
    return logs[0] if logs else None


def _stage_quality_fields(case: Path, state: dict, region: str | None = None) -> None:
    """Expose checkMesh quality fields at time 0 for the VTK reader."""
    if region is None:
        region = "fluid" if state.get("solver") == CHT_SOLVER else None
    elif region in ("default",):
        region = None
    source = case / "constant" / (region or "")
    target = case / "0" / (region or "")
    for name in _QUALITY_FIELDS:
        for suffix in ("", ".gz"):
            candidate = source / (name + suffix)
            if not candidate.is_file() or candidate.is_symlink():
                continue
            existing = target / (name + suffix)
            if not existing.exists():
                target.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(candidate, existing)
            break


def _cell_count_from_log(case: Path, region: str) -> int | None:
    name = "log.checkMesh" if region in ("default",) else f"log.checkMesh.{region}"
    path = case / name
    if not path.is_file() or path.is_symlink():
        return None
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    match = re.search(r"(?m)^\s*cells:\s+(\d+)\s*$", text)
    return int(match.group(1)) if match is not None else None


def _read_region_mesh(case: Path, region: str, arrays: tuple[str, ...]):
    if region in ("default",):
        blocks = read_case_blocks(case, [case], 0, ("internalMesh",), arrays)
        return blocks["internalMesh"]
    blocks = read_case_blocks(case, [case], 0, (f"/{region}/internalMesh",), arrays)
    return blocks[region]["internalMesh"]


def _export_region_meshes(state: dict, case: Path) -> dict[str, dict]:
    """Export each checked region with original cell labels and checker masks."""
    regions = ("fluid", "solid") if state.get("solver") == CHT_SOLVER else ("default",)
    exports: dict[str, dict] = {}
    for region in regions:
        field = None
        try:
            _stage_quality_fields(case, state, region)
            report = read_check_report(case, region)
            count = (
                report["cellCount"] if report is not None else _cell_count_from_log(case, region)
            )
            arrays = tuple(_QUALITY_FIELDS)
            if count:
                try:
                    boundary = [patch["name"] for patch in read_boundary(case, region)]
                except Exception:
                    boundary = []
                field = write_cell_id_field(case, region, count, boundary)
                arrays = (*arrays, CELL_ID_ARRAY)
            mesh = _read_region_mesh(case, region, arrays)
        except Exception as error:
            exports[region] = {"error": str(error)}
            continue
        finally:
            if field is not None:
                try:
                    field.unlink(missing_ok=True)
                except OSError:
                    pass
        if isinstance(state.get("mesh"), dict) and state["mesh"].get("kind") == "gmsh":
            try:
                _attach_cell_zones(case, mesh, None if region in ("default",) else region)
            except Exception as error:
                exports[region] = {"error": str(error)}
                continue
        artifact = case / region_artifact_name(region)
        try:
            mesh.save(artifact, binary=False)
            if artifact.stat().st_size > MAX_ARTIFACT_BYTES:
                artifact.unlink()
                raise ValueError("The region mesh exceeds the native viewer's 256 MiB limit.")
            if count and CELL_ID_ARRAY in mesh.cell_data:
                _, masks, _, _ = expected_checker_masks(mesh, case, region)
                budget = artifact.stat().st_size + int(mesh.n_cells) * len(masks)
                if masks and budget <= MAX_ARTIFACT_BYTES:
                    for array_name, mask in masks.items():
                        mesh.cell_data[array_name] = mask
                    try:
                        mesh.save(artifact, binary=False)
                        if artifact.stat().st_size > MAX_ARTIFACT_BYTES:
                            raise ValueError(
                                "The region mesh with checker masks exceeds the native viewer's 256 MiB limit."
                            )
                    except Exception:
                        for array_name in masks:
                            mesh.cell_data.pop(array_name, None)
                        mesh.save(artifact, binary=False)
        except Exception as error:
            artifact.unlink(missing_ok=True)
            exports[region] = {"error": str(error)}
            continue
        exports[region] = {"artifact": artifact, "mesh": mesh, "cells": int(mesh.n_cells)}
    return exports


def _export_preview_mesh(state: dict, case: Path) -> tuple[Path, object]:
    exports = _export_region_meshes(state, case)
    for region in ("default", "fluid", "solid"):
        entry = exports.get(region)
        if entry is not None and "artifact" in entry:
            return entry["artifact"], entry["mesh"]
    errors = "; ".join(
        f"{region}: {entry.get('error', 'no mesh')}" for region, entry in exports.items()
    )
    raise ValueError(errors or "The mesh view could not be exported.")


def _check_failure(text: str) -> dict:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    tail = next(
        (
            line
            for line in reversed(lines)
            if "Failed " in line or "***" in line or "FOAM FATAL" in line
        ),
        lines[-1] if lines else "",
    )
    message = "The retained checkMesh log does not report Mesh OK."
    if tail and len(tail) <= 300:
        message = f"{message} Last line: {tail}"
    return {"code": "openfoam.mesh-check-failed", "message": message, "stage": "check"}


def _region_log(case: Path, region: str, logs: list[str]) -> str | None:
    names = {Path(log).name: log for log in logs}
    preferred = ("log.checkMesh",) if region in ("default",) else (f"log.checkMesh.{region}",)
    for name in preferred:
        if name in names:
            return names[name]
    return None


def _check_evidence(case: Path, regions: tuple[str, ...], logs: list[str]):
    statuses: dict[str, str | None] = {}
    reports: dict[str, dict | None] = {}
    failures: dict[str, dict | None] = {}
    region_logs: dict[str, str | None] = {}
    for region in regions:
        log = _region_log(case, region, logs)
        region_logs[region] = log
        report = read_check_report(case, region)
        reports[region] = report
        status = check_status_from_report(report)
        text = ""
        if log is not None:
            try:
                text = Path(log).read_text(encoding="utf-8", errors="replace")
            except OSError:
                text = ""
        if status is None and log is not None:
            status = check_status_from_log(text)
        if status is None:
            status = "not-checked"
        if status == "failed":
            failures[region] = _check_failure(text)
        statuses[region] = status
    return statuses, reports, failures, region_logs


def build_preview(state: dict, root: Path, project_directory: Path) -> dict:
    root.mkdir(exist_ok=True)
    if not _owned_directory(root):
        raise ValueError("The build directory must belong to this project.")
    case = Path(tempfile.mkdtemp(prefix="case-", dir=root))
    if state.get("thermalBenchmark") is not None and state.get("solver") == CHT_SOLVER:
        try:
            built = build_custom_case(state, case, project_directory, inspect_quality=True)
            return {"caseDirectory": str(case), **built}
        except Exception as error:
            return {
                "caseDirectory": str(case),
                "success": False,
                "failure": {
                    "code": "openfoam.thermal-benchmark-build-failed",
                    "message": str(error),
                    "stage": "build",
                },
                "logs": _build_log_paths(case),
            }
    failure = None
    try:
        built = build_custom_case(state, case, project_directory, inspect_quality=True)
    except Exception as error:
        logs = _build_log_paths(case)
        stage = "check" if any("checkMesh" in Path(log).name for log in logs) else "build"
        failure = {
            "code": "openfoam.mesh-check-failed"
            if stage == "check"
            else "openfoam.custom-build-failed",
            "message": str(error),
            "stage": stage,
        }
        built = {}
    result = {"caseDirectory": str(case), **built}
    logs = _build_log_paths(case)
    if logs:
        result["logs"] = logs
    log = built.get("log") if isinstance(built.get("log"), str) else None
    log = log or _primary_build_log(logs, state)
    if log is not None:
        result["log"] = log
    text = ""
    if log is not None:
        try:
            text = Path(log).read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
    if "quality" not in result and text:
        quality = _quality_from_text(text)
        if quality:
            result["quality"] = quality
    exports = _export_region_meshes(state, case)
    artifacts = {
        region: entry["artifact"]
        for region, entry in exports.items()
        if isinstance(entry, dict) and "artifact" in entry
    }
    unavailable = {
        region: {
            "code": "openfoam.mesh-region-unavailable",
            "message": str(entry.get("error", "The region mesh was not exported.")),
        }
        for region, entry in exports.items()
        if isinstance(entry, dict) and "artifact" not in entry
    }
    if artifacts:
        statuses, reports, check_failures, region_logs = _check_evidence(case, tuple(exports), logs)
        try:
            result.update(
                inspect_mesh_artifacts(
                    artifacts,
                    build_id=case.name,
                    revision=input_revision(state),
                    failure=failure,
                    statuses=statuses,
                    logs=region_logs,
                    reports=reports,
                    check_failures=check_failures,
                    unavailable=unavailable,
                )
            )
            evidence = result["meshInspection"]
            primary = evidence.get("artifact")
            primary_region = next(
                (
                    region
                    for region in evidence["regions"]
                    if region["available"] and region.get("artifact") == primary
                ),
                None,
            )
            if primary_region is not None and primary_region["id"] in ("default", "fluid"):
                result["meshArtifact"] = primary
            if primary is not None:
                try:
                    write_evidence(Path(primary), evidence)
                except Exception:
                    # The sidecar is optional; the build result still carries the evidence.
                    pass
            cells = (
                primary_region["analyzedCells"]
                if primary_region is not None
                else next(
                    (
                        region["analyzedCells"]
                        for region in evidence["regions"]
                        if region["available"]
                    ),
                    None,
                )
            )
            if cells is not None:
                result["cells"] = cells
        except Exception as error:
            result["inspectionWarning"] = f"The mesh inspection failed: {error}"
    else:
        message = "; ".join(
            f"{region}: {entry.get('error', 'no readable mesh')}"
            for region, entry in exports.items()
        )
        result["previewWarning"] = (
            f"The mesh view could not be exported after the failed check: {message}"
            if failure is not None
            else f"Mesh checked successfully. The viewer export failed: {message}"
        )
    regions = ("fluid", "solid") if state["solver"] == CHT_SOLVER else ("default",)
    try:
        result.update(boundary_preview(case, case, regions, state["mesh"].get("units", "m")))
    except Exception as error:
        result["boundaryWarning"] = f"Boundary inventory is unavailable: {error}"
    if failure is not None:
        result["success"] = False
        result["failure"] = failure
    return result


_MESH_ARTIFACT = re.compile(r"mesh(?:\.[A-Za-z][A-Za-z0-9_.-]{0,63})?\.vtk")


def _case_artifacts(case: Path, state: dict) -> dict[str, Path]:
    artifacts: dict[str, Path] = {}
    primary = case / "mesh.vtk"
    if primary.is_file() and not primary.is_symlink():
        artifacts["fluid" if state.get("solver") == CHT_SOLVER else "default"] = primary
    if state.get("solver") == CHT_SOLVER:
        solid = case / "mesh.solid.vtk"
        if solid.is_file() and not solid.is_symlink():
            artifacts["solid"] = solid
    return artifacts


def _evidence_current(evidence: dict, artifacts: dict[str, Path]) -> bool:
    regions = evidence.get("regions")
    if not isinstance(regions, list):
        return False
    by_id = {region.get("id"): region for region in regions if isinstance(region, dict)}
    if not any(isinstance(region, dict) and region.get("artifact") for region in regions):
        if len(artifacts) != 1:
            return False
        region_id, primary = next(iter(artifacts.items()))
        entry = by_id.get(region_id)
        return (
            isinstance(entry, dict)
            and entry.get("available") is True
            and evidence.get("meshFingerprint") == mesh_fingerprint(primary)
        )
    artifact_paths = {str(path.resolve()) for path in artifacts.values()}
    for region in regions:
        if not isinstance(region, dict) or not region.get("available"):
            continue
        if region.get("artifact") is not None and (
            region["artifact"] not in artifact_paths or region.get("id") not in artifacts
        ):
            return False
    for region_id, path in artifacts.items():
        region = by_id.get(region_id)
        if not isinstance(region, dict) or not region.get("available"):
            return False
        resolved = path.resolve()
        if (
            region.get("artifact") != str(resolved)
            or region.get("meshFingerprint") != mesh_fingerprint(resolved)
            or region.get("artifactBytes") != resolved.stat().st_size
        ):
            return False
    return True


def inspect_project_mesh(state: dict, project: Path, request: dict) -> dict:
    """Re-read inspection evidence for one retained build artifact."""
    if state.get("kind") != "custom":
        raise ValueError("Select a saved custom OpenFOAM project.")
    root = project.with_suffix(".builds")
    if not _owned_directory(root):
        raise ValueError("Build the mesh before inspecting it.")
    requested = request.get("meshArtifact")
    if requested is not None:
        if not isinstance(requested, str):
            raise ValueError("Select a checked mesh exported by this project.")
        artifact = Path(requested).resolve(strict=True)
        if (
            _MESH_ARTIFACT.fullmatch(artifact.name) is None
            or artifact.parent.parent != root.resolve(strict=True)
            or not artifact.is_file()
            or artifact.is_symlink()
            or (artifact.name != "mesh.vtk" and state.get("solver") != CHT_SOLVER)
        ):
            raise ValueError("Select a checked mesh exported by this project.")
        artifacts = _case_artifacts(artifact.parent, state)
        if artifact.resolve() not in {path.resolve() for path in artifacts.values()}:
            raise ValueError("Select a checked mesh exported by this project.")
    else:
        candidates = [
            candidate
            for candidate in root.glob("case-*/*.vtk")
            if _MESH_ARTIFACT.fullmatch(candidate.name) is not None
            and candidate.is_file()
            and not candidate.is_symlink()
        ]
        if not candidates:
            raise ValueError("No checked mesh is retained for this project.")
        build_directories = {candidate.parent for candidate in candidates}
        case = max(
            build_directories,
            key=lambda directory: max(
                candidate.stat().st_mtime_ns
                for candidate in candidates
                if candidate.parent == directory
            ),
        )
        artifacts = _case_artifacts(case, state)
        if not artifacts:
            raise ValueError("No checked mesh is retained for this project.")
        artifact = (
            artifacts.get("fluid") or artifacts.get("default") or next(iter(artifacts.values()))
        )
    case = artifact.parent
    logs = _build_log_paths(case)
    log = _primary_build_log(logs, state)
    text = ""
    if log is not None:
        try:
            text = Path(log).read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
    expected = ("fluid", "solid") if state.get("solver") == CHT_SOLVER else ("default",)
    unavailable = {
        region: {
            "code": "openfoam.mesh-region-unavailable",
            "message": "This build did not retain the region mesh artifact.",
        }
        for region in expected
        if region not in artifacts
    }
    statuses, reports, check_failures, region_logs = _check_evidence(case, expected, logs)
    selection = request.get("selection")
    cached = read_evidence(artifact)
    if cached is not None and _evidence_current(cached, artifacts):
        if selection is None:
            inspection = {"meshInspection": cached}
        else:
            region = selection.get("region") if isinstance(selection, dict) else None
            selected_artifact = artifacts.get(region)
            if selected_artifact is None:
                raise ValueError("Select an available inspected region.")
            inspection = {
                "meshInspection": cached,
                "selectedCount": count_artifact_selection(selected_artifact, cached, selection),
            }
    else:
        retained_failure = next(
            (value for value in check_failures.values() if value is not None),
            None,
        )
        inspection = inspect_mesh_artifacts(
            artifacts,
            build_id=case.name,
            revision=input_revision(state),
            failure=retained_failure,
            statuses=statuses,
            logs=region_logs,
            reports=reports,
            check_failures=check_failures,
            unavailable=unavailable,
            selection=selection,
        )
        evidence = inspection.get("meshInspection")
        primary = evidence.get("artifact") if isinstance(evidence, dict) else None
        if primary is not None:
            try:
                write_evidence(Path(primary), evidence)
            except Exception:
                pass
    result = {
        "caseDirectory": str(case),
        "meshArtifact": str(artifact),
        "logs": logs,
        **inspection,
    }
    if log is not None:
        result["log"] = log
    quality = _quality_from_text(text)
    if quality:
        result["quality"] = quality
    cells = next(
        (
            region["analyzedCells"]
            for region in result["meshInspection"]["regions"]
            if region["available"]
        ),
        None,
    )
    if cells is not None:
        result["cells"] = cells
    return result


def inspect_external(case: Path) -> dict:
    from ffn_fields import _shards, list_run_fields

    if not _owned_directory(case / "constant"):
        raise ValueError(
            "Choose a case folder containing constant/ or a .foam file in that folder."
        )
    shards = _shards(case, None)
    inventory = list_run_fields({"caseDirectory": str(case), "templateId": "external"})
    logs = [
        str(file) for file in sorted(case.glob("log*")) if file.is_file() and not file.is_symlink()
    ]
    patches = []
    try:
        patches = read_boundary(shards[0])
    except FileNotFoundError:
        pass
    return {"caseDirectory": str(case), "logs": logs[:30], "patches": patches, **inventory}


def _selected_patches(case, shards, region, time, names, arrays):
    prefix = f"/{region}" if region != "default" else "/"
    paths = tuple(prefix.rstrip("/") + f"/patch/{name}" for name in names)
    if region == "default":
        paths = tuple(f"patch/{name}" for name in names)
    blocks = read_case_blocks(case, shards, time, paths, arrays, read_only=True)
    return blocks["boundary"] if region == "default" else blocks[region]["boundary"]


def _scalar_report(case, name, filename):
    values = {}
    for file in (case / "postProcessing" / name).glob("*/" + filename):
        if file.is_symlink() or not file.is_file():
            continue
        for line in file.read_text(encoding="utf-8", errors="replace").splitlines():
            fields = line.split()
            if len(fields) != 2 or line.lstrip().startswith("#"):
                continue
            try:
                time, value = map(float, fields)
            except ValueError:
                continue
            if math.isfinite(time) and math.isfinite(value):
                values[time] = value
    return values


def _wall_heat_report(case):
    reports = {}
    for file in (case / "postProcessing/nukeWallHeat").glob("*/wallHeatFlux.dat"):
        if file.is_symlink() or not file.is_file():
            continue
        for line in file.read_text(encoding="utf-8", errors="replace").splitlines():
            values = line.split()
            if len(values) != 5 or line.lstrip().startswith("#"):
                continue
            try:
                time, watts = float(values[0]), float(values[4])
            except ValueError:
                continue
            if math.isfinite(time) and math.isfinite(watts):
                reports.setdefault(time, {})[values[1]] = watts
    return reports


def _read_reports(case, patch_names):
    reports = {
        name: tuple(
            _scalar_report(case, f"nuke{report}_{name}", "surfaceFieldValue.dat")
            for report in ("Mass", "AbsoluteMass", "TemperatureFlux")
        )
        for name in patch_names
    }
    return reports, _scalar_report(case, "nukeHeatSource", "volFieldValue.dat")


def heated_metrics(case, state):
    """Measure comparison metrics at the latest common solver report time."""
    patches = state["patches"]
    inlets = [patch["name"] for patch in patches if patch["role"] == "inlet"]
    outlets = [patch["name"] for patch in patches if patch["role"] == "outlet"]
    if len(inlets) != 1 or len(outlets) != 1:
        return None
    inlet, outlet = inlets[0], outlets[0]

    def surface(name):
        return _scalar_report(case, name, "surfaceFieldValue.dat")

    pressure_in = surface(f"nukePressure_{inlet}")
    pressure_out = surface(f"nukePressure_{outlet}")
    mass = surface(f"nukeMass_{outlet}")
    temperature_flux = surface(f"nukeTemperatureFlux_{outlet}")
    peak = _scalar_report(case, "nukePeakTemperature", "volFieldValue.dat")
    common = (
        pressure_in.keys()
        & pressure_out.keys()
        & mass.keys()
        & temperature_flux.keys()
        & peak.keys()
    )
    if not common:
        return None
    time = max(common)
    metrics = {
        "time": time,
        "pressureDrop": pressure_in[time] - pressure_out[time],
        "peakTemperature": peak[time],
    }
    if mass[time] > 0:
        metrics["outletTemperature"] = temperature_flux[time] / mass[time]
    return metrics


def _thermal_budget(blocks, spec, previous, time, native=None, selected=(), wall_heat=None):
    import numpy as np
    from ffn_fields import Field, cell_values

    v_field = Field("U", "Velocity", "m/s", (0, 1, -1, 0, 0, 0, 0), 3)
    t_field = Field("T", "Temperature", "K", (0, 0, 0, 1, 0, 0, 0))
    rho = _numeric(spec.get("density"), positive=True)
    cp = _numeric(spec.get("heatCapacity"), positive=True)
    reference = _numeric(spec.get("inletTemperature"), positive=True)
    mesh = blocks["internalMesh"]
    volumes = mesh.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
    inventory = float(np.dot(volumes, cell_values(mesh, t_field) - reference) * rho * cp)
    input_heat = spec.get("mappedPower")
    if input_heat is None:
        input_heat = float(volumes.sum()) * _numeric(spec.get("powerDensity", 0))
    inflow = outflow = inlet_t = outlet_t = heat_out = 0.0
    for patch in blocks["boundary"]:
        if patch is None or not patch.n_cells:
            continue
        sizes = patch.compute_cell_sizes(length=False, volume=False).cell_data["Area"]
        normals = patch.compute_normals(
            cell_normals=True, point_normals=False, consistent_normals=False
        ).cell_data["Normals"]
        mass = np.einsum("ij,ij,i->i", cell_values(patch, v_field), normals, sizes) * rho
        temp = cell_values(patch, t_field).astype(float)
        entering = -np.minimum(mass, 0)
        leaving = np.maximum(mass, 0)
        inflow += float(entering.sum())
        outflow += float(leaving.sum())
        inlet_t += float(np.dot(entering, temp))
        outlet_t += float(np.dot(leaving, temp))
        heat_out += float(np.dot(mass, temp - reference) * cp)
    bulk_rise = outlet_t / outflow - inlet_t / inflow if inflow > 0 and outflow > 0 else None
    patch_values = {}
    if native is not None:
        fluxes, source = native
        if source is not None:
            input_heat = source
        inflow = outflow = heat_out = 0.0
        for patch, (mass, magnitude, temperature_flux) in fluxes.items():
            inflow += max((magnitude - mass) / 2, 0)
            outflow += max((magnitude + mass) / 2, 0)
            sensible = (temperature_flux - mass * reference) * cp
            heat_out += sensible
            if patch in selected:
                patch_values[f"{patch} outward mass flow (kg/s)"] = mass
                patch_values[f"{patch} outward sensible heat (W)"] = sensible
        outlet = selected[1]
        mass, magnitude, _ = fluxes[outlet]
        patch_values[f"{outlet} backflow (kg/s)"] = max((magnitude - mass) / 2, 0)
    values = {
        "Mass inflow (kg/s)": inflow,
        "Mass outflow (kg/s)": outflow,
        "Net outward mass flow (kg/s)": outflow - inflow,
        "Added heat (W)": input_heat,
        "Net outward sensible heat (W)": heat_out,
        "Sensible heat inventory (J)": inventory,
        **patch_values,
    }
    if inflow > 0 and outflow > 0:
        values["Relative mass imbalance (%)"] = (outflow - inflow) * 100 / max(inflow, outflow)
    if bulk_rise is not None:
        values["Bulk temperature rise (K)"] = bulk_rise
    wall_power = sum(wall_heat.values()) if wall_heat else 0
    if wall_heat:
        values["Wall heat input (W)"] = wall_power
    has_source_power = not spec.get("needsNativeHeating") or (native and native[1] is not None)
    if not has_source_power:
        values.pop("Added heat (W)")
    if previous is not None and time > previous[0]:
        storage = (inventory - previous[1]) / (time - previous[0])
        values["Sensible heat storage rate (W)"] = storage
        if has_source_power and (not spec.get("heatedWalls") or wall_heat):
            residual = input_heat + wall_power - heat_out - storage
            values["Sensible heat balance residual (W)"] = residual
            heat_scale = max(abs(input_heat), abs(wall_power), abs(heat_out), abs(storage))
            if heat_scale:
                values["Relative sensible heat residual (%)"] = 100 * residual / heat_scale
    return values, (time, inventory)


def sample_case(case: Path, request: dict) -> dict:
    import csv

    import numpy as np
    from ffn_fields import _field_sources, _shards, cell_values, discover_field, written_times

    region = request.get("region", "default")
    if region != "default" and (
        not isinstance(region, str) or re.fullmatch(r"[A-Za-z][\w.-]*", region) is None
    ):
        raise ValueError("Select an available region.")
    inlet, outlet = request.get("inlet"), request.get("outlet")
    available = {patch["name"] for patch in read_boundary(case, region)}
    if inlet not in available or outlet not in available or inlet == outlet:
        raise ValueError("Choose two different named inlet and outlet patches.")
    shards = _shards(case, None)
    columns = {
        "p": ("Pressure inlet minus outlet", (0, 2, -2, 0, 0, 0, 0), "m²/s²"),
        "T": ("Temperature outlet minus inlet", (0, 0, 0, 1, 0, 0, 0), "K"),
        "U": ("Outlet volumetric flow", (0, 1, -1, 0, 0, 0, 0), "m³/s"),
    }
    rows = []
    thermal = request.get("thermalBalance") if region == "default" and shards == [case] else None
    reports, heat = _read_reports(case, sorted(available)) if thermal else ({}, {})
    native_samples = 0
    wall_heat = _wall_heat_report(case) if thermal else {}
    previous = None
    for time, time_id in reversed(written_times(shards[0])[:200]):
        fields = {
            name: field
            for name in columns
            if (field := discover_field(shards[0], region, time_id, name)) is not None
            and (field.dimensions == columns[name][1] or (name == "p" and field.unit == "Pa"))
            and _field_sources(shards, region, time_id, field)
        }
        if not fields:
            continue
        patches = _selected_patches(case, shards, region, time, (inlet, outlet), tuple(fields))
        inputs, outputs = patches[inlet], patches[outlet]
        areas_in = inputs.compute_cell_sizes(length=False, volume=False).cell_data["Area"]
        areas_out = outputs.compute_cell_sizes(length=False, volume=False).cell_data["Area"]
        if not np.all(areas_in > 0) or not np.all(areas_out > 0):
            raise ValueError("The selected patches contain zero-area faces.")
        result = {}
        for name, field in fields.items():
            label, _, unit = columns[name]
            if name == "U":
                normals = outputs.compute_normals(
                    cell_normals=True, point_normals=False, consistent_normals=False
                ).cell_data["Normals"]
                value = np.einsum("ij,ij,i->", cell_values(outputs, field), normals, areas_out)
            else:
                in_mean = np.average(cell_values(inputs, field), weights=areas_in)
                out_mean = np.average(cell_values(outputs, field), weights=areas_out)
                value = (in_mean - out_mean) if name == "p" else (out_mean - in_mean)
                if name == "p":
                    unit = field.unit
            if math.isfinite(value):
                result[f"{label} ({unit})"] = float(value)
        if thermal and "U" in fields and "T" in fields:
            selection = ("internalMesh", *(f"patch/{name}" for name in sorted(available)))
            blocks = read_case_blocks(
                case, shards, time, selection, ("U", "T"), read_only=True, double_precision=True
            )
            native = (
                (
                    {
                        name: tuple(metric[time] for metric in group)
                        for name, group in reports.items()
                    },
                    heat.get(time),
                )
                if reports and all(time in metric for group in reports.values() for metric in group)
                else None
            )
            native_samples += native is not None
            budget, previous = _thermal_budget(
                blocks, thermal, previous, time, native, (inlet, outlet), wall_heat.get(time)
            )
            result.update(budget)
        if result:
            rows.append({"time": time, "values": result})
    if not rows:
        raise ValueError(
            "The run has no written velocity, pressure, or temperature for the selected patches."
        )
    directory = Path(request["fieldOutputDirectory"])
    directory.mkdir(exist_ok=True)
    if not _owned_directory(directory):
        raise ValueError("The export directory must belong to the project.")
    patch_pair = hashlib.sha256(f"{region}\0{inlet}\0{outlet}".encode()).hexdigest()[:12]
    csv_path = directory / f"patch-history-{patch_pair}.csv"
    names = sorted({name for row in rows for name in row["values"]})
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".csv", dir=directory, newline="", encoding="utf-8", delete=False
    ) as output:
        pending = Path(output.name)
        try:
            writer = csv.DictWriter(output, ["Time (s)", *names])
            writer.writeheader()
            writer.writerows({"Time (s)": row["time"], **row["values"]} for row in rows)
            output.flush()
            pending.replace(csv_path)
        finally:
            pending.unlink(missing_ok=True)
    return {"series": rows, "csv": str(csv_path), "solverFluxSamples": native_samples}


def prepare_festim(case: Path, request: dict) -> dict:
    from ffn_fields import _field_sources, _shards, _time, discover_field

    time_id = request.get("timeId")
    time = _time(time_id)
    shards = _shards(case, None)
    if time is None or request.get("region", "default") != "default" or shards != [case]:
        raise ValueError("FESTIM needs a written snapshot from a serial, single-region case.")
    for name, unit, components in (("U", "m/s", 3), ("T", "K", 1), ("nut", "m²/s", 1)):
        field = discover_field(case, "default", time_id, name)
        if (
            field is None
            or field.unit != unit
            or field.components != components
            or not _field_sources(shards, "default", time_id, field)
        ):
            raise ValueError(f"FESTIM needs the saved {name} field in {unit}.")
    blocks = read_case_blocks(case, shards, time, ("internalMesh",), (), read_only=True)
    if "internalMesh" not in blocks.keys() or set(blocks["internalMesh"].cells_dict) not in (
        {10},
        {12},
    ):
        raise ValueError("FESTIM needs an all-hexahedral or all-tetrahedral single-region mesh.")
    provenance = {}
    if isinstance(request.get("producer"), dict):
        digest = hashlib.sha256()
        for name in ("points", "faces", "owner", "neighbour", "boundary"):
            file = case / "constant/polyMesh" / name
            if not file.is_file():
                file = file.with_suffix(".gz")
            try:
                with file.open("rb") as stream:
                    digest.update(name.encode())
                    digest.update(hashlib.file_digest(stream, "sha256").digest())
            except OSError:
                break
        else:
            provenance["producer"] = {**request["producer"], "meshSha256": digest.hexdigest()}
    for marker in case.glob("*.foam"):
        if marker.is_file() and not marker.is_symlink():
            return {"foamFile": str(marker), **provenance}
    directory = Path(request["fieldOutputDirectory"])
    directory.mkdir(exist_ok=True)
    if not _owned_directory(directory):
        raise ValueError("The handoff directory must belong to this project.")
    marker = _prepare_festim_overlay(case, directory)
    return {"foamFile": str(marker), **provenance}


_FESTIM_OVERLAY_NAME = "festim-overlay"
_FESTIM_OVERLAY_MARKER = "source.foam"
_FESTIM_OVERLAY_MAX_AGE_SECONDS = 24 * 60 * 60


def _festim_overlay_entries(overlay: Path) -> list[Path] | None:
    """Return overlay entries when contents are only our links plus the marker.

    ``None`` means the directory is not an owned overlay we may touch: it is a
    symlink, not a directory, unreadable, or it holds real content other than
    the ``source.foam`` marker file. Symlink entries are never followed.
    """
    if overlay.is_symlink() or not _owned_directory(overlay):
        return None
    try:
        entries = list(overlay.iterdir())
    except OSError:
        return None
    for entry in entries:
        if entry.is_symlink():
            continue
        if entry.name == _FESTIM_OVERLAY_MARKER and entry.is_file():
            continue
        return None
    return entries


def _remove_festim_overlay(overlay: Path) -> bool:
    """Remove a verified overlay tree without following any symlink inside it.

    Requires the marker file to be present as a regular file and every other
    entry to be a symlink; anything else is refused and left untouched.
    """
    entries = _festim_overlay_entries(overlay)
    if entries is None:
        return False
    try:
        marker = overlay / _FESTIM_OVERLAY_MARKER
        if marker.is_symlink() or not marker.is_file():
            return False
        for entry in entries:
            entry.unlink()
        overlay.rmdir()
    except OSError:
        return False
    return True


def _cleanup_stale_festim_overlays(directory: Path, *, now: float | None = None) -> None:
    """Best-effort removal of stale sibling handoff overlays older than 24h.

    Only sibling ``festim-overlay`` trees whose marker is older than the cutoff
    and whose contents pass :func:`_festim_overlay_entries` are removed;
    fresh, foreign, symlinked, or mixed-content directories are skipped.
    Cleanup never fails the prepare that triggered it.
    """
    parent = directory.parent
    if parent.is_symlink() or not _owned_directory(parent):
        return
    cutoff = (_wall_time() if now is None else now) - _FESTIM_OVERLAY_MAX_AGE_SECONDS
    try:
        siblings = list(parent.iterdir())
    except OSError:
        return
    current = directory.absolute()
    for sibling in siblings:
        if sibling.is_symlink() or not _owned_directory(sibling):
            continue
        if sibling.absolute() == current:
            continue
        overlay = sibling / _FESTIM_OVERLAY_NAME
        if overlay.is_symlink() or not _owned_directory(overlay):
            continue
        marker = overlay / _FESTIM_OVERLAY_MARKER
        if marker.is_symlink() or not marker.is_file():
            continue
        try:
            if marker.stat().st_mtime >= cutoff:
                continue
        except OSError:
            continue
        with contextlib.suppress(OSError):
            _remove_festim_overlay(overlay)


def _prepare_festim_overlay(case: Path, directory: Path) -> Path:
    """Refresh the single FESTIM overlay for ``case`` under ``directory``.

    The returned ``.foam`` marker links the original case entries. The FESTIM
    handoff reads through it after this bridge call returns, so it cannot be
    deleted here; reusing one named overlay bounds the handoff to a single set
    of symlinks per output directory instead of leaking a fresh temporary
    directory on every prepare. A later prepare refreshes the same overlay.
    Stale sibling overlays older than 24h are removed opportunistically.
    """
    _cleanup_stale_festim_overlays(directory)
    overlay = directory / _FESTIM_OVERLAY_NAME
    marker_name = _FESTIM_OVERLAY_MARKER
    if overlay.is_symlink() or (overlay.exists() and not _owned_directory(overlay)):
        raise ValueError("The FESTIM handoff overlay must belong to this project.")
    if overlay.is_dir():
        entries = _festim_overlay_entries(overlay)
        if entries is None:
            raise ValueError(
                "The FESTIM handoff overlay contains unexpected files; "
                "choose another handoff directory."
            )
        for entry in entries:
            entry.unlink()
    else:
        overlay.mkdir()
    created: list[Path] = []
    try:
        for entry in case.iterdir():
            if _owned_directory(entry):
                link = overlay / entry.name
                link.symlink_to(entry, target_is_directory=True)
                created.append(link)
        marker = overlay / marker_name
        marker.touch()
        created.append(marker)
    except OSError:
        for entry in created:
            entry.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            overlay.rmdir()
        raise
    return overlay / marker_name
