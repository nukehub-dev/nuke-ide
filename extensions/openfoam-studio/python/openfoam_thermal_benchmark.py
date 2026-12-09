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
"""Build and measure a one-dimensional steady two-layer conduction fixture.

The committed reference is an analytic, steady conduction profile through two
planar layers with constant isotropic conductivities, insulated sides, and
fixed outer temperatures. The builder writes a dedicated serial
``chtMultiRegionFoam`` case with two solid regions and no volumetric source.
The measurement helpers read cell-centre temperatures, paired interface patch
temperatures, ``wallHeatFlux`` integrals, and two compatible energy
inventories. Solver processes are only started by the explicit build helper;
measurement is read-only.
"""

from __future__ import annotations

import copy
import gzip
import math
import re
from pathlib import Path

SOLVER = "chtMultiRegionFoam"
HOT_PATCH = "hot"
COLD_PATCH = "cold"
SIDES_PATCH = "sides"
INTERFACE_PATCHES = {
    "layerA": "layerA_to_layerB",
    "layerB": "layerB_to_layerA",
}
INTERFACE_PAIR_ID = "layerA-layerB"
LAYER_IDS = ("layerA", "layerB")

THERMAL_BENCHMARK_SPEC = {
    "referenceArea": 0.01,
    "hotTemperature": 400.0,
    "coldTemperature": 300.0,
    "layers": [
        {
            "id": "layerA",
            "thickness": 0.01,
            "cells": 4,
            "conductivity": 2.0,
            "density": 1000.0,
            "heatCapacity": 100.0,
        },
        {
            "id": "layerB",
            "thickness": 0.02,
            "cells": 8,
            "conductivity": 0.5,
            "density": 1000.0,
            "heatCapacity": 100.0,
        },
    ],
    "endTime": 800.0,
    "deltaT": 0.25,
    "writeInterval": 400.0,
    "evaluationWrite": "800",
    "storageFromWrite": "400",
}
CELL_DIMENSIONS = (0, 0, 0, 1, 0, 0, 0)
SOURCE_DIMENSIONS = (1, -1, -3, 0, 0, 0, 0)


def benchmark_spec(state: dict | None = None) -> dict:
    """Return the frozen fixture constants, allowing reviewed temperature overrides."""

    spec = copy.deepcopy(THERMAL_BENCHMARK_SPEC)
    if isinstance(state, dict) and isinstance(state.get("thermalBenchmark"), dict):
        override = state["thermalBenchmark"]
        for key in ("hotTemperature", "coldTemperature"):
            if override.get(key) is not None:
                value = override[key]
                if type(value) not in (int, float) or not math.isfinite(value):
                    raise ValueError(f"Enter finite {key} in kelvin.")
                spec[key] = float(value)
        if not spec["hotTemperature"] > spec["coldTemperature"]:
            raise ValueError("The hot outer temperature must exceed the cold outer temperature.")
    return spec


def _reference_values(spec: dict) -> dict:
    layers = spec["layers"]
    resistance_a = layers[0]["thickness"] / layers[0]["conductivity"]
    resistance_b = layers[1]["thickness"] / layers[1]["conductivity"]
    total = resistance_a + resistance_b
    flux = (spec["hotTemperature"] - spec["coldTemperature"]) / total
    return {
        "layerResistanceA": resistance_a,
        "layerResistanceB": resistance_b,
        "totalResistance": total,
        "fluxDensity": flux,
        "interfaceTemperature": spec["hotTemperature"] - flux * resistance_a,
        "heatRate": flux * spec["referenceArea"],
    }


def _layer_bounds(layers: list[dict]) -> list[dict]:
    lower = 0.0
    bounds = []
    for layer in layers:
        upper = lower + layer["thickness"]
        bounds.append({"id": layer["id"], "lower": lower, "upper": upper, **layer})
        lower = upper
    return bounds


def _build_block_mesh(spec: dict) -> str:
    layers = _layer_bounds(spec["layers"])
    side = math.sqrt(spec["referenceArea"])
    z0, z1, z2 = 0.0, layers[0]["upper"], layers[1]["upper"]
    vertices = []
    for z in (z0, z1, z2):
        vertices.extend(
            [
                (0.0, 0.0, z),
                (side, 0.0, z),
                (side, side, z),
                (0.0, side, z),
            ]
        )
    points = " ".join("(" + " ".join(map(str, point)) + ")" for point in vertices)
    masks = [
        ("hot", "((0 3 2 1))"),
        ("cold", "((8 9 10 11))"),
        (
            "sides",
            "((0 4 7 3) (1 2 6 5) (0 1 5 4) (3 7 6 2) (4 8 11 7) (5 6 10 9) (4 5 9 8) (7 11 10 6))",
        ),
    ]
    boundary = "\n".join(f"    {name} {{ type wall; faces {faces}; }}" for name, faces in masks)
    a, b = layers
    return f"""scale 1;
vertices ({points});
blocks
(
    hex (0 1 2 3 4 5 6 7) {a["id"]} (1 1 {a["cells"]}) simpleGrading (1 1 1)
    hex (4 5 6 7 8 9 10 11) {b["id"]} (1 1 {b["cells"]}) simpleGrading (1 1 1)
);
edges ();
boundary
(
{boundary}
);"""


