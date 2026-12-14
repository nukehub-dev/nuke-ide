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
"""Model-specific summaries of completed wedge-core and OFFBEAT attempts."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from ffn_fields import (
    FieldError,
    _failure,
    _field_sources,
    _owned_directory,
    _shards,
    _time,
    cell_values,
    field_definition,
    read_case_blocks,
    written_times,
)

_TIME_LINE = re.compile(r"^\s*Time\s*=\s*(\S+)")
_FUEL_PIN_POWER = re.compile(r"^\s*Total power in nuclearFuelPin\s*=\s*(\S+)\s+W\s*$")


def _add_warning(findings: list, code: str, message: str, error: Exception | None = None) -> None:
    finding = _failure(error or ValueError(message), code)["findings"][0]
    if error is not None:
        finding["message"] = f"{message} {finding['message']}"
    finding["severity"] = "warning"
    findings.append(finding)


def _positive_number(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def _last_fuel_pin_power(log: Path, time: float) -> float | None:
    if not log.is_file() or log.is_symlink():
        return None
    selected = False
    result = None
    with log.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            if match := _TIME_LINE.match(line):
                written = _time(match[1])
                selected = written is not None and math.isclose(written, time, rel_tol=1e-9)
            elif selected and (match := _FUEL_PIN_POWER.match(line)):
                try:
                    power = float(match[1])
                except ValueError:
                    continue
                if math.isfinite(power):
                    result = power
    return result


def _patch_area_mean(patch: Any, field: Any) -> float:
    import numpy as np

    values = cell_values(patch, field)
    areas = patch.compute_cell_sizes(length=False, volume=False).cell_data["Area"]
    if areas.shape != values.shape or not np.isfinite(areas).all() or not (areas > 0).all():
        raise ValueError("The boundary faces have invalid areas.")
    average = float(np.average(values, weights=areas))
    if not math.isfinite(average):
        raise ValueError("The boundary average is not finite.")
    return average


def _wedge_metrics(
    case: Path,
    shards: list[Path],
    time: float,
    time_id: str,
    request: dict,
    findings: list,
    template: str,
) -> dict[str, float]:
    metrics = {}
    power = request.get("fullCorePower")
    angle = request.get("wedgeAngle")
    if _positive_number(power):
        metrics["fullCorePower"] = power
        if _positive_number(angle) and angle <= 360:
            metrics["wedgeTargetPower"] = power * (angle / 360.0)
    if "wedgeTargetPower" not in metrics:
        _add_warning(
            findings,
            "openfoam.wedge-target-unavailable",
            "The saved run inputs do not have both a valid full-core power and wedge angle.",
        )

    # Only the fuel-pin wedge templates report a nuclearFuelPin power line;
    # the liquid-fuel and pebble templates carry no such solver summary.
    if template in ("2d-fftf", "3d-small-esfr"):
        try:
            fuel_pin_power = _last_fuel_pin_power(case / "log.GeN-Foam", time)
            if fuel_pin_power is None:
                _add_warning(
                    findings,
                    "openfoam.wedge-fuel-pin-power-unavailable",
                    "The solver log has no fuel-pin power at this written time.",
                )
            else:
                metrics["wedgeFuelPinPower"] = fuel_pin_power
        except OSError as error:
            _add_warning(
                findings,
                "openfoam.wedge-fuel-pin-power-unavailable",
                "Could not read fuel-pin power.",
                error,
            )

    temperature = field_definition(template, "fluidRegion", "T")
    if not _field_sources(shards, "fluidRegion", time_id, temperature):
        _add_warning(
            findings,
            "openfoam.coolant-metrics-unavailable",
            "The coolant temperature field is missing or incomplete.",
        )
        if template == "htgr":
            _add_pebble_peak(case, shards, time, time_id, metrics, findings)
        return metrics

    try:
        blocks = read_case_blocks(
            case, shards, time, ("/fluidRegion/patch/inlet", "/fluidRegion/patch/outlet"), ("T",)
        )
        patches = blocks["fluidRegion"]["boundary"]
    except (KeyError, TypeError, ValueError, OSError, RuntimeError) as error:
        _add_warning(
            findings,
            "openfoam.coolant-metrics-unavailable",
            "Could not read coolant boundary temperatures.",
            error,
        )
        if template == "htgr":
            _add_pebble_peak(case, shards, time, time_id, metrics, findings)
        return metrics

    for patch, key in (
        ("inlet", "coolantInletTemperature"),
        ("outlet", "coolantOutletTemperature"),
    ):
        try:
            metrics[key] = _patch_area_mean(patches[patch], temperature)
        except (KeyError, TypeError, AttributeError, ValueError) as error:
            _add_warning(
                findings,
                "openfoam.coolant-patch-unavailable",
                f"Could not sample the coolant {patch}.",
                error,
            )
    if "coolantInletTemperature" in metrics and "coolantOutletTemperature" in metrics:
        metrics["coolantTemperatureRise"] = (
            metrics["coolantOutletTemperature"] - metrics["coolantInletTemperature"]
        )
    if template == "htgr":
        _add_pebble_peak(case, shards, time, time_id, metrics, findings)
    return metrics


def _add_pebble_peak(
    case: Path, shards: list[Path], time: float, time_id: str, metrics: dict, findings: list
) -> None:
    """Add the peak pebble fuel average temperature from the saved steady field."""
    field = field_definition("htgr", "fluidRegion", "Tfav.nuclearSteadyStatePebble")
    if field is None or not _field_sources(shards, "fluidRegion", time_id, field):
        _add_warning(
            findings,
            "openfoam.pebble-field-unavailable",
            "The saved pebble fuel temperature field is missing or incomplete.",
        )
        return
    try:
        blocks = read_case_blocks(
            case,
            shards,
            time,
            ("/fluidRegion/internalMesh",),
            ("Tfav.nuclearSteadyStatePebble",),
        )
        grid = blocks["fluidRegion"]["internalMesh"]
        peak = float(cell_values(grid, field).max())
        if not math.isfinite(peak):
            raise ValueError("Pebble fuel temperature is not finite.")
        metrics["peakPebbleFuelTemperature"] = peak
    except (KeyError, TypeError, AttributeError, ValueError, OSError, RuntimeError) as error:
        _add_warning(
            findings,
            "openfoam.pebble-metrics-unavailable",
            "Could not sample the pebble fuel temperature field.",
            error,
        )


def _rod_metrics(
    case: Path, shards: list[Path], time: float, time_id: str, findings: list
) -> dict[str, float]:
    import numpy as np

    fields = {}
    for name in ("T", "D"):
        field = field_definition("generic-pwr", "default", name)
        if _field_sources(shards, "default", time_id, field):
            fields[name] = field
        else:
            _add_warning(
                findings,
                "openfoam.rod-field-unavailable",
                f"The saved rod field {name} is missing or incomplete.",
            )
    if not fields:
        return {}
    try:
        blocks = read_case_blocks(
            case, shards, time, ("internalMesh",), tuple(fields), cell_zones="T" in fields
        )
    except (KeyError, TypeError, ValueError, OSError, RuntimeError) as error:
        _add_warning(
            findings, "openfoam.rod-metrics-unavailable", "Could not read the rod fields.", error
        )
        return {}

    metrics = {}
    if "T" in fields:
        try:
            fuel = blocks["zones"]["cellZones"]["fuel"]
            metrics["peakFuelTemperature"] = float(cell_values(fuel, fields["T"]).max())
        except (KeyError, TypeError, AttributeError, ValueError) as error:
            _add_warning(
                findings,
                "openfoam.fuel-temperature-unavailable",
                "Could not sample the fuel cell zone.",
                error,
            )
    if "D" in fields:
        try:
            displacement = cell_values(blocks["internalMesh"], fields["D"])
            magnitude = float(np.linalg.norm(displacement.astype(np.float64), axis=1).max())
            if not math.isfinite(magnitude):
                raise ValueError("Displacement magnitude is not finite.")
            metrics["peakRodDisplacement"] = magnitude
        except (KeyError, TypeError, AttributeError, ValueError) as error:
            _add_warning(
                findings,
                "openfoam.rod-displacement-unavailable",
                "Could not sample rod displacement.",
                error,
            )
    return metrics


def summarize_run_model(request: dict[str, Any]) -> dict[str, Any]:
    """Measure the latest completed write without changing the saved solver record."""
    try:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        template = request.get("templateId")
        if template not in ("2d-fftf", "3d-small-esfr", "msr", "htgr", "generic-pwr"):
            raise ValueError("Select a completed wedge-core or OFFBEAT run.")
        shards = _shards(case, request.get("processes"))
        latest = next(
            (
                (time, name)
                for time, name in written_times(shards[0])
                if all(_owned_directory(shard / name) for shard in shards[1:])
            ),
            None,
        )
        if latest is None:
            raise FieldError(
                "openfoam.model-time-unavailable",
                "This run has no complete written time after initialization.",
            )
        time, time_id = latest
        findings = []
        wedge = template != "generic-pwr"
        metrics = (
            _wedge_metrics(case, shards, time, time_id, request, findings, template)
            if wedge
            else _rod_metrics(case, shards, time, time_id, findings)
        )
        return {
            "success": bool(metrics),
            "time": {"id": time_id, "unit": "s" if wedge else "h"},
            "metrics": metrics,
            "findings": findings,
        }
    except Exception as error:
        return {**_failure(error, "openfoam.model-metrics-failed"), "metrics": {}}
