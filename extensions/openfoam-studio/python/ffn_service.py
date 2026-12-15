#!/usr/bin/env python3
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
"""foamForNuclear bridge for openfoam-studio.

One `--request <json>` file selects the operation; exactly one JSON object is
printed on stdout and progress goes to stderr. Heavy foamForNuclear imports are
lazy so this module stays importable in a minimal Python environment.

The bridge builds fixed structured nuclear cases through the foamForNuclear
Python API. It never accepts raw OpenFOAM dictionaries or shell commands.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata
import importlib.util
import inspect
import json
import math
import numbers
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import traceback
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

from ffn_fields import export_run_field, export_run_frame, list_run_fields
from ffn_model_metrics import summarize_run_model
from ffn_stream import JsonLineEmitter, follow_log
from openfoam_cht import SOLVER as CHT_SOLVER
from openfoam_cht import interface_history
from openfoam_custom import (
    build_custom_case,
    build_preview,
    gmsh_needs_conversion,
    inspect_external,
    inspect_gmsh,
    inspect_project_mesh,
    prepare_festim,
    read_boundary,
    sample_case,
)
from openfoam_custom import (
    environment as custom_environment,
)
from openfoam_derived import export_derived_view
from openfoam_heating import preview_heating

TARGET_FFN_VERSION = "v2512"
TARGET_OPENFOAM_VERSION = "v2606"
STATE_SCHEMA_VERSION = "0.1.0"
PROJECT_SUFFIX = ".nuke-openfoam"
GUIDED_TEMPLATE_ID = "slab-1d-1g"
FFTF_TEMPLATE_ID = "2d-fftf"
GENERIC_PWR_TEMPLATE_ID = "generic-pwr"
SMALL_ESFR_TEMPLATE_ID = "3d-small-esfr"
MSR_TEMPLATE_ID = "msr"
HTGR_TEMPLATE_ID = "htgr"
BUILDABLE_TEMPLATE_IDS = (
    GUIDED_TEMPLATE_ID,
    FFTF_TEMPLATE_ID,
    GENERIC_PWR_TEMPLATE_ID,
    SMALL_ESFR_TEMPLATE_ID,
    MSR_TEMPLATE_ID,
    HTGR_TEMPLATE_ID,
)
GUIDED_APPLICATION = "GeN-Foam"
GUIDED_LOG_NAME = "log.GeN-Foam"
OFFBEAT_LOG_NAME = "log.offbeat"
MAX_ARTIFACTS = 250
MAX_GUIDED_CELLS = 2_000_000
MAX_GUIDED_PROCESSES = 64
MAX_LOG_TAIL_BYTES = 256 * 1024
MAX_LOG_METRICS_BYTES = 1024 * 1024
MAX_XML_BYTES = 64 * 1024 * 1024
MAX_ARTIFACT_SCAN_DEPTH = 4
MAX_ARTIFACT_SCAN_ENTRIES = 10_000
OPENMC_DEFAULT_STATE_NAME = "openmc"
OPENMC_DOMAIN_TYPES = ("cell", "material", "universe")
MAX_SCATTERING_ORDER = 6
MIN_ENERGY_GROUP_EDGES = 2
MAX_DISCOVERED_DOMAINS = 500
# Reduced-sector width shared by the wedge templates. Kept wide enough that
# near-axis cells stay well conditioned for the coupled tet-overlap mapping.
FFTF_WEDGE_ANGLE = 10.0
FFTF_FULL_CIRCLE_SCALE = 360.0 / FFTF_WEDGE_ANGLE
FFTF_RADIAL_ZONES = (
    ("DRI_IFU", 0.03, 0.33),
    ("DRI_OFU", 0.33, 0.58),
    ("DRI_CR", 0.58, 0.70),
    ("DRI_GPL", 0.70, 1.00),
    ("DRI_GEM", 1.00, 1.20),
)
FFTF_AXIAL_LENGTH = 1.0
FFTF_RADIAL_CELLS = 6
FFTF_AXIAL_CELLS = 20
SMALL_ESFR_RADIAL_ZONES = (
    ("innerCore", 0.03, 0.33),
    ("outerCore", 0.33, 0.58),
    ("radialReflector", 0.58, 0.70),
    ("follower", 0.70, 1.00),
    ("upperReflector", 1.00, 1.20),
)
SMALL_ESFR_FUEL_ZONES = ("innerCore", "outerCore")
SMALL_ESFR_DELAYED_FRACTION = [
    7.90501e-05,
    7.33098e-04,
    2.95087e-04,
    7.01437e-04,
    1.49676e-03,
    6.66779e-04,
    5.6175e-04,
    2.72845e-04,
]
SMALL_ESFR_DECAY_CONSTANT = [
    0.0122386,
    0.0282917,
    0.0425244,
    0.133042,
    0.292467,
    0.666488,
    1.63478,
    3.5546,
]
MSFR_RADIAL_BANDS = (
    ("main_fd", 0.03, 0.58),
    ("intermed", 0.58, 0.70),
    ("hx", 0.70, 1.00),
    ("pump", 1.00, 1.20),
)
MSFR_AXIAL_LENGTH = 2.0
MSFR_AXIAL_CELLS = 20
MSFR_RADIAL_CELLS = 6
MSFR_REMOVAL_XS = [6.8997, 3.9555, 1.7741, 1.9834, 1.6377, 3.5663]
MSFR_NU_FISSION_XS = [0.575548, 0.375454, 0.410838, 0.622968, 1.46677, 4.75878]
MSFR_POWER_XS = [
    6.724365e-12,
    4.680294e-12,
    5.246877e-12,
    7.979881e-12,
    1.879635e-11,
    6.102401e-11,
]
MSFR_DIFFUSION_COEFFICIENT = [
    2.37201e-02,
    1.57889e-02,
    1.00235e-02,
    1.20842e-02,
    1.15336e-02,
    1.10383e-02,
]
MSFR_INVERSE_VELOCITY = [
    3.98817e-08,
    7.53428e-08,
    2.70487e-07,
    6.64997e-07,
    1.82189e-06,
    6.58196e-06,
]
MSFR_SCATTERING_MATRIX_P0 = [
    [1.31256e01, 5.83832e00, 6.72449e-01, 4.11807e-03, 3.01140e-04, 2.29682e-06],
    [0.0, 2.14970e01, 3.72399e00, 6.07869e-03, 4.41122e-04, 3.08183e-06],
    [0.0, 0.0, 3.41489e01, 1.41648e00, 2.84155e-03, 2.63610e-05],
    [0.0, 0.0, 0.0, 2.65878e01, 1.28694e00, 0.0],
    [0.0, 0.0, 0.0, 0.0, 2.81406e01, 2.10919e-01],
    [0.0, 0.0, 0.0, 0.0, 0.0, 2.75169e01],
]
MSFR_CHI_PROMPT = [
    3.62177e-01,
    5.17463e-01,
    1.18866e-01,
    1.33766e-03,
    1.55352e-04,
    1.39796e-06,
]
MSFR_CHI_DELAYED = [
    3.61655e-03,
    3.71356e-01,
    5.97245e-01,
    2.41325e-02,
    3.58438e-03,
    6.57753e-05,
]
HTGR_RADIAL_ZONES = (
    ("core", 0.05, 0.90),
    ("reflector", 0.90, 1.50),
)
HTGR_AXIAL_LENGTH = 2.9
HTGR_RADIAL_CELLS = 6
HTGR_AXIAL_CELLS = 20
MSFR_DELAYED_FRACTION = [
    2.11458e-04,
    4.23139e-04,
    3.73700e-04,
    5.78902e-04,
    8.92969e-04,
    1.42609e-04,
    1.92601e-04,
    3.73898e-05,
]
MSFR_DECAY_CONSTANT = [
    1.24667e-02,
    2.82917e-02,
    4.25244e-02,
    1.33042e-01,
    2.92467e-01,
    6.66488e-01,
    1.63478e00,
    3.09961e00,
]
PWR_FUEL_LENGTH = 0.3
PWR_PLENUM_LENGTH = 0.02
PWR_FUEL_RADIUS = 4.5e-3
PWR_CLAD_INNER_RADIUS = 4.565e-3
PWR_CLAD_OUTER_RADIUS = 5.315e-3
PWR_FUEL_RADIAL_CELLS = 12
PWR_CLAD_RADIAL_CELLS = 6

GROUP_VECTOR_KEYS = (
    "removalXS",
    "nuFissionXS",
    "powerXS",
    "discFactor",
    "chiPrompt",
    "chiDelayed",
    "inverseVelocity",
    "diffusionCoefficient",
    "integralFlux",
)

SOLVER_CATALOG = [
    {
        "id": "diffusionNeutronics",
        "label": "Diffusion neutronics",
        "kind": "neutronics",
        "description": "Multi-group neutron diffusion with delayed precursors.",
    },
    {
        "id": "SP3Neutronics",
        "label": "SP3 neutronics",
        "kind": "neutronics",
        "description": "Simplified P3 transport approximation.",
    },
    {
        "id": "SNNeutronics",
        "label": "SN neutronics",
        "kind": "neutronics",
        "description": "Discrete-ordinates transport on an unstructured mesh.",
    },
    {
        "id": "adjointDiffusion",
        "label": "Adjoint diffusion",
        "kind": "neutronics",
        "description": "Adjoint multi-group diffusion for importance and kinetics.",
    },
    {
        "id": "pointKinetics",
        "label": "Point kinetics",
        "kind": "neutronics",
        "description": "Lumped point-kinetics model coupled to thermal hydraulics.",
    },
    {
        "id": "onePhase",
        "label": "One-phase thermal hydraulics",
        "kind": "thermalHydraulics",
        "description": "Single-phase RANS and porous thermal hydraulics.",
    },
    {
        "id": "twoPhase",
        "label": "Two-phase thermal hydraulics",
        "kind": "thermalHydraulics",
        "description": "Euler-Euler porous two-phase thermal hydraulics.",
    },
    {
        "id": "compressibleInterFoam",
        "label": "Compressible interFoam",
        "kind": "thermalHydraulics",
        "description": "Compressible two-phase volume-of-fluid flow.",
    },
    {
        "id": "rhoPimpleFoam",
        "label": "rhoPimpleFoam",
        "kind": "thermalHydraulics",
        "description": "Transient compressible turbulent flow.",
    },
    {
        "id": "offbeat",
        "label": "OFFBEAT fuel performance",
        "kind": "fuelPerformance",
        "description": "Fuel thermomechanics, fission gas release, and burnup.",
    },
]


def _parameter(
    key: str,
    label: str,
    kind: str,
    default: Any,
    *,
    unit: str | None = None,
    minimum: float | None = None,
    maximum: float | None = None,
    step: float | None = None,
    description: str | None = None,
    options: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Build one template parameter descriptor."""
    parameter: dict[str, Any] = {
        "key": key,
        "label": label,
        "kind": kind,
        "defaultValue": default,
    }
    if unit is not None:
        parameter["unit"] = unit
    if minimum is not None:
        parameter["min"] = minimum
    if maximum is not None:
        parameter["max"] = maximum
    if step is not None:
        parameter["step"] = step
    if description is not None:
        parameter["description"] = description
    if options is not None:
        parameter["options"] = options
    return parameter