def _control_dict(spec: dict) -> str:
    functions = []
    for layer in spec["layers"]:
        region = layer["id"]
        patches = [INTERFACE_PATCHES[region], SIDES_PATCH]
        if region == "layerA":
            patches.insert(0, HOT_PATCH)
        else:
            patches.insert(0, COLD_PATCH)
        functions.append(
            f"""    heatFlux_{region}
    {{
        type wallHeatFlux;
        libs (fieldFunctionObjects);
        region {region};
        patches ({" ".join(patches)});
        executeControl runTime;
        executeInterval {spec["writeInterval"]};
        writeControl runTime;
        writeInterval {spec["writeInterval"]};
        log false;
    }}"""
        )
    return f"""application {SOLVER};
startFrom startTime;
startTime 0;
stopAt endTime;
endTime {spec["endTime"]};
deltaT {spec["deltaT"]};
writeControl runTime;
writeInterval {spec["writeInterval"]};
writeFormat ascii;
writePrecision 14;
writeCompression off;
timeFormat general;
timePrecision 12;
runTimeModifiable false;
functions
{{
{chr(10).join(functions)}
}}"""


STATIC_FV_SCHEMES = """ddtSchemes { default Euler; }
gradSchemes { default Gauss linear; }
divSchemes { default none; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }"""


SOLID_FV_SOLUTION = """solvers
{
    h { solver PCG; preconditioner DIC; tolerance 1e-12; relTol 0; }
    hFinal { solver PCG; preconditioner DIC; tolerance 1e-12; relTol 0; }
}
PIMPLE { nOuterCorrectors 1; nNonOrthogonalCorrectors 1; }"""

GLOBAL_FV_SOLUTION = """solvers { }
PIMPLE { nOuterCorrectors 1; nNonOrthogonalCorrectors 1; }"""


def _solid_thermophysical(layer: dict) -> str:
    return f"""thermoType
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
    transport {{ kappa {layer["conductivity"]}; }}
    thermodynamics {{ Cp {layer["heatCapacity"]}; Hf 0; }}
    equationOfState {{ rho {layer["density"]}; }}
}}"""


def _temperature_field(layer: dict, spec: dict) -> str:
    region = layer["id"]
    hot = HOT_PATCH if region == "layerA" else COLD_PATCH
    outer = spec["hotTemperature"] if region == "layerA" else spec["coldTemperature"]
    coupled = (
        "compressible::turbulentTemperatureCoupledBaffleMixed; "
        f"Tnbr T; kappaMethod solidThermo; value uniform {outer};"
    )
    return f"""dimensions [0 0 0 1 0 0 0];
internalField uniform {outer};
boundaryField
{{
    {hot} {{ type fixedValue; value uniform {outer}; }}
    {SIDES_PATCH} {{ type zeroGradient; }}
    {INTERFACE_PATCHES[region]} {{ type {coupled} }}
}}"""


def _pressure_field() -> str:
    return """dimensions [1 -1 -2 0 0 0 0];
internalField uniform 100000;
boundaryField { ".*" { type calculated; value uniform 100000; } }"""


