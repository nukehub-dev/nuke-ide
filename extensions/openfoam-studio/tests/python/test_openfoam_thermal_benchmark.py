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
"""Thermal benchmark builder, measurement, and committed-fixture contract."""

from __future__ import annotations

import json
import math
import os
import shutil
from pathlib import Path

import pytest
from openfoam_thermal_benchmark import (
    INTERFACE_PAIR_ID,
    THERMAL_BENCHMARK_SPEC,
    TRANSIENT_SLAB_SPEC,
    _generic_patch_role,
    _heat_rows_at,
    _property_constants,
    _reference_values,
    _scalar_at,
    _scalar_history,
    _series_coverage,
    _series_from_history,
    _slab_cell_average,
    benchmark_spec,
    build_thermal_benchmark_case,
    build_transient_slab_case,
    measure_heat_budget,
    measure_thermal_benchmark,
    measure_transient_slab,
    transient_slab_reference,
)

FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "thermal-conduction"
    / "two-layer-steady.json"
)
SLAB_EVIDENCE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "thermal-conduction"
    / "transient-slab-v2606.json"
)


def test_reference_values_are_the_hand_calculated_targets():
    reference = _reference_values(benchmark_spec())
    assert reference["layerResistanceA"] == pytest.approx(0.005)
    assert reference["layerResistanceB"] == pytest.approx(0.04)
    assert reference["totalResistance"] == pytest.approx(0.045)
    assert reference["fluxDensity"] == pytest.approx(2222.222222222222)
    assert reference["interfaceTemperature"] == pytest.approx(388.8888888888889)
    assert reference["heatRate"] == pytest.approx(22.22222222222222)


def test_reference_rejects_a_nonpositive_driving_difference():
    with pytest.raises(ValueError, match="must exceed"):
        benchmark_spec({"thermalBenchmark": {"hotTemperature": 300, "coldTemperature": 300}})
    with pytest.raises(ValueError, match="must exceed"):
        benchmark_spec({"thermalBenchmark": {"hotTemperature": 299, "coldTemperature": 300}})


def test_committed_fixture_matches_the_frozen_reference_and_tolerance():
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert fixture["fixture"]["solver"] == "chtMultiRegionFoam"
    assert fixture["fixture"]["openfoamVersion"] == "v2606"
    assert fixture["fixture"]["time"]["evaluationWrite"] == "800"
    assert fixture["verdict"] == "passed"
    reference = fixture["reference"]
    assert reference["fluxDensity"] == pytest.approx(2222.222222222222)
    assert reference["interfaceTemperature"] == pytest.approx(388.8888888888889)
    observed = fixture["observed"]
    tolerance = fixture["tolerances"]
    assert (
        abs(observed["interfaceTemperature"] - reference["interfaceTemperature"])
        <= tolerance["interfaceTemperature"]["absolute"]
    )
    assert abs(observed["heatFlux"] - reference["fluxDensity"]) <= tolerance["heatFlux"]["absolute"]
    assert abs(observed["heatRate"] - reference["heatRate"]) <= tolerance["heatRate"]["absolute"]
    assert observed["maxCellCentreAbsoluteError"] <= tolerance["profileTemperature"]["absolute"]
    assert observed["inventoryDeltaJ"] == pytest.approx(0.0, abs=1e-6)
    boundaries = {entry["patch"]: entry for entry in fixture["boundaries"]}
    assert boundaries["hot"]["valueW"] > 0
    assert boundaries["cold"]["valueW"] < 0
    assert boundaries["layerA_to_layerB"]["pairId"] == INTERFACE_PAIR_ID
    assert boundaries["layerB_to_layerA"]["pairId"] == INTERFACE_PAIR_ID
    assert boundaries["layerA_to_layerB"]["valueW"] + boundaries["layerB_to_layerA"][
        "valueW"
    ] == pytest.approx(0.0, abs=1e-6)