GUIDED_PARAMETERS = [
    _parameter(
        "length", "Slab height", "number", 1.5, unit="m", minimum=0.01, maximum=100, step=0.1
    ),
    _parameter("cells", "Axial cells", "integer", 150, minimum=1, maximum=5000),
    _parameter("endTime", "End time", "number", 1.0, unit="s", minimum=1e-12, step=0.1),
    _parameter("deltaT", "Time step", "number", 1e-9, unit="s", minimum=1e-15, step=1e-9),
    _parameter("writeInterval", "Write interval", "number", 1.0, unit="s", minimum=1e-12, step=0.1),
    _parameter(
        "fuelFraction", "Fuel fraction", "number", 0.4, minimum=0.000001, maximum=1, step=0.05
    ),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

FFTF_PARAMETERS = [
    _parameter(
        "power", "Reactor power", "number", 2.0e8, unit="W", minimum=1e5, maximum=2e9, step=1e6
    ),
    _parameter(
        "inletTemperature",
        "Coolant inlet temperature",
        "number",
        633.15,
        unit="K",
        minimum=250,
        maximum=1200,
        step=1,
    ),
    _parameter(
        "massFlowRate",
        "Primary mass flow",
        "number",
        4800.0,
        unit="kg/s",
        minimum=1,
        maximum=1e6,
        step=10,
    ),
    _parameter(
        "transient",
        "Transient",
        "boolean",
        False,
        description="Run a transient instead of the steady-state initialization.",
    ),
    _parameter("endTime", "End time", "number", 1.0, unit="s", minimum=1e-6, maximum=1e6, step=1),
    _parameter("deltaT", "Time step", "number", 1.0, unit="s", minimum=1e-9, maximum=1e4, step=0.1),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

SMALL_ESFR_PARAMETERS = [
    _parameter(
        "power", "Reactor power", "number", 8.0e8, unit="W", minimum=1e7, maximum=2e9, step=1e6
    ),
    _parameter(
        "inletTemperature",
        "Coolant inlet temperature",
        "number",
        668.0,
        unit="K",
        minimum=250,
        maximum=1200,
        step=1,
    ),
    _parameter(
        "massFlowRate",
        "Primary mass flow",
        "number",
        12737.0,
        unit="kg/s",
        minimum=1,
        maximum=1e6,
        step=10,
        description="Full-core flow matching the tutorial 4.56 m/s inlet velocity in the reduced sector.",
    ),
    _parameter(
        "transient",
        "Transient",
        "boolean",
        False,
        description="Run a transient instead of the steady-state initialization.",
    ),
    _parameter("endTime", "End time", "number", 1.0, unit="s", minimum=1e-6, maximum=1e6, step=1),
    _parameter("deltaT", "Time step", "number", 1.0, unit="s", minimum=1e-9, maximum=1e4, step=0.1),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

MSFR_PARAMETERS = [
    _parameter(
        "power", "Reactor power", "number", 2.0e7, unit="W", minimum=1e6, maximum=1e9, step=1e6
    ),
    _parameter(
        "inletTemperature",
        "Salt inlet temperature",
        "number",
        900.0,
        unit="K",
        minimum=250,
        maximum=1200,
        step=1,
    ),
    _parameter(
        "hxTemperature",
        "Heat exchanger temperature",
        "number",
        900.0,
        unit="K",
        minimum=250,
        maximum=1200,
        step=1,
        description="Fixed temperature of the heat-exchanger structure that cools the salt.",
    ),
    _parameter(
        "massFlowRate",
        "Salt mass flow",
        "number",
        1250.0,
        unit="kg/s",
        minimum=1,
        maximum=1e6,
        step=10,
        description="Full-core flow; the default gives a 10 K core rise at the default 20 MW power.",
    ),
    _parameter(
        "transient",
        "Transient",
        "boolean",
        False,
        description="Run a transient instead of the steady-state initialization.",
    ),
    _parameter("endTime", "End time", "number", 1.0, unit="s", minimum=1e-6, maximum=1e6, step=1),
    _parameter("deltaT", "Time step", "number", 1.0, unit="s", minimum=1e-9, maximum=1e4, step=0.1),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

HTGR_PARAMETERS = [
    _parameter(
        "power", "Reactor power", "number", 1.0e7, unit="W", minimum=1e5, maximum=1e8, step=1e5
    ),
    _parameter(
        "inletTemperature",
        "Helium inlet temperature",
        "number",
        523.15,
        unit="K",
        minimum=250,
        maximum=1200,
        step=1,
    ),
    _parameter(
        "massFlowRate",
        "Helium mass flow",
        "number",
        4.28,
        unit="kg/s",
        minimum=0.1,
        maximum=1000,
        step=0.1,
        description="Full-core flow; the default gives a 450 K core rise at the default 10 MW power.",
    ),
    _parameter(
        "transient",
        "Transient",
        "boolean",
        False,
        description="Run a transient instead of the steady-state initialization.",
    ),
    _parameter("endTime", "End time", "number", 1.0, unit="s", minimum=1e-6, maximum=1e6, step=1),
    _parameter("deltaT", "Time step", "number", 1.0, unit="s", minimum=1e-9, maximum=1e4, step=0.1),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

GENERIC_PWR_PARAMETERS = [
    _parameter(
        "fuelMaterial",
        "Fuel material",
        "select",
        "UO2",
        options=[
            {"value": "UO2", "label": "UO2 (4.5% enriched)"},
            {"value": "MOX", "label": "MOX (UO2 + PuO2)"},
        ],
    ),
    _parameter(
        "claddingMaterial",
        "Cladding material",
        "select",
        "Zircaloy",
        options=[
            {"value": "Zircaloy", "label": "Zircaloy"},
            {"value": "SiC", "label": "Silicon carbide"},
        ],
    ),
    _parameter(
        "powerHistory",
        "Power history",
        "select",
        "ramp",
        options=[
            {"value": "ramp", "label": "Ramp up then down"},
            {"value": "constant", "label": "Constant linear heat rate"},
        ],
    ),
    _parameter(
        "burnupModel",
        "Burnup model",
        "select",
        "lassmann",
        options=[
            {"value": "lassmann", "label": "Lassmann (thermal reactor)"},
            {"value": "fbr", "label": "Lassmann FBR (fast reactor)"},
        ],
    ),
    _parameter(
        "linearHeatRate",
        "Linear heat rate",
        "number",
        20.0,
        unit="kW/m",
        minimum=0.001,
        maximum=200,
        step=1,
    ),
    _parameter(
        "initialTemperature",
        "Initial temperature",
        "number",
        300.0,
        unit="K",
        minimum=250,
        maximum=1500,
        step=10,
    ),
    _parameter(
        "endTime",
        "End time",
        "number",
        35000.0,
        unit="h",
        minimum=1,
        maximum=200000,
        step=100,
    ),
    _parameter("axialSlices", "Axial slices", "integer", 30, minimum=4, maximum=200),
    _parameter("processes", "MPI processes", "integer", 1, minimum=1, maximum=64),
]

TUTORIAL_CATALOG = [
    {
        "id": GUIDED_TEMPLATE_ID,
        "name": "Guided 1D reactor slab",
        "kind": "guided",
        "description": "One-group diffusion in a 1.5 m slab with the foamForNuclear tutorial cross sections.",
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics",
        "reference": "foamForNuclear guided reactor slab (1D, 1 group)",
        "parameterSummary": "Height, axial cells, end time, time step, write interval, fuel fraction, MPI.",
        "parameters": GUIDED_PARAMETERS,
    },
    {
        "id": FFTF_TEMPLATE_ID,
        "name": "2D FFTF core",
        "kind": "reactor",
        "description": (
            "Fixed 2D FFTF core wedge with one-group diffusion, five radial regions, and "
            "sodium thermal hydraulics. Representative nuclear data can be replaced by the "
            "OpenMC handoff."
        ),
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics + onePhase",
        "reference": "foamForNuclear reactor case 2D_FFTF",
        "parameterSummary": "Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.",
        "parameters": FFTF_PARAMETERS,
    },
    {
        "id": SMALL_ESFR_TEMPLATE_ID,
        "name": "3D SmallESFR core",
        "kind": "reactor",
        "description": (
            "Fixed reduced SmallESFR sector with one-group diffusion, five radial regions, and "
            "sodium thermal hydraulics. The full 3D Gmsh assembly mesh, axial zones, control-rod "
            "motion, and thermo-mechanical mesh expansion of the tutorial are folded into this "
            "sector; representative nuclear data can be replaced by the OpenMC handoff."
        ),
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics + onePhase",
        "reference": "foamForNuclear reactor case 3D_SmallESFR",
        "parameterSummary": "Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.",
        "parameters": SMALL_ESFR_PARAMETERS,
    },
    {
        "id": MSR_TEMPLATE_ID,
        "name": "Molten salt reactor",
        "kind": "reactor",
        "description": (
            "Fixed reduced 2D MSFR loop sector with six-group liquid-fuel diffusion, precursor "
            "drift, and molten-salt thermal hydraulics. The closed tutorial loop becomes radial "
            "core, intermediate, heat-exchanger, and pump bands on a 10-degree wedge; cross "
            "sections stay at the tutorial reference state."
        ),
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics + onePhase",
        "reference": "foamForNuclear reactor case 2D_MSFR",
        "parameterSummary": "Power, inlet and heat-exchanger temperatures, mass flow, steady/transient, end time, time step, MPI.",
        "parameters": MSFR_PARAMETERS,
    },
    {
        "id": HTGR_TEMPLATE_ID,
        "name": "HTGR core",
        "kind": "reactor",
        "description": (
            "Fixed reduced HTR-10 pebble-bed sector with one-group diffusion, a pebble/TRISO "
            "core structure, graphite reflector, and helium one-phase thermal hydraulics. The "
            "tutorial's Gmsh pebble mesh, Serpent pebble-wise power mapping, and defueling chute "
            "fold into this sector; representative nuclear data can be replaced by the OpenMC "
            "handoff."
        ),
        "buildable": True,
        "solver": "GeN-Foam · diffusionNeutronics + onePhase",
        "reference": "foamForNuclear reactor case 3D_HTR-10",
        "parameterSummary": "Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.",
        "parameters": HTGR_PARAMETERS,
    },
    {
        "id": "sfr",
        "name": "Sodium fast reactor",
        "kind": "reactor",
        "description": "Sodium-cooled fast reactor core reference with coupled neutronics.",
        "buildable": False,
        "solver": "GeN-Foam",
        "reference": "foamForNuclear reactor cases 2D_FFTF and 3D_SmallESFR",
        "limitations": "Reference only: use the buildable 2D FFTF core for the reduced SFR case.",
    },
    {
        "id": "offbeat-fuel-pin",
        "name": "OFFBEAT fuel pin",
        "kind": "fuel",
        "description": "Fuel-pin thermomechanics and fission gas release with OFFBEAT.",
        "buildable": False,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear fuel-performance cases",
        "limitations": "Reference only: choose the buildable generic PWR rod for a fuel case.",
    },
    {
        "id": GENERIC_PWR_TEMPLATE_ID,
        "name": "Generic PWR fuel rod",
        "kind": "fuel",
        "description": (
            "Generic pressurized-water reactor fuel rod for OFFBEAT thermomechanics and "
            "fission-gas release."
        ),
        "buildable": True,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear fuel-performance case generic_pwr",
        "parameterSummary": "Fuel/clad material, power history, burnup model, linear heat rate, end time, axial slices, MPI.",
        "parameters": GENERIC_PWR_PARAMETERS,
    },
    {
        "id": "triso-benchmark",
        "name": "TRISO fuel benchmark",
        "kind": "fuel",
        "description": (
            "TRISO-coated particle benchmarks for OFFBEAT fuel thermomechanics and "
            "failure behaviour."
        ),
        "buildable": False,
        "solver": "OFFBEAT",
        "reference": "foamForNuclear TRISO benchmark cases",
        "limitations": "Reference only: coated-particle layers need a dedicated geometry port.",
    },
]


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _module_available(name: str) -> bool:
    """Probe an importable module without importing it."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ModuleNotFoundError, ValueError):
        return False


HAS_FFN = _module_available("foamForNuclear")


def _finding(
    severity: str,
    code: str,
    message: str,
    suggestion: str | None = None,
    path: str | None = None,
) -> dict[str, Any]:
    """Build one structured finding."""
    finding: dict[str, Any] = {"severity": severity, "code": code, "message": message}
    if suggestion is not None:
        finding["suggestion"] = suggestion
    if path is not None:
        finding["path"] = path
    return finding


def _normalize_version(value: Any) -> str:
    """Normalize a version token such as `v2606` to `2606`."""
    if value is None:
        return ""
    text = str(value).strip().lower()
    if text.startswith("v"):
        text = text[1:]
    return text


def _distribution_version(name: str) -> str | None:
    """Read a distribution version without importing the package."""
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None
    except Exception:
        return None


def _is_number(value: Any) -> bool:
    """True for a finite int/float (never a bool)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value


def _is_finite_number(value: Any) -> bool:
    """True for a finite int/float/numpy scalar (never a bool)."""
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        return False
    return math.isfinite(float(value))


def _finite_float(value: Any, default: float) -> float:
    """Return a finite float or the default."""
    if _is_number(value):
        number = float(value)
        if number == number and abs(number) != float("inf"):
            return number
    return default


def _positive_int(value: Any, default: int) -> int:
    """Return a positive integer or the default."""
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return default


def _positive_float(value: Any, default: float) -> float:
    """Return a positive float or the default."""
    number = _finite_float(value, default)
    return number if number > 0 else default


def _number_list(value: Any, default: list[float]) -> list[float]:
    """Normalize a numeric list, falling back to a default."""
    if isinstance(value, list) and value and all(_is_number(entry) for entry in value):
        return [float(entry) for entry in value]
    return list(default)


def _matrix(value: Any, group_count: int) -> list[list[float]]:
    """Normalize a square group matrix."""
    if (
        isinstance(value, list)
        and len(value) == group_count
        and all(isinstance(row, list) and len(row) == group_count for row in value)
    ):
        return [[float(entry) for entry in row] for row in value]
    size = max(group_count, 1)
    return [[0.0 for _ in range(size)] for _ in range(size)]


def _now() -> str:
    """ISO timestamp for project metadata."""
    return datetime.now(UTC).isoformat()


def _read_json(path: Path) -> Any:
    """Read one JSON document."""
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    """Write one pretty JSON document with a trailing newline."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def _load_project(path: Path) -> dict[str, Any]:
    """Read a `.nuke-openfoam` file and return its state object."""
    payload = _read_json(path)
    if isinstance(payload, dict) and isinstance(payload.get("state"), dict):
        return payload["state"]
    if isinstance(payload, dict) and isinstance(payload.get("metadata"), dict):
        return payload
    raise ValueError("Project file does not contain an OpenFOAM Studio state.")


def default_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the guided one-group slab state."""
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    length = _positive_float(params.get("length"), 1.5)
    cells = _positive_int(params.get("cells"), 150)
    cross_section = params.get("crossSection")
    if (
        isinstance(cross_section, list)
        and len(cross_section) == 2
        and all(_is_number(entry) and entry > 0 for entry in cross_section)
    ):
        width, depth = float(cross_section[0]), float(cross_section[1])
    else:
        width, depth = 0.1, 0.1
    fuel_fraction = _finite_float(params.get("fuelFraction"), 0.4)
    where = fuel_fraction if 0 < fuel_fraction <= 1 else 0.4
    zone = {
        "name": "zone0",
        "fuelFraction": where,
        "removalXS": [5.0082],
        "nuFissionXS": [5.5675],
        "powerXS": [1.0],
        "scatteringMatrixP0": [[0.1]],
        "discFactor": [1.0],
        "chiPrompt": [1.0],
        "chiDelayed": [1.0],
        "inverseVelocity": [7.1e-08],
        "diffusionCoefficient": [0.1275],
        "integralFlux": [1.0],
        "decayConstant": [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
        "delayedFraction": [
            7.2315e-05,
            0.000609661,
            0.000471181,
            0.00118907,
            0.000445487,
            9.58515e-05,
        ],
    }
    return {
        "metadata": {
            "name": "Guided 1D slab",
            "description": "One-group neutron diffusion in a 1D reactor slab.",
            "created": now,
            "modified": now,
        },
        "solver": GUIDED_APPLICATION,
        "templateId": GUIDED_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": length,
            "crossSection": [width, depth],
            "cells": cells,
        },
        "nuclearData": {"stateName": "reference", "zones": [zone]},
        "boundaryConditions": [
            {"patch": "walls", "kind": "zeroGradient"},
            {"patch": "top", "kind": "fixedValue", "value": 0.0},
            {"patch": "bottom", "kind": "fixedValue", "value": 0.0},
        ],
        "run": {
            "endTime": _positive_float(params.get("endTime"), 1.0),
            "deltaT": _positive_float(params.get("deltaT"), 1e-9),
            "writeInterval": _positive_float(params.get("writeInterval"), 1.0),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": True,
            "processes": _positive_int(params.get("processes"), 1),
        },
        "artifacts": {},
    }


def _one_group_zone(
    name: str,
    *,
    fuel_fraction: float,
    removal_xs: float,
    nu_fission_xs: float,
    diffusion_coefficient: float,
    inverse_velocity: float = 7.1e-08,
    decay_constant: list[float] | None = None,
    delayed_fraction: list[float] | None = None,
) -> dict[str, Any]:
    """Build one representative one-group nuclear-data zone."""
    return {
        "name": name,
        "fuelFraction": fuel_fraction,
        "removalXS": [removal_xs],
        "nuFissionXS": [nu_fission_xs],
        "powerXS": [1.0],
        "scatteringMatrixP0": [[0.1]],
        "discFactor": [1.0],
        "chiPrompt": [1.0],
        "chiDelayed": [1.0],
        "inverseVelocity": [inverse_velocity],
        "diffusionCoefficient": [diffusion_coefficient],
        "integralFlux": [1.0],
        "decayConstant": list(decay_constant)
        if decay_constant is not None
        else [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
        "delayedFraction": list(delayed_fraction)
        if delayed_fraction is not None
        else [
            7.2315e-05,
            0.000609661,
            0.000471181,
            0.00118907,
            0.000445487,
            9.58515e-05,
        ],
    }


def fftf_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the fixed 2D FFTF core state."""
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    power = _positive_float(params.get("power"), 2.0e8)
    inlet = _positive_float(params.get("inletTemperature"), 633.15)
    mass_flow = _positive_float(params.get("massFlowRate"), 4800.0)
    transient = bool(params.get("transient", False))
    end_time = _positive_float(params.get("endTime"), 1200.0 if transient else 1.0)
    delta_t = _positive_float(params.get("deltaT"), 1.0)
    processes = _positive_int(params.get("processes"), 1)
    zones = [
        _one_group_zone(
            "DRI_IFU",
            fuel_fraction=1.0,
            removal_xs=5.0082,
            nu_fission_xs=5.5675,
            diffusion_coefficient=0.1275,
        ),
        _one_group_zone(
            "DRI_OFU",
            fuel_fraction=1.0,
            removal_xs=4.8215,
            nu_fission_xs=5.2140,
            diffusion_coefficient=0.1320,
        ),
        _one_group_zone(
            "DRI_CR",
            fuel_fraction=0.0,
            removal_xs=9.5000,
            nu_fission_xs=0.0100,
            diffusion_coefficient=0.0930,
        ),
        _one_group_zone(
            "DRI_GPL",
            fuel_fraction=0.0,
            removal_xs=3.2000,
            nu_fission_xs=0.0080,
            diffusion_coefficient=0.2100,
        ),
        _one_group_zone(
            "DRI_GEM",
            fuel_fraction=0.0,
            removal_xs=1.6000,
            nu_fission_xs=0.0001,
            diffusion_coefficient=0.3400,
        ),
    ]
    return {
        "metadata": {
            "name": "2D FFTF core",
            "description": (
                "Fixed 2D FFTF core wedge with coupled one-group diffusion and sodium "
                "thermal hydraulics."
            ),
            "created": now,
            "modified": now,
            "templateParameters": {
                "power": power,
                "inletTemperature": inlet,
                "massFlowRate": mass_flow,
                "transient": transient,
                "endTime": end_time,
                "deltaT": delta_t,
                "processes": processes,
            },
        },
        "solver": GUIDED_APPLICATION,
        "templateId": FFTF_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": FFTF_AXIAL_LENGTH,
            "crossSection": [2 * FFTF_RADIAL_ZONES[-1][2], 2 * FFTF_RADIAL_ZONES[-1][2]],
            "cells": FFTF_AXIAL_CELLS,
            "geometry": "2d-fftf-wedge",
            "wedgeAngle": FFTF_WEDGE_ANGLE,
            "radialZones": [
                {"name": name, "innerRadius": inner, "outerRadius": outer}
                for name, inner, outer in FFTF_RADIAL_ZONES
            ],
        },
        "nuclearData": {"stateName": "reference", "zones": zones},
        "boundaryConditions": [
            {"patch": "inlet", "kind": "fixedValue", "value": 0.0},
            {"patch": "outlet", "kind": "zeroGradient"},
            {"patch": "outer", "kind": "wall"},
            {"patch": "front", "kind": "symmetry"},
            {"patch": "back", "kind": "symmetry"},
        ],
        "run": {
            "endTime": end_time,
            "deltaT": delta_t,
            "writeInterval": max(end_time / 10.0, delta_t),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": transient,
            "processes": processes,
            "transient": transient,
        },
        "artifacts": {},
    }


def small_esfr_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the fixed reduced SmallESFR sector state.

    The tutorial is a full 3D sodium-cooled core with a Gmsh assembly mesh,
    axial zones, static control rods, temperature/density cross-section
    states, and a thermo-mechanical region that expands the mesh. This
    reduced model keeps its one-group reference cross sections, 8 delayed
    groups, sodium properties, fuel-pin power model, and 800 MW / 668 K
    operating point on a 10-degree wedge sector: axial zones fold into the
    radial bands, control rods stay withdrawn (the follower band), and the
    thermo-mechanical expansion and perturbed cross-section states are
    omitted. The default mass flow reproduces the tutorial 4.56 m/s inlet
    velocity over the reduced sector inlet area.
    """
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    power = _positive_float(params.get("power"), 8.0e8)
    inlet = _positive_float(params.get("inletTemperature"), 668.0)
    mass_flow = _positive_float(params.get("massFlowRate"), 12737.0)
    transient = bool(params.get("transient", False))
    end_time = _positive_float(params.get("endTime"), 1200.0 if transient else 1.0)
    delta_t = _positive_float(params.get("deltaT"), 1.0)
    processes = _positive_int(params.get("processes"), 1)
    delayed = {
        "decay_constant": SMALL_ESFR_DECAY_CONSTANT,
        "delayed_fraction": SMALL_ESFR_DELAYED_FRACTION,
    }
    zones = [
        _one_group_zone(
            "innerCore",
            fuel_fraction=0.46,
            removal_xs=0.6262,
            nu_fission_xs=0.710612,
            diffusion_coefficient=0.0134513,
            inverse_velocity=3.88739e-07,
            **delayed,
        ),
        _one_group_zone(
            "outerCore",
            fuel_fraction=0.46,
            removal_xs=0.6444,
            nu_fission_xs=0.808326,
            diffusion_coefficient=0.013699,
            inverse_velocity=3.65581e-07,
            **delayed,
        ),
        _one_group_zone(
            "radialReflector",
            fuel_fraction=1.0,
            removal_xs=0.1775,
            nu_fission_xs=0.0,
            diffusion_coefficient=0.01549,
            inverse_velocity=3.19113e-06,
            **delayed,
        ),
        _one_group_zone(
            "follower",
            fuel_fraction=1.0,
            removal_xs=0.0177,
            nu_fission_xs=0.0,
            diffusion_coefficient=0.0334661,
            inverse_velocity=1.13242e-06,
            **delayed,
        ),
        _one_group_zone(
            "upperReflector",
            fuel_fraction=1.0,
            removal_xs=0.1488,
            nu_fission_xs=0.0,
            diffusion_coefficient=0.0161236,
            inverse_velocity=2.6772e-06,
            **delayed,
        ),
    ]
    return {
        "metadata": {
            "name": "3D SmallESFR core",
            "description": (
                "Fixed reduced SmallESFR sector with coupled one-group diffusion and sodium "
                "thermal hydraulics."
            ),
            "created": now,
            "modified": now,
            "templateParameters": {
                "power": power,
                "inletTemperature": inlet,
                "massFlowRate": mass_flow,
                "transient": transient,
                "endTime": end_time,
                "deltaT": delta_t,
                "processes": processes,
            },
        },
        "solver": GUIDED_APPLICATION,
        "templateId": SMALL_ESFR_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": FFTF_AXIAL_LENGTH,
            "crossSection": [
                2 * SMALL_ESFR_RADIAL_ZONES[-1][2],
                2 * SMALL_ESFR_RADIAL_ZONES[-1][2],
            ],
            "cells": FFTF_AXIAL_CELLS,
            "geometry": "3d-small-esfr-sector",
            "wedgeAngle": FFTF_WEDGE_ANGLE,
            "radialZones": [
                {"name": name, "innerRadius": inner, "outerRadius": outer}
                for name, inner, outer in SMALL_ESFR_RADIAL_ZONES
            ],
        },
        "nuclearData": {"stateName": "reference", "zones": zones},
        "boundaryConditions": [
            {"patch": "inlet", "kind": "fixedValue", "value": 0.0},
            {"patch": "outlet", "kind": "zeroGradient"},
            {"patch": "outer", "kind": "wall"},
            {"patch": "front", "kind": "symmetry"},
            {"patch": "back", "kind": "symmetry"},
        ],
        "run": {
            "endTime": end_time,
            "deltaT": delta_t,
            "writeInterval": max(end_time / 10.0, delta_t),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": transient,
            "processes": processes,
            "transient": transient,
        },
        "artifacts": {},
    }


def _msfr_zone(name: str) -> dict[str, Any]:
    """Build one MSFR zone carrying the tutorial reference cross sections.

    Every loop zone in the tutorial (pump, core, intermediate, heat
    exchanger) carries the same six-group reference state: the salt is
    fissile throughout the loop. Delayed data use the tutorial eight
    precursor groups.
    """
    return {
        "name": name,
        "fuelFraction": 1.0,
        "removalXS": list(MSFR_REMOVAL_XS),
        "nuFissionXS": list(MSFR_NU_FISSION_XS),
        "powerXS": list(MSFR_POWER_XS),
        "scatteringMatrixP0": [list(row) for row in MSFR_SCATTERING_MATRIX_P0],
        "discFactor": [1.0] * 6,
        "chiPrompt": list(MSFR_CHI_PROMPT),
        "chiDelayed": list(MSFR_CHI_DELAYED),
        "inverseVelocity": list(MSFR_INVERSE_VELOCITY),
        "diffusionCoefficient": list(MSFR_DIFFUSION_COEFFICIENT),
        "integralFlux": [1.0] * 6,
        "decayConstant": list(MSFR_DECAY_CONSTANT),
        "delayedFraction": list(MSFR_DELAYED_FRACTION),
    }


def msfr_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the fixed reduced 2D MSFR loop-sector state.

    The tutorial is a closed r-z salt loop (core, intermediate leg, heat
    exchanger, pump) run as three staged cases: a thermal-hydraulics
    steady state, an energy steady state with the velocity frozen, then a
    10 s transient. This reduced model folds that sequence into one coupled
    case on a 10-degree wedge sector: the loop zones become radial bands
    (main_fd core inside, then intermed, the cooled hx band, and the pump
    return band outside) with salt entering at the bottom and leaving at
    the top, fluid mechanics stays solved, and the salt properties,
    fixed-temperature heat exchanger, six-group cross sections, eight
    precursor groups, and liquid-fuel precursor drift keep their tutorial
    values. The tutorial pump momentum source is omitted: the pinned
    foamForNuclear Pump wrapper cannot be constructed or exported, and
    the reduced sector is driven by its inlet flow boundary instead; the
    pump band keeps its name and cross sections. The perturbed
    TFuel/rhoCool cross-section states, the porousKEpsilon turbulence
    model, and the heat-exchanger patch albedo are omitted; cross
    sections are frozen at the tutorial reference state (900 K,
    4125 kg/m3), turbulence is laminar, and every wall patch uses the
    tutorial 0.1 albedo. The default 1250 kg/s full-core flow gives a
    10 K core rise at the default 20 MW power
    (20 MW / (1250 kg/s * 1600 J/kg/K)).
    """
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    power = _positive_float(params.get("power"), 2.0e7)
    inlet = _positive_float(params.get("inletTemperature"), 900.0)
    hx_temperature = _positive_float(params.get("hxTemperature"), 900.0)
    mass_flow = _positive_float(params.get("massFlowRate"), 1250.0)
    transient = bool(params.get("transient", False))
    end_time = _positive_float(params.get("endTime"), 1200.0 if transient else 1.0)
    delta_t = _positive_float(params.get("deltaT"), 1.0)
    processes = _positive_int(params.get("processes"), 1)
    zones = [_msfr_zone(name) for name, _inner, _outer in MSFR_RADIAL_BANDS]
    return {
        "metadata": {
            "name": "Molten salt reactor",
            "description": (
                "Fixed reduced 2D MSFR loop sector with coupled six-group liquid-fuel "
                "diffusion and molten-salt thermal hydraulics."
            ),
            "created": now,
            "modified": now,
            "templateParameters": {
                "power": power,
                "inletTemperature": inlet,
                "hxTemperature": hx_temperature,
                "massFlowRate": mass_flow,
                "transient": transient,
                "endTime": end_time,
                "deltaT": delta_t,
                "processes": processes,
            },
        },
        "solver": GUIDED_APPLICATION,
        "templateId": MSR_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": MSFR_AXIAL_LENGTH,
            "crossSection": [
                2 * MSFR_RADIAL_BANDS[-1][2],
                2 * MSFR_RADIAL_BANDS[-1][2],
            ],
            "cells": MSFR_AXIAL_CELLS,
            "geometry": "2d-msfr-wedge",
            "wedgeAngle": FFTF_WEDGE_ANGLE,
            "radialZones": [
                {"name": name, "innerRadius": inner, "outerRadius": outer}
                for name, inner, outer in MSFR_RADIAL_BANDS
            ],
        },
        "nuclearData": {"stateName": "reference", "zones": zones},
        "boundaryConditions": [
            {"patch": "inlet", "kind": "fixedValue", "value": 0.0},
            {"patch": "outlet", "kind": "zeroGradient"},
            {"patch": "outer", "kind": "wall"},
            {"patch": "front", "kind": "symmetry"},
            {"patch": "back", "kind": "symmetry"},
        ],
        "run": {
            "endTime": end_time,
            "deltaT": delta_t,
            "writeInterval": max(end_time / 10.0, delta_t),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": transient,
            "processes": processes,
            "transient": transient,
        },
        "artifacts": {},
    }


def htgr_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the fixed reduced HTR-10 pebble-bed sector state.

    The tutorial is a thermal-hydraulics-only case on a Gmsh mesh: pebble-wise
    power and packing fraction are mapped from Serpent onto the TH mesh, the
    defueling chute carries 3% of the flow upward, and the
    ``nuclearSteadyStatePebble`` power model solves each pebble's TRISO layers
    at steady state. There is no neutronics region or cross-section set in the
    tutorial to port. This reduced model keeps its pebble/TRISO radii, material
    coefficients, 8335 TRISO particles per pebble, 0.57 packing fraction,
    porous drag and heat-transfer correlations, and the 10 MW / 523.15 K /
    450 K-rise operating point on a 10-degree wedge sector: the pebble bed
    (radius 0.9 m) and a graphite side reflector (to 1.5 m) become radial bands
    over the 2.9 m axial length, one-group diffusion supplies the pebble power
    with a representative near-critical equilibrium-core cross-section set (the
    tutorial carries none; the OpenMC handoff can replace it), helium is a
    constant-property fluid at the inlet state because the pinned API has no
    helium thermophysical class (the tutorial perfect-gas polynomial and its
    pressure/temperature density variation are omitted, as is the
    porousKEpsilon turbulence model, which runs laminar here), and the
    pebble-wise mapping and defueling-chute upflow are omitted in favor of the
    tutorial's homogeneous packing-fraction option. The default 4.28 kg/s
    full-core flow gives the 450 K rise at 10 MW (10 MW / (4.28 kg/s *
    5195 J/kg/K)).
    """
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    power = _positive_float(params.get("power"), 1.0e7)
    inlet = _positive_float(params.get("inletTemperature"), 523.15)
    mass_flow = _positive_float(params.get("massFlowRate"), 4.28)
    transient = bool(params.get("transient", False))
    end_time = _positive_float(params.get("endTime"), 1200.0 if transient else 1.0)
    delta_t = _positive_float(params.get("deltaT"), 1.0)
    processes = _positive_int(params.get("processes"), 1)
    zones = [
        _one_group_zone(
            "core",
            fuel_fraction=1.0,
            removal_xs=0.5,
            nu_fission_xs=0.5,
            diffusion_coefficient=0.013,
        ),
        _one_group_zone(
            "reflector",
            fuel_fraction=0.0,
            removal_xs=0.15,
            nu_fission_xs=0.0,
            diffusion_coefficient=0.03,
        ),
    ]
    return {
        "metadata": {
            "name": "HTGR core",
            "description": (
                "Fixed reduced HTR-10 pebble-bed sector with coupled one-group diffusion "
                "and helium thermal hydraulics."
            ),
            "created": now,
            "modified": now,
            "templateParameters": {
                "power": power,
                "inletTemperature": inlet,
                "massFlowRate": mass_flow,
                "transient": transient,
                "endTime": end_time,
                "deltaT": delta_t,
                "processes": processes,
            },
        },
        "solver": GUIDED_APPLICATION,
        "templateId": HTGR_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "neutroRegion",
            "length": HTGR_AXIAL_LENGTH,
            "crossSection": [
                2 * HTGR_RADIAL_ZONES[-1][2],
                2 * HTGR_RADIAL_ZONES[-1][2],
            ],
            "cells": HTGR_AXIAL_CELLS,
            "geometry": "3d-htr10-sector",
            "wedgeAngle": FFTF_WEDGE_ANGLE,
            "radialZones": [
                {"name": name, "innerRadius": inner, "outerRadius": outer}
                for name, inner, outer in HTGR_RADIAL_ZONES
            ],
        },
        "nuclearData": {"stateName": "reference", "zones": zones},
        "boundaryConditions": [
            {"patch": "inlet", "kind": "fixedValue", "value": 0.0},
            {"patch": "outlet", "kind": "zeroGradient"},
            {"patch": "outer", "kind": "wall"},
            {"patch": "front", "kind": "symmetry"},
            {"patch": "back", "kind": "symmetry"},
        ],
        "run": {
            "endTime": end_time,
            "deltaT": delta_t,
            "writeInterval": max(end_time / 10.0, delta_t),
            "writeControl": "adjustableRunTime",
            "adjustTimeStep": transient,
            "processes": processes,
            "transient": transient,
        },
        "artifacts": {},
    }


def generic_pwr_state(parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    """Create the fixed generic PWR fuel-rod state."""
    params = parameters if isinstance(parameters, dict) else {}
    now = _now()
    fuel_material = str(params.get("fuelMaterial") or "UO2").strip()
    cladding_material = str(params.get("claddingMaterial") or "Zircaloy").strip()
    power_history = str(params.get("powerHistory") or "ramp").strip()
    burnup_model = str(params.get("burnupModel") or "lassmann").strip()
    linear_heat_rate = _positive_float(params.get("linearHeatRate"), 20.0)
    initial_temperature = _positive_float(params.get("initialTemperature"), 300.0)
    end_time = _positive_float(params.get("endTime"), 35000.0)
    axial_slices = _positive_int(params.get("axialSlices"), 30)
    processes = _positive_int(params.get("processes"), 1)
    zone = _one_group_zone(
        "fuel",
        fuel_fraction=1.0,
        removal_xs=0.5,
        nu_fission_xs=0.1,
        diffusion_coefficient=0.01,
    )
    return {
        "metadata": {
            "name": "Generic PWR fuel rod",
            "description": (
                "Fixed 2D r-z generic PWR fuel rod for OFFBEAT thermomechanics, fission-gas "
                "release, and burnup."
            ),
            "created": now,
            "modified": now,
            "templateParameters": {
                "fuelMaterial": fuel_material,
                "claddingMaterial": cladding_material,
                "powerHistory": power_history,
                "burnupModel": burnup_model,
                "linearHeatRate": linear_heat_rate,
                "initialTemperature": initial_temperature,
                "endTime": end_time,
                "axialSlices": axial_slices,
                "processes": processes,
            },
        },
        "solver": "OFFBEAT",
        "templateId": GENERIC_PWR_TEMPLATE_ID,
        "mesh": {
            "kind": "blockMesh",
            "region": "region0",
            "length": PWR_FUEL_LENGTH + PWR_PLENUM_LENGTH,
            "crossSection": [2 * PWR_CLAD_OUTER_RADIUS, 2 * PWR_CLAD_OUTER_RADIUS],
            "cells": axial_slices,
            "geometry": "generic-pwr-2d-rz",
            "fuelRadius": PWR_FUEL_RADIUS,
            "cladInnerRadius": PWR_CLAD_INNER_RADIUS,
            "cladOuterRadius": PWR_CLAD_OUTER_RADIUS,
            "axialSlices": axial_slices,
        },
        "nuclearData": {"stateName": "fuel-performance", "zones": [zone]},
        "boundaryConditions": [
            {"patch": "cladOuter", "kind": "fixedValue", "value": initial_temperature},
            {"patch": "fuelTop", "kind": "zeroGradient"},
            {"patch": "fuelBottom", "kind": "zeroGradient"},
        ],
        "run": {
            "endTime": end_time,
            "deltaT": 1.0,
            "writeInterval": max(end_time / 100.0, 1.0),
            "writeControl": "timeStep",
            "adjustTimeStep": True,
            "processes": processes,
            "timeUnit": "hours",
        },
        "artifacts": {},
    }


def _state_for_template(template_id: str, parameters: Any) -> dict[str, Any]:
    """Build the project state for one buildable template."""
    params = parameters if isinstance(parameters, dict) else None
    if template_id == GUIDED_TEMPLATE_ID:
        return default_state(params)
    if template_id == FFTF_TEMPLATE_ID:
        return fftf_state(params)
    if template_id == SMALL_ESFR_TEMPLATE_ID:
        return small_esfr_state(params)
    if template_id == MSR_TEMPLATE_ID:
        return msfr_state(params)
    if template_id == HTGR_TEMPLATE_ID:
        return htgr_state(params)
    if template_id == GENERIC_PWR_TEMPLATE_ID:
        return generic_pwr_state(params)
    raise ValueError(f"Template '{template_id}' is not buildable.")


def _log_name(state: dict[str, Any]) -> str:
    """Return the solver log file name for one state."""
    return OFFBEAT_LOG_NAME if state.get("solver") == "OFFBEAT" else GUIDED_LOG_NAME


def _validate_parameters(parameters: Any) -> list[dict[str, Any]]:
    """Validate guided-case parameter overrides."""
    if parameters is None:
        return []
    if not isinstance(parameters, dict):
        return [_finding("error", "openfoam.invalid-parameters", "Parameters must be an object.")]
    findings: list[dict[str, Any]] = []
    for key in ("length", "endTime", "deltaT", "writeInterval"):
        value = parameters.get(key)
        if value is not None and (not _is_number(value) or value <= 0):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-parameters",
                    f"{key} must be positive.",
                    path=f"parameters.{key}",
                )
            )
    cells = parameters.get("cells")
    if cells is not None and (
        not isinstance(cells, int)
        or isinstance(cells, bool)
        or cells <= 0
        or cells > MAX_GUIDED_CELLS
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"cells must be an integer from 1 to {MAX_GUIDED_CELLS}.",
                path="parameters.cells",
            )
        )
    processes = parameters.get("processes")
    if processes is not None and (
        not isinstance(processes, int)
        or isinstance(processes, bool)
        or processes <= 0
        or processes > MAX_GUIDED_PROCESSES
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"processes must be an integer from 1 to {MAX_GUIDED_PROCESSES}.",
                path="parameters.processes",
            )
        )
    fuel_fraction = parameters.get("fuelFraction")
    if fuel_fraction is not None and (
        not _is_number(fuel_fraction) or fuel_fraction <= 0 or fuel_fraction > 1
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "fuelFraction must be between 0 and 1.",
                path="parameters.fuelFraction",
            )
        )
    cross_section = parameters.get("crossSection")
    if cross_section is not None and (
        not isinstance(cross_section, list)
        or len(cross_section) != 2
        or not all(_is_number(entry) and entry > 0 for entry in cross_section)
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "crossSection must be two positive dimensions.",
                path="parameters.crossSection",
            )
        )
    return findings


def _template_parameter_keys(template_id: str) -> set[str]:
    """Return the accepted parameter keys for one buildable template."""
    for template in TUTORIAL_CATALOG:
        if template["id"] == template_id:
            keys = {parameter["key"] for parameter in template.get("parameters", [])}
            if template_id == GUIDED_TEMPLATE_ID:
                keys.add("crossSection")
            return keys
    return set()


def _validate_parameter_choice(
    parameters: dict[str, Any],
    key: str,
    choices: tuple[str, ...],
    findings: list[dict[str, Any]],
) -> None:
    """Validate one string-choice parameter."""
    value = parameters.get(key)
    if value is not None and value not in choices:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"{key} must be one of: {', '.join(choices)}.",
                path=f"parameters.{key}",
            )
        )