def build_thermal_benchmark_case(case: Path, state: dict | None = None) -> dict:
    """Write and mesh the dedicated serial two-solid conduction case."""

    from openfoam_custom import _command, _owned_directory, _write, read_boundary

    spec = benchmark_spec(state)
    case = Path(case)
    case.mkdir(parents=True, exist_ok=True)
    if not _owned_directory(case) or any(case.iterdir()):
        raise ValueError("Build the thermal fixture into a new empty case directory.")
    _write(case, "system/blockMeshDict", _build_block_mesh(spec))
    _write(case, "system/controlDict", _control_dict(spec))
    _write(case, "system/fvSchemes", STATIC_FV_SCHEMES)
    _write(case, "system/fvSolution", GLOBAL_FV_SOLUTION)
    _write(
        case,
        "constant/g",
        "dimensions [0 1 -2 0 0 0 0];\nvalue (0 -9.81 0);",
        "uniformDimensionedVectorField",
    )
    logs = [
        _command(case, "blockMesh"),
        _command(case, "splitMeshRegions", "-cellZonesOnly", "-overwrite"),
    ]
    _write(
        case,
        "constant/regionProperties",
        "regions ( fluid () solid (" + " ".join(LAYER_IDS) + ") );",
    )
    regions = []
    for layer in spec["layers"]:
        region = layer["id"]
        _write(case, f"constant/{region}/thermophysicalProperties", _solid_thermophysical(layer))
        _write(case, f"system/{region}/fvSchemes", STATIC_FV_SCHEMES)
        _write(case, f"system/{region}/fvSolution", SOLID_FV_SOLUTION)
        _write(case, f"0/{region}/T", _temperature_field(layer, spec), "volScalarField")
        _write(case, f"0/{region}/p", _pressure_field(), "volScalarField")
        log = _command(case, "checkMesh", "-region", region)
        renamed = log.with_name(f"log.checkMesh.{region}")
        log.rename(renamed)
        text = renamed.read_text(encoding="utf-8", errors="replace")
        if "Mesh OK." not in text:
            raise ValueError(f"The {region} mesh did not pass checkMesh. Inspect {renamed}.")
        logs.append(renamed)
        regions.append(
            {
                "id": region,
                "cells": layer["cells"],
                "patches": read_boundary(case, region),
            }
        )
    return {
        "solver": SOLVER,
        "regions": regions,
        "logs": [str(log) for log in logs],
        "reference": _reference_values(spec),
    }


def _time_value(time_id: str) -> float | None:
    from ffn_fields import _time

    return _time(time_id)


def _resolve_write(case: Path, time_id: str) -> float:
    from ffn_fields import written_times

    time = _time_value(time_id)
    if time is None:
        raise ValueError("Select an exact written time directory.")
    matches = [entry for entry in written_times(case) if entry[0] == time]
    if matches != [(time, time_id)]:
        raise ValueError(f"Choose a unique exact written time ({time_id}).")
    return time


def _region_ids(case: Path) -> list[str]:
    file = case / "constant/regionProperties"
    if not file.is_file():
        if (case / "constant/polyMesh/boundary").is_file() or (
            case / "constant/polyMesh/boundary.gz"
        ).is_file():
            return ["default"]
        raise ValueError("The case has no regionProperties dictionary.")
    text = file.read_text(encoding="utf-8", errors="replace")
    solid = re.search(r"solid\s*\(([^)]*)\)", text)
    fluid = re.search(r"fluid\s*\(([^)]*)\)", text)
    names = []
    for group in (solid, fluid):
        if group is not None:
            names.extend(group[1].split())
    if not names:
        raise ValueError("The case has no readable regions.")
    return names


def _property_constants(case: Path, region: str) -> dict:
    from ffn_fields import _region_path

    file = _region_path(case / "constant", region) / "thermophysicalProperties"
    if not file.is_file():
        raise ValueError(f"The {region} thermophysical properties are unavailable.")
    text = file.read_text(encoding="utf-8", errors="replace")
    values = {}
    for name in ("kappa", "Cp", "rho"):
        match = re.search(rf"\b{name}\s+([0-9.eE+-]+)\s*;", text)
        if match is None:
            values[name] = None
            continue
        try:
            value = float(match[1])
            values[name] = value if math.isfinite(value) and value > 0 else None
        except ValueError:
            values[name] = None
    return values


def _read_region(case: Path, region: str, time: float, time_id: str) -> dict:
    import numpy as np
    from ffn_fields import (
        _read_grid_fields,
        _shards,
        cell_values,
        discover_field,
    )

    field = discover_field(case, region, time_id, "T")
    if field is None or tuple(field.dimensions) != CELL_DIMENSIONS or field.unit != "K":
        raise ValueError(f"The {region} temperature is unavailable or not in kelvin.")
    shards = _shards(case, None)
    grid = _read_grid_fields(
        case, shards, region, time, [field], read_only=True, double_precision=True
    )
    centres = np.asarray(grid.cell_centers().points, dtype=float)
    values = np.asarray(cell_values(grid, field), dtype=float)
    volumes = np.asarray(
        grid.compute_cell_sizes(length=False, area=False, volume=True).cell_data["Volume"],
        dtype=float,
    )
    if (
        not np.isfinite(centres).all()
        or not np.isfinite(values).all()
        or not np.isfinite(volumes).all()
    ):
        raise ValueError(f"The {region} field contains invalid values.")
    order = np.argsort(centres[:, 2], kind="stable")
    return {
        "centres": centres[order],
        "values": values[order].tolist(),
        "volumes": volumes[order].tolist(),
        "bounds": np.asarray(grid.bounds, dtype=float).tolist(),
        "cells": int(grid.n_cells),
    }