def test_property_and_wall_heat_parsers_read_owned_files(tmp_path):
    case = tmp_path / "case"
    (case / "constant/layerA").mkdir(parents=True)
    (case / "constant/layerA/thermophysicalProperties").write_text(
        "transport { kappa 2; }\nthermodynamics { Cp 100; }\nequationOfState { rho 1000; }\n"
    )
    assert _property_constants(case, "layerA") == {"kappa": 2.0, "Cp": 100.0, "rho": 1000.0}
    report = case / "postProcessing/layerA/heatFlux_layerA/0/wallHeatFlux.dat"
    report.parent.mkdir(parents=True)
    report.write_text(
        "# Wall heat-flux\n# Time patch min max integral\n"
        "800 hot 1 1 22.222222224678\n"
        "800 sides 0 0 0\n"
        "800 layerA_to_layerB -1 -1 -22.222222224285\n"
    )
    rows = _heat_rows_at(case, 800)
    assert rows["hot"]["watts"] == pytest.approx(22.222222224678)
    assert rows["sides"]["watts"] == 0
    assert rows["layerA_to_layerB"]["watts"] == pytest.approx(-22.222222224285)
    source_report = case / "postProcessing/nukeHeatSource/0/volFieldValue.dat"
    source_report.parent.mkdir(parents=True)
    source_report.write_text("# Time volIntegrate(qDot)\n800 100\n")
    report_root = case / "postProcessing/nukeHeatSource"
    assert _scalar_at(case, report_root, "volFieldValue.dat", 800) == (
        100.0,
        "postProcessing/nukeHeatSource/0/volFieldValue.dat",
    )
    other = report_root / "400/volFieldValue.dat"
    other.parent.mkdir()
    other.write_text("800 200\n")
    assert _scalar_at(case, report_root, "volFieldValue.dat", 800) is None


def test_measurement_rejects_a_missing_case(tmp_path):
    with pytest.raises(FileNotFoundError):
        measure_thermal_benchmark(tmp_path / "missing", {"timeId": "800"})


def test_generic_patch_roles_require_evidence_for_insulation():
    assert _generic_patch_role("layerA", "hot", None) == ("external", None)
    assert _generic_patch_role("layerA", "sides", None) == ("external", None)
    assert _generic_patch_role("fluid", "fluid_to_solid", None) == ("interface", "fluid-solid")
    roles = {"fluid": {"hotWall": {"role": "external"}}}
    assert _generic_patch_role("fluid", "hotWall", roles) == ("external", None)


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_THERMAL") != "1"
    or shutil.which("chtMultiRegionFoam") is None,
    reason="Requires a real OpenFOAM v2606 with chtMultiRegionFoam.",
)
def test_real_two_layer_case_reaches_the_analytic_steady_state(tmp_path):
    case = tmp_path / "case"
    built = build_thermal_benchmark_case(case)
    assert built["solver"] == "chtMultiRegionFoam"
    assert {region["id"] for region in built["regions"]} == {"layerA", "layerB"}
    from openfoam_custom import _command

    _command(case, "chtMultiRegionFoam")
    measurement = measure_thermal_benchmark(case, {"timeId": "800", "fromTimeId": "400"})
    assert measurement["success"] is True
    reference = measurement["thermalBudget"]["reference"]
    observed = measurement["thermalBenchmark"]
    assert observed["interfaceTemperature"]["value"] == pytest.approx(
        reference["interfaceTemperature"], abs=0.05
    )
    assert observed["heatFlux"]["value"] == pytest.approx(reference["fluxDensity"], abs=0.05)
    assert observed["heatRate"]["value"] == pytest.approx(reference["heatRate"], abs=0.001)
    for profile in observed["profiles"]:
        for value in profile["values"]:
            assert value == pytest.approx(300, abs=100)
    boundaries = measurement["thermalBudget"]["boundaries"]
    pair = [
        entry
        for entry in boundaries
        if entry["role"] == "interface" and entry["pairId"] == INTERFACE_PAIR_ID
    ]
    assert len(pair) == 2
    assert pair[0]["valueW"] + pair[1]["valueW"] == pytest.approx(0.0, abs=1e-6)
    assert measurement["thermalBudget"]["sources"][0]["state"] == "zero"
    assert measurement["thermalBudget"]["inventories"][0]["intervalS"] == pytest.approx(400)
    assert measurement["thermalBudget"]["inventories"][0]["to"]["energyJ"] == pytest.approx(
        measurement["thermalBudget"]["inventories"][0]["from"]["energyJ"], abs=1e-6
    )
    generic = measure_heat_budget(case, {"timeId": "800", "fromTimeId": "400"})
    assert generic["success"] is True
    assert len(generic["thermalBudget"]["boundaries"]) == len(
        measurement["thermalBudget"]["boundaries"]
    )
    assert len(generic["thermalBudget"]["sources"]) == 2
    assert len(generic["thermalBudget"]["inventories"]) == 2
    with pytest.raises(ValueError, match="unique exact written time"):
        measure_thermal_benchmark(case, {"timeId": "800.0"})
    (case / "800/layerB/T").unlink()
    with pytest.raises(ValueError, match="temperature is unavailable"):
        measure_thermal_benchmark(case, {"timeId": "800"})
    assert set(THERMAL_BENCHMARK_SPEC["layers"][0]) == {
        "id",
        "thickness",
        "cells",
        "conductivity",
        "density",
        "heatCapacity",
    }