def _validate_positive_parameter(
    parameters: dict[str, Any],
    key: str,
    findings: list[dict[str, Any]],
    *,
    minimum: float | None = None,
    maximum: float | None = None,
) -> None:
    """Validate one positive numeric parameter with optional bounds."""
    value = parameters.get(key)
    if value is None:
        return
    if not _is_number(value) or value <= 0:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"{key} must be positive.",
                path=f"parameters.{key}",
            )
        )
        return
    if minimum is not None and value < minimum:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"{key} must be at least {minimum}.",
                path=f"parameters.{key}",
            )
        )
    if maximum is not None and value > maximum:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"{key} must be at most {maximum}.",
                path=f"parameters.{key}",
            )
        )


def _validate_integer_parameter(
    parameters: dict[str, Any],
    key: str,
    findings: list[dict[str, Any]],
    *,
    minimum: int = 1,
    maximum: int = 256,
) -> None:
    """Validate one bounded integer parameter."""
    value = parameters.get(key)
    if value is None:
        return
    if not isinstance(value, int) or isinstance(value, bool) or value < minimum or value > maximum:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                f"{key} must be an integer from {minimum} to {maximum}.",
                path=f"parameters.{key}",
            )
        )


def _validate_fftf_parameters(parameters: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the fixed 2D FFTF parameter surface."""
    findings: list[dict[str, Any]] = []
    _validate_positive_parameter(parameters, "power", findings, minimum=1e5, maximum=2e9)
    _validate_positive_parameter(
        parameters, "inletTemperature", findings, minimum=250, maximum=1200
    )
    _validate_positive_parameter(parameters, "massFlowRate", findings, minimum=1, maximum=1e6)
    _validate_positive_parameter(parameters, "endTime", findings, minimum=1e-6, maximum=1e6)
    _validate_positive_parameter(parameters, "deltaT", findings, minimum=1e-9, maximum=1e4)
    _validate_integer_parameter(parameters, "processes", findings, maximum=MAX_GUIDED_PROCESSES)
    transient = parameters.get("transient")
    if transient is not None and not isinstance(transient, bool):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "transient must be a boolean.",
                path="parameters.transient",
            )
        )
    return findings


def _validate_small_esfr_parameters(parameters: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the fixed reduced SmallESFR parameter surface."""
    findings: list[dict[str, Any]] = []
    _validate_positive_parameter(parameters, "power", findings, minimum=1e7, maximum=2e9)
    _validate_positive_parameter(
        parameters, "inletTemperature", findings, minimum=250, maximum=1200
    )
    _validate_positive_parameter(parameters, "massFlowRate", findings, minimum=1, maximum=1e6)
    _validate_positive_parameter(parameters, "endTime", findings, minimum=1e-6, maximum=1e6)
    _validate_positive_parameter(parameters, "deltaT", findings, minimum=1e-9, maximum=1e4)
    _validate_integer_parameter(parameters, "processes", findings, maximum=MAX_GUIDED_PROCESSES)
    transient = parameters.get("transient")
    if transient is not None and not isinstance(transient, bool):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "transient must be a boolean.",
                path="parameters.transient",
            )
        )
    return findings


def _validate_msfr_parameters(parameters: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the fixed reduced MSFR parameter surface."""
    findings: list[dict[str, Any]] = []
    _validate_positive_parameter(parameters, "power", findings, minimum=1e6, maximum=1e9)
    _validate_positive_parameter(
        parameters, "inletTemperature", findings, minimum=250, maximum=1200
    )
    _validate_positive_parameter(parameters, "hxTemperature", findings, minimum=250, maximum=1200)
    _validate_positive_parameter(parameters, "massFlowRate", findings, minimum=1, maximum=1e6)
    _validate_positive_parameter(parameters, "endTime", findings, minimum=1e-6, maximum=1e6)
    _validate_positive_parameter(parameters, "deltaT", findings, minimum=1e-9, maximum=1e4)
    _validate_integer_parameter(parameters, "processes", findings, maximum=MAX_GUIDED_PROCESSES)
    transient = parameters.get("transient")
    if transient is not None and not isinstance(transient, bool):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "transient must be a boolean.",
                path="parameters.transient",
            )
        )
    return findings


def _validate_htgr_parameters(parameters: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the fixed reduced HTR-10 parameter surface."""
    findings: list[dict[str, Any]] = []
    _validate_positive_parameter(parameters, "power", findings, minimum=1e5, maximum=1e8)
    _validate_positive_parameter(
        parameters, "inletTemperature", findings, minimum=250, maximum=1200
    )
    _validate_positive_parameter(parameters, "massFlowRate", findings, minimum=0.1, maximum=1000)
    _validate_positive_parameter(parameters, "endTime", findings, minimum=1e-6, maximum=1e6)
    _validate_positive_parameter(parameters, "deltaT", findings, minimum=1e-9, maximum=1e4)
    _validate_integer_parameter(parameters, "processes", findings, maximum=MAX_GUIDED_PROCESSES)
    transient = parameters.get("transient")
    if transient is not None and not isinstance(transient, bool):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-parameters",
                "transient must be a boolean.",
                path="parameters.transient",
            )
        )
    return findings


def _validate_generic_pwr_parameters(parameters: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the fixed generic PWR fuel-rod parameter surface."""
    findings: list[dict[str, Any]] = []
    _validate_parameter_choice(parameters, "fuelMaterial", ("UO2", "MOX"), findings)
    _validate_parameter_choice(parameters, "claddingMaterial", ("Zircaloy", "SiC"), findings)
    _validate_parameter_choice(parameters, "powerHistory", ("ramp", "constant"), findings)
    _validate_parameter_choice(parameters, "burnupModel", ("lassmann", "fbr"), findings)
    _validate_positive_parameter(parameters, "linearHeatRate", findings, minimum=0.001, maximum=200)
    _validate_positive_parameter(
        parameters, "initialTemperature", findings, minimum=250, maximum=1500
    )
    _validate_positive_parameter(parameters, "endTime", findings, minimum=1, maximum=200000)
    _validate_integer_parameter(parameters, "axialSlices", findings, minimum=4, maximum=200)
    _validate_integer_parameter(parameters, "processes", findings, maximum=MAX_GUIDED_PROCESSES)
    return findings


def _validate_template_parameters(template_id: str, parameters: Any) -> list[dict[str, Any]]:
    """Validate parameter keys and values for a buildable template."""
    if parameters is None:
        return []
    if not isinstance(parameters, dict):
        return [_finding("error", "openfoam.invalid-parameters", "Parameters must be an object.")]
    findings: list[dict[str, Any]] = []
    allowed = _template_parameter_keys(template_id)
    for key in parameters:
        if key not in allowed:
            findings.append(
                _finding(
                    "error",
                    "openfoam.unknown-parameter",
                    f"Unknown parameter '{key}' for template '{template_id}'.",
                    suggestion="Use only the template parameters reported by listTutorials.",
                    path=f"parameters.{key}",
                )
            )
    if template_id == GUIDED_TEMPLATE_ID:
        findings.extend(_validate_parameters(parameters))
    elif template_id == FFTF_TEMPLATE_ID:
        findings.extend(_validate_fftf_parameters(parameters))
    elif template_id == SMALL_ESFR_TEMPLATE_ID:
        findings.extend(_validate_small_esfr_parameters(parameters))
    elif template_id == MSR_TEMPLATE_ID:
        findings.extend(_validate_msfr_parameters(parameters))
    elif template_id == HTGR_TEMPLATE_ID:
        findings.extend(_validate_htgr_parameters(parameters))
    elif template_id == GENERIC_PWR_TEMPLATE_ID:
        findings.extend(_validate_generic_pwr_parameters(parameters))
    return findings


def _validate_build_request(request: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate buildCase fields before any dependency gate."""
    findings: list[dict[str, Any]] = []
    template = request.get("templateId")
    if not isinstance(template, str) or not template.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-template",
                "A case template is required.",
                path="templateId",
            )
        )
    elif template not in BUILDABLE_TEMPLATE_IDS:
        findings.append(
            _finding(
                "error",
                "openfoam.unsupported-template",
                f"Template '{template}' is not buildable yet.",
                suggestion="Use one of the buildable templates: "
                + ", ".join(BUILDABLE_TEMPLATE_IDS)
                + ".",
                path="templateId",
            )
        )
    name = request.get("projectName")
    if not isinstance(name, str) or not name.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-project-name",
                "A project name is required.",
                path="projectName",
            )
        )
    elif not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name.strip()):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-project-name",
                "Project name must use letters, digits, dots, underscores, or dashes.",
                path="projectName",
            )
        )
    output = request.get("outputDirectory")
    if not isinstance(output, str) or not output.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-output-directory",
                "An output directory is required.",
                path="outputDirectory",
            )
        )
    if isinstance(template, str) and template in BUILDABLE_TEMPLATE_IDS:
        findings.extend(_validate_template_parameters(template, request.get("parameters")))
    return findings


def _validate_state(state: Any) -> list[dict[str, Any]]:
    """Validate a project state before running."""
    findings: list[dict[str, Any]] = []
    if not isinstance(state, dict):
        return [_finding("error", "openfoam.missing-state", "Project state is required.")]
    if state.get("solver") not in (GUIDED_APPLICATION, "OFFBEAT"):
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-solver",
                f"Unknown solver '{state.get('solver')}'.",
                path="solver",
            )
        )
    template = state.get("templateId")
    if not isinstance(template, str) or not template:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-template",
                "A case template is required.",
                path="templateId",
            )
        )

    mesh = state.get("mesh")
    if not isinstance(mesh, dict):
        findings.append(
            _finding("error", "openfoam.missing-mesh", "A block mesh is required.", path="mesh")
        )
    else:
        if mesh.get("kind") != "blockMesh":
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh",
                    "Only blockMesh is supported.",
                    path="mesh.kind",
                )
            )
        if not _is_number(mesh.get("length")) or mesh.get("length") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-length",
                    "Mesh length must be positive.",
                    path="mesh.length",
                )
            )
        cross_section = mesh.get("crossSection")
        if (
            not isinstance(cross_section, list)
            or len(cross_section) != 2
            or not all(_is_number(entry) and entry > 0 for entry in cross_section)
        ):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-cross-section",
                    "Mesh cross-section must be two positive dimensions.",
                    path="mesh.crossSection",
                )
            )
        cells = mesh.get("cells")
        if (
            not isinstance(cells, int)
            or isinstance(cells, bool)
            or cells <= 0
            or cells > MAX_GUIDED_CELLS
        ):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-mesh-cells",
                    f"Mesh cells must be a positive integer up to {MAX_GUIDED_CELLS}.",
                    path="mesh.cells",
                )
            )

    nuclear_data = state.get("nuclearData")
    zones = nuclear_data.get("zones") if isinstance(nuclear_data, dict) else None
    if not isinstance(nuclear_data, dict) or not isinstance(zones, list) or not zones:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-nuclear-data",
                "At least one nuclear-data zone is required.",
                path="nuclearData.zones",
            )
        )
    else:
        names: set[str] = set()
        for index, zone in enumerate(zones):
            path = f"nuclearData.zones[{index}]"
            if not isinstance(zone, dict):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "Zone must be an object.",
                        path=path,
                    )
                )
                continue
            name = zone.get("name")
            if isinstance(name, str) and name:
                if name in names:
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.duplicate-nuclear-zone",
                            f"Duplicate zone '{name}'.",
                            path=f"{path}.name",
                        )
                    )
                names.add(name)
            removal = zone.get("removalXS")
            group_count = len(removal) if isinstance(removal, list) else 0
            for key in GROUP_VECTOR_KEYS:
                vector = zone.get(key)
                if (
                    group_count == 0
                    or not isinstance(vector, list)
                    or len(vector) != group_count
                    or not all(_is_number(entry) for entry in vector)
                ):
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.invalid-nuclear-data",
                            f"{key} must have one finite value per energy group.",
                            path=f"{path}.{key}",
                        )
                    )
            matrix = zone.get("scatteringMatrixP0")
            if (
                group_count == 0
                or not isinstance(matrix, list)
                or len(matrix) != group_count
                or not all(
                    isinstance(row, list)
                    and len(row) == group_count
                    and all(_is_number(entry) for entry in row)
                    for row in matrix
                )
            ):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "scatteringMatrixP0 must be a square group matrix.",
                        path=f"{path}.scatteringMatrixP0",
                    )
                )
            decay = zone.get("decayConstant")
            delayed = zone.get("delayedFraction")
            if (
                not isinstance(decay, list)
                or not isinstance(delayed, list)
                or not decay
                or len(decay) != len(delayed)
                or not all(_is_number(entry) for entry in decay)
                or not all(_is_number(entry) for entry in delayed)
            ):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-nuclear-data",
                        "Delayed-group vectors must be non-empty and the same length.",
                        path=path,
                    )
                )

    provenance = nuclear_data.get("provenance") if isinstance(nuclear_data, dict) else None
    if provenance is not None:
        findings.extend(_validate_nuclear_provenance(provenance))

    boundaries = state.get("boundaryConditions")
    if not isinstance(boundaries, list) or not boundaries:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-boundary-conditions",
                "At least one boundary condition is required.",
                path="boundaryConditions",
            )
        )
    else:
        patches: set[str] = set()
        for index, boundary in enumerate(boundaries):
            path = f"boundaryConditions[{index}]"
            if not isinstance(boundary, dict):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-boundary-condition",
                        "Boundary must be an object.",
                        path=path,
                    )
                )
                continue
            patch = boundary.get("patch")
            if isinstance(patch, str) and patch:
                if patch in patches:
                    findings.append(
                        _finding(
                            "error",
                            "openfoam.duplicate-boundary-patch",
                            f"Duplicate patch '{patch}'.",
                            path=f"{path}.patch",
                        )
                    )
                patches.add(patch)
            if boundary.get("kind") not in ("zeroGradient", "fixedValue", "wall", "symmetry"):
                findings.append(
                    _finding(
                        "error",
                        "openfoam.invalid-boundary-condition",
                        "Unsupported boundary kind.",
                        path=f"{path}.kind",
                    )
                )

    run = state.get("run")
    if not isinstance(run, dict):
        findings.append(
            _finding("error", "openfoam.missing-run", "Run settings are required.", path="run")
        )
    else:
        if not _is_number(run.get("endTime")) or run.get("endTime") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-end-time",
                    "End time must be positive.",
                    path="run.endTime",
                )
            )
        if not _is_number(run.get("deltaT")) or run.get("deltaT") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-delta-t",
                    "Time step must be positive.",
                    path="run.deltaT",
                )
            )
        if not _is_number(run.get("writeInterval")) or run.get("writeInterval") <= 0:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-write-interval",
                    "Write interval must be positive.",
                    path="run.writeInterval",
                )
            )
        processes = run.get("processes")
        if (
            not isinstance(processes, int)
            or isinstance(processes, bool)
            or processes <= 0
            or processes > MAX_GUIDED_PROCESSES
        ):
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-processes",
                    f"Choose an integer process count between 1 and {MAX_GUIDED_PROCESSES}.",
                    path="run.processes",
                )
            )
    return findings


def _resolve_output_directory(output: str, working_directory: str | None) -> Path:
    """Resolve the output directory and enforce the workspace boundary.

    Containment is unconditional: a build without a working directory is
    refused rather than resolved against the bridge process's own cwd.
    """
    if not isinstance(working_directory, str) or not working_directory.strip():
        raise ValueError(
            "Output directory must stay inside the workspace: a working directory is required."
        )
    workspace = Path(working_directory).expanduser().resolve()
    output_path = Path(output).expanduser()
    if not output_path.is_absolute():
        output_path = workspace / output_path
    output_path = output_path.resolve()
    try:
        output_path.relative_to(workspace)
    except ValueError:
        raise ValueError(f"Output directory must stay inside the workspace: {workspace}") from None
    return output_path


def _resolve_project_name(name: str) -> str:
    """Normalize a project name and strip the project suffix when present."""
    candidate = name.strip()
    if candidate.endswith(PROJECT_SUFFIX):
        candidate = candidate[: -len(PROJECT_SUFFIX)]
    return candidate


def _import_ffn() -> Any:
    """Import foamForNuclear lazily so the bridge stays importable without it."""
    import foamForNuclear as ffn

    return ffn


def _export_model(model: Any, case_directory: Path) -> None:
    """Export a model from its parent directory and restore the absolute path."""
    _print_progress(f"Exporting case to {case_directory}")
    cwd = os.getcwd()
    os.chdir(case_directory.parent)
    try:
        model.caseFolder = case_directory.name
        model.export_to_openfoam()
    finally:
        os.chdir(cwd)
    model.caseFolder = str(case_directory)


def _build_model(state: dict[str, Any], case_directory: Path) -> Any:
    """Build and export a case state through the foamForNuclear API."""
    template = state.get("templateId")
    ffn = _import_ffn()
    if template == GUIDED_TEMPLATE_ID:
        return _build_guided_model(ffn, state, case_directory)
    if template == FFTF_TEMPLATE_ID:
        return _build_fftf_model(ffn, state, case_directory)
    if template == SMALL_ESFR_TEMPLATE_ID:
        return _build_small_esfr_model(ffn, state, case_directory)
    if template == MSR_TEMPLATE_ID:
        return _build_msfr_model(ffn, state, case_directory)
    if template == HTGR_TEMPLATE_ID:
        return _build_htgr_model(ffn, state, case_directory)
    if template == GENERIC_PWR_TEMPLATE_ID:
        return _build_generic_pwr_model(ffn, state, case_directory)
    raise ValueError(f"Template '{template}' is not buildable.")


def _configure_decomposition(ffn: Any, solver: Any, processes: int) -> None:
    if processes > 1:
        solver.decomposeParDict.numberOfSubdomains = processes
        solver.decomposeParDict.simpleCoeffs["n"] = ffn.common.Vector(1, 1, processes)