def _patch_mean(case: Path, region: str, time: float, time_id: str, patch: str) -> dict:
    import numpy as np
    from ffn_fields import cell_values, discover_field
    from openfoam_custom import _selected_patches

    field = discover_field(case, region, time_id, "T")
    if field is None:
        raise ValueError(f"The {region} temperature is unavailable.")
    blocks = _selected_patches(case, [case], region, time, (patch,), ("T",))
    surface = blocks.get(patch)
    if surface is None or not surface.n_cells:
        raise ValueError(f"The {region}/{patch} interface surface is unavailable.")
    areas = np.asarray(
        surface.compute_cell_sizes(length=False, volume=False).cell_data["Area"], dtype=float
    )
    values = np.asarray(cell_values(surface, field), dtype=float)
    if areas.size != values.size or not np.isfinite(areas).all() or not np.isfinite(values).all():
        raise ValueError(f"The {region}/{patch} interface values are incomplete.")
    return {
        "value": float(np.average(values, weights=areas)),
        "area": float(areas.sum()),
        "patch": patch,
        "region": region,
    }


def _wall_heat_rows(case: Path) -> list[dict]:
    rows = []
    regions = set()
    try:
        regions = set(_region_ids(case))
    except (OSError, ValueError):
        pass
    for file in sorted((case / "postProcessing").glob("**/wallHeatFlux*.dat")):
        if not file.is_file() or file.is_symlink():
            continue
        parts = file.relative_to(case / "postProcessing").parts
        region = parts[0] if parts and parts[0] in regions else None
        with file.open(encoding="utf-8", errors="replace") as source:
            for line in source:
                columns = line.split()
                if len(columns) < 5:
                    continue
                try:
                    time, watts = float(columns[0]), float(columns[4])
                except ValueError:
                    continue
                if not math.isfinite(time) or not math.isfinite(watts):
                    continue
                rows.append(
                    {
                        "time": time,
                        "region": region,
                        "patch": columns[1],
                        "watts": watts,
                        "source": str(file.relative_to(case)),
                    }
                )
    return rows


def _heat_rows_at(
    case: Path, time: float, region: str | None = None, *, allow_gaps=False
) -> dict[str, dict]:
    try:
        known = set(_region_ids(case))
    except (OSError, ValueError):
        known = set()
    grouped: dict[tuple[str | None, str], list[dict]] = {}
    for row in _wall_heat_rows(case):
        if row["time"] != time:
            continue
        owner = row["region"]
        if owner is None:
            prefix = row["patch"].split("_to_", 1)[0]
            if prefix in known:
                owner = prefix
            elif len(known) == 1:
                owner = next(iter(known))
        if region is not None and owner != region:
            continue
        grouped.setdefault((owner, row["patch"]), []).append(row)
    result = {}
    for (owner, patch), rows in grouped.items():
        values = sorted({round(row["watts"], 12) for row in rows})
        if len(values) != 1:
            detail = f"The {owner or 'unknown'}/{patch} wall heat report has ambiguous values."
            if not allow_gaps:
                raise ValueError(detail)
            result[patch] = {"source": "wallHeatFlux", "detail": detail}
            continue
        result[patch] = {
            "region": owner,
            "patch": patch,
            "watts": values[0],
            "source": rows[0]["source"],
        }
    return result


def _scalar_at(case: Path, directory: Path, filename: str, time: float) -> tuple[float, str] | None:
    matches = {}
    for file in sorted(directory.glob("*/" + filename)):
        if not file.is_file() or file.is_symlink():
            continue
        with file.open(encoding="utf-8", errors="replace") as source:
            for line in source:
                columns = line.split()
                if len(columns) < 2:
                    continue
                try:
                    sample_time, watts = float(columns[0]), float(columns[-1])
                except ValueError:
                    continue
                if sample_time == time and math.isfinite(watts):
                    matches[watts] = str(file.relative_to(case))
    return next(iter(matches.items())) if len(matches) == 1 else None


