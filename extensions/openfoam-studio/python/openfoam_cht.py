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
"""Author one conformal fluid channel and a conducting solid cover."""

from __future__ import annotations

import math
import re
import shutil
import tempfile
from pathlib import Path

SOLVER = "chtMultiRegionFoam"
FLUID = "fluid"
SOLID = "solid"
EXTERIOR = "solidExterior"
INTERFACE = ("fluid_to_solid", "solid_to_fluid")
_REGION_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_.-]*")


def cht_region_names(case: Path) -> list[str]:
    """Mesh region names declared by a case, falling back to fluid and solid.

    ``constant/regionProperties`` lists each region mesh in parentheses, as in
    ``regions (fluid (fluid) solid (solid));``. Named Gmsh builds normalize their
    groups to those names; meshes present on disk take precedence so a stale or
    partial declaration never invents a region the mesh does not contain.
    """
    names: list[str] = []
    properties = case / "constant/regionProperties"
    if properties.is_file():
        text = properties.read_text(encoding="utf-8", errors="replace")
        for group in re.findall(r"\(([^()]*)\)", text):
            for name in group.split():
                if _REGION_NAME.fullmatch(name) and name not in names:
                    names.append(name)
    present = [name for name in names if (case / "constant" / name / "polyMesh").is_dir()]
    return present or names or [FLUID, SOLID]


def _boundary_condition(method, temperature):
    return (
        "compressible::turbulentTemperatureCoupledBaffleMixed; "
        f"Tnbr T; kappaMethod {method}; value uniform {temperature};"
    )


def _build_layered_mesh(case: Path, mesh: dict, layer: dict, patches: dict) -> Path:
    from openfoam_custom import _command, _numeric, _tuple, _vector, _write

    if tuple(patches.values()) != ("inlet", "outlet", "wall") or any(
        name in patches for name in (*INTERFACE, EXTERIOR)
    ):
        raise ValueError(
            "Assign inlet, outlet, and wall to the three channel patches, in that order, using distinct names."
        )
    x, y, z = _vector(mesh.get("size"), positive=True)
    nx, ny, nz = _vector(mesh.get("cells"), positive=True)
    thickness = _numeric(layer.get("thickness"), positive=True)
    layers = layer.get("cells")
    if (
        any(type(count) is not int or count < 1 for count in (nx, ny, nz, layers))
        or nx * ny * (nz + layers) > 2_000_000
    ):
        raise ValueError(
            "Specify integer cell counts totaling no more than two million for both regions."
        )
    points = " ".join(
        _tuple((px, py, pz))
        for pz in (0, z, z + thickness)
        for px, py in ((0, 0), (x, 0), (x, y), (0, y))
    )
    inlet, outlet, wall = patches
    _write(
        case,
        "system/blockMeshDict",
        f"""
scale 1;
vertices ({points});
blocks
(
    hex (0 1 2 3 4 5 6 7) fluid ({nx} {ny} {nz}) simpleGrading (1 1 1)
    hex (4 5 6 7 8 9 10 11) solid ({nx} {ny} {layers}) simpleGrading (1 1 1)
);
edges ();
boundary
(
    {inlet} {{ type patch; faces ((0 4 7 3)); }}
    {outlet} {{ type patch; faces ((1 2 6 5)); }}
    {wall} {{ type wall; faces ((0 1 5 4) (3 7 6 2) (0 3 2 1)); }}
    solidExterior {{ type wall; faces ((4 8 11 7) (5 6 10 9) (4 5 9 8) (7 11 10 6) (8 9 10 11)); }}
);
""",
    )
    _command(case, "blockMesh")
    return _command(case, "splitMeshRegions", "-cellZonesOnly", "-overwrite")