def _build_guided_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build and export the guided case through the foamForNuclear API."""
    bc = ffn.boundaryConditions
    mesh = ffn.mesh

    if state.get("solver") != GUIDED_APPLICATION:
        raise ValueError("Only GeN-Foam guided cases are supported by the builder.")

    mesh_state = state["mesh"]
    zone_state = state["nuclearData"]["zones"][0]
    region = str(mesh_state.get("region") or "neutroRegion")
    length = _positive_float(mesh_state.get("length"), 1.5)
    cells = _positive_int(mesh_state.get("cells"), 150)
    cross_section = mesh_state.get("crossSection")
    if isinstance(cross_section, list) and len(cross_section) == 2:
        width = _positive_float(cross_section[0], 0.1)
        depth = _positive_float(cross_section[1], 0.1)
    else:
        width, depth = 0.1, 0.1

    block_mesh = mesh.BlockMesh(region=region)
    zone_name = str(zone_state.get("name") or "zone0")
    zone = block_mesh.create_cube(
        zone_name,
        -width / 2.0,
        -depth / 2.0,
        0.0,
        width / 2.0,
        depth / 2.0,
        length,
        1,
        1,
        cells,
    )

    walls = mesh.Face("walls", boundaryType="wall")
    walls.add_sub_face(zone.frontFace())
    walls.add_sub_face(zone.backFace())
    walls.add_sub_face(zone.leftFace())
    walls.add_sub_face(zone.rightFace())
    top = mesh.Face("top")
    top.add_sub_face(zone.topFace())
    bottom = mesh.Face("bottom")
    bottom.add_sub_face(zone.bottomFace())
    block_mesh.add_boundary(walls)
    block_mesh.add_boundary(top)
    block_mesh.add_boundary(bottom)

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region=region)
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    default_flux.internalField = 1e21
    for boundary in state.get("boundaryConditions") or []:
        if not isinstance(boundary, dict):
            continue
        patch = boundary.get("patch")
        if not isinstance(patch, str):
            continue
        default_flux.set_boundary_condition(patch, _make_boundary_condition(bc, boundary))
    time_folder.append(default_flux)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region=region,
        solver="diffusionNeutronics",
        mesh=block_mesh,
    )
    # The solver owns the initial fields in the current FFN API; bind the
    # tutorial time folder so the export writes the field and reactor state.
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "steadyState"
    processes = _positive_int(state.get("run", {}).get("processes"), 1)
    _configure_decomposition(ffn, neutronics_solver, processes)

    nuclear_data = neutronics_solver.nuclearData
    nuclear_state = ffn.nuclearData.NuclearDataState(
        name=str(state["nuclearData"].get("stateName") or "reference"),
        zones=[_make_nuclear_zone(ffn, zone_state)],
    )
    nuclear_data.add_state(nuclear_state)

    # foamForNuclear's exporter walks a relative caseFolder and cannot create an
    # absolute path (its first split component is empty). Export from the parent
    # directory, then restore the absolute path for ffn.run/model.keff.
    model = ffn.Case(caseFolder=case_directory.name)
    model.solvers.append(neutronics_solver)
    model.timeFolders = [time_folder]

    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.endTime = _positive_float(state["run"].get("endTime"), 1.0)
    settings.deltaT = _positive_float(state["run"].get("deltaT"), 1e-9)
    settings.writeControl = str(state["run"].get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state["run"].get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = bool(state["run"].get("adjustTimeStep", True))

    _export_model(model, case_directory)
    return model


def _build_fftf_mesh(ffn: Any, region: str) -> Any:
    """Build the fixed 2D FFTF wedge mesh with its five radial regions."""
    mesh = ffn.mesh

    block_mesh = mesh.BlockMesh(region=region)
    blocks = []
    for name, inner, outer in FFTF_RADIAL_ZONES:
        blocks.append(
            block_mesh.create_wedge(
                name,
                inner,
                outer,
                0.0,
                FFTF_AXIAL_LENGTH,
                FFTF_WEDGE_ANGLE,
                FFTF_RADIAL_CELLS,
                FFTF_AXIAL_CELLS,
            )
        )

    front = mesh.Face("front", boundaryType="wedge")
    back = mesh.Face("back", boundaryType="wedge")
    bottom = mesh.Face("inlet")
    top = mesh.Face("outlet")
    inner_face = mesh.Face("inner", boundaryType="wall")
    outer_face = mesh.Face("outer", boundaryType="wall")
    for block in blocks:
        front.add_sub_face(block.frontFace())
        back.add_sub_face(block.backFace())
        bottom.add_sub_face(block.bottomFace())
        top.add_sub_face(block.topFace())
    inner_face.add_sub_face(blocks[0].leftFace())
    outer_face.add_sub_face(blocks[-1].rightFace())
    for face in (front, back, bottom, top, inner_face, outer_face):
        block_mesh.add_boundary(face)
    return block_mesh


def _apply_fftf_flux_boundaries(ffn: Any, field: Any) -> None:
    """Apply the neutron-flux boundary set to the FFTF core."""
    bc = ffn.boundaryConditions

    field.set_boundary_condition("front", bc.Wedge())
    field.set_boundary_condition("back", bc.Wedge())
    field.set_boundary_condition("inlet", bc.ZeroGradient())
    field.set_boundary_condition("outlet", bc.ZeroGradient())
    field.set_boundary_condition("inner", bc.ZeroGradient())
    field.set_boundary_condition("outer", bc.FixedValue(0.0))


def _build_fftf_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build the fixed 2D FFTF core through the foamForNuclear API."""
    params = state.get("metadata", {}).get("templateParameters", {})
    if not isinstance(params, dict):
        params = {}
    power = _positive_float(params.get("power"), 2.0e8) / FFTF_FULL_CIRCLE_SCALE
    inlet_temperature = _positive_float(params.get("inletTemperature"), 633.15)
    mass_flow = _positive_float(params.get("massFlowRate"), 4800.0) / FFTF_FULL_CIRCLE_SCALE
    transient = bool(state.get("run", {}).get("transient", params.get("transient", False)))
    processes = _positive_int(state.get("run", {}).get("processes"), 1)

    neutro_mesh = _build_fftf_mesh(ffn, "neutroRegion")
    fluid_mesh = _build_fftf_mesh(ffn, "fluidRegion")

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region="neutroRegion")
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    default_flux.internalField = 1e21
    _apply_fftf_flux_boundaries(ffn, default_flux)
    time_folder.append(default_flux)

    temperature = ffn.fields.Field("T", region="fluidRegion")
    temperature.dimensions = ffn.fields.Dimension(default="T")
    temperature.internalField = inlet_temperature
    temperature.set_boundary_condition(
        "inlet", ffn.boundaryConditions.FixedValue(inlet_temperature)
    )
    temperature.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    temperature.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(temperature)

    velocity = ffn.fields.Field("U", region="fluidRegion")
    velocity.dimensions = ffn.fields.Dimension(default="U")
    velocity.internalField = ffn.common.Vector(0, 0, 1)
    velocity.set_boundary_condition(
        "inlet",
        ffn.boundaryConditions.FlowRateInletVelocity(
            value=ffn.common.Vector(0, 0, 1),
            massFlowRate=mass_flow,
            extrapolateProfile=True,
        ),
    )
    velocity.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    velocity.set_boundary_condition("inner", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("outer", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    velocity.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(velocity)

    pressure = ffn.fields.Field("p", region="fluidRegion")
    pressure.dimensions = ffn.fields.Dimension(default="p")
    pressure.internalField = 1e5
    pressure.set_boundary_condition("inlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("inner", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outer", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure)

    pressure_rgh = ffn.fields.Field("p_rgh", region="fluidRegion")
    pressure_rgh.dimensions = ffn.fields.Dimension(default="p")
    pressure_rgh.internalField = 1e5
    pressure_rgh.set_boundary_condition("inlet", ffn.boundaryConditions.FixedFluxPressure(1e5))
    pressure_rgh.set_boundary_condition("outlet", ffn.boundaryConditions.FixedValue(1e5))
    pressure_rgh.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure_rgh.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure_rgh)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region="neutroRegion",
        solver="diffusionNeutronics",
        mesh=neutro_mesh,
        power=power,
    )
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "backward" if transient else "steadyState"
    _configure_decomposition(ffn, neutronics_solver, processes)
    nuclear_data = neutronics_solver.nuclearData
    nuclear_data.add_state(
        ffn.nuclearData.NuclearDataState(
            name=str(state.get("nuclearData", {}).get("stateName") or "reference"),
            zones=[
                _make_nuclear_zone(ffn, zone)
                for zone in state.get("nuclearData", {}).get("zones", [])
                if isinstance(zone, dict)
            ],
        )
    )

    thermal_solver = ffn.solvers.thermal_hydraulics.OnePhase(
        region="fluidRegion",
        mesh=fluid_mesh,
        removeBaffles=True,
    )
    thermal_solver.fluid.thermophysicalProperties = ffn.thermo.SodiumConst(
        pRef=1.0e5,
        molWeight=22.989769,
        rho=1000.0,
        Cp=850.0,
        Hf=0.0,
        Sf=0.0,
        mu=1.8e-4,
        kappa=65.0,
        Pr=5.6664993e-3,
    )
    thermal_solver.fluid.turbulenceProperties.simulationType = "laminar"
    for name, _inner, _outer in FFTF_RADIAL_ZONES:
        structure = ffn.porous_medium.Structure(
            zones=[name],
            volumeFraction=0.45,
            Dh=0.006,
        )
        structure.passiveProperties = ffn.porous_medium.PassiveProperties(
            volumetricArea=4.0,
            rho=7700.0,
            Cp=500.0,
            T=inlet_temperature,
        )
        if name in ("DRI_IFU", "DRI_OFU"):
            structure.powerModel = ffn.porous_medium.power_models.NuclearFuelPin(
                fuelInnerRadius=0.0012,
                fuelOuterRadius=0.004715,
                cladInnerRadius=0.004865,
                cladOuterRadius=0.005365,
                fuelMeshSize=16,
                cladMeshSize=4,
                fuelRho=10480.0,
                fuelCp=250.0,
                fuelK=3.0,
                cladRho=7500.0,
                cladCp=500.0,
                cladK=20.0,
                fuelT=inlet_temperature,
                cladT=inlet_temperature,
                gapH=3000.0,
            )
        thermal_solver.structures.append(structure)
        thermal_solver.fluid_structure.dragModels.append(
            ffn.porous_medium.drag.ReynoldsPower(coeff=0.687, exp=-0.25, zones=[name])
        )
        thermal_solver.fluid_structure.heatTransferModels.append(
            ffn.porous_medium.heat_transfer.NusseltReynoldsPrandtlPower(
                const=4.82,
                coeff=0.0185,
                expRe=0.827,
                expPr=0.827,
                zones=[name],
            )
        )
    thermal_solver.fvSchemes.ddtSchemes["default"] = "backward"
    div_schemes = thermal_solver.fvSchemes.divSchemes
    div_schemes["default"] = "none"
    div_schemes["div(alphaRhoPhi,U)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhiNu,U)"] = "Gauss linear"
    div_schemes["div(alphaRhoPhi,he)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi,K)"] = "Gauss upwind"
    thermal_solver.fvSchemes.laplacianSchemes["default"] = "Gauss linear uncorrected"
    thermal_solver.fvSchemes.snGradSchemes["default"] = "uncorrected"
    thermal_solution = ffn.numerics.fvSolution()
    thermal_solution.add_fvSolutionSolver(
        "p_rgh.*",
        ffn.numerics.fvSolutionSolver(solver="GAMG", smoother="DIC", tolerance=1e-8, relTol=0),
    )
    thermal_solution.add_fvSolutionSolver(
        "e.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        "h.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        ".*",
        ffn.numerics.fvSolutionSolver(
            solver="PBiCGStab",
            preconditioner="diagonal",
            tolerance=1e-6,
            relTol=0.001,
        ),
    )
    thermal_solver.fvSolution = thermal_solution
    thermal_solver.pimpleOptions.nOuterCorrectors = 2
    _configure_decomposition(ffn, thermal_solver, processes)

    solvers = ffn.solvers.Solvers([neutronics_solver, thermal_solver])
    coupling = ffn.coupling.Coupling(solvers)
    coupling.add_field_transfer(
        neutronics_solver, thermal_solver, "powerDensity", "powerDensityStructure"
    )
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "thermo:rho", "rhoCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TFuel")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TClad")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TStructMech")

    model = ffn.Case(
        solvers=solvers,
        coupling=coupling,
        timeFolders=[time_folder],
        caseFolder=case_directory.name,
    )
    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.startTime = 0
    settings.endTime = _positive_float(state.get("run", {}).get("endTime"), 1.0)
    settings.deltaT = _positive_float(state.get("run", {}).get("deltaT"), 1.0)
    settings.writeControl = str(state.get("run", {}).get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state.get("run", {}).get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = transient
    _export_model(model, case_directory)
    return model


def _build_small_esfr_mesh(ffn: Any, region: str) -> Any:
    """Build the fixed reduced SmallESFR sector mesh with its five radial regions."""
    mesh = ffn.mesh

    block_mesh = mesh.BlockMesh(region=region)
    blocks = []
    for name, inner, outer in SMALL_ESFR_RADIAL_ZONES:
        blocks.append(
            block_mesh.create_wedge(
                name,
                inner,
                outer,
                0.0,
                FFTF_AXIAL_LENGTH,
                FFTF_WEDGE_ANGLE,
                FFTF_RADIAL_CELLS,
                FFTF_AXIAL_CELLS,
            )
        )

    front = mesh.Face("front", boundaryType="wedge")
    back = mesh.Face("back", boundaryType="wedge")
    bottom = mesh.Face("inlet")
    top = mesh.Face("outlet")
    inner_face = mesh.Face("inner", boundaryType="wall")
    outer_face = mesh.Face("outer", boundaryType="wall")
    for block in blocks:
        front.add_sub_face(block.frontFace())
        back.add_sub_face(block.backFace())
        bottom.add_sub_face(block.bottomFace())
        top.add_sub_face(block.topFace())
    inner_face.add_sub_face(blocks[0].leftFace())
    outer_face.add_sub_face(blocks[-1].rightFace())
    for face in (front, back, bottom, top, inner_face, outer_face):
        block_mesh.add_boundary(face)
    return block_mesh


def _build_small_esfr_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build the fixed reduced SmallESFR sector through the foamForNuclear API."""
    params = state.get("metadata", {}).get("templateParameters", {})
    if not isinstance(params, dict):
        params = {}
    power = _positive_float(params.get("power"), 8.0e8) / FFTF_FULL_CIRCLE_SCALE
    inlet_temperature = _positive_float(params.get("inletTemperature"), 668.0)
    mass_flow = _positive_float(params.get("massFlowRate"), 12737.0) / FFTF_FULL_CIRCLE_SCALE
    transient = bool(state.get("run", {}).get("transient", params.get("transient", False)))
    processes = _positive_int(state.get("run", {}).get("processes"), 1)

    neutro_mesh = _build_small_esfr_mesh(ffn, "neutroRegion")
    fluid_mesh = _build_small_esfr_mesh(ffn, "fluidRegion")

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region="neutroRegion")
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    default_flux.internalField = 1e21
    _apply_fftf_flux_boundaries(ffn, default_flux)
    time_folder.append(default_flux)

    temperature = ffn.fields.Field("T", region="fluidRegion")
    temperature.dimensions = ffn.fields.Dimension(default="T")
    temperature.internalField = inlet_temperature
    temperature.set_boundary_condition(
        "inlet", ffn.boundaryConditions.FixedValue(inlet_temperature)
    )
    temperature.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    temperature.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(temperature)

    velocity = ffn.fields.Field("U", region="fluidRegion")
    velocity.dimensions = ffn.fields.Dimension(default="U")
    velocity.internalField = ffn.common.Vector(0, 0, 1)
    velocity.set_boundary_condition(
        "inlet",
        ffn.boundaryConditions.FlowRateInletVelocity(
            value=ffn.common.Vector(0, 0, 1),
            massFlowRate=mass_flow,
            extrapolateProfile=True,
        ),
    )
    velocity.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    velocity.set_boundary_condition("inner", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("outer", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    velocity.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(velocity)

    pressure = ffn.fields.Field("p", region="fluidRegion")
    pressure.dimensions = ffn.fields.Dimension(default="p")
    pressure.internalField = 1e5
    pressure.set_boundary_condition("inlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("inner", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outer", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure)

    pressure_rgh = ffn.fields.Field("p_rgh", region="fluidRegion")
    pressure_rgh.dimensions = ffn.fields.Dimension(default="p")
    pressure_rgh.internalField = 1e5
    pressure_rgh.set_boundary_condition("inlet", ffn.boundaryConditions.FixedFluxPressure(1e5))
    pressure_rgh.set_boundary_condition("outlet", ffn.boundaryConditions.FixedValue(1e5))
    pressure_rgh.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure_rgh.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure_rgh)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region="neutroRegion",
        solver="diffusionNeutronics",
        mesh=neutro_mesh,
        power=power,
    )
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "backward" if transient else "steadyState"
    _configure_decomposition(ffn, neutronics_solver, processes)
    nuclear_data = neutronics_solver.nuclearData
    nuclear_data.add_state(
        ffn.nuclearData.NuclearDataState(
            name=str(state.get("nuclearData", {}).get("stateName") or "reference"),
            zones=[
                _make_nuclear_zone(ffn, zone)
                for zone in state.get("nuclearData", {}).get("zones", [])
                if isinstance(zone, dict)
            ],
        )
    )

    thermal_solver = ffn.solvers.thermal_hydraulics.OnePhase(
        region="fluidRegion",
        mesh=fluid_mesh,
        removeBaffles=True,
    )
    # Tutorial sodium at the 668 K reference point: density 860 kg/m3 from its
    # equation of state, Cp from the polynomial at 668 K, mu/kappa constants.
    thermal_solver.fluid.thermophysicalProperties = ffn.thermo.SodiumConst(
        pRef=1.0e5,
        molWeight=22.9898,
        rho=860.0,
        Cp=1283.87,
        Hf=0.0,
        Sf=0.0,
        mu=2.0e-4,
        kappa=60.0,
        Pr=4.2796e-3,
    )
    thermal_solver.fluid.turbulenceProperties.simulationType = "laminar"
    for name, _inner, _outer in SMALL_ESFR_RADIAL_ZONES:
        structure = ffn.porous_medium.Structure(
            zones=[name],
            volumeFraction=0.718520968,
            Dh=0.00365,
        )
        structure.passiveProperties = ffn.porous_medium.PassiveProperties(
            volumetricArea=5.0,
            rho=8000.0,
            Cp=600.0,
            T=inlet_temperature,
        )
        if name in SMALL_ESFR_FUEL_ZONES:
            structure.powerModel = ffn.porous_medium.power_models.NuclearFuelPin(
                fuelInnerRadius=0.0012,
                fuelOuterRadius=0.004715,
                cladInnerRadius=0.004865,
                cladOuterRadius=0.005365,
                fuelMeshSize=16,
                cladMeshSize=4,
                fuelRho=10480.0,
                fuelCp=250.0,
                fuelK=3.0,
                cladRho=7500.0,
                cladCp=500.0,
                cladK=20.0,
                fuelT=inlet_temperature,
                cladT=inlet_temperature,
                gapH=3000.0,
            )
        thermal_solver.structures.append(structure)
        thermal_solver.fluid_structure.dragModels.append(
            ffn.porous_medium.drag.ReynoldsPower(coeff=0.687, exp=-0.25, zones=[name])
        )
        thermal_solver.fluid_structure.heatTransferModels.append(
            ffn.porous_medium.heat_transfer.NusseltReynoldsPrandtlPower(
                const=4.82,
                coeff=0.0185,
                expRe=0.827,
                expPr=0.827,
                zones=[name],
            )
        )
    thermal_solver.fvSchemes.ddtSchemes["default"] = "backward"
    div_schemes = thermal_solver.fvSchemes.divSchemes
    div_schemes["default"] = "none"
    div_schemes["div(alphaRhoPhi,U)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhiNu,U)"] = "Gauss linear"
    div_schemes["div(alphaRhoPhi,he)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi,K)"] = "Gauss upwind"
    thermal_solver.fvSchemes.laplacianSchemes["default"] = "Gauss linear uncorrected"
    thermal_solver.fvSchemes.snGradSchemes["default"] = "uncorrected"
    thermal_solution = ffn.numerics.fvSolution()
    thermal_solution.add_fvSolutionSolver(
        "p_rgh.*",
        ffn.numerics.fvSolutionSolver(solver="GAMG", smoother="DIC", tolerance=1e-8, relTol=0),
    )
    thermal_solution.add_fvSolutionSolver(
        "e.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        "h.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        ".*",
        ffn.numerics.fvSolutionSolver(
            solver="PBiCGStab",
            preconditioner="diagonal",
            tolerance=1e-6,
            relTol=0.001,
        ),
    )
    thermal_solver.fvSolution = thermal_solution
    thermal_solver.pimpleOptions.nOuterCorrectors = 2
    _configure_decomposition(ffn, thermal_solver, processes)

    solvers = ffn.solvers.Solvers([neutronics_solver, thermal_solver])
    coupling = ffn.coupling.Coupling(solvers)
    coupling.add_field_transfer(
        neutronics_solver, thermal_solver, "powerDensity", "powerDensityStructure"
    )
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "thermo:rho", "rhoCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TFuel")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TClad")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TStructMech")

    model = ffn.Case(
        solvers=solvers,
        coupling=coupling,
        timeFolders=[time_folder],
        caseFolder=case_directory.name,
    )
    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.startTime = 0
    settings.endTime = _positive_float(state.get("run", {}).get("endTime"), 1.0)
    settings.deltaT = _positive_float(state.get("run", {}).get("deltaT"), 1.0)
    settings.writeControl = str(state.get("run", {}).get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state.get("run", {}).get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = transient
    _export_model(model, case_directory)
    return model


def _build_msfr_mesh(ffn: Any, region: str) -> Any:
    """Build the fixed reduced MSFR wedge mesh with its four radial loop bands."""
    mesh = ffn.mesh

    block_mesh = mesh.BlockMesh(region=region)
    blocks = []
    for name, inner, outer in MSFR_RADIAL_BANDS:
        blocks.append(
            block_mesh.create_wedge(
                name,
                inner,
                outer,
                0.0,
                MSFR_AXIAL_LENGTH,
                FFTF_WEDGE_ANGLE,
                MSFR_RADIAL_CELLS,
                MSFR_AXIAL_CELLS,
            )
        )

    front = mesh.Face("front", boundaryType="wedge")
    back = mesh.Face("back", boundaryType="wedge")
    bottom = mesh.Face("inlet")
    top = mesh.Face("outlet")
    inner_face = mesh.Face("inner", boundaryType="wall")
    outer_face = mesh.Face("outer", boundaryType="wall")
    for block in blocks:
        front.add_sub_face(block.frontFace())
        back.add_sub_face(block.backFace())
        bottom.add_sub_face(block.bottomFace())
        top.add_sub_face(block.topFace())
    inner_face.add_sub_face(blocks[0].leftFace())
    outer_face.add_sub_face(blocks[-1].rightFace())
    for face in (front, back, bottom, top, inner_face, outer_face):
        block_mesh.add_boundary(face)
    return block_mesh


def _apply_msfr_flux_boundaries(ffn: Any, field: Any) -> None:
    """Apply the tutorial albedo neutron-flux boundaries to the MSFR sector."""
    bc = ffn.boundaryConditions

    field.set_boundary_condition("front", bc.Wedge())
    field.set_boundary_condition("back", bc.Wedge())
    for patch in ("inlet", "outlet", "inner", "outer"):
        field.set_boundary_condition(patch, bc.AlbedoSP3(1.0, gamma=0.1))


def _build_msfr_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build the fixed reduced MSFR loop sector through the foamForNuclear API."""
    params = state.get("metadata", {}).get("templateParameters", {})
    if not isinstance(params, dict):
        params = {}
    power = _positive_float(params.get("power"), 2.0e7) / FFTF_FULL_CIRCLE_SCALE
    inlet_temperature = _positive_float(params.get("inletTemperature"), 900.0)
    hx_temperature = _positive_float(params.get("hxTemperature"), 900.0)
    mass_flow = _positive_float(params.get("massFlowRate"), 1250.0) / FFTF_FULL_CIRCLE_SCALE
    transient = bool(state.get("run", {}).get("transient", params.get("transient", False)))
    processes = _positive_int(state.get("run", {}).get("processes"), 1)

    neutro_mesh = _build_msfr_mesh(ffn, "neutroRegion")
    fluid_mesh = _build_msfr_mesh(ffn, "fluidRegion")

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region="neutroRegion")
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    # The tutorial initializes the flux to 1 with its physical (tiny)
    # power cross sections; the FFTF builders' 1e21 guess suits their
    # unit power cross sections instead.
    default_flux.internalField = 1.0
    _apply_msfr_flux_boundaries(ffn, default_flux)
    time_folder.append(default_flux)

    temperature = ffn.fields.Field("T", region="fluidRegion")
    temperature.dimensions = ffn.fields.Dimension(default="T")
    temperature.internalField = inlet_temperature
    temperature.set_boundary_condition(
        "inlet", ffn.boundaryConditions.FixedValue(inlet_temperature)
    )
    temperature.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    temperature.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(temperature)

    velocity = ffn.fields.Field("U", region="fluidRegion")
    velocity.dimensions = ffn.fields.Dimension(default="U")
    # The tutorial starts from rest; the sector inlet velocity from the
    # mass-flow boundary is far below the FFTF builders' 1 m/s guess.
    velocity.internalField = ffn.common.Vector(0, 0, 0)
    velocity.set_boundary_condition(
        "inlet",
        ffn.boundaryConditions.FlowRateInletVelocity(
            value=ffn.common.Vector(0, 0, 1),
            massFlowRate=mass_flow,
            extrapolateProfile=True,
        ),
    )
    velocity.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    velocity.set_boundary_condition("inner", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("outer", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    velocity.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(velocity)

    pressure = ffn.fields.Field("p", region="fluidRegion")
    pressure.dimensions = ffn.fields.Dimension(default="p")
    pressure.internalField = 1e5
    pressure.set_boundary_condition("inlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("inner", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outer", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure)

    pressure_rgh = ffn.fields.Field("p_rgh", region="fluidRegion")
    pressure_rgh.dimensions = ffn.fields.Dimension(default="p")
    pressure_rgh.internalField = 1e5
    pressure_rgh.set_boundary_condition("inlet", ffn.boundaryConditions.FixedFluxPressure(1e5))
    pressure_rgh.set_boundary_condition("outlet", ffn.boundaryConditions.FixedValue(1e5))
    pressure_rgh.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure_rgh.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure_rgh)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region="neutroRegion",
        solver="diffusionNeutronics",
        mesh=neutro_mesh,
        power=power,
        liquidFuel=True,
        fastNeutrons=True,
    )
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "backward" if transient else "steadyState"
    neutronics_solver.fvSchemes.divSchemes["div(phi_,precStar_)"] = "Gauss upwind"
    neutronics_solver.fvSchemes.laplacianSchemes["default"] = "Gauss linear uncorrected"
    neutronics_solver.fvSchemes.snGradSchemes["default"] = "uncorrected"
    _configure_decomposition(ffn, neutronics_solver, processes)
    nuclear_data = neutronics_solver.nuclearData
    nuclear_data.add_state(
        ffn.nuclearData.NuclearDataState(
            name=str(state.get("nuclearData", {}).get("stateName") or "reference"),
            zones=[
                _make_nuclear_zone(ffn, zone)
                for zone in state.get("nuclearData", {}).get("zones", [])
                if isinstance(zone, dict)
            ],
        )
    )

    thermal_solver = ffn.solvers.thermal_hydraulics.OnePhase(
        region="fluidRegion",
        mesh=fluid_mesh,
        removeBaffles=True,
    )
    # Tutorial salt at its 900 K reference point: Boussinesq equation of
    # state (rho0 4125 kg/m3, beta 2e-4 /K) with Cp 1600, mu 0.01, Pr 8.
    thermal_solver.fluid.thermophysicalProperties = ffn.thermo.SodiumBoussinesq(
        pRef=1.0e5,
        molWeight=33.4266,
        rho0=4125.0,
        T0=900.0,
        beta=2.0e-4,
        Cp=1600.0,
        Hf=0.0,
        mu=0.01,
        Pr=8.0,
    )
    thermal_solver.fluid.turbulenceProperties.simulationType = "laminar"
    # The pump band stays a passive zone: the pinned Pump wrapper cannot
    # export its momentum source, so the inlet flow boundary drives the
    # reduced channel (see msfr_state).
    thermal_solver.structures.append(
        ffn.porous_medium.Structure(
            zones=["pump"],
            volumeFraction=0.0,
            Dh=1.0,
        )
    )
    thermal_solver.structures.append(
        ffn.porous_medium.Structure(
            zones=["main_fd", "intermed"],
            volumeFraction=0.0,
            Dh=1.0,
        )
    )
    heat_exchanger = ffn.porous_medium.Structure(
        zones=["hx"],
        volumeFraction=0.6,
        Dh=0.01,
    )
    heat_exchanger.powerModel = ffn.porous_medium.power_models.FixedTemperature(
        volumetricArea=200.0,
        T=hx_temperature,
        Cp=1600.0,
        rho=4125.0,
        powerDensity=0.0,
    )
    thermal_solver.structures.append(heat_exchanger)
    thermal_solver.fluid_structure.dragModels.append(
        ffn.porous_medium.drag.ReynoldsPower(
            coeff=0.5, exp=-0.25, zones=["pump", "main_fd", "intermed", "hx"]
        )
    )
    thermal_solver.fluid_structure.heatTransferModels.append(
        ffn.porous_medium.heat_transfer.Constant(value=10000.0, zones=["hx"])
    )
    thermal_solver.fvSchemes.ddtSchemes["default"] = "backward"
    div_schemes = thermal_solver.fvSchemes.divSchemes
    div_schemes["default"] = "none"
    div_schemes["div(alphaRhoPhi,U)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhiNu,U)"] = "Gauss linear"
    div_schemes["div(alphaRhoPhi,he)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi,K)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi.*,k.*)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi.*,epsilon.*)"] = "Gauss upwind"
    thermal_solver.fvSchemes.laplacianSchemes["default"] = "Gauss linear uncorrected"
    thermal_solver.fvSchemes.snGradSchemes["default"] = "uncorrected"
    thermal_solution = ffn.numerics.fvSolution()
    thermal_solution.add_fvSolutionSolver(
        "p_rgh.*",
        ffn.numerics.fvSolutionSolver(solver="GAMG", smoother="DIC", tolerance=1e-8, relTol=0),
    )
    thermal_solution.add_fvSolutionSolver(
        "e.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        "h.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        ".*",
        ffn.numerics.fvSolutionSolver(
            solver="PBiCGStab",
            preconditioner="diagonal",
            tolerance=1e-6,
            relTol=0.001,
        ),
    )
    thermal_solver.fvSolution = thermal_solution
    thermal_solver.pimpleOptions.nOuterCorrectors = 2
    _configure_decomposition(ffn, thermal_solver, processes)

    solvers = ffn.solvers.Solvers([neutronics_solver, thermal_solver])
    coupling = ffn.coupling.Coupling(solvers)
    coupling.add_field_transfer(
        neutronics_solver, thermal_solver, "powerDensity", "powerDensityLiquid"
    )
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "thermo:rho", "rhoCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TFuel")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "U", "U")

    model = ffn.Case(
        solvers=solvers,
        coupling=coupling,
        timeFolders=[time_folder],
        caseFolder=case_directory.name,
    )
    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.startTime = 0
    settings.endTime = _positive_float(state.get("run", {}).get("endTime"), 1.0)
    settings.deltaT = _positive_float(state.get("run", {}).get("deltaT"), 1.0)
    settings.writeControl = str(state.get("run", {}).get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state.get("run", {}).get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = transient
    _export_model(model, case_directory)
    return model


def _build_htgr_mesh(ffn: Any, region: str) -> Any:
    """Build the fixed reduced HTR-10 wedge mesh with its core and reflector bands."""
    mesh = ffn.mesh

    block_mesh = mesh.BlockMesh(region=region)
    blocks = []
    for name, inner, outer in HTGR_RADIAL_ZONES:
        blocks.append(
            block_mesh.create_wedge(
                name,
                inner,
                outer,
                0.0,
                HTGR_AXIAL_LENGTH,
                FFTF_WEDGE_ANGLE,
                HTGR_RADIAL_CELLS,
                HTGR_AXIAL_CELLS,
            )
        )

    front = mesh.Face("front", boundaryType="wedge")
    back = mesh.Face("back", boundaryType="wedge")
    bottom = mesh.Face("inlet")
    top = mesh.Face("outlet")
    inner_face = mesh.Face("inner", boundaryType="wall")
    outer_face = mesh.Face("outer", boundaryType="wall")
    for block in blocks:
        front.add_sub_face(block.frontFace())
        back.add_sub_face(block.backFace())
        bottom.add_sub_face(block.bottomFace())
        top.add_sub_face(block.topFace())
    inner_face.add_sub_face(blocks[0].leftFace())
    outer_face.add_sub_face(blocks[-1].rightFace())
    for face in (front, back, bottom, top, inner_face, outer_face):
        block_mesh.add_boundary(face)
    return block_mesh


def _build_htgr_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build the fixed reduced HTR-10 sector through the foamForNuclear API."""
    params = state.get("metadata", {}).get("templateParameters", {})
    if not isinstance(params, dict):
        params = {}
    full_power = _positive_float(params.get("power"), 1.0e7)
    power = full_power / FFTF_FULL_CIRCLE_SCALE
    inlet_temperature = _positive_float(params.get("inletTemperature"), 523.15)
    mass_flow = _positive_float(params.get("massFlowRate"), 4.28) / FFTF_FULL_CIRCLE_SCALE
    transient = bool(state.get("run", {}).get("transient", params.get("transient", False)))
    processes = _positive_int(state.get("run", {}).get("processes"), 1)
    core_inner, core_outer = HTGR_RADIAL_ZONES[0][1], HTGR_RADIAL_ZONES[0][2]
    core_volume = math.pi * (core_outer**2 - core_inner**2) * HTGR_AXIAL_LENGTH
    average_power_density = full_power / core_volume

    neutro_mesh = _build_htgr_mesh(ffn, "neutroRegion")
    fluid_mesh = _build_htgr_mesh(ffn, "fluidRegion")

    time_folder = ffn.TimeFolder(0)
    default_flux = ffn.fields.Field("defaultFlux", region="neutroRegion")
    default_flux.dimensions = ffn.fields.Dimension(default="flux")
    default_flux.internalField = 1e21
    _apply_fftf_flux_boundaries(ffn, default_flux)
    time_folder.append(default_flux)

    temperature = ffn.fields.Field("T", region="fluidRegion")
    temperature.dimensions = ffn.fields.Dimension(default="T")
    temperature.internalField = inlet_temperature
    temperature.set_boundary_condition(
        "inlet", ffn.boundaryConditions.FixedValue(inlet_temperature)
    )
    temperature.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    temperature.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    temperature.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(temperature)

    velocity = ffn.fields.Field("U", region="fluidRegion")
    velocity.dimensions = ffn.fields.Dimension(default="U")
    velocity.internalField = ffn.common.Vector(0, 0, 1)
    velocity.set_boundary_condition(
        "inlet",
        ffn.boundaryConditions.FlowRateInletVelocity(
            value=ffn.common.Vector(0, 0, 1),
            massFlowRate=mass_flow,
            extrapolateProfile=True,
        ),
    )
    velocity.set_boundary_condition("outlet", ffn.boundaryConditions.ZeroGradient())
    velocity.set_boundary_condition("inner", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("outer", ffn.boundaryConditions.Slip())
    velocity.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    velocity.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(velocity)

    pressure = ffn.fields.Field("p", region="fluidRegion")
    pressure.dimensions = ffn.fields.Dimension(default="p")
    pressure.internalField = 1e5
    pressure.set_boundary_condition("inlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outlet", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("inner", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("outer", ffn.boundaryConditions.Calculated(1e5))
    pressure.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure)

    pressure_rgh = ffn.fields.Field("p_rgh", region="fluidRegion")
    pressure_rgh.dimensions = ffn.fields.Dimension(default="p")
    pressure_rgh.internalField = 1e5
    pressure_rgh.set_boundary_condition("inlet", ffn.boundaryConditions.FixedFluxPressure(1e5))
    pressure_rgh.set_boundary_condition("outlet", ffn.boundaryConditions.FixedValue(1e5))
    pressure_rgh.set_boundary_condition("inner", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("outer", ffn.boundaryConditions.ZeroGradient())
    pressure_rgh.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    pressure_rgh.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(pressure_rgh)

    # The pinned Python API exports the pebble power entry as
    # ``powerDensityNeutronics`` while the v2512 solver reads ``powerDensity``
    # from the structure dictionary when no power-density field is present.
    # Writing the uniform average ``powerDensityStructure`` field at time 0
    # (the field the solver reads with READ_IF_PRESENT and the coupling then
    # overwrites) keeps the build on the API surface without a dictionary
    # lookup mismatch.
    power_density = ffn.fields.Field("powerDensityStructure", region="fluidRegion")
    power_density.dimensions = ffn.fields.Dimension(mass=1, length=-3)
    power_density.internalField = average_power_density
    for patch in ("inlet", "outlet", "inner", "outer"):
        power_density.set_boundary_condition(patch, ffn.boundaryConditions.ZeroGradient())
    power_density.set_boundary_condition("front", ffn.boundaryConditions.Wedge())
    power_density.set_boundary_condition("back", ffn.boundaryConditions.Wedge())
    time_folder.append(power_density)

    neutronics_solver = ffn.solvers.NeutronicsSolver(
        region="neutroRegion",
        solver="diffusionNeutronics",
        mesh=neutro_mesh,
        power=power,
    )
    neutronics_solver.fields.append(default_flux)
    neutronics_solver.timeFolder = time_folder
    neutronics_solver.fvSchemes.ddtSchemes["default"] = "backward" if transient else "steadyState"
    _configure_decomposition(ffn, neutronics_solver, processes)
    nuclear_data = neutronics_solver.nuclearData
    nuclear_data.add_state(
        ffn.nuclearData.NuclearDataState(
            name=str(state.get("nuclearData", {}).get("stateName") or "reference"),
            zones=[
                _make_nuclear_zone(ffn, zone)
                for zone in state.get("nuclearData", {}).get("zones", [])
                if isinstance(zone, dict)
            ],
        )
    )

    thermal_solver = ffn.solvers.thermal_hydraulics.OnePhase(
        region="fluidRegion",
        mesh=fluid_mesh,
        removeBaffles=True,
    )
    # Helium at the 523.15 K inlet state (rho 2.76 kg/m3 at 3 MPa) as a
    # constant-property fluid: the pinned API has no helium class, so the
    # tutorial perfect-gas polynomial rides on the constant transport carrier
    # (see htgr_state).
    thermal_solver.fluid.thermophysicalProperties = ffn.thermo.SodiumConst(
        pRef=1.0e5,
        molWeight=4.0026,
        rho=2.76,
        Cp=5195.0,
        Hf=0.0,
        Sf=0.0,
        mu=3.0e-5,
        kappa=0.24,
        Pr=0.65,
    )
    thermal_solver.fluid.turbulenceProperties.simulationType = "laminar"
    pebble = ffn.porous_medium.Structure(
        zones=["core"],
        volumeFraction=0.57,
        Dh=0.0454666901,
    )
    pebble.powerModel = ffn.porous_medium.power_models.NuclearSteadyStatePebble(
        powerDensityNeutronics=average_power_density,
        pebbleSurfaceTemperatureGuess=523.15,
        pebbleCoreRadius=0.0,
        pebbleMatrixRadius=2.5e-2,
        pebbleShellRadius=3e-2,
        trisoFuelRadius=2.5e-4,
        trisoBufferRadius=3.4e-4,
        trisoInnerPyCRadius=3.8e-4,
        trisoSiCRadius=4.15e-4,
        trisoOuterPyCRadius=4.55e-4,
        nTRISO=8335,
        trisoFuelKCoeffs=[3.3073, 0, 0, 0, 0, 0, 0, 0],
        trisoBufferKCoeffs=[0.5, 0, 0, 0, 0, 0, 0, 0],
        trisoPyCKCoeffs=[4.0, 0, 0, 0, 0, 0, 0, 0],
        trisoSiCKCoeffs=[98, 0, 0, 0, 0, 0, 0, 0],
        pebbleGraphiteKCoeffs=[42, 0, 0, 0, 0, 0, 0, 0],
        trisoFuelDensityCoeffs=[
            11031.432,
            -0.17907428,
            -9.1359257e-05,
            2.2133072e-09,
            0,
            0,
            0,
            0,
        ],
        trisoBufferDensityCoeffs=[1000, 0, 0, 0, 0, 0, 0, 0],
        trisoPyCDensityCoeffs=[1900, 0, 0, 0, 0, 0, 0, 0],
        trisoSiCDensityCoeffs=[3216, 0, 0, 0, 0, 0, 0, 0],
        pebbleGraphiteDensityCoeffs=[1632, 0, 0, 0, 0, 0, 0, 0],
        coolantDensityCoeffs=[
            8.52237669,
            -2.02075655e-02,
            2.45154800e-05,
            -1.60676009e-08,
            5.40880682e-12,
            -7.32938333e-16,
            0,
            0,
        ],
    )
    thermal_solver.structures.append(pebble)
    reflector = ffn.porous_medium.Structure(
        zones=["reflector"],
        volumeFraction=0.57,
        Dh=0.0454666901,
    )
    reflector.passiveProperties = ffn.porous_medium.PassiveProperties(
        volumetricArea=5.0,
        rho=1700.0,
        Cp=710.0,
        T=inlet_temperature,
    )
    thermal_solver.structures.append(reflector)
    thermal_solver.fluid_structure.dragModels.append(
        ffn.porous_medium.drag.ReynoldsPower(
            coeff=300.0, exp=-1.0, const=3.5, zones=["core", "reflector"]
        )
    )
    thermal_solver.fluid_structure.heatTransferModels.append(
        ffn.porous_medium.heat_transfer.NusseltReynoldsPrandtlPower(
            const=2.0,
            coeff=1.1,
            expRe=0.6,
            expPr=0.33,
            zones=["core", "reflector"],
        )
    )
    thermal_solver.fvSchemes.ddtSchemes["default"] = "backward"
    div_schemes = thermal_solver.fvSchemes.divSchemes
    div_schemes["default"] = "none"
    div_schemes["div(alphaRhoPhi,U)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhiNu,U)"] = "Gauss linear"
    div_schemes["div(alphaRhoPhi,he)"] = "Gauss upwind"
    div_schemes["div(alphaRhoPhi,K)"] = "Gauss upwind"
    thermal_solver.fvSchemes.laplacianSchemes["default"] = "Gauss linear uncorrected"
    thermal_solver.fvSchemes.snGradSchemes["default"] = "uncorrected"
    thermal_solution = ffn.numerics.fvSolution()
    thermal_solution.add_fvSolutionSolver(
        "p_rgh.*",
        ffn.numerics.fvSolutionSolver(solver="GAMG", smoother="DIC", tolerance=1e-8, relTol=0),
    )
    thermal_solution.add_fvSolutionSolver(
        "e.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        "h.*",
        ffn.numerics.fvSolutionSolver(
            solver="smoothSolver",
            smoother="symGaussSeidel",
            tolerance=1e-8,
            relTol=0,
            minIter=0,
        ),
    )
    thermal_solution.add_fvSolutionSolver(
        ".*",
        ffn.numerics.fvSolutionSolver(
            solver="PBiCGStab",
            preconditioner="diagonal",
            tolerance=1e-6,
            relTol=0.001,
        ),
    )
    thermal_solver.fvSolution = thermal_solution
    thermal_solver.pimpleOptions.nOuterCorrectors = 2
    _configure_decomposition(ffn, thermal_solver, processes)

    solvers = ffn.solvers.Solvers([neutronics_solver, thermal_solver])
    coupling = ffn.coupling.Coupling(solvers)
    coupling.add_field_transfer(
        neutronics_solver, thermal_solver, "powerDensity", "powerDensityStructure"
    )
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "thermo:rho", "rhoCool")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TFuel")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TClad")
    coupling.add_field_transfer(thermal_solver, neutronics_solver, "T", "TStructMech")

    model = ffn.Case(
        solvers=solvers,
        coupling=coupling,
        timeFolders=[time_folder],
        caseFolder=case_directory.name,
    )
    settings = model.settings
    settings.application = GUIDED_APPLICATION
    settings.startTime = 0
    settings.endTime = _positive_float(state.get("run", {}).get("endTime"), 1.0)
    settings.deltaT = _positive_float(state.get("run", {}).get("deltaT"), 1.0)
    settings.writeControl = str(state.get("run", {}).get("writeControl") or "adjustableRunTime")
    settings.writeInterval = _positive_float(state.get("run", {}).get("writeInterval"), 1.0)
    settings.runTimeModifiable = True
    settings.adjustTimeStep = transient
    _export_model(model, case_directory)
    return model


def _build_generic_pwr_model(ffn: Any, state: dict[str, Any], case_directory: Path) -> Any:
    """Build the fixed generic PWR fuel rod through the OFFBEAT Python API."""
    mesh = ffn.mesh
    offbeat = ffn.offbeat_lib
    behaviour = offbeat.behaviour
    burnup = offbeat.burnup
    fast_flux = offbeat.fast_flux
    gap_gas = offbeat.gap_gas
    heat_source = offbeat.heat_source
    laws = offbeat.laws
    materials = offbeat.materials
    mechanics_solver = offbeat.mechanics_solver
    neutronics_solver = offbeat.neutronics_solver
    profiles = offbeat.profiles
    thermal_solver = offbeat.thermal_solver
    ActinideDict = offbeat.materials.models.ActinideDict

    params = state.get("metadata", {}).get("templateParameters", {})
    if not isinstance(params, dict):
        params = {}
    fuel_material = str(params.get("fuelMaterial") or "UO2")
    cladding_material = str(params.get("claddingMaterial") or "Zircaloy")
    power_history = str(params.get("powerHistory") or "ramp")
    burnup_model = str(params.get("burnupModel") or "lassmann")
    linear_heat_rate = _positive_float(params.get("linearHeatRate"), 20.0) * 1e3
    initial_temperature = _positive_float(params.get("initialTemperature"), 300.0)
    end_time = _positive_float(params.get("endTime"), 35000.0)
    axial_slices = _positive_int(params.get("axialSlices"), 30)
    processes = _positive_int(state.get("run", {}).get("processes"), 1)
    # Keep a distinct ramp knot when the run ends at the usual one-hour knot.
    ramp_time = 1.0 if end_time > 1.0 else end_time / 2.0
    time_points = [0.0, ramp_time, end_time]
    coolant_temperatures = list(zip(time_points, (300.0, 600.0, 600.0), strict=True))
    coolant_pressures = list(zip(time_points, (1e5, 1e7, 1e7), strict=True))

    rod_mesh = mesh.rod_2d_rz(
        fuel_length=PWR_FUEL_LENGTH,
        plenum_length=PWR_PLENUM_LENGTH,
        fuel_ri=0.0,
        fuel_ro=PWR_FUEL_RADIUS,
        clad_ri=PWR_CLAD_INNER_RADIUS,
        clad_ro=PWR_CLAD_OUTER_RADIUS,
        fuel_nr=PWR_FUEL_RADIAL_CELLS,
        fuel_nz=axial_slices,
        clad_nr=PWR_CLAD_RADIAL_CELLS,
        clad_nz=axial_slices + 2,
        updateAMI=False,
    )

    temperature = ffn.fields.Temperature(
        internalField=initial_temperature,
        boundaryField={
            "fuelOuter": ffn.boundaryConditions.FuelRodGap(
                value=initial_temperature, roughness=2e-6, relax=0.1
            ),
            "cladInner": ffn.boundaryConditions.FuelRodGap(
                value=initial_temperature, roughness=0.5e-6, relax=0.1
            ),
            "cladOuter": ffn.boundaryConditions.UniformFixedValue(
                uniformValue=coolant_temperatures
            ),
        },
    )
    displacement = ffn.fields.Displacement(
        internalField=[0, 0, 0],
        boundaryField={
            "fuelOuter": ffn.boundaryConditions.GapContact(
                value=[0, 0, 0], penaltyFactor=0.1, relaxInterfacePressure=0.1
            ),
            "cladInner": ffn.boundaryConditions.GapContact(
                value=[0, 0, 0], penaltyFactor=0.1, relaxInterfacePressure=0.1
            ),
            "cladOuter": ffn.boundaryConditions.CoolantPressure(
                value=[0, 0, 0],
                coolantPressureList=coolant_pressures,
            ),
            "fuelBottom": ffn.boundaryConditions.FixedDisplacementZeroShear(value=[0, 0, 0]),
            "cladBottom": ffn.boundaryConditions.FixedDisplacementZeroShear(value=[0, 0, 0]),
            "fuelTop": ffn.boundaryConditions.PlenumSpringPressure(
                value=[0, 0, 0],
                fuelTopPatches=["fuelTop"],
                topCapInnerPatches=["cladTop"],
                springModulus=3.5e3,
                planeStrain=True,
            ),
            "cladTop": ffn.boundaryConditions.TopCladRingPressure(
                value=[0, 0, 0],
                topCapOuterRadius=PWR_CLAD_OUTER_RADIUS + 1e-5,
                topCapInnerRadius=PWR_CLAD_INNER_RADIUS + 1e-5,
                coolantPressureList=coolant_pressures,
                planeStrain=True,
            ),
        },
    )
    gap_gas_field = ffn.fields.GapGas(gasPressure=2.25e6)
    neutron_flux = ffn.fields.NeutronFlux0(
        internalField=0.0,
        boundaryField={"fuelOuter": ffn.boundaryConditions.FixedValue(value=1)},
    )

    if fuel_material == "MOX":
        fuel = materials.UO2(name="fuel", rGrain=5e-6)
        fuel.isotopes = {
            "U": ActinideDict(
                ratioOverMetal=0.94,
                massNumbers=[235, 238],
                weightFractions=[0.0025, 0.9975],
            ),
            "Pu": ActinideDict(
                ratioOverMetal=0.06,
                massNumbers=[239, 240],
                weightFractions=[0.6, 0.4],
            ),
        }
    else:
        fuel = materials.UO2(name="fuel", rGrain=5e-6)
        fuel.isotopes = {
            "U": ActinideDict(
                ratioOverMetal=1.0,
                massNumbers=[235, 238],
                weightFractions=[0.045, 0.955],
            )
        }
    fuel.damage = materials.damage.IsotropicCracking()
    fuel.densification = behaviour.densification.UO2Frapcon(resinteringDensityChange=1)
    fuel.relocation = behaviour.relocation.UO2Frapcon(
        GapCold=2 * (PWR_CLAD_INNER_RADIUS - PWR_FUEL_RADIUS),
        DiamCold=2 * PWR_FUEL_RADIUS,
        outerPatch="fuelOuter",
        recoveryFraction=0.5,
    )
    fuel.swelling = behaviour.swelling.UO2Frapcon()

    if cladding_material == "SiC":
        cladding = materials.SiC(name="cladding")
    else:
        cladding = materials.Zircaloy(name="cladding")
        cladding.constitutiveLaw = laws.MisesPlasticCreep(
            yieldStress=laws.yield_stress.Constant(sigmaY=1e9),
            creep=laws.creep.Limback(relax=0.9),
        )

    case = ffn.OffbeatCase(mesh=rod_mesh, caseFolder=case_directory.name)
    case.neutronicsSolver = neutronics_solver.Diffusion()
    case.burnup = (
        burnup.LassmannFBR(convergencePrecision=1e-6)
        if burnup_model == "fbr"
        else burnup.Lassmann(convergencePrecision=1e-6)
    )
    case.thermalSolver = thermal_solver.SolidConduction()
    case.mechanicsSolver = mechanics_solver.SmallStrain()
    case.gapGasModel = gap_gas.Frapcon(
        gapPatches=["fuelOuter", "cladInner"],
        topFuelPatches=["fuelTop"],
        bottomFuelPatches=["fuelBottom"],
    )
    lhgr = (
        [linear_heat_rate, linear_heat_rate, linear_heat_rate]
        if power_history == "constant"
        else [0.0, linear_heat_rate, linear_heat_rate / 2.0]
    )
    case.heatSource = heat_source.TimeDependentLhgr(
        timePoints=time_points,
        lhgr=lhgr,
        materials=("fuel",),
        axialProfile=profiles.axial_profile.Flat(),
        radialProfile=profiles.radial_profile.Flat(),
        useExternalReferenceDimensions=True,
        zMin=0.0,
        zMax=PWR_FUEL_LENGTH,
        volumeFraction=1.0,
    )
    case.fastFlux = fast_flux.TimeDependentAxialProfile(
        timePoints=time_points,
        fastFlux=[0.0, 2e13, 1e13],
        materials=("fuel", "cladding"),
    )
    case.fissionGasRelease = offbeat.fgr.SCIANTIX()
    case.materials = [fuel, cladding]
    case.fields = [temperature, gap_gas_field, displacement, neutron_flux]
    case.solver.fvSolution.solvers["D"].solver = "PBiCGStab"
    case.stressAnalysis.nCorrectors = {"default": 1, "D": 3}
    case.stressAnalysis.maxOuterIter = 100
    case.settings.endTime = end_time
    case.settings.deltaT = 0.001
    case.settings.writeControl = "timeStep"
    case.settings.writeInterval = 100
    case.settings.userTime = "hours"
    case.settings.adjustableTimeStep = True
    case.settings.maxDeltaT = 100
    case.settings.minDeltaT = 0.01
    case.settings.maxRelativeDeltaTIncrease = 1e9
    case.settings.minRelativeDeltaTDecrease = 1e9
    case.settings.maxRelativePowerIncrease = 1e9
    case.settings.maxRelativePowerDecrease = 1e9
    case.settings.maxBurnupIncrease = 0.1
    case.settings.maxAverageCreep = 1e-4
    case.settings.maxMaximumCreep = 1e-4
    _configure_decomposition(ffn, case.solver, processes)
    _export_model(case, case_directory)
    return case


def _make_boundary_condition(boundary_module: Any, boundary: dict[str, Any]) -> Any:
    """Map a structured boundary to a foamForNuclear patch object."""
    kind = boundary.get("kind")
    if kind == "fixedValue":
        return boundary_module.FixedValue(_finite_float(boundary.get("value"), 0.0))
    if kind == "symmetry":
        return boundary_module.Symmetry()
    return boundary_module.ZeroGradient()


def _make_nuclear_zone(ffn: Any, zone: dict[str, Any]) -> Any:
    """Build one foamForNuclear nuclear-data zone."""
    group_count = len(zone.get("removalXS") or [1])
    return ffn.nuclearData.NuclearDataZone(
        str(zone.get("name") or "zone0"),
        fuelFraction=_finite_float(zone.get("fuelFraction"), 0.4),
        removalXS=_number_list(zone.get("removalXS"), [5.0082]),
        nuFissionXS=_number_list(zone.get("nuFissionXS"), [5.5675]),
        powerXS=_number_list(zone.get("powerXS"), [1.0]),
        scatteringMatrixP0=_matrix(zone.get("scatteringMatrixP0"), group_count),
        discFactor=_number_list(zone.get("discFactor"), [1.0]),
        chiPrompt=_number_list(zone.get("chiPrompt"), [1.0]),
        chiDelayed=_number_list(zone.get("chiDelayed"), [1.0]),
        inverseVelocity=_number_list(zone.get("inverseVelocity"), [7.1e-08]),
        diffusionCoefficient=_number_list(zone.get("diffusionCoefficient"), [0.1275]),
        integralFlux=_number_list(zone.get("integralFlux"), [1.0]),
        decayConstant=_number_list(
            zone.get("decayConstant"),
            [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
        ),
        delayedFraction=_number_list(
            zone.get("delayedFraction"),
            [7.2315e-05, 0.000609661, 0.000471181, 0.00118907, 0.000445487, 9.58515e-05],
        ),
    )


def check_environment(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Probe foamForNuclear, OpenFOAM, both solvers, foamlib, MPI, and OpenMC."""
    _print_progress("Checking foamForNuclear and OpenFOAM environment")
    findings: list[dict[str, Any]] = []
    missing: list[str] = []

    ffn_available = False
    try:
        import foamForNuclear  # noqa: F401

        ffn_available = True
    except Exception as exc:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-ffn",
                f"foamForNuclear is not importable: {exc}",
                suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
            )
        )
        missing.append("foamForNuclear")

    ffn_version = _distribution_version("foamForNuclear")
    if ffn_available and ffn_version is None:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-ffn-version",
                "foamForNuclear imports but its distribution version could not be read.",
                suggestion="Install the pinned foamForNuclear v2512 distribution.",
            )
        )
    elif ffn_available and _normalize_version(ffn_version) != _normalize_version(
        TARGET_FFN_VERSION
    ):
        findings.append(
            _finding(
                "error",
                "openfoam.mismatch-ffn",
                f"foamForNuclear {ffn_version or 'unknown'} does not match the supported {TARGET_FFN_VERSION}.",
                suggestion=f"Install foamForNuclear {TARGET_FFN_VERSION}.",
            )
        )
        missing.append(f"foamForNuclear {TARGET_FFN_VERSION}")

    openfoam_version = os.environ.get("WM_PROJECT_VERSION")
    openfoam_directory = os.environ.get("WM_PROJECT_DIR")
    normalized_openfoam = _normalize_version(openfoam_version)
    openfoam_flavour = "unknown"
    if openfoam_version:
        openfoam_flavour = (
            "esi" if str(openfoam_version).strip().lower().startswith("v") else "foundation"
        )
    openfoam_available = (
        bool(openfoam_version)
        and normalized_openfoam == _normalize_version(TARGET_OPENFOAM_VERSION)
        and bool(openfoam_directory)
        and Path(openfoam_directory).is_dir()
    )
    if not openfoam_version:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-openfoam",
                "No OpenFOAM environment is active (WM_PROJECT_VERSION is unset).",
                suggestion=f"Source the ESI OpenFOAM {TARGET_OPENFOAM_VERSION} environment.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")
    elif normalized_openfoam != _normalize_version(TARGET_OPENFOAM_VERSION):
        findings.append(
            _finding(
                "error",
                "openfoam.mismatch-openfoam",
                f"OpenFOAM {openfoam_version} does not match the supported {TARGET_OPENFOAM_VERSION}.",
                suggestion=f"Use ESI OpenFOAM {TARGET_OPENFOAM_VERSION}.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")
    elif not openfoam_directory or not Path(openfoam_directory).is_dir():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-openfoam-directory",
                "WM_PROJECT_DIR is not set to an existing OpenFOAM installation.",
                suggestion=f"Source the ESI OpenFOAM {TARGET_OPENFOAM_VERSION} environment.",
            )
        )
        missing.append(f"OpenFOAM {TARGET_OPENFOAM_VERSION}")

    solver_available = shutil.which("GeN-Foam") is not None
    if not solver_available:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-solver",
                "The GeN-Foam executable is not on PATH.",
                suggestion="Source the foamForNuclear environment after building GeN-Foam.",
            )
        )
        missing.append("GeN-Foam")

    foamlib_available = _module_available("foamlib")
    foamlib_version = _distribution_version("foamlib")
    if not foamlib_available:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-foamlib",
                "foamlib is not installed in this Python environment.",
                suggestion="Install foamForNuclear with its Python dependencies.",
            )
        )
        missing.append("foamlib")

    block_mesh_available = shutil.which("blockMesh") is not None
    if openfoam_available and not block_mesh_available:
        findings.append(
            _finding(
                "error",
                "openfoam.missing-block-mesh",
                "The OpenFOAM blockMesh utility is not on PATH.",
            )
        )
        missing.append("blockMesh")

    mpi_available = shutil.which("mpirun") is not None
    decompose_par_available = shutil.which("decomposePar") is not None
    if not mpi_available:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-mpi",
                "mpirun is not on PATH; only serial runs are available.",
                suggestion="Install an MPI runtime for parallel cases.",
            )
        )
        missing.append("mpirun")
    elif openfoam_available and not decompose_par_available:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-decompose-par",
                "Parallel runs require the OpenFOAM decomposePar utility.",
            )
        )

    # OpenMC is only needed for the nuclear-data handoff; it is informational
    # here and never affects readiness or blocks a build.
    openmc_available = _module_available("openmc")
    openmc_version = _distribution_version("openmc")

    offbeat_available = shutil.which("offbeat") is not None
    ffn_compatible = ffn_available and (
        ffn_version is None
        or _normalize_version(ffn_version) == _normalize_version(TARGET_FFN_VERSION)
    )
    common_ready = (
        ffn_compatible and openfoam_available and foamlib_available and block_mesh_available
    )
    return {
        "success": True,
        "ready": common_ready and solver_available,
        "pythonCommand": sys.executable,
        "ffnAvailable": ffn_available,
        "ffnVersion": ffn_version,
        "openfoamAvailable": openfoam_available,
        "openfoamVersion": openfoam_version,
        "openfoamFlavour": openfoam_flavour,
        "solverAvailable": solver_available,
        "offbeatAvailable": offbeat_available,
        "offbeatReady": common_ready and offbeat_available,
        "mpiAvailable": mpi_available,
        "blockMeshAvailable": block_mesh_available,
        "decomposeParAvailable": decompose_par_available,
        "foamlibAvailable": foamlib_available,
        "foamlibVersion": foamlib_version,
        "openmcAvailable": openmc_available,
        "openmcVersion": openmc_version,
        "missing": missing,
        "findings": findings,
    }


