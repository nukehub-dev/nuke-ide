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
"""Saved OpenFOAM field inventory and export tests."""

import gzip
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))

import ffn_fields  # noqa: E402
import ffn_model_metrics  # noqa: E402


def write_field(directory: Path, name: str, dimensions: str, *, vector=False, compressed=False):
    directory.mkdir(parents=True, exist_ok=True)
    kind = "volVectorField" if vector else "volScalarField"
    header = (
        f"FoamFile\n{{\n    class {kind};\n    object {name};\n}}\ndimensions [{dimensions}];\n"
    )
    target = directory / name
    if compressed:
        target = target.with_suffix(".gz")
        target.write_bytes(gzip.compress(header.encode()))
    else:
        target.write_text(header)
    return target


def test_native_field_preserves_precision_in_ascii_and_compressed_binary(tmp_path):
    ascii_field = tmp_path / "p"
    ascii_field.write_bytes(
        b"FoamFile\n{\nformat ascii;\n}\n"
        b"internalField nonuniform List<scalar>\n2\n(\n300.0000000000001\n-2.0000000000001\n)\n;\n"
    )
    assert ffn_fields._native_internal_field(ascii_field, 2, 1).tolist() == [
        300.0000000000001,
        -2.0000000000001,
    ]
    binary_field = tmp_path / "U.gz"
    vectors = [[300.0000000000001, 0.0, 1.0], [1.0, -2.0000000000001, 1.0]]
    header = (
        b'FoamFile\n{\nformat binary;\narch "LSB;label=32;scalar=64";\n}\n'
        b"internalField nonuniform List<vector>\n2\n("
    )
    payload = struct.pack("<6d", *vectors[0], *vectors[1])
    binary_field.write_bytes(gzip.compress(header + payload + b")\n;\n"))
    assert ffn_fields._native_internal_field(binary_field, 2, 3).tolist() == vectors
    binary_field.write_bytes(gzip.compress(header + payload[:-2]))
    with pytest.raises(ValueError, match="binary field list is incomplete"):
        ffn_fields._native_internal_field(binary_field, 2, 3)


def test_inventory_reports_only_verified_written_times_and_regions(tmp_path, monkeypatch):
    monkeypatch.setattr(ffn_fields, "MAX_FIELD_TIMES", 2)
    case = tmp_path / "case"
    write_field(case / "0/fluidRegion", "T", "0 0 0 1 0 0 0")
    write_field(case / "0.05/fluidRegion", "T", "0 0 0 1 0 0 0")
    write_field(case / "0.1/fluidRegion", "U", "0 1 -1 0 0 0 0", vector=True, compressed=True)
    write_field(case / "0.1/neutroRegion", "powerDensity", "1 -1 -3 0 0 0 0")
    write_field(case / "0.2/fluidRegion", "T", "0 1 0 0 0 0 0")
    write_field(case / "NaN/fluidRegion", "T", "0 0 0 1 0 0 0")
    result = ffn_fields.list_run_fields({"caseDirectory": str(case), "templateId": "2d-fftf"})
    assert result["success"]
    assert result["findings"][0]["code"] == "openfoam.field-times-limited"
    coolant, neutro = result["regions"]
    assert [step["id"] for step in coolant["times"]] == ["0.1"]
    velocity = coolant["times"][0]["fields"][0]
    assert (
        velocity["name"],
        velocity["association"],
        velocity["components"],
        velocity["unit"],
    ) == (
        "U",
        "cell",
        3,
        "m/s",
    )
    assert neutro["times"][0]["fields"][0]["unit"] == "W/m³"