def _source_measurement(case: Path, region: str, time: float, time_id: str) -> dict:
    import numpy as np
    from ffn_fields import _read_grid_fields, _region_path, _shards, cell_values, discover_field

    fv_options = [
        directory / "fvOptions"
        for folder in ("constant", "system")
        if (directory := _region_path(case / folder, region)).is_dir()
        and (directory / "fvOptions").is_file()
    ]
    field = discover_field(case, region, time_id, "qDot")
    if field is None:
        reports = _region_path(case / "postProcessing", region)
        report = _scalar_at(case, reports / "nukeHeatSource", "volFieldValue.dat", time)
        if report is not None:
            return {
                "region": region,
                "state": "available",
                "valueW": report[0],
                "unit": "W",
                "method": "solver volFieldValue integral of qDot",
                "source": report[1],
            }
        if fv_options:
            # The generated fluid–solid case uses one uniform enthalpy source.
            # Require the complete known dictionary body before integrating it.
            text = fv_options[0].read_text(encoding="utf-8", errors="replace")
            uniform = re.fullmatch(
                r"\s*FoamFile\s*\{[^{}]*\}\s*heatInput\s*\{\s*type\s+scalarSemiImplicitSource;\s*"
                r"selectionMode\s+all;\s*volumeMode\s+specific;\s*sources\s*\{\s*h\s*\{\s*"
                r"explicit\s+constant\s+([0-9.eE+-]+);\s*implicit\s+none;\s*\}\s*\}\s*\}\s*",
                text,
            )
            if len(fv_options) == 1 and uniform is not None:
                density = float(uniform[1])
                if math.isfinite(density):
                    watts = 0.0
                    if density:
                        temperature = discover_field(case, region, time_id, "T")
                        if temperature is None:
                            raise ValueError(
                                f"The {region} mesh volume is unavailable at {time_id}."
                            )
                        grid = _read_grid_fields(
                            case, _shards(case, None), region, time, [temperature], read_only=True
                        )
                        watts = density * float(grid.volume)
                        if not math.isfinite(watts):
                            raise ValueError(f"The {region} uniform source integral is non-finite.")
                    return {
                        "region": region,
                        "state": "zero" if density == 0 else "available",
                        "valueW": watts,
                        "unit": "W",
                        "method": "uniform enthalpy source density times written region volume",
                        "source": str(fv_options[0].relative_to(case)),
                    }
            return {
                "region": region,
                "state": "unavailable",
                "unit": "W",
                "detail": "A fvOptions source exists, but no readable qDot field or heat-source report was found.",
            }
        return {
            "region": region,
            "state": "zero",
            "valueW": 0.0,
            "unit": "W",
            "detail": "No fvOptions source or qDot field is configured for this region.",
        }
    if tuple(field.dimensions) != SOURCE_DIMENSIONS or field.unit not in ("W/m³", "W/m^3"):
        return {
            "region": region,
            "state": "unavailable",
            "unit": "W",
            "detail": f"The qDot dimensions {field.unit or field.dimensions} are not a volumetric power density.",
        }
    shards = _shards(case, None)
    grid = _read_grid_fields(
        case, shards, region, time, [field], read_only=True, double_precision=True
    )
    values = np.asarray(cell_values(grid, field), dtype=float)
    volumes = np.asarray(
        grid.compute_cell_sizes(length=False, area=False, volume=True).cell_data["Volume"],
        dtype=float,
    )
    watts = float(np.sum(values * volumes))
    if not math.isfinite(watts):
        raise ValueError(f"The {region} qDot integral is non-finite.")
    return {
        "region": region,
        "state": "available",
        "valueW": watts,
        "unit": "W",
        "method": "volume integral of qDot",
        "source": f"{time_id}/{region}/qDot",
    }


def _inventory(
    case: Path, region: str, time: float, time_id: str, reference_k: float = 0.0
) -> dict:
    import numpy as np
    from ffn_fields import _read_grid_fields, _shards, cell_values, discover_field

    field = discover_field(case, region, time_id, "T")
    if field is None or tuple(field.dimensions) != CELL_DIMENSIONS:
        raise ValueError(f"The {region} temperature inventory is unavailable at {time_id}.")
    shards = _shards(case, None)
    grid = _read_grid_fields(
        case, shards, region, time, [field], read_only=True, double_precision=True
    )
    temperature = np.asarray(cell_values(grid, field), dtype=float)
    volumes = np.asarray(
        grid.compute_cell_sizes(length=False, area=False, volume=True).cell_data["Volume"],
        dtype=float,
    )
    density = discover_field(case, region, time_id, "rho")
    capacity = discover_field(case, region, time_id, "Cp")
    names = ["T"]
    fields = [field]
    if density is not None and capacity is not None:
        names.extend(["rho", "Cp"])
        fields.extend([density, capacity])
        write = _read_grid_fields(
            case, shards, region, time, fields, read_only=True, double_precision=True
        )
        rho = np.asarray(cell_values(write, density), dtype=float)
        cp = np.asarray(cell_values(write, capacity), dtype=float)
        method = "volume integral of written rho, Cp, and T"
    else:
        constants = _property_constants(case, region)
        if constants["rho"] is None or constants["Cp"] is None:
            raise ValueError(f"The {region} rho and Cp constants are unavailable.")
        rho = np.full_like(temperature, constants["rho"])
        cp = np.full_like(temperature, constants["Cp"])
        method = "volume integral of rho Cp T (constant rho and Cp from thermophysicalProperties)"
    if (
        not all(np.isfinite(values).all() for values in (rho, cp, temperature, volumes))
        or (rho <= 0).any()
        or (cp <= 0).any()
        or (volumes <= 0).any()
    ):
        raise ValueError(f"The {region} material properties contain invalid values.")
    if reference_k:
        method += f", relative to {reference_k:g} K"
    energy = float(np.sum(rho * cp * (temperature - reference_k) * volumes))
    if not math.isfinite(energy):
        raise ValueError(f"The {region} sensible heat inventory is non-finite.")
    return {
        "region": region,
        "write": {"id": time_id, "value": time, "unit": "s"},
        "energyJ": energy,
        "method": method,
        "source": f"{time_id}/{region}/T",
        "fields": names,
    }