def build_cht_case(
    case: Path, state: dict, patches: dict, quality_args: tuple, project: Path
) -> dict:
    from openfoam_custom import (
        _command,
        _control,
        _fields,
        _numeric,
        _set_patch_types,
        _write,
        read_boundary,
    )
    from openfoam_regional import prepare_regional_mesh
    from openfoam_thermal import write_patch_flux_reports, write_thermal_case

    mesh = state["mesh"]
    layer = state.get("solidLayer")
    if not isinstance(layer, dict):
        raise ValueError("Enter the solid material and exterior temperature.")
    if state.get("heating") is not None:
        raise ValueError("Choose uniform volumetric heating for the fluid–solid profile.")
    density, cp, conductivity, initial, exterior = (
        _numeric(layer.get(key), positive=True)
        for key in (
            "density",
            "heatCapacity",
            "conductivity",
            "initialTemperature",
            "exteriorTemperature",
        )
    )
    _control(case, state)
    if mesh["kind"] == "block":
        logs = [_build_layered_mesh(case, mesh, layer, patches)]
    else:
        _, logs = prepare_regional_mesh(case, mesh, project, require_selection=True)
        expected = {patch["name"] for patch in read_boundary(case, FLUID)} - {INTERFACE[0]}
        if set(patches) != expected:
            raise ValueError("Assign a role to every fluid exterior patch. Read the patches again.")
        _set_patch_types(case / "constant/fluid/polyMesh/boundary", patches)
        solid_exterior = {
            patch["name"]: "wall"
            for patch in read_boundary(case, SOLID)
            if patch["name"] != INTERFACE[1]
        }
        _set_patch_types(case / "constant/solid/polyMesh/boundary", solid_exterior)
    exterior_patches = [
        patch["name"] for patch in read_boundary(case, SOLID) if patch["name"] != INTERFACE[1]
    ]
    fixed_temperature = "\n    ".join(
        f"{patch} {{ type fixedValue; value uniform {exterior}; }}" for patch in exterior_patches
    )
    calculated_pressure = "\n    ".join(
        f"{patch} {{ type calculated; value uniform 100000; }}" for patch in exterior_patches
    )
    _write(case, "constant/regionProperties", "regions (fluid (fluid) solid (solid));")
    checks = []
    failed = []
    for region in (FLUID, SOLID):
        log = _command(case, "checkMesh", "-region", region, *quality_args)
        renamed = log.with_name(f"log.checkMesh.{region}")
        log.rename(renamed)
        checks.append(str(renamed))
        text = renamed.read_text(encoding="utf-8", errors="replace")
        if "Mesh OK." not in text or "Number of regions: 1 (OK)." not in text:
            failed.append(str(renamed))
    if failed:
        raise ValueError(
            "The fluid–solid mesh did not pass checkMesh for every region. "
            "Inspect " + ", ".join(failed) + "."
        )
    channel_patches = {**patches, INTERFACE[0]: "wall"}
    fluid_temperature = state.get("thermal", {}).get("initialTemperature")
    with tempfile.TemporaryDirectory(dir=case) as folder:
        staging = Path(folder)
        _control(staging, state)
        _fields(staging, state, channel_patches)
        write_thermal_case(
            staging,
            state,
            channel_patches,
            {INTERFACE[0]: _boundary_condition("fluidThermo", fluid_temperature)},
        )
        shutil.copyfile(staging / "constant/g", case / "constant/g")
        for group, fields in (
            ("0", ("U", "p", "p_rgh", "T", "k", "omega", "nut", "alphat")),
            ("constant", ("thermophysicalProperties", "turbulenceProperties")),
            ("system", ("fvSchemes", "fvSolution")),
        ):
            target = case / group / FLUID
            target.mkdir(parents=True, exist_ok=True)
            for field in fields:
                shutil.copyfile(staging / group / field, target / field)

    heat = _numeric(state["thermal"].get("powerDensity", 0))
    _write(
        case,
        "constant/fluid/fvOptions",
        f"""
heatInput
{{
    type scalarSemiImplicitSource;
    selectionMode all;
    volumeMode specific;
    sources {{ h {{ explicit constant {heat}; implicit none; }} }}
}}
""",
    )
    _write(
        case,
        "constant/solid/thermophysicalProperties",
        f"""
thermoType
{{
    type heSolidThermo;
    mixture pureMixture;
    transport constIso;
    thermo hConst;
    equationOfState rhoConst;
    specie specie;
    energy sensibleEnthalpy;
}}
mixture
{{
    specie {{ molWeight 50; }}
    transport {{ kappa {conductivity}; }}
    thermodynamics {{ Cp {cp}; Hf 0; }}
    equationOfState {{ rho {density}; }}
}}
""",
    )
    _write(
        case,
        "0/solid/T",
        f"""
dimensions [0 0 0 1 0 0 0];
internalField uniform {initial};
boundaryField
{{
    solid_to_fluid {{ type {_boundary_condition("solidThermo", initial)} }}
    {fixed_temperature}
}}
""",
        "volScalarField",
    )
    _write(
        case,
        "0/solid/p",
        f"""
dimensions [1 -1 -2 0 0 0 0];
internalField uniform 100000;
boundaryField
{{
    solid_to_fluid {{ type calculated; value uniform 100000; }}
    {calculated_pressure}
}}
""",
        "volScalarField",
    )
    _write(
        case,
        "system/solid/fvSchemes",
        """
ddtSchemes { default Euler; }
gradSchemes { default Gauss linear; }
divSchemes { default none; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
""",
    )
    _write(
        case,
        "system/solid/fvSolution",
        """
solvers
{
    h { solver PCG; preconditioner DIC; tolerance 1e-10; relTol 0; }
    hFinal { $h; }
}
PIMPLE { nNonOrthogonalCorrectors 1; }
""",
    )
    with (case / "system/fvSolution").open("a", encoding="utf-8") as solution:
        solution.write("\nPIMPLE { nOuterCorrectors 5; }\n")
    with (case / "system/controlDict").open("a", encoding="utf-8") as control:
        control.write("\nfunctions\n{\n")
        write_patch_flux_reports(
            control, (name for name, role in patches.items() if role in ("inlet", "outlet")), FLUID
        )
        heated_walls = [
            patch["name"]
            for patch in state["patches"]
            if patch["role"] == "wall" and patch.get("thermal")
        ]
        # wallHeatFlux registers one field per region. Keep interface and
        # exterior patches in the same object so its existing history stays readable.
        for region, thermal_patches in (
            (FLUID, [INTERFACE[0], *heated_walls]),
            (SOLID, [INTERFACE[1], *exterior_patches]),
        ):
            control.write(f"""
    interfaceHeat_{region}
    {{
        type wallHeatFlux;
        libs (fieldFunctionObjects);
        region {region};
        patches ({" ".join(thermal_patches)});
        executeControl writeTime;
        writeControl writeTime;
        log false;
    }}
""")
        control.write("}\n")
    return {
        "patches": read_boundary(case, FLUID),
        "log": checks[0],
        "logs": [*(str(log) for log in logs), *checks],
    }


def interface_history(case: Path) -> list[dict]:
    """Report signed interface fluxes at common written times."""

    def series(region, patch):
        samples = {}
        for file in sorted(
            (case / "postProcessing").glob(f"**/interfaceHeat_{region}/*/wallHeatFlux.dat")
        ):
            if not file.is_file() or file.is_symlink():
                continue
            with file.open(encoding="utf-8", errors="replace") as source:
                for line in source:
                    columns = line.split()
                    if len(columns) != 5 or columns[1] != patch:
                        continue
                    try:
                        time, watts = float(columns[0]), float(columns[4])
                    except ValueError:
                        continue
                    if time > 0 and math.isfinite(time) and math.isfinite(watts):
                        samples[time] = watts
        return samples

    fluid = series(FLUID, INTERFACE[0])
    solid = series(SOLID, INTERFACE[1])
    return [
        {
            "time": time,
            "fluidWatts": fluid[time],
            "solidWatts": solid[time],
            "imbalanceWatts": fluid[time] + solid[time],
        }
        for time in sorted(fluid.keys() & solid.keys())[-200:]
    ]