def list_solvers(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return the fixed foamForNuclear solver catalog."""
    available = _module_available("foamForNuclear")
    return {
        "success": True,
        "solvers": [dict(entry, available=available) for entry in SOLVER_CATALOG],
        "findings": [],
    }


def list_tutorials(_request: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return guided, reactor, and fuel template references."""
    return {
        "success": True,
        "templates": [dict(entry) for entry in TUTORIAL_CATALOG],
        "findings": [],
    }


def build_case(request: dict[str, Any]) -> dict[str, Any]:
    """Build a fixed template case through the foamForNuclear Python API."""
    findings = _validate_build_request(request)
    if findings:
        return {
            "success": False,
            "files": [],
            "findings": findings,
            "error": findings[0]["message"],
        }

    output = str(request["outputDirectory"])
    working_directory = request.get("workingDirectory")
    if not isinstance(working_directory, str) or not working_directory:
        working_directory = None
    try:
        output_directory = _resolve_output_directory(output, working_directory)
    except ValueError as exc:
        finding = _finding(
            "error", "openfoam.invalid-output-directory", str(exc), path="outputDirectory"
        )
        return {"success": False, "files": [], "findings": [finding], "error": str(exc)}

    project_name = _resolve_project_name(str(request["projectName"]))
    project_file = output_directory / f"{project_name}{PROJECT_SUFFIX}"
    case_directory = output_directory / project_name

    if not HAS_FFN:
        finding = _finding(
            "error",
            "openfoam.missing-ffn",
            "foamForNuclear is not installed in this Python environment.",
            suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    template_id = str(request["templateId"])
    _print_progress(f"Validating {template_id} case parameters")
    state = _state_for_template(template_id, request.get("parameters"))
    state_findings = _validate_state(state)
    if state_findings:
        return {
            "success": False,
            "files": [],
            "findings": state_findings,
            "error": state_findings[0]["message"],
        }

    try:
        output_directory.mkdir(parents=True, exist_ok=True)
        case_directory.mkdir(parents=True, exist_ok=True)
        _print_progress("Building foamForNuclear model")
        _build_model(state, case_directory)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        finding = _finding(
            "error",
            "openfoam.build-failed",
            f"Could not build the {template_id} case: {exc}",
            suggestion="Check the foamForNuclear and OpenFOAM environment, then retry.",
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    log_name = _log_name(state)
    state["artifacts"] = {
        "caseDirectory": str(case_directory),
        "projectFile": str(project_file),
        "logFile": str(case_directory / log_name),
    }
    try:
        _write_json(project_file, {"version": STATE_SCHEMA_VERSION, "state": state})
    except OSError as exc:
        finding = _finding(
            "error", "openfoam.project-write-failed", f"Could not write project file: {exc}"
        )
        return {"success": False, "files": [], "findings": [finding], "error": finding["message"]}

    files = _collect_files(case_directory)
    findings = [
        _finding(
            "info",
            "openfoam.case-built",
            f"{template_id} case exported; the solver has not been run.",
            path=str(case_directory),
        )
    ]
    _print_progress(f"{template_id} case exported")
    return {
        "success": True,
        "state": state,
        "projectFile": str(project_file),
        "caseDirectory": str(case_directory),
        "files": files,
        "findings": findings,
    }


def _run_failure(**fields: Any) -> dict[str, Any]:
    """Build one failed run result with stable defaults."""
    return {
        "success": False,
        "logTail": "",
        "artifacts": [],
        **fields,
    }


def _continue_custom_case(case, state, restart):
    from ffn_fields import _owned_directory, _time, discover_field
    from openfoam_thermal import SOLVER, THERMAL_FIELDS

    if not isinstance(restart, dict):
        raise ValueError("Choose a written time to continue.")
    time_id = restart.get("timeId")
    start = _time(time_id)
    end = restart.get("endTime")
    if start is None or start <= 0 or not _is_finite_number(end) or end <= start:
        raise ValueError("Choose a written time and a later end time.")
    if state["solver"] == CHT_SOLVER:
        fields_by_region = {"fluid": THERMAL_FIELDS, "solid": ("p", "T")}
    else:
        fields_by_region = {"default": THERMAL_FIELDS if state["solver"] == SOLVER else ("U", "p")}
    folders = [case]
    if not _owned_directory(case / time_id):
        folders = [case / f"processor{rank}" for rank in range(state.get("processes", 1))]
    missing = [
        name
        for region, fields in fields_by_region.items()
        for name in fields
        if any(discover_field(folder, region, time_id, name) is None for folder in folders)
    ]
    if missing:
        raise ValueError("The written time is missing restart fields: " + ", ".join(missing))
    if state["solver"] == SOLVER:
        for folder in folders:
            shutil.copyfile(folder / "0/qDot", folder / time_id / "qDot")
    control = case / "system/controlDict"
    content = control.read_text(encoding="utf-8")
    duration = end - start
    for name, value in (
        ("startTime", time_id),
        ("endTime", end),
        ("deltaT", min(state["deltaT"], duration)),
        ("writeInterval", min(state["writeInterval"], duration)),
    ):
        content, count = re.subn(rf"(?m)^({name}\s+)[^;]+;", rf"\g<1>{value};", content)
        if count != 1:
            raise ValueError(f"The stored controlDict requires exactly one {name} entry.")
    control.write_text(content, encoding="utf-8")


def _runtime_version(value: Any) -> str | None:
    """Return a path-free version token, or None when the value is unsafe."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,63}", text) else None


def _runtime_observation(ffn_version: Any = None) -> dict[str, Any]:
    """Describe the OpenFOAM and Python environment of the running bridge.

    Values come from this process after the source script was applied. Missing
    values stay explicitly unavailable; no path, host, user, or raw environment
    variable is copied into the report.
    """
    version = _runtime_version(os.environ.get("WM_PROJECT_VERSION"))
    if version is not None:
        distribution = "esi" if version.lower().startswith("v") else "foundation"
        distribution_report: dict[str, Any] = {"status": "observed", "value": distribution}
        version_report: dict[str, Any] = {"status": "observed", "value": version}
    else:
        distribution_report = {"status": "unavailable", "reason": "not-reported"}
        version_report = {"status": "unavailable", "reason": "not-reported"}
    ffn = _runtime_version(ffn_version)
    return {
        "version": 1,
        "source": "bridge",
        "capturedAt": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "solverDistribution": distribution_report,
        "solverVersion": version_report,
        "pythonBridge": {
            "pythonVersion": {"status": "observed", "value": platform.python_version()},
            "ffnVersion": (
                {"status": "observed", "value": ffn}
                if ffn is not None
                else {"status": "unavailable", "reason": "not-reported"}
            ),
        },
    }


def _run_custom_project(state, project_file, emit, restart=None):
    case = project_file.parent / "case"
    solver = state.get("solver")
    if solver not in ("icoFoam", "buoyantPimpleFoam", CHT_SOLVER):
        raise ValueError("Choose a supported custom OpenFOAM solver.")
    log = case / f"log.{solver}"
    stop_follow = None
    try:
        processes = state.get("processes", 1)
        if type(processes) is not int or not 1 <= processes <= 64:
            raise ValueError("Choose an integer process count between 1 and 64.")
        if not shutil.which(solver):
            raise ValueError(f"{solver} is missing from the configured OpenFOAM runtime.")
        if emit:
            emit({"type": "start", "phase": "building"})
        checks = []
        if restart is None:
            built = build_custom_case(state, case, project_file.parent)
            checks = built.get("logs") or [built["log"]]
        else:
            _continue_custom_case(case, state, restart)
        command = [solver]
        parallel_logs = []
        regions = ["-allRegions"] if solver == CHT_SOLVER else []
        if processes > 1:
            from openfoam_custom import _command, write_decomposition

            missing = [
                tool
                for tool in ("decomposePar", "reconstructPar", "mpirun")
                if not shutil.which(tool)
            ]
            if missing:
                raise ValueError("Parallel custom runs require " + ", ".join(missing) + ".")
            write_decomposition(case, solver, processes)
            start_time = "0" if restart is None else restart["timeId"]
            if not (case / "processor0").is_dir():
                parallel_logs.append(
                    str(_command(case, "decomposePar", "-time", start_time, *regions))
                )
                if solver == "buoyantPimpleFoam" and restart is not None:
                    for rank in range(processes):
                        folder = case / f"processor{rank}"
                        (folder / "0").mkdir(exist_ok=True)
                        shutil.copyfile(folder / start_time / "qDot", folder / "0/qDot")
            command = ["mpirun", "-np", str(processes), solver, "-parallel"]
        with log.open("wb") as output:
            if emit:
                emit({"type": "start", "phase": "running"})
                stop_follow = follow_log(log, emit)
            subprocess.run(command, cwd=case, stdout=output, stderr=subprocess.STDOUT, check=True)
        if processes > 1:
            if emit:
                emit({"type": "start", "phase": "reconstructing"})
            parallel_logs.append(str(_command(case, "reconstructPar", "-newTimes", *regions)))
            for rank in range(processes):
                shutil.rmtree(case / f"processor{rank}")
        result = {
            "success": True,
            "logFile": str(log),
            "logTail": _log_tail(log),
            "artifacts": [str(log), *parallel_logs, *checks],
            "findings": [],
        }
        if solver == "buoyantPimpleFoam":
            from openfoam_custom import heated_metrics

            metrics = heated_metrics(case, state)
            if metrics:
                result["cfdMetrics"] = metrics
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        finding = _finding("error", "openfoam.custom-run-failed", str(error), path=str(case))
        result = _run_failure(findings=[finding], error=str(error), logTail=_log_tail(log))
    finally:
        if stop_follow is not None:
            stop_follow()
    if version := os.environ.get("WM_PROJECT_VERSION"):
        result["toolchain"] = {"openfoamVersion": version}
    result["runtimeObservation"] = _runtime_observation(_distribution_version("foamForNuclear"))
    if emit:
        phase = "done" if result["success"] else "run"
        emit(
            {
                "type": "done" if result["success"] else "error",
                "phase": phase,
                "result": result,
                "message": result.get("error"),
            }
        )
    return result


def _run_case(request: dict[str, Any], emit: Any | None = None) -> dict[str, Any]:
    """Run an existing `.nuke-openfoam` project, optionally emitting events."""
    project_value = request.get("projectFile")
    if not isinstance(project_value, str) or not project_value.strip():
        finding = _finding(
            "error", "openfoam.missing-project", "A project file is required.", path="projectFile"
        )
        result = _run_failure(findings=[finding], error=finding["message"])
        if emit is not None:
            emit(
                {
                    "type": "error",
                    "phase": "validate",
                    "result": result,
                    "message": finding["message"],
                }
            )
        return result

    project_file = Path(project_value).expanduser()
    if not project_file.is_absolute():
        working_directory = request.get("workingDirectory")
        base = (
            Path(working_directory).expanduser()
            if isinstance(working_directory, str) and working_directory
            else Path.cwd()
        )
        project_file = base / project_file
    project_file = project_file.resolve()
    if not project_file.is_file():
        finding = _finding(
            "error",
            "openfoam.missing-project",
            f"Project file not found: {project_file}",
            path=str(project_file),
        )
        result = _run_failure(findings=[finding], error=finding["message"])
        if emit is not None:
            emit(
                {
                    "type": "error",
                    "phase": "validate",
                    "result": result,
                    "message": finding["message"],
                }
            )
        return result

    try:
        state = _load_project(project_file)
    except Exception as exc:
        finding = _finding(
            "error", "openfoam.invalid-project", f"Could not read project file: {exc}"
        )
        result = _run_failure(findings=[finding], error=finding["message"])
        if emit is not None:
            emit(
                {
                    "type": "error",
                    "phase": "validate",
                    "result": result,
                    "message": finding["message"],
                }
            )
        return result

    if state.get("kind") == "custom":
        return _run_custom_project(state, project_file, emit, request.get("restart"))

    findings = _validate_state(state)
    processes = request.get("processes")
    if processes is not None:
        if (
            isinstance(processes, int)
            and not isinstance(processes, bool)
            and 1 <= processes <= MAX_GUIDED_PROCESSES
        ):
            state.setdefault("run", {})["processes"] = processes
        else:
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-run-processes",
                    f"Choose an integer process count between 1 and {MAX_GUIDED_PROCESSES}.",
                    path="processes",
                )
            )
    if findings:
        result = _run_failure(findings=findings, error=findings[0]["message"])
        if emit is not None:
            emit(
                {
                    "type": "error",
                    "phase": "validate",
                    "result": result,
                    "message": findings[0]["message"],
                }
            )
        return result

    if emit is not None:
        emit({"type": "start", "phase": "environment"})
    offbeat = state["solver"] == "OFFBEAT"
    solver = state["solver"]
    processes = state["run"]["processes"]
    environment = check_environment({})
    runtime_observation = _runtime_observation(environment.get("ffnVersion"))
    environment_findings = [
        finding
        for finding in environment.get("findings", [])
        if finding.get("severity") != "info"
        and not (offbeat and finding["code"] == "openfoam.missing-solver")
        and not (
            processes == 1
            and finding["code"] in ("openfoam.missing-mpi", "openfoam.missing-decompose-par")
        )
    ]
    if offbeat and not environment["offbeatAvailable"]:
        environment_findings.append(
            _finding(
                "error",
                "openfoam.missing-offbeat",
                "The OFFBEAT executable (offbeat) is not on PATH.",
                suggestion="Build OFFBEAT from foamForNuclear and put offbeat on PATH.",
            )
        )
    ready = environment["offbeatReady"] if offbeat else environment["ready"]
    parallel_ready = (
        environment["mpiAvailable"] and environment.get("decomposeParAvailable") is not False
    )
    if not ready or (processes > 1 and not parallel_ready):
        blocked = _finding(
            "error",
            "openfoam.environment-not-ready",
            f"The {solver} toolchain is not ready for a {processes}-process run. Review the environment findings.",
        )
        result = _run_failure(
            findings=[*environment_findings, blocked],
            error=blocked["message"],
            runtimeObservation=runtime_observation,
        )
        if emit is not None:
            emit(
                {
                    "type": "error",
                    "phase": "environment",
                    "result": result,
                    "message": blocked["message"],
                }
            )
        return result

    artifacts_state = state.get("artifacts") if isinstance(state.get("artifacts"), dict) else {}
    case_value = artifacts_state.get("caseDirectory")
    if isinstance(case_value, str) and case_value:
        case_directory = Path(case_value).expanduser()
        if not case_directory.is_absolute():
            case_directory = project_file.parent / case_directory
    else:
        case_directory = project_file.parent / project_file.stem
    case_directory = case_directory.resolve()
    log_file = case_directory / _log_name(state)

    close_log = None
    try:
        if emit is not None:
            emit({"type": "start", "phase": "building"})
        _print_progress("Building foamForNuclear model from project state")
        model = _build_model(state, case_directory)
        log_file.write_text("", encoding="utf-8")
        if emit is not None:
            emit({"type": "start", "phase": "running"})
            close_log = follow_log(log_file, emit)
        _print_progress(f"Running {solver}")
        import foamForNuclear as ffn

        if processes == 1:
            ffn.run(model, is_preprocessing=True)
        else:
            # FFN v2512 sends MPI output through tee without checking the solver exit status.
            ffn.run_preprocessing(model)
            with log_file.open("wb") as log:
                subprocess.run(
                    ["mpirun", "-np", str(processes), model.settings.application, "-parallel"],
                    cwd=case_directory,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    check=True,
                )
        log_text = _read_bounded_tail(log_file, MAX_LOG_METRICS_BYTES)
        if not log_text.strip():
            raise RuntimeError(f"{solver} did not write its solver log.")
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        log_tail = _log_tail(log_file)
        finding = _finding(
            "error",
            "openfoam.run-failed",
            f"{solver} did not complete: {exc}",
            suggestion="Inspect the solver log and the environment check findings.",
            path=str(log_file) if log_file.exists() else str(case_directory),
        )
        result = _run_failure(
            logFile=str(log_file) if log_file.exists() else None,
            logTail=log_tail,
            artifacts=_collect_artifacts(case_directory),
            findings=[*environment_findings, finding],
            error=finding["message"],
            runtimeObservation=runtime_observation,
        )
        if emit is not None:
            emit({"type": "error", "phase": "run", "result": result, "message": finding["message"]})
        return result
    finally:
        if close_log is not None:
            close_log()

    metrics = _solver_log_metrics(log_text, case_directory, log_file, offbeat, environment_findings)
    _print_progress(f"{solver} run completed")
    result = {
        "success": True,
        **metrics,
        "toolchain": {key: environment.get(key) for key in ("ffnVersion", "openfoamVersion")},
        "runtimeObservation": runtime_observation,
        "logFile": str(log_file),
        "logTail": _log_tail(log_file),
        "artifacts": _collect_artifacts(case_directory),
        "findings": environment_findings,
    }
    if emit is not None:
        emit({"type": "done", "phase": "done", "result": result})
    return result


def run_case(request: dict[str, Any]) -> dict[str, Any]:
    """Run an existing `.nuke-openfoam` project (blocking compatibility path)."""
    return _run_case(request)


def run_case_stream(request: dict[str, Any], stream: Any | None = None) -> dict[str, Any]:
    """Run a project and stream bounded NDJSON events on stdout."""
    emitter = JsonLineEmitter(stream)
    emitter({"type": "start", "phase": "queued"})
    try:
        result = _run_case(request, emitter.emit)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        result = _run_failure(error=str(exc))
        emitter({"type": "error", "phase": "run", "result": result, "message": str(exc)})
    return result


def summarize_results(request: dict[str, Any]) -> dict[str, Any]:
    """Summarize an existing case directory and solver log."""
    case_value = request.get("caseDirectory")
    if not isinstance(case_value, str) or not case_value.strip():
        finding = _finding(
            "error", "openfoam.missing-case", "A case directory is required.", path="caseDirectory"
        )
        return {
            "success": False,
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }
    case_directory = Path(case_value).expanduser().resolve()
    if not case_directory.is_dir():
        finding = _finding(
            "error",
            "openfoam.missing-case",
            f"Case directory not found: {case_directory}",
            path=str(case_directory),
        )
        return {
            "success": False,
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }

    log_value = request.get("logFile")
    if isinstance(log_value, str) and log_value:
        log_file = Path(log_value).expanduser()
    elif (case_directory / GUIDED_LOG_NAME).is_file():
        log_file = case_directory / GUIDED_LOG_NAME
    else:
        log_file = case_directory / OFFBEAT_LOG_NAME
    if not log_file.is_absolute():
        log_file = case_directory / log_file
    log_file = log_file.resolve()
    if not _looks_like_openfoam_case(case_directory, log_file):
        finding = _finding(
            "error",
            "openfoam.missing-case",
            f"Case directory does not look like an OpenFOAM case: {case_directory}",
            path=str(case_directory),
        )
        return {
            "success": False,
            "artifacts": [],
            "findings": [finding],
            "error": finding["message"],
        }
    findings: list[dict[str, Any]] = []
    log_text = ""
    if log_file.is_file():
        log_text = _read_bounded_tail(log_file, MAX_LOG_METRICS_BYTES)
    else:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-log",
                f"Solver log not found: {log_file}",
                suggestion="Run the case first.",
                path=str(log_file),
            )
        )

    metrics = _solver_log_metrics(
        log_text, case_directory, log_file, log_file.name == OFFBEAT_LOG_NAME, findings
    )
    return {
        "success": True,
        **metrics,
        "artifacts": _collect_artifacts(case_directory),
        "findings": findings,
    }


def export_run_temperature(request: dict[str, Any]) -> dict[str, Any]:
    """Export the latest written FFTF coolant temperature as a native viewer artifact."""
    try:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        artifact = Path(request["artifact"]).resolve()
        if artifact.parent != case.parent or artifact.name != "coolant-temperature.vtp":
            raise ValueError("The temperature artifact must be next to the saved case.")
        import pyvista

        marker = case / "foam.foam"
        marker.touch(exist_ok=True)
        if (case / "processor0").is_dir():
            reader = pyvista.POpenFOAMReader(marker)
            reader.case_type = "decomposed"
        else:
            reader = pyvista.OpenFOAMReader(marker)
        times = [time for time in reader.time_values if math.isfinite(time) and time > 0]
        if not times:
            raise ValueError("This run has no written coolant time step.")
        time = max(times)
        reader.set_active_time_value(time)
        reader.disable_all_patch_arrays()
        reader.enable_patch_array("/fluidRegion/internalMesh")
        reader.disable_all_cell_arrays()
        reader.enable_cell_array("T")
        reader.cell_to_point_creation = False
        grid = reader.read()["fluidRegion"]["internalMesh"]
        if not grid.n_cells or "T" not in grid.cell_data:
            raise ValueError("The latest time does not contain a coolant temperature field.")
        surface = grid.extract_surface(pass_pointid=False, pass_cellid=False).triangulate()
        with tempfile.TemporaryDirectory(prefix=".temperature-", dir=artifact.parent) as staging:
            temporary = Path(staging) / artifact.name
            surface.save(temporary, binary=False)
            temporary.replace(artifact)
        return {"success": True, "time": time, "findings": []}
    except Exception as exc:
        return {
            "success": False,
            "findings": [
                _finding(
                    "error",
                    "openfoam.field-export-failed",
                    f"Could not export coolant temperature: {exc}",
                    suggestion="Use the Python environment with PyVista and a completed FFTF field write.",
                )
            ],
        }


def _solver_log_metrics(
    log_text: str,
    case_directory: Path,
    log_file: Path,
    offbeat: bool,
    findings: list[dict[str, Any]],
) -> dict[str, Any]:
    residuals = _parse_residuals(log_text)
    if offbeat:
        return {
            "fissionGasReleasePercent": _last_log_number(r"^\s*fgr%\s+([-+0-9.eE]+)", log_text),
            "residuals": residuals,
        }
    keff = _parse_keff(log_text)
    if keff is None:
        keff = _read_reactor_state(case_directory)
    if keff is None:
        findings.append(
            _finding(
                "warning",
                "openfoam.missing-keff",
                "No k-eff was found in the log or reactor state.",
                path=str(log_file),
            )
        )
    return {"keff": keff, "power": _parse_power(log_text), "residuals": residuals}


class _ClosedSummaryFile:
    """No-op HDF5 handle for a summary synthesized from an OpenMC model."""

    def close(self) -> None:
        """Match the h5py file interface used by StatePoint.close()."""


class _HandoffError(Exception):
    """Structured handoff failure with a finding code and field path."""

    def __init__(
        self,
        code: str,
        message: str,
        suggestion: str | None = None,
        path: str | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.suggestion = suggestion
        self.path = path


def _validate_nuclear_provenance(provenance: Any) -> list[dict[str, Any]]:
    """Validate optional OpenMC provenance paths on a nuclear-data state."""
    findings: list[dict[str, Any]] = []
    if not isinstance(provenance, dict):
        return [
            _finding(
                "error",
                "openfoam.invalid-nuclear-data",
                "Nuclear-data provenance must be an object.",
                path="nuclearData.provenance",
            )
        ]
    if provenance.get("source") != "openmc":
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-nuclear-data",
                "Nuclear-data provenance source must be 'openmc'.",
                path="nuclearData.provenance.source",
            )
        )
    for key in ("statepointPath", "modelDirectory", "stateName"):
        value = provenance.get(key)
        if not isinstance(value, str) or not value.strip():
            findings.append(
                _finding(
                    "error",
                    "openfoam.invalid-nuclear-data",
                    f"Nuclear-data provenance {key} must be a non-empty path or name.",
                    path=f"nuclearData.provenance.{key}",
                )
            )
    return findings


def _validate_openmc_handoff_request(request: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate the handoff request before project and dependency checks."""
    findings: list[dict[str, Any]] = []

    def invalid(message: str, path: str, suggestion: str | None = None) -> None:
        findings.append(
            _finding(
                "error",
                "openfoam.invalid-openmc-request",
                message,
                suggestion=suggestion,
                path=path,
            )
        )

    project = request.get("projectFile")
    if not isinstance(project, str) or not project.strip():
        findings.append(
            _finding(
                "error",
                "openfoam.missing-project",
                "A project file is required.",
                path="projectFile",
            )
        )

    statepoint = request.get("statepointPath")
    if not isinstance(statepoint, str) or not statepoint.strip():
        invalid(
            "An OpenMC statepoint file is required.",
            "statepointPath",
            "Point to the statepoint.h5 written by the OpenMC run.",
        )

    model_directory = request.get("modelDirectory")
    if not isinstance(model_directory, str) or not model_directory.strip():
        invalid(
            "An OpenMC model directory is required.",
            "modelDirectory",
            "Point to model.xml or the directory holding the OpenMC XML files.",
        )

    energy_groups = request.get("energyGroups")
    if not isinstance(energy_groups, list) or len(energy_groups) < MIN_ENERGY_GROUP_EDGES:
        invalid(
            "At least two energy group edges are required.",
            "energyGroups",
            "Provide the OpenMC energy group structure in eV.",
        )
    elif not all(_is_finite_number(edge) for edge in energy_groups):
        invalid("Energy group edges must be finite numbers.", "energyGroups")
    elif any(
        not later > earlier
        for earlier, later in zip(energy_groups, energy_groups[1:], strict=False)
    ):
        invalid("Energy group edges must be strictly increasing.", "energyGroups")

    delayed_groups = request.get("delayedGroups")
    if not isinstance(delayed_groups, list) or not delayed_groups:
        invalid(
            "At least one delayed neutron group is required.",
            "delayedGroups",
            "Use the delayed group indices from the OpenMC tallies, for example 1 through 6.",
        )
    else:
        seen: set[int] = set()
        for index, group in enumerate(delayed_groups):
            if not isinstance(group, int) or isinstance(group, bool) or group <= 0:
                invalid(
                    "Delayed groups must be positive integers.",
                    f"delayedGroups[{index}]",
                )
                break
            if group in seen:
                invalid(
                    f"Delayed group {group} is selected more than once.",
                    f"delayedGroups[{index}]",
                )
                break
            seen.add(group)

    zones = request.get("zones")
    if not isinstance(zones, list) or not zones:
        invalid(
            "At least one OpenMC domain selection is required.",
            "zones",
            "Select a cell, material, or universe for each foamForNuclear zone.",
        )
    else:
        zone_names: set[str] = set()
        for index, zone in enumerate(zones):
            path = f"zones[{index}]"
            if not isinstance(zone, dict):
                invalid("Zone selection must be an object.", path)
                continue
            domain = zone.get("domain")
            if not isinstance(domain, str) or not domain.strip():
                invalid("An OpenMC domain name is required.", f"{path}.domain")
            domain_type = zone.get("domainType")
            if domain_type is not None and domain_type not in OPENMC_DOMAIN_TYPES:
                invalid(
                    "domainType must be cell, material, or universe.",
                    f"{path}.domainType",
                )
            zone_name = zone.get("zone")
            if not isinstance(zone_name, str) or not zone_name.strip():
                invalid("A foamForNuclear zone name is required.", f"{path}.zone")
            elif zone_name in zone_names:
                invalid(f"Duplicate zone '{zone_name}'.", f"{path}.zone")
            else:
                zone_names.add(zone_name)
            fuel_fraction = zone.get("fuelFraction")
            if not _is_finite_number(fuel_fraction) or fuel_fraction < 0 or fuel_fraction > 1:
                invalid(
                    "Fuel fraction must be between 0 and 1.",
                    f"{path}.fuelFraction",
                )

    state_name = request.get("stateName")
    if state_name is not None and (not isinstance(state_name, str) or not state_name.strip()):
        invalid("stateName must be a non-empty string.", "stateName")

    scattering_order = request.get("scatteringMatrixNumber")
    if scattering_order is not None and (
        not isinstance(scattering_order, int)
        or isinstance(scattering_order, bool)
        or scattering_order < 1
        or scattering_order > MAX_SCATTERING_ORDER
    ):
        invalid(
            f"scatteringMatrixNumber must be an integer from 1 to {MAX_SCATTERING_ORDER}.",
            "scatteringMatrixNumber",
        )

    is_prompt = request.get("isPrompt")
    if is_prompt is not None and not isinstance(is_prompt, bool):
        invalid("isPrompt must be a boolean.", "isPrompt")

    return findings


def _resolve_request_path(value: str, working_directory: Any) -> Path:
    """Resolve a request path against the workspace when it is relative."""
    path = Path(value).expanduser()
    if not path.is_absolute():
        base = (
            Path(working_directory).expanduser()
            if isinstance(working_directory, str) and working_directory
            else Path.cwd()
        )
        path = base / path
    return path.resolve()


def _load_openmc_model_file(openmc: Any, model_xml: Path) -> Any:
    """Read model.xml and report a structured model failure."""
    try:
        return openmc.Model.from_model_xml(str(model_xml))
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read OpenMC model {model_xml}: {exc}",
            suggestion="Re-export the model XML that generated the statepoint.",
            path="modelDirectory",
        ) from exc


def _load_openmc_model(openmc: Any, model_path: Path) -> Any:
    """Load an OpenMC model from model.xml or the legacy XML set."""
    if model_path.is_file():
        return _load_openmc_model_file(openmc, model_path)
    if not model_path.is_dir():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"OpenMC model not found: {model_path}",
            suggestion="Point modelDirectory at model.xml or the exported OpenMC XML files.",
            path="modelDirectory",
        )
    model_xml = model_path / "model.xml"
    if model_xml.is_file():
        return _load_openmc_model_file(openmc, model_xml)
    geometry_xml = model_path / "geometry.xml"
    materials_xml = model_path / "materials.xml"
    settings_xml = model_path / "settings.xml"
    if not geometry_xml.is_file() or not materials_xml.is_file() or not settings_xml.is_file():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"No OpenMC model XML found in {model_path}. Expected model.xml or geometry.xml, materials.xml, and settings.xml.",
            suggestion="Export the model with openmc.Model.export_to_model_xml() or export_to_xml().",
            path="modelDirectory",
        )
    try:
        return openmc.Model.from_xml(
            geometry=str(geometry_xml),
            materials=str(materials_xml),
            settings=str(settings_xml),
            tallies=str(model_path / "tallies.xml"),
            plots=str(model_path / "plots.xml"),
        )
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read the OpenMC model XML in {model_path}: {exc}",
            suggestion="Re-export the model XML that generated the statepoint.",
            path="modelDirectory",
        ) from exc