def _geometry_measurement(case: Path, region_data: dict[str, dict], spec: dict) -> dict:
    layers = []
    for layer in spec["layers"]:
        region = layer["id"]
        data = region_data[region]
        bounds = data["bounds"]
        thickness = bounds[5] - bounds[4]
        width = bounds[1] - bounds[0]
        depth = bounds[3] - bounds[2]
        constants = _property_constants(case, region)
        layers.append(
            {
                "id": region,
                "thickness": thickness,
                "cells": data["cells"],
                "conductivity": constants["kappa"],
                "density": constants["rho"],
                "heatCapacity": constants["Cp"],
                "width": width,
                "depth": depth,
            }
        )
        if constants["kappa"] is None:
            raise ValueError(f"The {region} conductivity is unavailable.")
    area = layers[0]["width"] * layers[0]["depth"]
    return {
        "referenceArea": area,
        "unit": "m2",
        "layers": layers,
    }


def _classify_patch(region: str, patch: str) -> tuple[str, str | None]:
    if patch == HOT_PATCH or patch == COLD_PATCH:
        return "external", None
    if patch == SIDES_PATCH:
        return "insulated", None
    if patch == INTERFACE_PATCHES.get(region):
        return "interface", INTERFACE_PAIR_ID
    return "external", None


def _generic_patch_role(region: str, patch: str, roles: dict | None) -> tuple[str, str | None]:
    if isinstance(roles, dict):
        region_roles = roles.get(region)
        if isinstance(region_roles, dict):
            entry = region_roles.get(patch)
            if isinstance(entry, dict) and entry.get("role") in (
                "external",
                "interface",
                "insulated",
            ):
                pair_id = entry.get("pairId")
                return entry["role"], pair_id if isinstance(pair_id, str) else None
    if patch in (HOT_PATCH, COLD_PATCH):
        return "external", None
    match = re.fullmatch(r"(.+)_to_(.+)", patch)
    if match is not None and match[1] == region:
        return "interface", "-".join(sorted(match.groups()))
    return "external", None


def _temperature_boundary_types(
    case: Path, region: str, time_id: str
) -> tuple[dict[str, str], str]:
    from ffn_fields import _field_path, _region_path

    for folder in (time_id, "0"):
        file = _field_path(_region_path(case / folder, region), "T")
        if file is None:
            continue
        opener = gzip.open if file.suffix == ".gz" else open
        with opener(file, "rt", encoding="utf-8", errors="replace") as reader:
            text = reader.read(16 * 1024 * 1024)
        _, header, boundary = text.partition("boundaryField")
        if header:
            types = dict(re.findall(r'([\w.-]+)"?\s*\{\s*type\s+([\w:]+)\s*;', boundary))
            return types, str(file.relative_to(case))
    return {}, "mesh patch type"