def _trapezoid(samples):
    return sum(
        0.5 * (left["valueW"] + right["valueW"]) * (right["timeS"] - left["timeS"])
        for left, right in zip(samples, samples[1:], strict=False)
    )


def test_transient_slab_reference_matches_the_frozen_targets():
    reference = transient_slab_reference()
    assert reference["diffusivity"] == pytest.approx(2e-6)
    assert reference["decayRate"] == pytest.approx(0.049348022005446794)
    assert reference["initialExcessEnergyJ"] == pytest.approx(5092.958178940651)
    assert reference["exactEnergyChangeJ"] == pytest.approx(-2401.77232, abs=1e-5)
    assert reference["trapezoidEndRateEnergyJ"] == pytest.approx(-2401.89417, abs=1e-5)
    assert reference["startEndRateW"] == pytest.approx(-76.7174444, abs=1e-6)
    assert reference["endEndRateW"] == pytest.approx(-17.4560878, abs=1e-6)
    assert TRANSIENT_SLAB_SPEC["length"] == 0.02
    assert TRANSIENT_SLAB_SPEC["crossSection"] == 0.01
    assert TRANSIENT_SLAB_SPEC["cells"] == 20
    assert TRANSIENT_SLAB_SPEC["deltaT"] == 0.015625
    assert TRANSIENT_SLAB_SPEC["writeInterval"] == 0.5


def test_slab_cell_average_uses_the_analytic_cell_integral():
    spec = dict(TRANSIENT_SLAB_SPEC)
    mean = _slab_cell_average(0.0, spec["length"], 12.0, spec)
    expected = spec["baseTemperature"] + (
        2 * spec["amplitude"] * math.exp(-transient_slab_reference()["decayRate"] * 12.0) / math.pi
    )
    assert mean == pytest.approx(expected)


def test_series_history_deduplicates_identical_restarts_and_flags_conflicts():
    rows = [
        {"time": 10, "watts": 1.0, "source": "first"},
        {"time": 10, "watts": 1.0, "source": "restart"},
        {"time": 20, "watts": 2.0, "source": "first"},
        {"time": 20, "watts": 3.0, "source": "conflict"},
    ]
    samples, conflicts = _series_from_history(rows, "watts", 10, 20)
    assert samples == [{"timeS": 10.0, "valueW": 1.0}, {"timeS": 20.0, "valueW": 2.0}]
    assert conflicts == [20.0]


def test_scalar_history_and_coverage_report_endpoints_and_largest_spacing(tmp_path):
    case = tmp_path / "case"
    report = case / "postProcessing/slab/nukeHeatSource/0/volFieldValue.dat"
    report.parent.mkdir(parents=True)
    report.write_text("# Time volIntegrate(qDot)\n10 100\n10 100\n20 50\n40 25\n")
    samples, conflicts = _scalar_history(case, report.parent.parent, "volFieldValue.dat", 10, 40)
    assert conflicts == []
    assert [entry["value"] for entry in samples] == [100.0, 50.0, 25.0]
    coverage = _series_coverage(
        [{"timeS": entry["time"], "valueW": entry["value"]} for entry in samples], 10, 40
    )
    assert coverage["sampleCount"] == 3
    assert coverage["largestSpacingS"] == 20
    assert coverage["coveredFraction"] == pytest.approx(1.0)
    assert coverage["hasFromEndpoint"] is True
    assert coverage["hasToEndpoint"] is True


def test_committed_transient_slab_evidence_is_frozen_and_consistent():
    evidence = json.loads(SLAB_EVIDENCE.read_text(encoding="utf-8"))
    fixture = evidence["fixture"]
    assert fixture["solver"] == "chtMultiRegionFoam"
    assert fixture["openfoamVersion"] == "v2606"
    assert fixture["mesh"]["throughThicknessCells"] == 20
    assert fixture["time"]["deltaT"] == 0.015625
    assert fixture["time"]["writeIntervalS"] == 0.5
    assert fixture["time"]["endTimeS"] == 40.0
    assert fixture["tolerances"]["profileTemperatureK"] == 0.05
    reference = evidence["reference"]
    assert reference["decayRate"] == pytest.approx(transient_slab_reference()["decayRate"])
    assert reference["exactEnergyChangeJ"] == pytest.approx(-2401.77232, abs=1e-5)
    observed = evidence["observed"]
    assert observed["residualJ"] == pytest.approx(
        observed["boundaryEnergyJ"] - observed["energyDeltaJ"]
    )
    assert abs(observed["residualJ"]) <= observed["residualToleranceJ"]
    assert observed["maxProfileAbsoluteErrorK"] <= fixture["tolerances"]["profileTemperatureK"]
    assert evidence["verdict"] == "passed"
    series = evidence["measurement"]["thermalSeries"]
    kinds = [term["kind"] for term in series["terms"]]
    assert kinds.count("external-boundary") == 2
    assert "volumetric-source" in kinds
    assert all(term["unit"] == "W" for term in series["terms"])
    source = next(term for term in series["terms"] if term["kind"] == "volumetric-source")
    assert source["zeroBasis"]
    assert series["from"]["unit"] == "s"
    assert series["to"]["unit"] == "s"
    assert series["inventories"][0]["from"]["write"]["unit"] == "s"
    assert series["inventories"][0]["intervalS"] == pytest.approx(30.0)