def _load_openmc_statepoint(openmc: Any, statepoint_path: Path) -> Any:
    """Read an OpenMC statepoint with a structured failure."""
    try:
        return openmc.StatePoint(str(statepoint_path))
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-read-failed",
            f"Could not read OpenMC statepoint {statepoint_path}: {exc}",
            suggestion="Check that the file is an OpenMC statepoint with multi-group tallies.",
            path="statepointPath",
        ) from exc


def _link_openmc_summary(
    openmc: Any,
    statepoint: Any,
    model: Any,
    statepoint_path: Path,
    model_path: Path,
) -> list[dict[str, Any]]:
    """Link the statepoint to summary metadata so OpenMC MGXS can resolve domains.

    A run normally writes summary.h5 next to the statepoint. When only the
    statepoint and model XML survive, the model geometry is used as the summary
    because MGXS only needs the cell, material, and universe lookups.
    """
    if getattr(statepoint, "summary", None) is not None:
        return []
    candidates = [statepoint_path.with_name("summary.h5")]
    if model_path.is_dir():
        candidates.append(model_path / "summary.h5")
    else:
        candidates.append(model_path.parent / "summary.h5")
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            statepoint.link_with_summary(openmc.Summary(str(candidate)))
            return []
        except Exception:
            continue
    try:
        summary = object.__new__(openmc.Summary)
        summary._geometry = model.geometry
        summary._materials = model.materials
        try:
            model.geometry.determine_paths()
        except Exception:
            pass
        materials = {material.id: material for material in model.materials}
        for material in model.geometry.get_all_materials().values():
            materials.setdefault(material.id, material)
        summary._fast_cells = {cell.id: cell for cell in model.geometry.get_all_cells().values()}
        summary._fast_universes = {
            universe.id: universe for universe in model.geometry.get_all_universes().values()
        }
        summary._fast_materials = materials
        summary._f = _ClosedSummaryFile()
        statepoint.link_with_summary(summary)
    except Exception as exc:
        return [
            _finding(
                "warning",
                "openfoam.openmc-tallies",
                f"Statepoint could not be linked to the OpenMC model geometry: {exc}",
                suggestion="Keep summary.h5 next to the statepoint or re-export the model XML.",
                path=str(statepoint_path),
            )
        ]
    return [
        _finding(
            "info",
            "openfoam.openmc-summary",
            "The statepoint has no usable linked summary.h5; domains were matched from the provided OpenMC model.",
            path=str(statepoint_path),
        )
    ]