def _generic_boundaries(
    case: Path, region: str, write: dict, roles: dict | None, reference_k: float
):
    from ffn_fields import _region_path
    from openfoam_custom import read_boundary

    time = write["value"]
    rows = _heat_rows_at(case, time, region, allow_gaps=True)
    boundaries, conditions_file = _temperature_boundary_types(case, region, write["id"])
    report_root = _region_path(case / "postProcessing", region)
    cp = None
    for entry in read_boundary(case, region):
        patch = entry["name"]
        role, pair_id = _generic_patch_role(region, patch, roles)
        record = {
            "region": region,
            "patch": patch,
            "role": role,
            "unit": "W",
            "write": write,
            "pairId": pair_id,
        }
        row = rows.get(patch)
        boundary_type = boundaries.get(patch)
        if row is not None:
            record.update(source=row["source"])
            if "watts" in row:
                record["valueW"] = row["watts"]
            else:
                record["detail"] = row["detail"]
        elif role != "interface" and (
            entry["type"] in ("symmetry", "symmetryPlane", "empty")
            or (entry["type"] == "wall" and boundary_type in ("zeroGradient", "adiabatic"))
        ):
            record.update(
                role="insulated",
                valueW=0.0,
                source=conditions_file,
                detail="The boundary prescribes zero normal heat transfer.",
            )
        elif role != "interface" and entry["type"] == "patch":
            mass = _scalar_at(
                case, report_root / f"nukeMass_{patch}", "surfaceFieldValue.dat", time
            )
            flux = _scalar_at(
                case, report_root / f"nukeTemperatureFlux_{patch}", "surfaceFieldValue.dat", time
            )
            if mass is not None and flux is not None:
                if cp is None:
                    try:
                        cp = _property_constants(case, region)["Cp"]
                    except (OSError, ValueError):
                        pass
                if cp is not None and math.isfinite(
                    watts := -cp * (flux[0] - reference_k * mass[0])
                ):
                    record.update(
                        valueW=watts,
                        source=f"{flux[1]} · {mass[1]}",
                        detail=f"Advected sensible heat from mass-weighted temperature flux and constant Cp, relative to {reference_k:g} K.",
                    )
            if "valueW" not in record:
                record.update(
                    source="Mass and mass-weighted temperature function-object reports",
                    detail="No unambiguous flow and temperature flux with constant Cp were found at this write.",
                )
        else:
            record.update(
                source="wallHeatFlux", detail="No wall heat report was found at this write."
            )
        yield record


def measure_heat_budget(case: Path, request: dict | None = None) -> dict:
    """Read a generic heated or CHT heat budget from one exact write.

    The caller supplies the evaluated write and, for a window balance, the
    earlier inventory write. Attempt-owned ``wallHeatFlux`` reports supply the
    boundary terms; ``qDot`` supplies a volumetric source when present. The
    returned terms are raw signed measurements for the shared budget model.
    """

    request = request if isinstance(request, dict) else {}
    case = Path(case).resolve(strict=True)
    time_id = request.get("timeId")
    if not isinstance(time_id, str) or not time_id:
        raise ValueError("Select the exact written time to evaluate.")
    time = _resolve_write(case, time_id)
    write = {"id": time_id, "value": time, "unit": "s"}
    regions = _region_ids(case)
    selected = request.get("region")
    if isinstance(selected, str) and selected in regions:
        regions = [selected]
    roles = request.get("patchRoles") if isinstance(request.get("patchRoles"), dict) else None
    reference = request.get("referenceTemperature")
    reference = (
        float(reference)
        if isinstance(reference, (int, float)) and math.isfinite(reference)
        else 0.0
    )
    reference_by_region = {
        region: reference if region in ("default", "fluid") else 0.0 for region in regions
    }
    boundaries = []
    sources = []
    for region in regions:
        boundaries.extend(
            _generic_boundaries(case, region, write, roles, reference_by_region[region])
        )
        try:
            source = _source_measurement(case, region, time, time_id)
        except (OSError, RuntimeError, KeyError, ValueError) as error:
            source = {"region": region, "state": "unavailable", "unit": "W", "detail": str(error)}
        sources.append({**source, "write": write})
    inventories = []
    inventory_gaps = []
    from_id = request.get("fromTimeId")
    if isinstance(from_id, str) and from_id and from_id != time_id:
        from_time = _resolve_write(case, from_id)
        if not time > from_time:
            raise ValueError("The storage interval needs a later written time.")
        for region in regions:
            try:
                datum = reference_by_region[region]
                inventories.append(
                    {
                        "region": region,
                        "from": _inventory(case, region, from_time, from_id, datum),
                        "to": _inventory(case, region, time, time_id, datum),
                        "intervalS": time - from_time,
                    }
                )
            except (OSError, RuntimeError, KeyError, ValueError) as error:
                inventory_gaps.append({"region": region, "detail": str(error)})
    return {
        "success": True,
        "findings": [],
        "timeUnit": "s",
        "thermalBudget": {
            "write": write,
            "boundaries": boundaries,
            "sources": sources,
            "inventories": inventories,
            "inventoryGaps": inventory_gaps,
        },
    }


def _boundary_measurements(case: Path, time: float) -> list[dict]:
    measurements = []
    for region in LAYER_IDS:
        for patch, row in sorted(_heat_rows_at(case, time, region).items()):
            role, pair_id = _classify_patch(region, patch)
            measurements.append(
                {
                    "region": region,
                    "patch": patch,
                    "role": role,
                    "valueW": row["watts"],
                    "unit": "W",
                    "signConvention": "positive into the region",
                    "source": row["source"],
                    "pairId": pair_id,
                }
            )
    return measurements