def test_decomposed_field_must_exist_on_each_rank(tmp_path):
    case = tmp_path / "case"
    write_field(case / "processor0/0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
    write_field(case / "processor1/0.5/fluidRegion", "U", "0 1 -1 0 0 0 0", vector=True)
    request = {"caseDirectory": str(case), "templateId": "2d-fftf", "processes": 2}
    assert ffn_fields.list_run_fields(request)["regions"] == []
    incomplete = ffn_fields.list_run_fields({**request, "processes": 3})
    assert incomplete["findings"][0]["code"] == "openfoam.incomplete-decomposition"
    missing = ffn_fields.export_run_field(
        {**request, "region": "fluidRegion", "timeId": "0.5", "name": "T"}
    )
    assert missing["findings"][0]["code"] == "openfoam.field-unavailable"
    invalid = ffn_fields.export_run_field(
        {**request, "region": "fluidRegion", "timeId": "../0.5", "name": "T"}
    )
    assert invalid["findings"][0]["code"] == "openfoam.invalid-field-selection"
    assert not (tmp_path / "fields").exists()


def test_cache_tracks_selected_field_and_mesh_sources(tmp_path, monkeypatch):
    case = tmp_path / "case"
    field = write_field(case / "1", "T", "0 0 0 1 0 0 0")
    mesh = case / "constant/polyMesh"
    mesh.mkdir(parents=True)
    points = mesh / "points"
    points.write_text("points")
    calls = []

    class Grid:
        def save(self, path, *, binary):
            assert binary is False
            path.write_text(
                "# vtk DataFile Version 5.1\ntest VTK\nASCII\nDATASET UNSTRUCTURED_GRID\nPOINTS 1 float\n"
            )

    def read_grid(*args):
        calls.append(args)
        return Grid()

    monkeypatch.setattr(ffn_fields, "_read_grid", read_grid)
    request = {
        "caseDirectory": str(case),
        "templateId": "generic-pwr",
        "region": "default",
        "timeId": "1",
        "name": "T",
    }
    first = ffn_fields.export_run_field(request)
    assert first["success"]
    assert ffn_fields.export_run_field(request) == first
    assert len(calls) == 1
    assert Path(first["artifact"]).parent == tmp_path / "fields"
    Path(first["artifact"]).write_text("truncated")
    assert ffn_fields.export_run_field(request) == first
    assert len(calls) == 2
    points.write_text("updated mesh points")
    updated = ffn_fields.export_run_field(request)
    assert updated["artifact"] != first["artifact"]
    assert len(calls) == 3
    field.unlink()
    unavailable = ffn_fields.export_run_field(request)
    assert unavailable["findings"][0]["code"] == "openfoam.field-unavailable"
    assert len(calls) == 3


def test_frame_cache_rejects_ambiguous_or_changed_writes_and_evicts_older_entries(
    tmp_path, monkeypatch
):
    case = tmp_path / "case"
    mesh = case / "constant/polyMesh"
    mesh.mkdir(parents=True)
    for name in ("points", "faces", "owner", "neighbour", "boundary"):
        (mesh / name).write_text(name)

    class Grid:
        def save(self, path, *, binary):
            assert not binary
            path.write_text(
                "# vtk DataFile Version 5.1\ntest VTK\nASCII\nDATASET UNSTRUCTURED_GRID\nPOINTS 1 float\n"
            )

    monkeypatch.setattr(ffn_fields, "_read_grid", lambda *args, **kwargs: Grid())

    def unavailable_native_values(*args):
        raise ValueError("Native values unavailable")

    monkeypatch.setattr(ffn_fields, "_read_native_grid", unavailable_native_values)
    request = {
        "caseDirectory": str(case),
        "templateId": "generic-pwr",
        "regions": ["default"],
        "name": "T",
        "components": 1,
        "dimensions": [0, 0, 0, 1, 0, 0, 0],
    }
    initial_artifact = None
    for time in range(1, 18):
        write_field(case / str(time), "T", "0 0 0 1 0 0 0")
        response = ffn_fields.export_run_frame({**request, "timeId": str(time)})
        assert response["success"], response
        assert response["orderedMeshId"] is None
        initial_artifact = initial_artifact or Path(response["artifact"])
    assert len(list((tmp_path / "frames").glob("*.vtk"))) == 16
    assert not initial_artifact.exists()
    alias = write_field(case / "17.0", "T", "0 0 0 1 0 0 0")
    result = ffn_fields.export_run_frame({**request, "timeId": "17"})
    assert "exact written time" in result["findings"][0]["message"]
    alias.unlink()
    alias.parent.rmdir()
    write_field(case / "17", "T", "0 1 0 0 0 0 0")
    result = ffn_fields.export_run_frame({**request, "timeId": "17"})
    assert "has changed" in result["findings"][0]["message"]


def test_converter_error_preserves_inventory_and_writes_no_artifact(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "1", "D", "0 1 0 0 0 0 0", vector=True)

    def unavailable(*_args):
        raise ffn_fields.FieldError("openfoam.field-reader-unavailable", "PyVista is missing")

    monkeypatch.setattr(ffn_fields, "_read_grid", unavailable)
    request = {
        "caseDirectory": str(case),
        "templateId": "generic-pwr",
        "region": "default",
        "timeId": "1",
        "name": "D",
    }
    result = ffn_fields.export_run_field(request)
    assert not result["success"]
    assert result["findings"][0]["code"] == "openfoam.field-reader-unavailable"
    assert ffn_fields.list_run_fields(request)["regions"][0]["times"][0]["fields"][0]["name"] == "D"
    assert not list((tmp_path / "fields").iterdir())


def test_model_metrics_use_area_weights_and_power_at_the_saved_write(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
    (case / "log.GeN-Foam").write_text(
        "Time = 0.25\nTotal power in nuclearFuelPin = 25 W\n"
        "Time = 0.5\nTotal power in nuclearFuelPin = 101 W\n"
        "Total power in nuclearFuelPin = 110 W\n"
        "Time = 0.75\nTotal power in nuclearFuelPin = 999 W\n"
    )

    class Patch:
        n_cells = 2

        def __init__(self, values):
            self.cell_data = {"T": np.array(values), "Area": np.array([1.0, 3.0])}

        def compute_cell_sizes(self, *, length, volume):
            assert not length and not volume
            return self

    def read_blocks(_case, _shards, time, patches, fields):
        assert time == 0.5
        assert patches == ("/fluidRegion/patch/inlet", "/fluidRegion/patch/outlet")
        assert fields == ("T",)
        return {
            "fluidRegion": {"boundary": {"inlet": Patch([500, 600]), "outlet": Patch([560, 620])}}
        }

    monkeypatch.setattr(ffn_model_metrics, "read_case_blocks", read_blocks)
    response = ffn_model_metrics.summarize_run_model(
        {
            "caseDirectory": str(case),
            "templateId": "2d-fftf",
            "wedgeAngle": 2,
            "fullCorePower": 180000,
        }
    )
    assert response == {
        "success": True,
        "time": {"id": "0.5", "unit": "s"},
        "metrics": {
            "coolantInletTemperature": 575.0,
            "coolantOutletTemperature": 605.0,
            "coolantTemperatureRise": 30.0,
            "fullCorePower": 180000,
            "wedgeTargetPower": 1000.0,
            "wedgeFuelPinPower": 110.0,
        },
        "findings": [],
    }


def test_small_esfr_model_metrics_match_fftf_shape(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
    (case / "log.GeN-Foam").write_text(
        "Time = 0.5\nTotal power in nuclearFuelPin = 101 W\nTotal power in nuclearFuelPin = 110 W\n"
    )

    class Patch:
        n_cells = 2

        def __init__(self, values):
            self.cell_data = {"T": np.array(values), "Area": np.array([1.0, 3.0])}

        def compute_cell_sizes(self, *, length, volume):
            return self

    def read_blocks(_case, _shards, time, patches, fields):
        assert patches == ("/fluidRegion/patch/inlet", "/fluidRegion/patch/outlet")
        assert fields == ("T",)
        return {
            "fluidRegion": {"boundary": {"inlet": Patch([500, 600]), "outlet": Patch([560, 620])}}
        }

    monkeypatch.setattr(ffn_model_metrics, "read_case_blocks", read_blocks)
    response = ffn_model_metrics.summarize_run_model(
        {
            "caseDirectory": str(case),
            "templateId": "3d-small-esfr",
            "wedgeAngle": 2,
            "fullCorePower": 8.0e8,
        }
    )
    assert response["success"] is True
    assert response["time"] == {"id": "0.5", "unit": "s"}
    metrics = dict(response["metrics"])
    assert metrics.pop("wedgeTargetPower") == pytest.approx(8.0e8 * 2 / 360)
    assert metrics == {
        "coolantInletTemperature": 575.0,
        "coolantOutletTemperature": 605.0,
        "coolantTemperatureRise": 30.0,
        "fullCorePower": 8.0e8,
        "wedgeFuelPinPower": 110.0,
    }
    assert response["findings"] == []


def test_msr_model_metrics_omit_fuel_pin_power(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
    (case / "log.GeN-Foam").write_text("Time = 0.5\npower: 100 W\n")

    class Patch:
        n_cells = 2

        def __init__(self, values):
            self.cell_data = {"T": np.array(values), "Area": np.array([1.0, 3.0])}

        def compute_cell_sizes(self, *, length, volume):
            return self

    def read_blocks(_case, _shards, time, patches, fields):
        assert fields == ("T",)
        return {
            "fluidRegion": {"boundary": {"inlet": Patch([900, 900]), "outlet": Patch([910, 910])}}
        }

    monkeypatch.setattr(ffn_model_metrics, "read_case_blocks", read_blocks)
    response = ffn_model_metrics.summarize_run_model(
        {
            "caseDirectory": str(case),
            "templateId": "msr",
            "wedgeAngle": 2,
            "fullCorePower": 2.0e7,
        }
    )
    assert response["success"] is True
    metrics = dict(response["metrics"])
    assert metrics.pop("wedgeTargetPower") == pytest.approx(2.0e7 * 2 / 360)
    assert metrics == {
        "coolantInletTemperature": 900.0,
        "coolantOutletTemperature": 910.0,
        "coolantTemperatureRise": 10.0,
        "fullCorePower": 2.0e7,
    }
    assert response["findings"] == []


def test_htgr_model_metrics_include_peak_pebble_temperature(tmp_path, monkeypatch):
    case = tmp_path / "case"
    write_field(case / "0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
    write_field(case / "0.5/fluidRegion", "Tfav.nuclearSteadyStatePebble", "0 0 0 1 0 0 0")

    class Patch:
        n_cells = 2

        def __init__(self, values):
            self.cell_data = {"T": np.array(values), "Area": np.array([1.0, 3.0])}

        def compute_cell_sizes(self, *, length, volume):
            return self

    class Grid:
        n_cells = 2

        def __init__(self, **data):
            self.cell_data = {field: np.array(values) for field, values in data.items()}

    def read_blocks(_case, _shards, time, patches, fields):
        if patches == ("/fluidRegion/patch/inlet", "/fluidRegion/patch/outlet"):
            assert fields == ("T",)
            return {
                "fluidRegion": {
                    "boundary": {"inlet": Patch([520, 520]), "outlet": Patch([970, 970])}
                }
            }
        assert patches == ("/fluidRegion/internalMesh",)
        assert fields == ("Tfav.nuclearSteadyStatePebble",)
        return {
            "fluidRegion": {
                "internalMesh": Grid(**{"Tfav.nuclearSteadyStatePebble": [800.0, 1100.0]})
            }
        }

    monkeypatch.setattr(ffn_model_metrics, "read_case_blocks", read_blocks)
    response = ffn_model_metrics.summarize_run_model(
        {
            "caseDirectory": str(case),
            "templateId": "htgr",
            "wedgeAngle": 2,
            "fullCorePower": 1.0e7,
        }
    )
    assert response["success"] is True
    assert response["metrics"]["peakPebbleFuelTemperature"] == 1100.0
    assert response["metrics"]["coolantInletTemperature"] == 520.0
    assert response["metrics"]["coolantOutletTemperature"] == 970.0
    assert response["metrics"]["wedgeTargetPower"] == pytest.approx(1.0e7 * 2 / 360)
    assert "wedgeFuelPinPower" not in response["metrics"]
    assert response["findings"] == []


def test_wedge_field_inventory_covers_esfr_msr_and_htgr(tmp_path):
    for template_id in ("3d-small-esfr", "msr", "htgr"):
        case = tmp_path / template_id
        write_field(case / "0.5/fluidRegion", "T", "0 0 0 1 0 0 0")
        write_field(case / "0.5/fluidRegion", "U", "0 1 -1 0 0 0 0", vector=True)
        write_field(case / "0.5/neutroRegion", "powerDensity", "1 -1 -3 0 0 0 0")
        if template_id == "htgr":
            write_field(case / "0.5/fluidRegion", "Tfav.nuclearSteadyStatePebble", "0 0 0 1 0 0 0")
        result = ffn_fields.list_run_fields({"caseDirectory": str(case), "templateId": template_id})
        assert result["success"] is True, result
        regions = {region["id"]: region for region in result["regions"]}
        fluid_fields = {field["name"] for field in regions["fluidRegion"]["times"][0]["fields"]}
        assert fluid_fields >= {"T", "U"}
        if template_id == "htgr":
            assert "Tfav.nuclearSteadyStatePebble" in fluid_fields
        assert regions["neutroRegion"]["times"][0]["fields"][0]["name"] == "powerDensity"


def test_rod_metrics_restrict_peak_temperature_to_fuel_and_use_vector_magnitude(
    tmp_path, monkeypatch
):
    case = tmp_path / "case"
    write_field(case / "1", "D", "0 1 0 0 0 0 0", vector=True)
    temperature = write_field(case / "1", "T", "0 0 0 1 0 0 0")

    class Grid:
        n_cells = 2

        def __init__(self, **data):
            self.cell_data = {field: np.array(values) for field, values in data.items()}

    def read_blocks(_case, _shards, time, patches, fields, *, cell_zones):
        assert time == 1 and patches == ("internalMesh",)
        assert cell_zones == ("T" in fields)
        return {
            "internalMesh": Grid(T=[700, 1200], D=[[0.003, 0.004, 0], [0, 0, 0.001]]),
            "zones": {"cellZones": {"fuel": Grid(T=[600, 700])}},
        }

    monkeypatch.setattr(ffn_model_metrics, "read_case_blocks", read_blocks)
    request = {"caseDirectory": str(case), "templateId": "generic-pwr"}
    result = ffn_model_metrics.summarize_run_model(request)
    assert result["time"] == {"id": "1", "unit": "h"}
    assert result["metrics"] == {"peakFuelTemperature": 700, "peakRodDisplacement": 0.005}
    temperature.unlink()
    partial = ffn_model_metrics.summarize_run_model(request)
    assert partial["success"]
    assert partial["metrics"] == {"peakRodDisplacement": 0.005}
    assert partial["findings"][0]["code"] == "openfoam.rod-field-unavailable"


def test_model_metrics_skip_decomposition_time_missing_from_a_rank(tmp_path):
    case = tmp_path / "case"
    (case / "processor0/1").mkdir(parents=True)
    for rank in ("processor0", "processor1"):
        (case / rank / "0.5").mkdir(parents=True)
    result = ffn_model_metrics.summarize_run_model(
        {
            "caseDirectory": str(case),
            "templateId": "2d-fftf",
            "processes": 2,
            "wedgeAngle": 2,
            "fullCorePower": 1800,
        }
    )
    assert result["time"] == {"id": "0.5", "unit": "s"}
    assert result["metrics"] == {"fullCorePower": 1800, "wedgeTargetPower": 10}
    assert {finding["code"] for finding in result["findings"]} == {
        "openfoam.coolant-metrics-unavailable",
        "openfoam.wedge-fuel-pin-power-unavailable",
    }