def _openmc_domains(model: Any, domain_type: str) -> list[Any]:
    """Return named cells, materials, or universes from the model."""
    geometry = model.geometry
    if domain_type == "cell":
        return list(geometry.get_all_cells().values())
    if domain_type == "material":
        return list(geometry.get_all_materials().values())
    return list(geometry.get_all_universes().values())


def _matching_domains(model: Any, domain_type: str, name: str) -> list[Any]:
    """Find model entities of one kind with an exact name match."""
    return [
        entity
        for entity in _openmc_domains(model, domain_type)
        if getattr(entity, "name", None) == name
    ]


def _resolve_openmc_domains(model: Any, zones: list[Any]) -> list[tuple[dict[str, Any], Any]]:
    """Resolve selected domain names, refusing ambiguous matches."""
    resolved: list[tuple[dict[str, Any], Any]] = []
    for index, selection in enumerate(zones):
        name = str(selection["domain"]).strip()
        requested_type = selection.get("domainType")
        path = f"zones[{index}].domain"
        if requested_type is not None:
            matches = _matching_domains(model, requested_type, name)
            if not matches:
                raise _HandoffError(
                    "openfoam.openmc-model",
                    f"OpenMC {requested_type} '{name}' was not found in the model.",
                    suggestion="Use a name present in the exported OpenMC model or change domainType.",
                    path=path,
                )
            if len(matches) > 1:
                raise _HandoffError(
                    "openfoam.openmc-model",
                    f"OpenMC {requested_type} '{name}' is ambiguous: {len(matches)} entities share that name.",
                    suggestion="Rename the entity or select a unique domain.",
                    path=path,
                )
            resolved.append((selection, matches[0]))
            continue
        matches_by_type = {
            domain_type: _matching_domains(model, domain_type, name)
            for domain_type in OPENMC_DOMAIN_TYPES
        }
        kinds = [kind for kind, matches in matches_by_type.items() if matches]
        if not kinds:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC domain '{name}' was not found as a cell, material, or universe.",
                suggestion="Use a name present in the exported OpenMC model.",
                path=path,
            )
        if len(kinds) > 1:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC domain '{name}' matches {', '.join(kinds)}; set domainType to disambiguate.",
                suggestion="Set domainType to cell, material, or universe.",
                path=path,
            )
        matches = matches_by_type[kinds[0]]
        if len(matches) > 1:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"OpenMC {kinds[0]} '{name}' is ambiguous: {len(matches)} entities share that name.",
                suggestion="Rename the entity or select a unique domain.",
                path=path,
            )
        resolved.append((selection, matches[0]))
    return resolved


def _handoff_float_list(
    value: Any, label: str, path: str, expected: int | None = None
) -> list[float]:
    """Convert an FFN list-like object into finite JSON floats."""
    try:
        entries = list(value)
    except TypeError as exc:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced a non-numeric {label}.",
            path=path,
        ) from exc
    if expected is not None and len(entries) != expected:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced {len(entries)} {label} value(s); expected {expected}.",
            path=path,
        )
    numbers: list[float] = []
    for entry in entries:
        if not _is_finite_number(entry):
            raise _HandoffError(
                "openfoam.openmc-tallies",
                f"OpenMC produced a non-finite {label} value.",
                suggestion="Check that the OpenMC tallies scored every selected energy group.",
                path=path,
            )
        numbers.append(float(entry))
    return numbers


def _handoff_matrix(value: Any, group_count: int, path: str) -> list[list[float]]:
    """Convert an FFN matrix into a finite square JSON matrix."""
    try:
        rows = [list(row) for row in value]
    except TypeError as exc:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            "OpenMC produced a non-numeric scatteringMatrixP0.",
            path=path,
        ) from exc
    if len(rows) != group_count or any(len(row) != group_count for row in rows):
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC produced a scatteringMatrixP0 that is not {group_count}x{group_count}.",
            path=path,
        )
    matrix: list[list[float]] = []
    for row in rows:
        values: list[float] = []
        for entry in row:
            if not _is_finite_number(entry):
                raise _HandoffError(
                    "openfoam.openmc-tallies",
                    "OpenMC produced a non-finite scatteringMatrixP0 value.",
                    suggestion="Check that the OpenMC tallies scored every selected energy group.",
                    path=path,
                )
            values.append(float(entry))
        matrix.append(values)
    return matrix


def _serialize_openmc_zone(zone: Any, index: int) -> dict[str, Any]:
    """Serialize one FFN NuclearDataZone into the project schema."""
    path = f"nuclearData.zones[{index}]"
    name = getattr(zone, "name", None)
    if not isinstance(name, str) or not name.strip():
        raise _HandoffError(
            "openfoam.openmc-tallies", "OpenMC zone has no name.", path=f"{path}.name"
        )
    fuel_fraction = getattr(zone, "fuelFraction", None)
    if not _is_finite_number(fuel_fraction) or fuel_fraction < 0 or fuel_fraction > 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' produced an invalid fuel fraction.",
            path=f"{path}.fuelFraction",
        )
    group_count = len(zone.inverseVelocity)
    if group_count < 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' has no energy groups.",
            path=f"{path}.inverseVelocity",
        )
    serialized: dict[str, Any] = {
        "name": name,
        "fuelFraction": float(fuel_fraction),
    }
    for key in GROUP_VECTOR_KEYS:
        serialized[key] = _handoff_float_list(
            getattr(zone, key), key, f"{path}.{key}", expected=group_count
        )
    serialized["scatteringMatrixP0"] = _handoff_matrix(
        zone.scatteringMatrixP0, group_count, f"{path}.scatteringMatrixP0"
    )
    delayed_count = len(zone.decayConstant)
    if delayed_count < 1:
        raise _HandoffError(
            "openfoam.openmc-tallies",
            f"OpenMC zone '{name}' has no delayed neutron groups.",
            path=f"{path}.decayConstant",
        )
    serialized["decayConstant"] = _handoff_float_list(
        zone.decayConstant, "decayConstant", f"{path}.decayConstant", expected=delayed_count
    )
    serialized["delayedFraction"] = _handoff_float_list(
        zone.delayedFraction,
        "delayedFraction",
        f"{path}.delayedFraction",
        expected=delayed_count,
    )
    # Keep the canonical key order used by the project schema.
    ordered = {
        "name": serialized["name"],
        "fuelFraction": serialized["fuelFraction"],
        **{key: serialized[key] for key in GROUP_VECTOR_KEYS},
        "scatteringMatrixP0": serialized["scatteringMatrixP0"],
        "decayConstant": serialized["decayConstant"],
        "delayedFraction": serialized["delayedFraction"],
    }
    return ordered


def _range_summary(values: list[float]) -> dict[str, float] | None:
    """Return min, max, and mean for a non-empty finite vector."""
    if not values:
        return None
    return {
        "min": min(values),
        "max": max(values),
        "mean": sum(values) / len(values),
    }


def _summarize_openmc_zone(zone: dict[str, Any]) -> dict[str, Any]:
    """Build the preview summary for one serialized zone."""
    summary: dict[str, Any] = {
        "zone": zone["name"],
        "fuelFraction": zone["fuelFraction"],
        "energyGroups": len(zone["removalXS"]),
        "precGroups": len(zone["decayConstant"]),
    }
    for key in ("removalXS", "nuFissionXS", "diffusionCoefficient"):
        values = _range_summary(zone[key])
        if values is not None:
            summary[key] = values
    return summary


def _is_nuclear_data_finding(finding: dict[str, Any]) -> bool:
    """True for a validation finding owned by the nuclear-data section."""
    path = finding.get("path")
    if isinstance(path, str) and path.startswith("nuclearData"):
        return True
    return finding.get("code") in (
        "openfoam.missing-nuclear-data",
        "openfoam.invalid-nuclear-data",
        "openfoam.duplicate-nuclear-zone",
    )


def _openmc_handoff_failure(
    findings: list[dict[str, Any]], error: str, *, apply_changes: bool
) -> dict[str, Any]:
    """Build a handoff failure result for preview or apply."""
    result: dict[str, Any] = {
        "success": False,
        "zones": [],
        "findings": findings,
        "error": error,
    }
    if apply_changes:
        result["changedPaths"] = []
    return result