@pytest.mark.skipif(
    os.environ.get("NUKE_E2E_OPENFOAM_THERMAL") != "1"
    or shutil.which("chtMultiRegionFoam") is None,
    reason="Requires a real OpenFOAM v2606 with chtMultiRegionFoam.",
)
def test_real_transient_slab_matches_the_frozen_qualification(tmp_path):
    from openfoam_custom import _command

    case = tmp_path / "case"
    built = build_transient_slab_case(case)
    assert built["solver"] == "chtMultiRegionFoam"
    assert built["region"] == "slab"
    _command(case, "chtMultiRegionFoam")
    measurement = measure_transient_slab(case)
    assert measurement["success"] is True
    evidence = json.loads(SLAB_EVIDENCE.read_text(encoding="utf-8"))
    series = measurement["thermalSeries"]
    boundary = sum(
        _trapezoid(term["samples"])
        for term in series["terms"]
        if term["kind"] == "external-boundary"
    )
    delta = series["inventories"][0]["to"]["energyJ"] - series["inventories"][0]["from"]["energyJ"]
    residual = boundary - delta
    tolerance = max(5.0, 0.005 * abs(delta))
    assert abs(residual) <= tolerance
    assert residual == pytest.approx(evidence["observed"]["residualJ"], abs=1e-6)
    assert delta == pytest.approx(evidence["observed"]["energyDeltaJ"], abs=1e-6)
    ends = {entry["end"]: entry for entry in measurement["transientSlab"]["endRates"]}
    assert ends["x0"]["samples"][0]["valueW"] < 0
    assert ends["xL"]["samples"][0]["valueW"] < 0
    assert ends["x0"]["coverage"]["sampleCount"] == 61
    assert ends["x0"]["coverage"]["largestSpacingS"] == 0.5
    thickness = TRANSIENT_SLAB_SPEC["length"] / TRANSIENT_SLAB_SPEC["cells"]
    max_error = 0.0
    for profile in measurement["transientSlab"]["profiles"]:
        for index, value in enumerate(profile["temperaturesK"]):
            expected = _slab_cell_average(
                index * thickness, (index + 1) * thickness, profile["timeS"], TRANSIENT_SLAB_SPEC
            )
            max_error = max(max_error, abs(value - expected))
    assert max_error <= TRANSIENT_SLAB_SPEC["profileToleranceK"]
    assert max_error == pytest.approx(evidence["observed"]["maxProfileAbsoluteErrorK"], abs=1e-6)
    source = next(term for term in series["terms"] if term["kind"] == "volumetric-source")
    assert source["zeroBasis"]
    generic = measure_heat_budget(
        case,
        {
            "timeId": "40",
            "fromTimeId": "10",
            "region": "slab",
            "includeHeatSeries": True,
            "maxIntegrationStepS": 0.5,
            "integrationCadenceBasis": "wallHeatFlux writeTime reports every 0.5 s",
        },
    )
    assert generic["success"] is True
    generic_series = generic["thermalSeries"]
    assert generic_series["from"]["id"] == "10"
    assert generic_series["to"]["id"] == "40"
    terms = {term["id"]: term for term in generic_series["terms"]}
    assert "boundary:slab:x0" in terms
    assert "boundary:slab:xL" in terms
    assert terms["boundary:slab:x0"]["coverage"]["hasFromEndpoint"] is True
    assert terms["boundary:slab:x0"]["coverage"]["hasToEndpoint"] is True
    assert terms["boundary:slab:x0"]["coverage"]["sampleCount"] == 61
    assert terms["source:slab"]["zeroBasis"]
    assert generic_series["cadence"]["maxStepS"] == 0.5
    assert generic["thermalBudget"]["inventories"][0]["intervalS"] == pytest.approx(30.0)
    legacy = measure_heat_budget(case, {"timeId": "40", "fromTimeId": "10", "region": "slab"})
    assert "thermalSeries" not in legacy
    with pytest.raises(ValueError, match="two distinct exact written times"):
        measure_heat_budget(case, {"timeId": "40", "includeHeatSeries": True})