def _interface_measurement(case: Path, time: float, time_id: str, spec: dict) -> dict:
    sides = []
    for layer in spec["layers"]:
        region = layer["id"]
        patch = INTERFACE_PATCHES[region]
        measured = _patch_mean(case, region, time, time_id, patch)
        sides.append(
            {
                "region": region,
                "patch": patch,
                "value": measured["value"],
                "unit": "K",
            }
        )
    return {
        "value": sum(side["value"] for side in sides) / len(sides),
        "unit": "K",
        "method": "paired-patch-values",
        "sides": sides,
        "source": "paired interface patch values",
    }


def _interface_flux(case: Path, time: float, time_id: str, spec: dict) -> dict:
    reference = _reference_values(spec)
    side = _patch_mean(case, "layerA", time, time_id, INTERFACE_PATCHES["layerA"])
    area = side["area"]
    rows = _heat_rows_at(case, time, "layerA")
    record = rows.get(INTERFACE_PATCHES["layerA"])
    if record is None:
        raise ValueError("The layerA interface heat flux report is unavailable at this write.")
    # wallHeatFlux is positive into the region. Heat leaving layerA through the
    # interface is the hot-to-cold direction.
    rate = -record["watts"]
    return {
        "heatFlux": {
            "value": rate / area,
            "unit": "W/m2",
            "signConvention": "hot-to-cold",
            "method": "wallHeatFlux integral on the layerA interface side divided by its area",
            "source": record["source"],
        },
        "heatRate": {
            "value": rate,
            "unit": "W",
            "method": "wallHeatFlux integral on the layerA interface side",
            "source": record["source"],
            "referenceArea": area,
        },
        "reference": reference,
    }


def measure_thermal_benchmark(case: Path, request: dict | None = None) -> dict:
    """Read one exact write and return benchmark and budget measurements."""

    request = request if isinstance(request, dict) else {}
    case = Path(case).resolve(strict=True)
    spec = benchmark_spec(request)
    time_id = request.get("timeId") or spec["evaluationWrite"]
    if not isinstance(time_id, str):
        raise ValueError("Select an exact written time directory.")
    time = _resolve_write(case, time_id)
    regions = _region_ids(case)
    if set(regions) != set(LAYER_IDS):
        raise ValueError(
            "The thermal benchmark needs exactly the committed layerA and layerB regions."
        )
    region_data = {region: _read_region(case, region, time, time_id) for region in LAYER_IDS}
    geometry = _geometry_measurement(case, region_data, spec)
    profiles = []
    for layer in spec["layers"]:
        region = layer["id"]
        data = region_data[region]
        profiles.append(
            {
                "region": region,
                "positions": [float(centre[2]) for centre in data["centres"]],
                "values": data["values"],
                "unit": "K",
                "positionUnit": "m",
                "field": "T",
                "sampling": "cell-centre",
                "source": f"{time_id}/{region}/T internalField at cell centres",
            }
        )
    interface = _interface_measurement(case, time, time_id, spec)
    flux = _interface_flux(case, time, time_id, spec)
    sources = [_source_measurement(case, region, time, time_id) for region in LAYER_IDS]
    boundaries = _boundary_measurements(case, time)
    inventories = []
    from_id = request.get("fromTimeId") or spec["storageFromWrite"]
    if from_id != time_id:
        from_time = _resolve_write(case, str(from_id))
        if not time > from_time:
            raise ValueError("The storage interval needs a later written time.")
        for region in LAYER_IDS:
            inventories.append(
                {
                    "region": region,
                    "from": _inventory(case, region, from_time, str(from_id)),
                    "to": _inventory(case, region, time, time_id),
                    "intervalS": time - from_time,
                }
            )
    measurement = {
        "write": {"id": time_id, "value": time, "unit": "s"},
        "geometry": geometry,
        "temperatures": {
            "hot": {"value": spec["hotTemperature"], "unit": "K"},
            "cold": {"value": spec["coldTemperature"], "unit": "K"},
        },
        "profiles": profiles,
        "interfaceTemperature": interface,
        "heatFlux": flux["heatFlux"],
        "heatRate": flux["heatRate"],
        "provenance": {
            "kind": "saved-attempt",
            "fields": ["T"],
            "method": "native field reader, paired interface patches, and wallHeatFlux function objects",
        },
    }
    return {
        "success": True,
        "findings": [],
        "timeUnit": "s",
        "thermalBenchmark": measurement,
        "thermalBudget": {
            "write": measurement["write"],
            "boundaries": [{**row, "write": measurement["write"]} for row in boundaries],
            "sources": [{**row, "write": measurement["write"]} for row in sources],
            "inventories": inventories,
            "reference": flux["reference"],
        },
    }