def _openmc_handoff(request: dict[str, Any], *, apply_changes: bool) -> dict[str, Any]:
    """Convert selected OpenMC domains into FFN nuclear data."""
    findings = _validate_openmc_handoff_request(request)
    if findings:
        return _openmc_handoff_failure(
            findings, findings[0]["message"], apply_changes=apply_changes
        )

    working_directory = request.get("workingDirectory")
    project_file = _resolve_request_path(str(request["projectFile"]), working_directory)
    statepoint_path = _resolve_request_path(str(request["statepointPath"]), working_directory)
    model_path = _resolve_request_path(str(request["modelDirectory"]), working_directory)

    if not project_file.is_file():
        finding = _finding(
            "error",
            "openfoam.missing-project",
            f"Project file not found: {project_file}",
            suggestion="Build the guided case first.",
            path=str(project_file),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)
    if not statepoint_path.is_file():
        finding = _finding(
            "error",
            "openfoam.openmc-read-failed",
            f"OpenMC statepoint not found: {statepoint_path}",
            suggestion="Point statepointPath at the OpenMC statepoint.h5.",
            path=str(statepoint_path),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)
    if not model_path.exists():
        finding = _finding(
            "error",
            "openfoam.openmc-model",
            f"OpenMC model path not found: {model_path}",
            suggestion="Point modelDirectory at model.xml or the exported OpenMC XML files.",
            path=str(model_path),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    try:
        state = _load_project(project_file)
    except Exception as exc:
        finding = _finding(
            "error",
            "openfoam.invalid-project",
            f"Could not read project file: {exc}",
            path=str(project_file),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    state_findings = [
        finding for finding in _validate_state(state) if not _is_nuclear_data_finding(finding)
    ]
    if state_findings:
        return _openmc_handoff_failure(
            state_findings, state_findings[0]["message"], apply_changes=apply_changes
        )

    missing: list[dict[str, Any]] = []
    if not _module_available("foamForNuclear"):
        missing.append(
            _finding(
                "error",
                "openfoam.missing-ffn",
                "foamForNuclear is not installed in this Python environment.",
                suggestion="Install foamForNuclear v2512 from its source tree (pip install ./pythonapi).",
            )
        )
    if not _module_available("openmc"):
        missing.append(
            _finding(
                "error",
                "openfoam.missing-openmc",
                "OpenMC is not installed in this Python environment.",
                suggestion="Install OpenMC in the selected environment to read statepoints.",
            )
        )
    if missing:
        return _openmc_handoff_failure(missing, missing[0]["message"], apply_changes=apply_changes)

    try:
        import foamForNuclear as ffn
        import openmc
    except Exception as exc:
        module = getattr(exc, "name", "") or ""
        code = "openfoam.missing-openmc" if "openmc" in module else "openfoam.missing-ffn"
        finding = _finding(
            "error",
            code,
            f"Could not import the OpenMC handoff runtime: {exc}",
            suggestion="Check the selected environment's OpenMC and foamForNuclear installs.",
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    statepoint = None
    try:
        _print_progress(f"Loading OpenMC model from {model_path}")
        model = _load_openmc_model(openmc, model_path)
        _print_progress(f"Reading OpenMC statepoint {statepoint_path}")
        statepoint = _load_openmc_statepoint(openmc, statepoint_path)
        findings.extend(
            _link_openmc_summary(openmc, statepoint, model, statepoint_path, model_path)
        )

        resolved = _resolve_openmc_domains(model, request["zones"])
        _print_progress(f"Converting {len(resolved)} OpenMC domain(s) to FFN nuclear data")
        state_name = str(request.get("stateName") or OPENMC_DEFAULT_STATE_NAME)
        energy_groups = openmc.mgxs.EnergyGroups([float(edge) for edge in request["energyGroups"]])
        delayed_groups = [int(group) for group in request["delayedGroups"]]
        options: dict[str, Any] = {}
        try:
            parameters = inspect.signature(
                ffn.nuclearData.NuclearDataZone.read_from_openmc
            ).parameters
        except (TypeError, ValueError):
            parameters = {}
        if "scatteringMatrixNumber" in parameters:
            options["scatteringMatrixNumber"] = int(
                request.get("scatteringMatrixNumber") or MAX_SCATTERING_ORDER
            )
        if "isPrompt" in parameters:
            options["isPrompt"] = bool(request.get("isPrompt", False))

        ffn_state = ffn.nuclearData.NuclearDataState(name=state_name)
        used_scattering_fallback = False
        for index, (selection, domain) in enumerate(resolved):
            zone_name = str(selection["zone"])
            zone = ffn.nuclearData.NuclearDataZone(
                name=zone_name,
                fuelFraction=float(selection["fuelFraction"]),
            )
            zone_options = dict(options)
            try:
                zone.read_from_openmc(
                    str(statepoint_path),
                    domain=domain,
                    energyGroups=energy_groups,
                    delayedGroups=delayed_groups,
                    rootDomain=model.geometry.root_universe,
                    openmcStatepointFile=statepoint,
                    **zone_options,
                )
            except Exception as exc:
                # The pinned FFN reader always builds P0-P5 from the full
                # scattering tallies; retry at the supported order so a lower
                # request still produces the P0 matrix stored by the project.
                requested_order = zone_options.get("scatteringMatrixNumber")
                if isinstance(requested_order, int) and requested_order < MAX_SCATTERING_ORDER:
                    zone_options["scatteringMatrixNumber"] = MAX_SCATTERING_ORDER
                    try:
                        zone.read_from_openmc(
                            str(statepoint_path),
                            domain=domain,
                            energyGroups=energy_groups,
                            delayedGroups=delayed_groups,
                            rootDomain=model.geometry.root_universe,
                            openmcStatepointFile=statepoint,
                            **zone_options,
                        )
                        used_scattering_fallback = True
                    except Exception as retry_exc:
                        raise _HandoffError(
                            "openfoam.openmc-tallies",
                            f"OpenMC tallies for zone '{zone_name}' could not be read: {retry_exc}",
                            suggestion=(
                                "Run OpenMC with the foamForNuclear multi-group tallies, keep "
                                "scatteringMatrixNumber at 6 for the pinned FFN API, and match "
                                "isPrompt to how the tallies were generated."
                            ),
                            path=f"zones[{index}].zone",
                        ) from retry_exc
                else:
                    raise _HandoffError(
                        "openfoam.openmc-tallies",
                        f"OpenMC tallies for zone '{zone_name}' could not be read: {exc}",
                        suggestion=(
                            "Run OpenMC with the foamForNuclear multi-group tallies, keep "
                            "scatteringMatrixNumber at 6 for the pinned FFN API, and match "
                            "isPrompt to how the tallies were generated."
                        ),
                        path=f"zones[{index}].zone",
                    ) from exc
            ffn_state.add_zone(zone)
        if used_scattering_fallback:
            findings.append(
                _finding(
                    "info",
                    "openfoam.openmc-scattering-order",
                    "The pinned foamForNuclear reader always computes P0-P5; the handoff used the full scattering order and stored the P0 matrix.",
                    path="scatteringMatrixNumber",
                )
            )

        zones = [_serialize_openmc_zone(zone, index) for index, zone in enumerate(ffn_state.zones)]
        summaries = [_summarize_openmc_zone(zone) for zone in zones]
    except _HandoffError as exc:
        finding = _finding("error", exc.code, str(exc), suggestion=exc.suggestion, path=exc.path)
        return _openmc_handoff_failure(
            [*findings, finding], finding["message"], apply_changes=apply_changes
        )
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        finding = _finding(
            "error",
            "openfoam.openmc-read-failed",
            f"OpenMC handoff failed: {exc}",
            suggestion="Check the OpenMC model, statepoint, and multi-group tallies.",
            path=str(statepoint_path),
        )
        return _openmc_handoff_failure(
            [*findings, finding], finding["message"], apply_changes=apply_changes
        )
    finally:
        close = getattr(statepoint, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                pass

    if not apply_changes:
        findings.append(
            _finding(
                "info",
                "openfoam.openmc-handoff-preview",
                f"Converted {len(summaries)} OpenMC domain(s).",
                path=str(project_file),
            )
        )
        return {
            "success": True,
            "stateName": state_name,
            "energyGroups": [float(edge) for edge in request["energyGroups"]],
            "precGroups": [int(group) for group in request["delayedGroups"]],
            "zones": summaries,
            "findings": findings,
        }

    nuclear_data = state.get("nuclearData")
    if not isinstance(nuclear_data, dict):
        nuclear_data = {}
    nuclear_data["stateName"] = state_name
    nuclear_data["zones"] = zones
    nuclear_data["provenance"] = {
        "source": "openmc",
        "statepointPath": str(statepoint_path),
        "modelDirectory": str(model_path),
        "stateName": state_name,
    }
    state["nuclearData"] = nuclear_data
    metadata = state.get("metadata")
    if isinstance(metadata, dict):
        metadata["modified"] = _now()

    post_findings = _validate_state(state)
    if post_findings:
        return _openmc_handoff_failure(
            [*findings, *post_findings],
            post_findings[0]["message"],
            apply_changes=apply_changes,
        )

    patched_project = project_file.with_name(f"{project_file.stem}.openmc{PROJECT_SUFFIX}")
    try:
        _write_json(patched_project, {"version": STATE_SCHEMA_VERSION, "state": state})
    except OSError as exc:
        finding = _finding(
            "error",
            "openfoam.project-write-failed",
            f"Could not write patched project file: {exc}",
            path=str(patched_project),
        )
        return _openmc_handoff_failure([finding], finding["message"], apply_changes=apply_changes)

    findings.append(
        _finding(
            "info",
            "openfoam.openmc-handoff-applied",
            f"Wrote OpenMC-derived nuclear data to {patched_project}.",
            path=str(patched_project),
        )
    )
    _print_progress(f"Wrote patched project {patched_project}")
    return {
        "success": True,
        "state": state,
        "projectFile": str(project_file),
        "patchedProjectFile": str(patched_project),
        "zones": summaries,
        "findings": findings,
        "changedPaths": [str(patched_project)],
    }


def preview_openmc_nuclear_data(request: dict[str, Any]) -> dict[str, Any]:
    """Preview an OpenMC statepoint to FFN nuclear-data handoff."""
    return _openmc_handoff(request, apply_changes=False)


def apply_openmc_nuclear_data(request: dict[str, Any]) -> dict[str, Any]:
    """Apply the handoff to a patched `.nuke-openfoam` copy."""
    return _openmc_handoff(request, apply_changes=True)


def _last_log_number(pattern: str, text: str) -> float | None:
    """Read the last matching finite scalar from a solver log."""
    matches = re.findall(pattern, text, re.MULTILINE)
    if not matches:
        return None
    try:
        value = float(matches[-1])
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _parse_keff(text: str) -> float | None:
    """Extract the last k-eff value from a solver log."""
    return _last_log_number(r"keff_?\s*=\s*([-+0-9.eE]+)", text)


def _parse_power(text: str) -> float | None:
    """Extract the last power value from a solver log."""
    return _last_log_number(r"(?<![\w.])power\s*=\s*([-+0-9.eE]+)", text)


def _parse_residuals(text: str) -> list[dict[str, Any]]:
    """Extract the latest initial residual per equation label."""
    matches = re.findall(r"Solving for\s+([^,\n]+),\s*Initial residual\s*=\s*([-+0-9.eE]+)", text)
    latest: dict[str, float] = {}
    for label, value in matches:
        try:
            number = float(value)
        except ValueError:
            continue
        if math.isfinite(number):
            latest[label.strip()] = number
    return [{"label": label, "value": value} for label, value in latest.items()]


def _read_bounded_tail(path: Path, max_bytes: int) -> str:
    """Read at most the trailing ``max_bytes`` of a text file.

    A partially severed first line is dropped when the read starts inside the
    file. Metric extraction uses last-match semantics, so a bounded tail
    preserves results without loading an arbitrarily large solver log.
    """
    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            if size > max_bytes:
                handle.seek(size - max_bytes)
                text = handle.read(max_bytes).decode("utf-8", errors="ignore")
                newline = text.find("\n")
                if newline != -1:
                    text = text[newline + 1 :]
            else:
                text = handle.read().decode("utf-8", errors="ignore")
    except OSError:
        return ""
    return text


def _log_tail(path: Path, max_lines: int = 80) -> str:
    """Read the trailing solver log lines from a bounded tail read."""
    if max_lines <= 0 or not path.is_file():
        return ""
    lines = _read_bounded_tail(path, MAX_LOG_TAIL_BYTES).splitlines()
    return "\n".join(lines[-max_lines:])


def _read_reactor_state(case_directory: Path) -> float | None:
    """Read k-eff from the latest `uniform/reactorState` file."""
    if not case_directory.is_dir():
        return None
    candidates = sorted(
        case_directory.rglob("uniform/reactorState"), key=lambda path: path.stat().st_mtime
    )
    for candidate in reversed(candidates):
        try:
            text = candidate.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        match = re.search(r"\bkeff\s+([-+0-9.eE]+)\s*;", text)
        if match:
            try:
                return float(match.group(1))
            except ValueError:
                continue
    return None


def _collect_files(case_directory: Path) -> list[str]:
    """List generated case files (bounded)."""
    files: list[str] = []
    for path in sorted(case_directory.rglob("*")):
        if path.is_file():
            files.append(str(path))
            if len(files) >= 500:
                break
    return files


def _bounded_case_files(case_directory: Path) -> list[Path]:
    """Collect regular case files within a bounded depth and entry count.

    Symlinked directories are not followed and symlinked files are skipped, so
    listing an arbitrary tree stays cheap and local to the case directory.
    """
    files: list[Path] = []
    visited = 0
    for root, dirs, names in os.walk(case_directory):
        relative = Path(root).relative_to(case_directory)
        depth = 0 if str(relative) == "." else len(relative.parts)
        if depth >= MAX_ARTIFACT_SCAN_DEPTH:
            dirs[:] = []
            continue
        visited += len(dirs) + len(names)
        if visited > MAX_ARTIFACT_SCAN_ENTRIES:
            break
        dirs[:] = [
            name
            for name in dirs
            if not Path(root, name).is_symlink() and depth + 1 < MAX_ARTIFACT_SCAN_DEPTH
        ]
        for name in names:
            candidate = Path(root, name)
            if not candidate.is_symlink():
                files.append(candidate)
    return files


def _collect_artifacts(case_directory: Path) -> list[str]:
    """Collect case, log, reactor-state, VTK, and CSV artifacts."""
    if not case_directory.is_dir():
        return []
    artifacts: list[str] = [str(case_directory)]
    for name in (GUIDED_LOG_NAME, OFFBEAT_LOG_NAME, "foam.foam", "Allrun.prerun"):
        candidate = case_directory / name
        if candidate.exists():
            artifacts.append(str(candidate))
    files = _bounded_case_files(case_directory)
    reactor_states = sorted(
        str(candidate)
        for candidate in files
        if candidate.name == "reactorState" and candidate.parent.name == "uniform"
    )
    artifacts.extend(reactor_states)
    for suffix in (".vtk", ".csv"):
        for candidate in sorted(str(path) for path in files if path.suffix == suffix):
            artifacts.append(candidate)
            if len(artifacts) >= MAX_ARTIFACTS:
                break
        if len(artifacts) >= MAX_ARTIFACTS:
            break
    seen: set[str] = set()
    unique: list[str] = []
    for entry in artifacts:
        if entry not in seen:
            seen.add(entry)
            unique.append(entry)
    return unique[:MAX_ARTIFACTS]


def _looks_like_openfoam_case(case_directory: Path, log_file: Path) -> bool:
    """Cheap sanity check that a directory plausibly holds an OpenFOAM case."""
    if log_file.is_file():
        return True
    try:
        entries = case_directory.iterdir()
    except OSError:
        return False
    for index, entry in enumerate(entries):
        if index >= 1000:
            break
        if entry.is_dir() and not entry.is_symlink():
            if entry.name in ("constant", "system"):
                return True
            if (entry / "system").is_dir() or (entry / "constant").is_dir():
                return True
        elif entry.is_file() and entry.suffix == ".foam":
            return True
    return False


def _local_tag(tag: str) -> str:
    """Strip an XML namespace from an ElementTree tag."""
    return tag.rsplit("}", 1)[-1]


def _xml_root(path: Path) -> Any:
    """Parse one XML file with a structured error, refusing oversized inputs."""
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read OpenMC XML {path}: {exc}",
            suggestion="Re-export the OpenMC model XML.",
            path="modelDirectory",
        ) from exc
    if size > MAX_XML_BYTES:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read OpenMC XML {path}: exceeds the {MAX_XML_BYTES}-byte limit.",
            suggestion="Re-export the OpenMC model XML.",
            path="modelDirectory",
        )
    try:
        return ElementTree.parse(path).getroot()
    except (OSError, ElementTree.ParseError) as exc:
        raise _HandoffError(
            "openfoam.openmc-model",
            f"Could not read OpenMC XML {path}: {exc}",
            suggestion="Re-export the OpenMC model XML.",
            path="modelDirectory",
        ) from exc


def _openmc_material_rows(materials_root: Any) -> dict[str, dict[str, Any]]:
    """Index OpenMC materials by id with a fuel-fraction estimate."""
    fissile = {"U233", "U235", "PU239", "PU241"}
    materials: dict[str, dict[str, Any]] = {}
    for element in materials_root.iter():
        if _local_tag(element.tag) != "material":
            continue
        material_id = element.get("id") or ""
        name = element.get("name") or f"material-{material_id}"
        nuclides = {
            (child.get("name") or "").upper()
            for child in element
            if _local_tag(child.tag) == "nuclide"
        }
        has_fissile = bool(nuclides & fissile)
        materials[material_id] = {
            "domain": name,
            "domainType": "material",
            "id": material_id,
            "fissile": has_fissile,
            "fuelFraction": 1.0 if has_fissile else 0.0,
        }
    return materials


def _openmc_geometry_rows(
    geometry_root: Any, materials: dict[str, dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return cell and universe candidate rows from OpenMC geometry XML."""
    cells: list[dict[str, Any]] = []
    universes: dict[str, dict[str, Any]] = {}
    for element in geometry_root.iter():
        tag = _local_tag(element.tag)
        if tag == "cell":
            cell_id = element.get("id") or ""
            name = element.get("name") or f"cell-{cell_id}"
            material_id = element.get("material")
            fill = element.get("fill")
            material = materials.get(material_id or "")
            fuel_fraction = 0.0
            if material is not None and fill is None:
                fuel_fraction = float(material["fuelFraction"])
            row: dict[str, Any] = {
                "domain": name,
                "domainType": "cell",
                "id": cell_id,
                "fissile": fuel_fraction > 0,
                "fuelFraction": fuel_fraction,
            }
            try:
                volume = float(element.get("volume") or "")
            except ValueError:
                volume = -1.0
            if volume > 0:
                row["volume"] = volume
            cells.append(row)
            universe_id = element.get("universe")
            if universe_id is not None:
                entry = universes.setdefault(
                    universe_id,
                    {
                        "domain": f"universe-{universe_id}",
                        "domainType": "universe",
                        "id": universe_id,
                        "fissile": False,
                        "fuelFraction": 0.0,
                    },
                )
                if fuel_fraction > float(entry["fuelFraction"]):
                    entry["fuelFraction"] = fuel_fraction
                    entry["fissile"] = True
        elif tag == "universe":
            universe_id = element.get("id") or ""
            name = element.get("name") or f"universe-{universe_id}"
            entry = universes.setdefault(
                universe_id,
                {
                    "domain": name,
                    "domainType": "universe",
                    "id": universe_id,
                    "fissile": False,
                    "fuelFraction": 0.0,
                },
            )
            if element.get("name"):
                entry["domain"] = name
    return cells, list(universes.values())


def _unique_domain_zone(name: str, used: set[str]) -> str:
    """Slugify a domain name into a unique zone suggestion."""
    base = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-") or "zone"
    if base[0].isdigit():
        base = f"zone-{base}"
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}-{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def _summary_h5_rows(summary_path: Path) -> list[dict[str, Any]]:
    """Read candidate domain names from an OpenMC summary file when h5py exists."""
    try:
        import h5py
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-summary",
            "h5py is not available; point modelDirectory at the OpenMC XML files.",
            suggestion="Install h5py or export model.xml next to the statepoint.",
            path="statepointPath",
        ) from exc
    rows: list[dict[str, Any]] = []
    try:
        with h5py.File(summary_path, "r") as handle:
            for group_name, domain_type in (
                ("cells", "cell"),
                ("materials", "material"),
                ("universes", "universe"),
            ):
                group = handle.get(group_name)
                if group is None:
                    continue
                names: list[str] = []
                if isinstance(group, h5py.Dataset):
                    names = [_decode_h5(value) for value in group[()]]
                elif "names" in group:
                    names = [_decode_h5(value) for value in group["names"][()]]
                else:
                    for key in group.keys():
                        item = group[key]
                        name = item.attrs.get("name") if hasattr(item, "attrs") else None
                        if name:
                            names.append(_decode_h5(name))
                for index, name in enumerate(names):
                    if not name:
                        continue
                    rows.append(
                        {
                            "domain": name,
                            "domainType": domain_type,
                            "id": str(index),
                            "fissile": False,
                            "fuelFraction": 0.0,
                        }
                    )
    except _HandoffError:
        raise
    except Exception as exc:
        raise _HandoffError(
            "openfoam.openmc-summary",
            f"Could not read OpenMC summary {summary_path}: {exc}",
            suggestion="Export model.xml next to the statepoint.",
            path="statepointPath",
        ) from exc
    return rows


def _decode_h5(value: Any) -> str:
    """Decode one HDF5 string value."""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="ignore")
    return str(value)


def _openmc_model_sources(model_path: Path) -> tuple[Any | None, Any | None, str]:
    """Resolve OpenMC materials and geometry XML roots."""
    if model_path.is_file():
        root = _xml_root(model_path)
        materials_root = None
        geometry_root = None
        for child in root.iter():
            tag = _local_tag(child.tag)
            if tag == "materials" and materials_root is None:
                materials_root = child
            elif tag == "geometry" and geometry_root is None:
                geometry_root = child
        if materials_root is None and geometry_root is None:
            raise _HandoffError(
                "openfoam.openmc-model",
                f"{model_path} is not an OpenMC XML model.",
                suggestion="Point modelDirectory at model.xml or the exported XML files.",
                path="modelDirectory",
            )
        return materials_root, geometry_root, str(model_path)
    if not model_path.is_dir():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"OpenMC model path not found: {model_path}",
            suggestion="Point modelDirectory at model.xml or the exported XML files.",
            path="modelDirectory",
        )
    model_xml = model_path / "model.xml"
    if model_xml.is_file():
        return _openmc_model_sources(model_xml)
    materials_xml = model_path / "materials.xml"
    geometry_xml = model_path / "geometry.xml"
    if not materials_xml.is_file() and not geometry_xml.is_file():
        raise _HandoffError(
            "openfoam.openmc-model",
            f"No OpenMC XML found in {model_path}.",
            suggestion="Export model.xml or geometry.xml and materials.xml next to the statepoint.",
            path="modelDirectory",
        )
    return (
        _xml_root(materials_xml) if materials_xml.is_file() else None,
        _xml_root(geometry_xml) if geometry_xml.is_file() else None,
        str(model_path),
    )


def discover_openmc_domains(request: dict[str, Any]) -> dict[str, Any]:
    """List OpenMC cells, materials, and universes for the handoff dialog."""
    findings: list[dict[str, Any]] = []
    working_directory = request.get("workingDirectory")
    model_value = request.get("modelDirectory")
    statepoint_value = request.get("statepointPath")
    if not isinstance(model_value, str) or not model_value.strip():
        model_value = None
    if not isinstance(statepoint_value, str) or not statepoint_value.strip():
        statepoint_value = None
    if model_value is None and statepoint_value is None:
        finding = _finding(
            "error",
            "openfoam.missing-openmc-model",
            "An OpenMC model directory or statepoint is required.",
            suggestion="Point at model.xml, the exported OpenMC XML files, or a statepoint.h5.",
            path="modelDirectory",
        )
        return {"success": False, "domains": [], "findings": [finding], "error": finding["message"]}

    rows: list[dict[str, Any]] = []
    source = ""
    if model_value is not None:
        model_path = _resolve_request_path(model_value, working_directory)
        if not model_path.exists():
            finding = _finding(
                "error",
                "openfoam.openmc-model",
                f"OpenMC model path not found: {model_path}",
                suggestion="Point modelDirectory at model.xml or the exported XML files.",
                path="modelDirectory",
            )
            return {
                "success": False,
                "domains": [],
                "findings": [finding],
                "error": finding["message"],
            }
        try:
            materials_root, geometry_root, source = _openmc_model_sources(model_path)
            materials = _openmc_material_rows(materials_root) if materials_root is not None else {}
            cells, universes = (
                _openmc_geometry_rows(geometry_root, materials)
                if geometry_root is not None
                else ([], [])
            )
            rows = [*cells, *materials.values(), *universes]
        except _HandoffError as exc:
            finding = _finding(
                "error", exc.code, str(exc), suggestion=exc.suggestion, path=exc.path
            )
            return {
                "success": False,
                "domains": [],
                "findings": [finding],
                "error": finding["message"],
            }

    if not rows and statepoint_value is not None:
        statepoint_path = _resolve_request_path(statepoint_value, working_directory)
        if not statepoint_path.is_file():
            finding = _finding(
                "error",
                "openfoam.openmc-read-failed",
                f"OpenMC statepoint not found: {statepoint_path}",
                suggestion="Point statepointPath at the OpenMC statepoint.h5.",
                path="statepointPath",
            )
            return {
                "success": False,
                "domains": [],
                "findings": [finding],
                "error": finding["message"],
            }
        summary_path = statepoint_path.with_name("summary.h5")
        if summary_path.is_file():
            try:
                rows = _summary_h5_rows(summary_path)
                source = str(summary_path)
            except _HandoffError as exc:
                findings.append(
                    _finding(
                        "warning", exc.code, str(exc), suggestion=exc.suggestion, path=exc.path
                    )
                )
        else:
            findings.append(
                _finding(
                    "warning",
                    "openfoam.openmc-summary",
                    "No summary.h5 was found next to the statepoint and no model XML was provided.",
                    suggestion="Provide modelDirectory for domain auto-detection.",
                    path=str(statepoint_path),
                )
            )

    zone_names: set[str] = set()
    domains: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for row in rows:
        key = (row.get("domainType", ""), row.get("domain", ""))
        if key in seen:
            continue
        seen.add(key)
        domain = dict(row)
        domain["zone"] = _unique_domain_zone(str(domain.get("domain") or ""), zone_names)
        domains.append(domain)
        if len(domains) >= MAX_DISCOVERED_DOMAINS:
            break
    order = {"cell": 0, "material": 1, "universe": 2}
    domains.sort(
        key=lambda entry: (order.get(entry.get("domainType", ""), 9), entry.get("domain", ""))
    )
    if not domains:
        finding = _finding(
            "warning",
            "openfoam.openmc-no-domains",
            "The OpenMC model did not expose any named cells, materials, or universes.",
            suggestion="Name the OpenMC domains before exporting the model XML.",
        )
        findings.append(finding)
    return {
        "success": True,
        "domains": domains,
        "source": source,
        "findings": findings,
    }


def _field_reader_available() -> bool:
    try:
        import pyvista

        return hasattr(pyvista, "OpenFOAMReader") and hasattr(pyvista, "POpenFOAMReader")
    except Exception:
        return False


def check_custom_runtime(request: dict[str, Any]) -> dict[str, Any]:
    tools = {**custom_environment(), "ssh": shutil.which("ssh") is not None}
    build_findings = []
    gmsh_file = request.get("gmshSource")
    if gmsh_file:
        try:
            if gmsh_needs_conversion(Path(gmsh_file), request.get("gmshUnits", "m")) or request.get(
                "regionalGmsh"
            ):
                try:
                    import gmsh  # noqa: F401

                    tools["Gmsh Python package"] = True
                except Exception:
                    tools["Gmsh Python package"] = False
        except (OSError, ValueError) as error:
            build_findings.append(_finding("error", "openfoam.mesh-input-unavailable", str(error)))
    if request.get("mappedTetrahedra") is True:
        tools["PyVista and VTK"] = _field_reader_available()
        try:
            import scipy.spatial  # noqa: F401

            tools["SciPy"] = True
        except Exception:
            tools["SciPy"] = False
    return {
        "success": True,
        "tools": tools,
        "buildFindings": build_findings,
        "runtime": {
            "pythonCommand": sys.executable,
            "openfoamVersion": os.environ.get("WM_PROJECT_VERSION"),
        },
        "findings": [],
    }


def dispatch(request: dict[str, Any]) -> dict[str, Any]:
    """Route one request to its operation."""
    operation = request.get("operation")
    if operation == "checkEnvironment":
        return check_environment(request)
    if operation == "listSolvers":
        return list_solvers(request)
    if operation == "listTutorials":
        return list_tutorials(request)
    if operation == "buildCase":
        return build_case(request)
    if operation == "runCase":
        return run_case(request)
    if operation == "summarizeResults":
        return summarize_results(request)
    if operation == "exportRunTemperature":
        return export_run_temperature(request)
    if operation == "sampleInterface":
        try:
            rows = interface_history(Path(request["caseDirectory"]).resolve(strict=True))
            if not rows:
                raise ValueError("The attempt has no common written interface heat-flux samples.")
            return {"success": True, "interfaceSeries": rows, "findings": []}
        except (ValueError, OSError, KeyError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.interface-sampling", str(error))],
            }
    if operation in ("measureThermalBenchmark", "measureHeatBudget"):
        from openfoam_thermal_benchmark import measure_heat_budget, measure_thermal_benchmark

        try:
            case = Path(request["caseDirectory"]).resolve(strict=True)
            result = (
                measure_thermal_benchmark(case, request)
                if operation == "measureThermalBenchmark"
                else measure_heat_budget(case, request)
            )
            return {**result, "findings": result.get("findings", [])}
        except (OSError, ValueError, RuntimeError, ImportError, KeyError, TypeError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.thermal-benchmark", str(error))],
            }
    if operation == "listRemoteCheckpoints":
        from openfoam_remote import local_checkpoints

        try:
            return {
                "success": True,
                "times": local_checkpoints(
                    Path(request["projectFile"]), request.get("includeDecomposed") is True
                ),
                "findings": [],
            }
        except (OSError, TypeError, ValueError, KeyError) as error:
            return {
                "success": False,
                "times": [],
                "findings": [_finding("error", "openfoam.checkpoint-inventory", str(error))],
            }
    if operation == "remoteJob":
        from openfoam_remote import (
            RemotePreparationError,
            cancel,
            cleanup,
            fetch,
            probe_connection,
            status,
            submit,
        )

        try:
            action = request["action"]
            profile = request["remoteProfile"]
            if action == "check":
                return probe_connection(profile, request.get("solver"), request.get("processes"))
            snapshot = Path(request["projectFile"]).resolve(strict=True)
            if action == "fetch":
                return {
                    "success": True,
                    **fetch(snapshot, profile, request.get("timeId")),
                    "findings": [],
                }
            handler = {
                "submit": submit,
                "status": status,
                "cancel": cancel,
                "cleanup": cleanup,
            }.get(action)
            if handler is None:
                raise ValueError("Choose an available remote operation.")
            if action == "cleanup":
                return {"success": True, "cleanup": handler(snapshot, profile), "findings": []}
            return {"success": True, "job": handler(snapshot, profile), "findings": []}
        except (ValueError, OSError, KeyError, TypeError, tarfile.TarError) as error:
            result = {
                "success": False,
                "findings": [_finding("error", "openfoam.remote-job", str(error))],
            }
            if isinstance(error, RemotePreparationError):
                result["job"] = {"state": "failed", "times": [], "logTail": ""}
            return result
    if operation == "previewHeating":
        try:
            return {"success": True, **preview_heating(request), "findings": []}
        except (ValueError, OSError, RuntimeError, TypeError, LookupError, ImportError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.heating-preview", str(error))],
            }
    if operation == "customEnvironment":
        return check_custom_runtime(request)
    if operation == "fieldEnvironment":
        return {
            "success": True,
            "tools": {"PyVista and VTK": _field_reader_available()},
            "runtime": {"pythonCommand": sys.executable},
            "findings": [],
        }
    if operation == "inspectMesh":
        try:
            project = Path(request["projectFile"]).resolve(strict=True)
            state = _load_project(project)
            result = inspect_project_mesh(state, project, request)
            return {"success": True, **result, "findings": []}
        except (OSError, ValueError, TypeError, KeyError, ImportError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.mesh-inspection-failed", str(error))],
            }
    if operation in ("buildCustomCase", "inspectGmsh"):
        try:
            project = Path(request["projectFile"]).resolve(strict=True)
            state = _load_project(project)
            if state.get("kind") != "custom":
                raise ValueError("Select a saved custom OpenFOAM project.")
            result = (
                inspect_gmsh(state, project.parent, project.with_suffix(".builds"))
                if operation == "inspectGmsh"
                else build_preview(state, project.with_suffix(".builds"), project.parent)
            )
            if result.get("success") is False:
                failure = result.get("failure") if isinstance(result.get("failure"), dict) else {}
                message = str(failure.get("message") or "The custom case build did not complete.")
                return {
                    **result,
                    "success": False,
                    "findings": [_finding("error", "openfoam.custom-build-failed", message)],
                }
            return {"success": True, **result, "findings": []}
        except (OSError, ValueError, TypeError, KeyError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.custom-build-failed", str(error))],
            }
    if operation == "exportRunPatchSurface":
        from openfoam_boundaries import export_run_patch_surface

        try:
            case = Path(request["caseDirectory"]).resolve(strict=True)
            return {"success": True, **export_run_patch_surface(case, request), "findings": []}
        except (OSError, ValueError, RuntimeError, ImportError, KeyError, TypeError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.patch-export-failed", str(error))],
            }
    if operation in ("inspectExternal", "sampleCase", "prepareFestim", "casePatches"):
        try:
            case = Path(request["caseDirectory"]).resolve(strict=True)
            if operation == "inspectExternal":
                return inspect_external(case)
            if operation == "casePatches":
                result = {"patches": read_boundary(case, request.get("region", "default"))}
            else:
                result = (sample_case if operation == "sampleCase" else prepare_festim)(
                    case, request
                )
            return {"success": True, **result, "findings": []}
        except (OSError, ValueError, RuntimeError, ImportError, KeyError, TypeError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.case-operation-failed", str(error))],
            }
    if operation == "listRunFields":
        return list_run_fields(request)
    if operation == "exportRunField":
        return export_run_field(request)
    if operation == "exportRunFrame":
        return export_run_frame(request)
    if operation == "exportRunDerivedView":
        return export_derived_view(request)
    if operation == "sampleRun":
        from openfoam_sampling import sample_run

        return sample_run(request)
    if operation == "profileRun":
        from openfoam_sampling import profile_run

        return profile_run(request)
    if operation == "measureRunPatch":
        from openfoam_analysis import measure_run_patch

        return measure_run_patch(request)
    if operation == "measureSurfaceHistory":
        from openfoam_analysis import measure_surface_history

        try:
            return measure_surface_history(request)
        except (KeyError, OSError, RuntimeError, TypeError, ValueError) as error:
            return {
                "success": False,
                "findings": [_finding("error", "openfoam.surface-history", str(error))],
                "rows": [],
            }
    if operation == "summarizeRunModel":
        return summarize_run_model(request)
    if operation in ("previewOpenMcNuclearData", "previewOpenMcHandoff"):
        return preview_openmc_nuclear_data(request)
    if operation in ("applyOpenMcNuclearData", "applyOpenMcHandoff"):
        return apply_openmc_nuclear_data(request)
    if operation in ("discoverOpenMcDomains", "discoverOpenMcDomainsRequest"):
        return discover_openmc_domains(request)
    finding = _finding(
        "error",
        "openfoam.unknown-operation",
        f"Unknown operation '{operation}'.",
        suggestion=(
            "Use checkEnvironment, listSolvers, listTutorials, buildCase, runCase, "
            "runCaseStream, summarizeResults, discoverOpenMcDomains, "
            "previewOpenMcNuclearData, or applyOpenMcNuclearData."
        ),
        path="operation",
    )
    return {"success": False, "findings": [finding], "error": finding["message"]}


def dispatch_stream(request: dict[str, Any], stream: Any | None = None) -> dict[str, Any]:
    """Route a streaming request; only run operations emit NDJSON events."""
    operation = request.get("operation")
    emitter = JsonLineEmitter(stream)
    if operation in ("runCase", "runCaseStream"):
        return run_case_stream(request, stream=stream)
    emitter(
        {
            "type": "error",
            "phase": "dispatch",
            "message": f"Operation '{operation}' does not support streaming.",
        }
    )
    return {"success": False, "error": f"Operation '{operation}' does not support streaming."}


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: read one JSON request and print one JSON result."""
    parser = argparse.ArgumentParser(description="foamForNuclear bridge for openfoam-studio.")
    parser.add_argument("--request", required=True, help="Path to the JSON request file.")
    parser.add_argument(
        "--stream",
        action="store_true",
        help="Emit bounded NDJSON run events instead of one result object.",
    )
    args = parser.parse_args(argv)
    real_stdout = sys.stdout
    try:
        request = _read_json(Path(args.request))
        if not isinstance(request, dict):
            raise ValueError("Request must be a JSON object.")
    except Exception as exc:
        print(json.dumps({"success": False, "error": str(exc)}), file=real_stdout)
        return 1
    if args.stream:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                result = dispatch_stream(request, stream=real_stdout)
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            JsonLineEmitter(real_stdout).emit(
                {"type": "error", "phase": "run", "message": str(exc)}
            )
            return 1
        return 0 if result.get("success") else 1
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = dispatch(request)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        result = {"success": False, "error": str(exc)}
    print(json.dumps(result), file=real_stdout)
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
