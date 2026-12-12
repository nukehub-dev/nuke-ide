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
"""Single-phase heated-flow case profile for ESI OpenFOAM."""

from __future__ import annotations

from pathlib import Path

SOLVER = "buoyantPimpleFoam"
THERMAL_FIELDS = ("U", "p", "p_rgh", "T", "k", "omega", "nut", "alphat")


def write_patch_flux_reports(control, patches, region=None) -> None:
    for patch in patches:
        for name, operation, field in (
            ("Mass", "sum", "phi"),
            ("AbsoluteMass", "sumMag", "phi"),
            ("TemperatureFlux", "weightedSum", "T"),
            ("Pressure", "areaAverage", "p"),
        ):
            weight = "weightField phi;" if operation == "weightedSum" else ""
            region_entry = f"region {region};" if region else ""
            control.write(f"""
    nuke{name}_{patch}
    {{
        type surfaceFieldValue;
        libs (fieldFunctionObjects);
        {region_entry}
        regionType patch;
        name {patch};
        operation {operation};
        fields ({field});
        {weight}
        writeFields false;
        log false;
        writeControl writeTime;
    }}
""")


def write_thermal_case(
    case: Path, state: dict, patches: dict[str, str], temperature_overrides=None
) -> None:
    from ffn_fields import read_case_blocks
    from openfoam_custom import _numeric, _write
    from openfoam_heating import map_block_heating

    spec = state.get("thermal")
    if not isinstance(spec, dict):
        raise ValueError("Enter the fluid and heating inputs for the heated case.")
    rho, cp, conductivity, temperature, inlet, k, omega = (
        _numeric(spec.get(name), positive=True)
        for name in (
            "density",
            "heatCapacity",
            "conductivity",
            "initialTemperature",
            "inletTemperature",
            "inletK",
            "inletOmega",
        )
    )
    heat = _numeric(spec.get("powerDensity", 0))
    if heat < 0:
        raise ValueError("Volumetric heating must be nonnegative.")
    mu = rho * _numeric(state.get("viscosity"), positive=True)
    outlet = _numeric(state.get("outletPressure"), positive=True)
    initial_p = _numeric(state.get("initialPressure"), positive=True)
    _write(
        case,
        "constant/g",
        "dimensions [0 1 -2 0 0 0 0];\nvalue (0 0 0);",
        "uniformDimensionedVectorField",
    )
    _write(
        case,
        "constant/thermophysicalProperties",
        f"""
thermoType
{{
    type heRhoThermo;
    mixture pureMixture;
    transport const;
    thermo hConst;
    equationOfState rhoConst;
    specie specie;
    energy sensibleEnthalpy;
}}
mixture
{{
    specie {{ molWeight 28; }}
    equationOfState {{ rho {rho}; }}
    thermodynamics {{ Cp {cp}; Hf 0; }}
    transport {{ mu {mu}; Pr {mu * cp / conductivity}; }}
}}
""",
    )
    _write(
        case,
        "constant/turbulenceProperties",
        """
simulationType RAS;
RAS { RASModel kOmegaSST; turbulence on; printCoeffs off; }
""",
    )
    _write(
        case,
        "system/fvSchemes",
        """
ddtSchemes { default Euler; }
gradSchemes { default Gauss linear; }
divSchemes
{
    default none;
    div(phi,U) Gauss upwind;
    div(phi,h) Gauss upwind;
    div(phi,K) Gauss upwind;
    div(phi,k) Gauss upwind;
    div(phi,omega) Gauss upwind;
    div(((rho*nuEff)*dev2(T(grad(U))))) Gauss linear;
}
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
wallDist { method meshWave; }
""",
    )
    _write(
        case,
        "system/fvSolution",
        """
solvers
{
    p_rgh { solver PCG; preconditioner DIC; tolerance 1e-9; relTol 0.02; }
    p_rghFinal { $p_rgh; relTol 0; }
    "(U|h|k|omega|rho)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0; }
    "(U|h|k|omega|rho)Final" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0; }
}
PIMPLE { nOuterCorrectors 2; nCorrectors 2; nNonOrthogonalCorrectors 1; }
""",
    )
    inlet_condition = f"fixedValue; value uniform {inlet};"
    ramp = spec.get("inletRamp")
    if ramp is not None:
        ramp_time = _numeric(ramp.get("endTime"), positive=True)
        target = _numeric(ramp.get("endTemperature"), positive=True)
        inlet_condition = f"uniformFixedValue; uniformValue table ((0 {inlet}) ({ramp_time} {target})); value uniform {inlet};"
    walls = {}
    for patch in state["patches"]:
        thermal = patch.get("thermal")
        if patch["role"] != "wall" or thermal is None:
            continue
        value = _numeric(thermal.get("value"), positive=thermal.get("kind") == "temperature")
        if thermal.get("kind") == "temperature":
            walls[patch["name"]] = f"fixedValue; value uniform {value};"
        elif thermal.get("kind") == "heatFlux":
            walls[patch["name"]] = (
                f"externalWallHeatFluxTemperature; mode flux; q uniform {value}; "
                f"kappaMethod fluidThermo; value uniform {temperature};"
            )
        else:
            raise ValueError("Choose a supported wall temperature or heat flux condition.")
    _write_scalar(
        case,
        patches,
        "T",
        "[0 0 0 1 0 0 0]",
        temperature,
        inlet_condition,
        overrides={**walls, **(temperature_overrides or {})},
    )
    for name in ("p", "p_rgh"):
        other = (
            "fixedFluxPressure; value uniform " + str(initial_p) + ";"
            if name == "p_rgh"
            else "calculated; value uniform " + str(initial_p) + ";"
        )
        _write_scalar(
            case,
            patches,
            name,
            "[1 -1 -2 0 0 0 0]",
            initial_p,
            other,
            outlet=f"fixedValue; value uniform {outlet};" if name == "p_rgh" else other,
            wall=other,
        )
    _write_scalar(
        case,
        patches,
        "k",
        "[0 2 -2 0 0 0 0]",
        k,
        f"fixedValue; value uniform {k};",
        wall=f"kqRWallFunction; value uniform {k};",
    )
    _write_scalar(
        case,
        patches,
        "omega",
        "[0 0 -1 0 0 0 0]",
        omega,
        f"fixedValue; value uniform {omega};",
        wall=f"omegaWallFunction; value uniform {omega};",
    )
    _write_scalar(
        case,
        patches,
        "nut",
        "[0 2 -1 0 0 0 0]",
        0,
        "calculated; value uniform 0;",
        outlet="calculated; value uniform 0;",
        wall="nutkWallFunction; value uniform 0;",
    )
    _write_scalar(
        case,
        patches,
        "alphat",
        "[1 -1 -1 0 0 0 0]",
        0,
        "calculated; value uniform 0;",
        outlet="calculated; value uniform 0;",
        wall="compressible::alphatWallFunction; Prt 0.85; value uniform 0;",
    )
    heating = state.get("heating")
    if heating is not None:
        if not isinstance(heating, dict):
            raise ValueError("The OpenMC heating source is invalid.")
        mesh = read_case_blocks(case, [case], 0, ("internalMesh",), (), double_precision=True)[
            "internalMesh"
        ]
        if state["mesh"]["kind"] == "block" and heating.get("target") != "tetrahedral":
            sizes = mesh.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
            _, mapped = map_block_heating(
                heating,
                state["mesh"]["size"],
                state["mesh"]["cells"],
                mesh.cell_centers().points,
                sizes,
            )
        elif state["mesh"]["kind"] == "gmsh" and heating.get("target") == "tetrahedral":
            from openfoam_tetra_heating import map_tetra_heating

            _, mapped = map_tetra_heating(heating, mesh)
        else:
            raise ValueError("Preview the OpenMC heat source for the current mesh.")
        density = (
            f"nonuniform List<scalar>\n{len(mapped)}\n(\n"
            + "\n".join(f"{v:.16g}" for v in mapped)
            + "\n)"
        )
    else:
        density = f"uniform {heat}"
    faces = "\n".join(
        f"    {name} {{ type {'symmetryPlane' if role == 'symmetry' else 'zeroGradient'}; }}"
        for name, role in patches.items()
    )
    _write(
        case,
        "0/qDot",
        f"dimensions [1 -1 -3 0 0 0 0];\ninternalField {density};\nboundaryField\n{{\n{faces}\n}}",
        "volScalarField",
    )
    _write(
        case,
        "system/fvOptions",
        """
heatInput
{
    type scalarSemiImplicitSource;
    selectionMode all;
    volumeMode specific;
    sources
    {
        h
        {
            explicit { type exprField; expression "qDot"; }
            implicit none;
        }
    }
}
""",
    )
    with (case / "system/controlDict").open("a", encoding="utf-8") as control:
        control.write("""
functions
{
    readHeating
    {
        type readFields;
        libs (fieldFunctionObjects);
        fields (qDot);
    }
""")
        write_patch_flux_reports(control, patches)
        if walls:
            control.write(f"""
    nukeWallHeat
    {{
        type wallHeatFlux;
        libs (fieldFunctionObjects);
        patches ({" ".join(walls)});
        executeControl writeTime;
        log false;
        writeControl writeTime;
    }}
""")
        control.write("""
    nukePeakTemperature
    {
        type volFieldValue;
        libs (fieldFunctionObjects);
        regionType all;
        operation max;
        fields (T);
        writeFields false;
        log false;
        writeControl writeTime;
    }
    nukeHeatSource
    {
        type volFieldValue;
        libs (fieldFunctionObjects);
        regionType all;
        operation volIntegrate;
        fields (qDot);
        writeFields false;
        log false;
        writeControl writeTime;
    }
}
""")


def _write_scalar(
    case,
    patches,
    name,
    dimensions,
    initial,
    inlet,
    *,
    outlet="zeroGradient;",
    wall="zeroGradient;",
    overrides=None,
):
    from openfoam_custom import _write

    by_role = {"inlet": inlet, "outlet": outlet, "wall": wall, "symmetry": "symmetryPlane;"}
    assignments = "\n".join(
        f"    {name} {{ type {(overrides or {}).get(name, by_role[role])} }}"
        for name, role in patches.items()
    )
    _write(
        case,
        f"0/{name}",
        f"dimensions {dimensions};\ninternalField uniform {initial};\n"
        f"boundaryField\n{{\n{assignments}\n}}",
        "volScalarField",
    )
