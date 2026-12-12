#!/usr/bin/env python3
"""Minimal-profile tests for the FESTIM case service."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

# Ensure the service modules are importable.
_SERVICE_DIR = Path(__file__).parent.parent.parent / "python"
sys.path.insert(0, str(_SERVICE_DIR))

import festim_service  # noqa: E402
import validate_festim_case  # noqa: E402


def test_importable_without_solver() -> None:
    """The service stays importable and exposes probe flags without solvers."""
    assert isinstance(festim_service.HAS_FESTIM, bool)
    assert isinstance(festim_service.HAS_DOLFINX, bool)


def test_forced_absence_require_deps(monkeypatch: pytest.MonkeyPatch) -> None:
    """Forcing festim absence makes _require_deps raise; import still works."""
    monkeypatch.setitem(sys.modules, "festim", None)
    monkeypatch.setattr(festim_service, "HAS_FESTIM", False)
    monkeypatch.setattr(festim_service, "HAS_DOLFINX", False)
    with pytest.raises(RuntimeError, match="FESTIM"):
        festim_service._require_deps()


def test_forced_absence_dolfinx(monkeypatch: pytest.MonkeyPatch) -> None:
    """Forcing dolfinx absence reports the solver stack as unavailable."""
    monkeypatch.setattr(festim_service, "HAS_FESTIM", True)
    monkeypatch.setattr(festim_service, "HAS_DOLFINX", False)
    with pytest.raises(RuntimeError, match="DOLFINx"):
        festim_service._require_deps()


def test_print_progress(capsys: pytest.CaptureFixture[str]) -> None:
    """Progress messages go to stderr, never stdout."""
    festim_service._print_progress("hello progress")
    captured = capsys.readouterr()
    assert "hello progress" in captured.err
    assert "hello progress" not in captured.out


def test_validate_case_empty_state() -> None:
    """An empty case state validates with no findings."""
    result = festim_service.validate_case({"state": {"subdomains": [], "settings": {}}})
    assert result["success"] is True
    assert result["findings"] == []


def test_validate_case_missing_state() -> None:
    """Cheap validation fires before any dependency gate."""
    result = festim_service.validate_case({})
    assert result["success"] is False
    assert "state" in result["error"]


def test_validate_case_zero_id() -> None:
    """A subdomain id of 0 is a structural error finding."""
    result = festim_service.validate_case({"state": {"subdomains": [{"id": 0}]}})
    assert result["success"] is False
    assert result["findings"]


def test_run_case_stub() -> None:
    """run_case returns the staged stub without executing FESTIM."""
    result = festim_service.run_case({"state": {"subdomains": []}})
    assert result["success"] is True
    assert "Execution is staged" in result["message"]


def test_run_case_missing_state() -> None:
    """A missing state on run is an error, even without solvers installed."""
    result = festim_service.run_case({})
    assert result["success"] is False
    assert "state" in result["error"]


def test_generate_model_py_stub() -> None:
    """Generation returns a stub script importing festim."""
    result = festim_service.generate_model_py({"state": {"subdomains": []}})
    assert result["success"] is True
    assert "import festim as F" in result["modelPy"]


def test_generate_missing_state() -> None:
    """A missing state on generate is an error."""
    result = festim_service.generate_model_py({})
    assert result["success"] is False
    assert "state" in result["error"]


def test_health_check_probes() -> None:
    """Health reports solver probes without requiring state."""
    result = festim_service.health_check({})
    assert result["success"] is True
    assert isinstance(result["festim"], bool)
    assert isinstance(result["dolfinx"], bool)


def test_validate_driver_empty_state() -> None:
    """The standalone validator driver mirrors the service validator."""
    result = validate_festim_case.validate_case({"state": {"subdomains": []}})
    assert result["success"] is True
    assert result["findings"] == []


def test_validate_driver_missing_state() -> None:
    """The standalone driver reports a missing state as an error finding."""
    result = validate_festim_case.validate_case({})
    assert result["success"] is False
    assert result["findings"]


def test_main_invalid_request_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    """An invalid request file yields the error shape and exit code 1."""
    request_file = tmp_path / "broken.json"
    request_file.write_text("{nope")
    monkeypatch.setattr(sys, "argv", ["festim_service", "--request", str(request_file)])
    assert festim_service.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is False
    assert payload["error"]
    assert payload["traceback"]


def test_main_missing_state_error_shape(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    """A request without state errors with the standard shape."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "validate"}))
    monkeypatch.setattr(sys, "argv", ["festim_service", "--request", str(request_file)])
    assert festim_service.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is False
    assert "state" in payload["error"]


def test_main_success(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    """main() prints one JSON result and exits 0 on success."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "runCase", "state": {"subdomains": []}}))
    monkeypatch.setattr(sys, "argv", ["festim_service", "--request", str(request_file)])
    assert festim_service.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is True


def test_main_unknown_operation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    """An unknown operation exits 1 with a clear error."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "bogus", "state": {}}))
    monkeypatch.setattr(sys, "argv", ["festim_service", "--request", str(request_file)])
    assert festim_service.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is False
    assert "Unknown operation" in payload["error"]


def test_cli_health(tmp_path: Path) -> None:
    """The CLI health operation returns probes over subprocess."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "health"}))
    result = subprocess.run(
        [sys.executable, "-m", "festim_service", "--request", str(request_file)],
        cwd=_SERVICE_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    parsed = json.loads(result.stdout)
    assert parsed["success"] is True
    assert "festim" in parsed


def test_cli_validate(tmp_path: Path) -> None:
    """The CLI validate operation validates over subprocess."""
    request_file = tmp_path / "request.json"
    request_file.write_text(json.dumps({"operation": "validate", "state": {"subdomains": []}}))
    result = subprocess.run(
        [sys.executable, "-m", "festim_service", "--request", str(request_file)],
        cwd=_SERVICE_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    parsed = json.loads(result.stdout)
    assert parsed["success"] is True
    assert parsed["findings"] == []


def _permeation_state() -> dict:
    """A valid 1D permeation state (single mesh block, analytic T)."""
    return {
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 0.5, 1]}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [{"id": 1, "kind": "particle", "volumeId": 1, "value": 0, "speciesId": 1}],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 2,
                "value": 1e20,
                "speciesId": 1,
            },
            {
                "id": 2,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 0,
                "speciesId": 1,
            },
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [
            {"id": 1, "kind": "total-volume", "filename": "inventory.csv"},
            {"id": 2, "kind": "species-export", "filename": "field.vtkhdf"},
        ],
    }


def _heat_only_state() -> dict:
    """A steady heat-only state: heat problem, no species, no coupling."""
    return {
        "metadata": {"name": "Heat only"},
        "mesh": [
            {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "vertices": [0, 0.5, 1]}
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "materialId": 1},
            {"id": 2, "kind": "surface", "x": 0},
            {"id": 3, "kind": "surface", "x": 1},
        ],
        "materials": [{"id": 1, "name": "W", "thermalConductivity": 100.0}],
        "species": [],
        "sources": [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1e6}],
        "initialConditions": [],
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-temperature", "subdomainId": 2, "value": 500}
        ],
        "temperature": [],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "TemperatureExport",
                "filename": "temperature.vtkhdf",
                "format": "vtkhdf",
            }
        ],
        "heatProblem": [
            {
                "id": 1,
                "name": "heat",
                "settings": {
                    "atol": 1e-8,
                    "rtol": 1e-10,
                    "maxIterations": 10,
                    "transient": False,
                    "elementDegree": 1,
                },
            }
        ],
        "coupledProblem": [],
    }


def _heat_transfer_template_state() -> dict:
    """State mirroring the shipped 2D heat-transfer starter defaults."""
    return {
        "metadata": {"name": "2D heat transfer — unit square"},
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "coordinateSystem": "cartesian",
                "meshDimension": 2,
                "volumeFile": "festim-meshes/unit-square-2d/volume.xdmf",
                "facetFile": "festim-meshes/unit-square-2d/facet.xdmf",
                "meshName": "Grid",
                "volumeMeshtagsName": "Grid",
                "surfaceMeshtagsName": "Grid",
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "name": "domain", "materialId": 1},
            {"id": 1, "kind": "surface", "name": "bottom"},
            {"id": 2, "kind": "surface", "name": "top"},
            {"id": 3, "kind": "surface", "name": "left"},
            {"id": 4, "kind": "surface", "name": "right"},
        ],
        "materials": [
            {
                "id": 1,
                "name": "Steel-like",
                "d0": 4.1e-7,
                "eD": 0.39,
                "thermalConductivity": {
                    "kind": "callable",
                    "args": ["T"],
                    "expr": "3 + 0.1 * T",
                },
            }
        ],
        "species": [],
        "sources": [
            {
                "id": 1,
                "kind": "heat",
                "volumeId": 1,
                "value": {"kind": "callable", "args": ["x"], "expr": "1 + 0.1 * x[0]"},
            }
        ],
        "initialConditions": [],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-temperature",
                "subdomainId": 3,
                "value": {
                    "kind": "callable",
                    "args": ["x"],
                    "expr": "350 + 20 * ufl.cos(x[0]) * ufl.sin(x[1])",
                },
            },
            {
                "id": 2,
                "kind": "heat-flux",
                "subdomainId": 1,
                "value": {
                    "kind": "callable",
                    "args": ["x", "T"],
                    "expr": "(100 * x[0]) * (300 + 3 * x[1] - T)",
                },
            },
            {
                "id": 3,
                "kind": "heat-flux",
                "subdomainId": 2,
                "value": {
                    "kind": "callable",
                    "args": ["x", "T"],
                    "expr": "(100 * x[0]) * (300 + 3 * x[1] - T)",
                },
            },
            {
                "id": 4,
                "kind": "heat-flux",
                "subdomainId": 4,
                "value": {
                    "kind": "callable",
                    "args": ["x"],
                    "expr": "10 + 3 * ufl.cos(x[0]) + ufl.sin(x[1])",
                },
            },
        ],
        "temperature": [],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "TemperatureExport",
                "filename": "temperature.vtkhdf",
                "format": "vtkhdf",
            }
        ],
        "heatProblem": [
            {
                "id": 1,
                "name": "Steady conduction",
                "transient": False,
                "handoff": False,
                "settings": {
                    "atol": 1e-9,
                    "rtol": 1e-9,
                    "maxIterations": 10,
                    "transient": False,
                    "elementDegree": 1,
                },
            }
        ],
        "coupledProblem": [],
    }


def _constant_advection_diffusion_state() -> dict:
    """State mirroring a constant-velocity 2D advection-diffusion case."""
    return {
        "metadata": {"name": "2D advection-diffusion — unit square"},
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "coordinateSystem": "cartesian",
                "meshDimension": 2,
                "volumeFile": "festim-meshes/unit-square-2d/volume.xdmf",
                "facetFile": "festim-meshes/unit-square-2d/facet.xdmf",
                "meshName": "Grid",
                "volumeMeshtagsName": "Grid",
                "surfaceMeshtagsName": "Grid",
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "name": "domain", "materialId": 1},
            {"id": 1, "kind": "surface", "name": "bottom"},
            {"id": 2, "kind": "surface", "name": "top"},
            {"id": 3, "kind": "surface", "name": "left"},
            {"id": 4, "kind": "surface", "name": "right"},
        ],
        "materials": [{"id": 1, "name": "Diffusion medium", "d0": 1.0, "eD": 0.0}],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [],
        "initialConditions": [],
        "boundaryConditions": [
            {"id": 1, "kind": "fixed-concentration", "subdomainId": 1, "speciesId": 1, "value": 0},
            {"id": 2, "kind": "fixed-concentration", "subdomainId": 2, "speciesId": 1, "value": 0},
            {"id": 3, "kind": "fixed-concentration", "subdomainId": 3, "speciesId": 1, "value": 1},
            {"id": 4, "kind": "outflow", "subdomainId": 4, "speciesId": 1},
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500.0}],
        "driftTerms": [
            {
                "id": 1,
                "kind": "advection",
                "name": "constant velocity",
                "speciesId": 1,
                "subdomainId": 1,
                "velocity": {"kind": "callable-t", "args": ["t"], "expr": "[0.001, 0.0]"},
                "velocityMagnitude": 0.001,
            }
        ],
        "settings": {
            "atol": 1e-10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [
            {
                "id": 1,
                "kind": "SpeciesExport",
                "speciesId": 1,
                "filename": "hydrogen.vtkhdf",
                "format": "vtkhdf",
            }
        ],
        "heatProblem": [],
        "coupledProblem": [],
    }


def _parabolic_advection_diffusion_state() -> dict:
    """State mirroring the shipped 2D advection-diffusion starter default."""
    state = _constant_advection_diffusion_state()
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "name": "parabolic channel velocity",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {
                "kind": "expression",
                "args": ["x"],
                "components": ["-4 * 0.001 * x[1] * (x[1] - 1)", "0.0"],
            },
            "velocityMagnitude": 0.001,
        }
    ]
    return state


def _messages(result: dict) -> list[str]:
    return [str(finding.get("message", "")) for finding in result.get("findings", [])]


def test_validate_permeation_state_passes() -> None:
    """A well-formed 1D permeation state validates with no errors."""
    result = festim_service.validate_case({"state": _permeation_state()})
    assert result["success"] is True
    assert result["findings"] == []


def test_validate_bad_id_mirrors_assertion() -> None:
    """id 0 mirrors the subdomain assertion with cause and fix."""
    state = _permeation_state()
    state["subdomains"][0] = {"id": 0, "kind": "volume", "borders": [0, 1], "material": "W"}
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("Volume subdomain id cannot be 0" in message for message in _messages(result))
    assert all(finding.get("fix") for finding in result["findings"])


def test_validate_duplicate_volume_id() -> None:
    """Duplicate volume ids mirror the volume uniqueness error."""
    state = _permeation_state()
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
        {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("Volume ids are not unique" in message for message in _messages(result))


def test_validate_duplicate_surface_id() -> None:
    """Duplicate surface ids mirror the surface uniqueness error."""
    state = _permeation_state()
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
        {"id": 2, "kind": "surface", "x": 1},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "Surface ids" in message and "are not unique" in message for message in _messages(result)
    )


def test_validate_no_volume_subdomains() -> None:
    """A mesh without volumes mirrors the missing-volume error."""
    state = _permeation_state()
    state["subdomains"] = []
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("No volume subdomains defined" in message for message in _messages(result))


def test_validate_untiled_outer_borders() -> None:
    """Volume borders that miss the domain borders are refused."""
    state = _permeation_state()
    state["subdomains"][0] = {"id": 1, "kind": "volume", "borders": [0, 0.5], "material": "W"}
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("borders dont match domain borders" in message for message in _messages(result))


def test_validate_untiled_gap() -> None:
    """Gapped neighbours mirror the adjacency error."""
    state = _permeation_state()
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 0.4], "material": "W"},
        {"id": 2, "kind": "volume", "borders": [0.6, 1], "material": "W"},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "Subdomain borders don't match to each other" in message for message in _messages(result)
    )


def test_validate_missing_d0() -> None:
    """A material without diffusion mirrors the D_0/D error."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "eD": 0.5}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("D_0 and D cannot both be None" in message for message in _messages(result))


def test_validate_missing_ed() -> None:
    """D_0 without E_D is refused with cause and fix."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": 1e-6}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("E_D" in message for message in _messages(result))


def test_validate_dict_material_match() -> None:
    """Per-species dicts with matching keys validate."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": {"H": 1e-6}, "eD": {"H": 0.5}}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert result["findings"] == []


def test_validate_dict_material_mismatch() -> None:
    """Per-species dicts with mismatched keys mirror the keys error."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": {"H": 1e-6}, "eD": {"D": 0.5}}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("D_0 and E_D have different keys" in message for message in _messages(result))


def test_validate_dict_material_solubility_mismatch() -> None:
    """Solubility dicts with mismatched keys mirror the solubility keys error."""
    state = _permeation_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1e-6,
            "eD": 0.5,
            "kS0": {"H": 1e20},
            "eKS": {"D": 0.1},
            "solubilityLaw": "sievert",
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("K_S_0 and E_K_S have different keys" in message for message in _messages(result))


def test_validate_dict_material_mixing() -> None:
    """Mixed float/dict pairs are refused."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": {"H": 1e-6}, "eD": 0.5}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("must be either floats or dicts" in message for message in _messages(result))


def test_validate_d_function_refused() -> None:
    """A direct D field is refused as not emittable from the schema."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "D": {"kind": "callable"}}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("fem.Function" in message for message in _messages(result))
    assert any("emittable" in message for message in _messages(result))


def test_validate_solubility_law_enum_and_warning() -> None:
    """Solubility law accepts enum-like values; mixed laws warn."""
    state = _permeation_state()
    state["materials"] = [
        {"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5, "solubilityLaw": "SIEVERT"},
        {"id": 2, "name": "EUROFER", "d0": 1e-6, "eD": 0.5, "solubilityLaw": "henry"},
    ]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 0.5], "material": "W"},
        {"id": 2, "kind": "volume", "borders": [0.5, 1], "material": "EUROFER"},
        {"id": 3, "kind": "surface", "x": 0},
        {"id": 4, "kind": "surface", "x": 1},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert any(finding.get("severity") == "warning" for finding in result["findings"])


def test_validate_immobile_allowed() -> None:
    """Immobile species validate as trapped species."""
    state = _permeation_state()
    state["species"] = [
        {"id": 1, "name": "H", "mobile": True},
        {"id": 2, "name": "Trap", "mobile": False},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True


def test_validate_trap_wiring() -> None:
    """Trap entries must reference a mobile species."""
    state = _permeation_state()
    state["traps"] = [
        {
            "id": 1,
            "name": "Trap",
            "mobileSpeciesId": 1,
            "k0": 1e-10,
            "eK": 0.2,
            "p0": 1e-12,
            "eP": 0.3,
            "n": 1e22,
            "volumeId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    bad = _permeation_state()
    bad["traps"] = [
        {
            "id": 1,
            "name": "Trap",
            "mobileSpeciesId": 99,
            "k0": 1e-10,
            "eK": 0.2,
            "p0": 1e-12,
            "eP": 0.3,
            "n": 1e22,
            "volumeId": 1,
        }
    ]
    bad_result = festim_service.validate_case({"state": bad})
    assert bad_result["success"] is False
    assert any("unknown mobile species" in message for message in _messages(bad_result))


def test_validate_arrhenius_p0_rules() -> None:
    """Arrhenius p0/Ep rules mirror the backward-rate errors."""
    forbidden = _permeation_state()
    forbidden["reactions"] = [
        {
            "id": 1,
            "kind": "arrhenius",
            "reactants": [1],
            "products": [],
            "k0": 1e-10,
            "eK": 0.2,
            "p0": 0.5,
            "eP": 0.3,
            "volumeId": 1,
        }
    ]
    result = festim_service.validate_case({"state": forbidden})
    assert result["success"] is False
    assert any("p_0 must be None" in message for message in _messages(result))
    assert any("E_p must be None" in message for message in _messages(result))
    required = _permeation_state()
    required["species"] = [
        {"id": 1, "name": "H", "mobile": True},
        {"id": 2, "name": "He", "mobile": True},
    ]
    required["reactions"] = [
        {
            "id": 1,
            "kind": "arrhenius",
            "reactants": [1],
            "products": [2],
            "k0": 1e-10,
            "eK": 0.2,
            "volumeId": 1,
        }
    ]
    result2 = festim_service.validate_case({"state": required})
    assert result2["success"] is False
    assert any("p_0 cannot be None" in message for message in _messages(result2))


def test_validate_generic_double_mapping_and_unused() -> None:
    """arg_to_species double-mapping errors; unused keys warn."""
    doubled = _permeation_state()
    doubled["reactions"] = [
        {
            "id": 1,
            "kind": "generic",
            "reactants": [1],
            "products": [],
            "forwardRate": {
                "kind": "callable",
                "args": ["c_A"],
                "expr": "1*c_A",
                "speciesDependentValue": {"c_A": 1},
            },
            "argToSpecies": {"c_A": 1},
            "volumeId": 1,
        }
    ]
    result = festim_service.validate_case({"state": doubled})
    assert result["success"] is False
    assert any("provide it in only one place" in message for message in _messages(result))
    unused = _permeation_state()
    unused["reactions"] = [
        {
            "id": 1,
            "kind": "generic",
            "reactants": [1],
            "products": [],
            "forwardRate": {"kind": "callable", "args": ["c_A"], "expr": "1*c_A"},
            "argToSpecies": {"c_A": 1, "c_B": 1},
            "volumeId": 1,
        }
    ]
    result2 = festim_service.validate_case({"state": unused})
    assert result2["success"] is True
    assert any(
        finding.get("severity") == "warning"
        and "not an argument of any reaction rate coefficient" in finding.get("message", "")
        for finding in result2["findings"]
    )


def test_validate_reaction_base_empty_reactant() -> None:
    """An empty reactant list mirrors the empty-reactant error."""
    state = _permeation_state()
    state["reactions"] = [
        {
            "id": 1,
            "kind": "base",
            "reactants": [],
            "products": [],
            "reactionRate": 1.0,
            "volumeId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "reactant must be an entry of one or more species" in message
        for message in _messages(result)
    )


def test_validate_decay_reaction() -> None:
    """Decay validates single reactant and positive float half-life."""
    multi = _permeation_state()
    multi["species"] = [
        {"id": 1, "name": "T", "mobile": True},
        {"id": 2, "name": "He", "mobile": True},
    ]
    multi["reactions"] = [
        {"id": 1, "kind": "decay", "reactants": [1, 2], "halfLife": 3.888e8, "volumeId": 1}
    ]
    result = festim_service.validate_case({"state": multi})
    assert result["success"] is False
    assert any("reactant must be a single species" in message for message in _messages(result))
    negative = _permeation_state()
    negative["reactions"] = [
        {"id": 1, "kind": "decay", "reactants": [1], "halfLife": -5, "volumeId": 1}
    ]
    result2 = festim_service.validate_case({"state": negative})
    assert result2["success"] is False
    assert any("half_life must be positive" in message for message in _messages(result2))
    bad_type = _permeation_state()
    bad_type["reactions"] = [
        {"id": 1, "kind": "decay", "reactants": [1], "halfLife": "bad", "volumeId": 1}
    ]
    result3 = festim_service.validate_case({"state": bad_type})
    assert result3["success"] is False
    assert any("half_life must be a float" in message for message in _messages(result3))


def test_validate_ic_time_refused() -> None:
    """Initial conditions with t mirror the time-function error."""
    state = _permeation_state()
    state["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "value": {"kind": "callable", "args": ["t"], "expr": "1+t"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "Initial condition cannot be a function of time." in message
        for message in _messages(result)
    )


def test_validate_heat_source_passes_without_temperature() -> None:
    """A constant heat source validates."""
    state = _permeation_state()
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 5}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True


def test_validate_pressure_seven_combos() -> None:
    """All seven pressure callable arg combos validate."""
    for args in (["x"], ["t"], ["T"], ["x", "t"], ["x", "T"], ["t", "T"], ["x", "t", "T"]):
        state = _permeation_state()
        state["boundaryConditions"] = [
            {
                "id": 1,
                "kind": "sievert",
                "subdomainId": 2,
                "s0": 1e-6,
                "eS": 0.2,
                "pressure": {"kind": "callable", "args": args, "expr": "1e5"},
                "speciesId": 1,
            }
        ]
        result = festim_service.validate_case({"state": state})
        assert result["success"] is True, args
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "henry",
            "subdomainId": 2,
            "h0": 1e-6,
            "eH": 0.2,
            "pressure": {"kind": "callable", "args": ["x", "t"], "expr": "1e5"},
            "speciesId": 1,
        }
    ]
    assert festim_service.validate_case({"state": state})["success"] is True


def test_validate_fixed_temperature_and_heat_flux() -> None:
    """FixedTemperatureBC rejects T; HeatFluxBC validates."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-temperature",
            "subdomainId": 2,
            "value": {"kind": "callable", "args": ["T"], "expr": "500+T"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("FixedTemperatureBC" in message for message in _messages(result))
    ok = _permeation_state()
    ok["boundaryConditions"] = [
        {"id": 1, "kind": "heat-flux", "subdomainId": 2, "value": 1000},
        {"id": 2, "kind": "fixed-temperature", "subdomainId": 3, "value": 500},
    ]
    assert festim_service.validate_case({"state": ok})["success"] is True


def test_validate_weak_penalty() -> None:
    """Weak enforcement without penalty mirrors the solver assert."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 2,
            "value": 1.0,
            "speciesId": 1,
            "enforceWeakly": True,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "Penalty parameter must be given for weakly enforced" in message
        for message in _messages(result)
    )
    assert any("10-100" in message for message in _messages(result))


def test_validate_heat_type_guards() -> None:
    """Heat problems guard source and boundary types."""
    state = _permeation_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1.0,
            "eD": 0.0,
            "thermalConductivity": 1.0,
            "density": 1.0,
            "heatCapacity": 1.0,
        }
    ]
    state["heatProblem"] = [{"id": 1, "name": "heat"}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 1.0,
        "elementDegree": 1,
        "stepsize": {"initialValue": 0.1},
    }
    state["sources"] = [{"id": 1, "kind": "particle", "volumeId": 1, "value": 1, "speciesId": 1}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "sources must be a list of festim.HeatSource objects" in message
        for message in _messages(result)
    )
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1}]
    state["boundaryConditions"] = [
        {"id": 1, "kind": "fixed-concentration", "subdomainId": 2, "value": 1, "speciesId": 1}
    ]
    result2 = festim_service.validate_case({"state": state})
    assert result2["success"] is False
    assert any(
        "boundary_conditions must be a list of festim.FixedTemperatureBC" in message
        for message in _messages(result2)
    )


def test_validate_thermal_triple_required() -> None:
    """Transient heat problems require the thermal triple."""
    state = _permeation_state()
    state["heatProblem"] = [{"id": 1, "name": "heat"}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 1.0,
        "elementDegree": 1,
        "stepsize": {"initialValue": 0.1},
    }
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("thermal_conductivity" in message for message in _messages(result))


def test_validate_coupled_final_time_and_transient() -> None:
    """Coupled problems require transient and equal final times."""
    state = _permeation_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1.0,
            "eD": 0.0,
            "thermalConductivity": 1.0,
            "density": 1.0,
            "heatCapacity": 1.0,
        }
    ]
    state["coupledProblem"] = [{"id": 1, "name": "coupled"}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": False,
        "elementDegree": 1,
        "stepsize": {"initialValue": 0.1},
    }
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("must be set to transient" in message for message in _messages(result))
    state["settings"]["transient"] = True
    state["settings"]["finalTime"] = 1.0
    state["coupledProblem"] = [
        {"id": 1, "name": "coupled", "heatFinalTime": 2.0, "hydrogenFinalTime": 1.0}
    ]
    result2 = festim_service.validate_case({"state": state})
    assert result2["success"] is False
    assert any(
        "Final time values" in message and "must be the same" in message
        for message in _messages(result2)
    )


def test_validate_coupled_discontinuous_refused() -> None:
    """Discontinuous coupled problems are refused with cause and fix."""
    state = _permeation_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1.0,
            "eD": 0.0,
            "thermalConductivity": 1.0,
            "density": 1.0,
            "heatCapacity": 1.0,
        }
    ]
    state["coupledProblem"] = [{"id": 1, "name": "coupled", "kind": "discontinuous"}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 1.0,
        "elementDegree": 1,
        "stepsize": {"initialValue": 0.1},
    }
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("not currently supported" in message for message in _messages(result))


def test_validate_custom_quantity_kwargs() -> None:
    """Custom quantities accept species/D/T/x/t kwargs only."""
    state = _permeation_state()
    state["exports"] = [
        {
            "id": 1,
            "kind": "custom-quantity",
            "subdomainId": 1,
            "filename": "custom.csv",
            "title": "Total",
            "expr": {"kind": "callable", "args": ["H", "T"], "expr": "H"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    bad = _permeation_state()
    bad["exports"] = [
        {
            "id": 1,
            "kind": "custom-quantity",
            "subdomainId": 1,
            "filename": "custom.csv",
            "expr": {"kind": "callable", "args": ["y"], "expr": "y"},
        }
    ]
    bad_result = festim_service.validate_case({"state": bad})
    assert bad_result["success"] is False
    assert any("CustomQuantity kwargs" in message for message in _messages(bad_result))


def test_validate_surface_reaction_gas_species_refused() -> None:
    """Surface kinetics refuse GasSpecies pressures."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "surface-reaction",
            "subdomainId": 2,
            "gasPressure": {"kind": "gasSpecies", "name": "H2"},
            "reactantIds": [1],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("GasSpecies" in message for message in _messages(result))


def test_surface_exports_use_surface_keyword() -> None:
    """Surface quantities pass the FESTIM ``surface=`` keyword, not ``subdomain=``."""
    state = _permeation_state()
    state["exports"] = [
        {"id": 1, "kind": "SurfaceFlux", "speciesId": 1, "surfaceId": 3, "filename": "flux.csv"},
        {"id": 2, "kind": "TotalSurface", "speciesId": 1, "surfaceId": 3, "filename": "total.csv"},
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.SurfaceFlux(" in model_py
    assert "F.TotalSurface(" in model_py
    assert "F.SurfaceFlux(field=H, surface=surf_3" in model_py
    assert "F.TotalSurface(field=H, surface=surf_3" in model_py


def test_generate_model_py_dict_materials() -> None:
    """Generation emits per-species dict literals."""
    state = _permeation_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": {"H": 1e-6}, "eD": {"H": 0.5}}]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "'H':" in model_py
    assert "D_0={" in model_py


def test_generate_model_py_heat_and_coupled() -> None:
    """Generation emits heat and coupled branches."""
    state = _permeation_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1.0,
            "eD": 0.0,
            "thermalConductivity": 1.0,
            "density": 1.0,
            "heatCapacity": 1.0,
        }
    ]
    state["heatProblem"] = [{"id": 1, "name": "heat"}]
    state["coupledProblem"] = [{"id": 1, "name": "coupled", "nonMatchingMeshes": True}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 1.0,
        "elementDegree": 1,
        "stepsize": {"initialValue": 0.1},
    }
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1}]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    assert "HeatTransferProblem" in str(result.get("heatModelPy", ""))
    assert "CoupledTransientHeatTransferHydrogenTransport" in str(result.get("coupledModelPy", ""))
    assert "nmm_interpolate" in str(result.get("coupledModelPy", ""))


def test_is_heat_only_predicate() -> None:
    """Heat-only needs a heat problem, no species, and no coupled problem."""
    assert festim_service._is_heat_only(_heat_only_state()) is True
    hydrogen = _heat_only_state()
    hydrogen["species"] = [{"id": 1, "name": "H", "mobile": True}]
    assert festim_service._is_heat_only(hydrogen) is False
    coupled = _heat_only_state()
    coupled["coupledProblem"] = [{"id": 1}]
    assert festim_service._is_heat_only(coupled) is False
    assert festim_service._is_heat_only(_permeation_state()) is False


def test_validate_heat_only_steady_passes() -> None:
    """A steady heat-only case validates without hydrogen species."""
    result = festim_service.validate_case({"state": _heat_only_state()})
    assert result["success"] is True
    assert result["findings"] == []


def test_generate_model_py_heat_only_primary_script() -> None:
    """Heat-only generation returns the runnable heat model as model.py."""
    result = festim_service.generate_model_py({"state": _heat_only_state()})
    assert result["success"] is True
    assert result["files"] == ["model.py"]
    assert "heatModelPy" not in result
    model_py = str(result["modelPy"])
    assert "F.HeatTransferProblem(" in model_py
    assert "HydrogenTransportProblem" not in model_py
    assert "heat_model.initialise()" in model_py
    assert "heat_model.run()" in model_py
    # Heat settings come from heatProblem[0].settings, not the project defaults.
    assert "atol=1e-08" in model_py
    assert "atol=10000000000.0" not in model_py
    assert "F.HeatSource(" in model_py
    assert "F.FixedTemperatureBC(" in model_py
    assert "heat_model.exports = heat_exports" in model_py
    assert "F.TemperatureExport(" in model_py


def test_generate_model_py_heat_transfer_template() -> None:
    """The 2D heat-transfer starter emits a runnable heat model with mixed BCs."""
    state = _heat_transfer_template_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]
    assert festim_service._is_heat_only(state) is True

    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    assert result["files"] == ["model.py"]
    model_py = str(result["modelPy"])
    assert "import ufl" in model_py
    assert "F.HeatTransferProblem(" in model_py
    assert "HydrogenTransportProblem" not in model_py
    assert "thermal_conductivity=lambda T: 3 + 0.1 * T" in model_py
    assert "F.HeatSource(value=lambda x: 1 + 0.1 * x[0]" in model_py
    assert "F.FixedTemperatureBC(subdomain=surf_3" in model_py
    assert model_py.count("F.HeatFluxBC(") == 3
    assert model_py.count("(100 * x[0]) * (300 + 3 * x[1] - T)") == 2
    assert "F.TemperatureExport(filename='temperature.vtkhdf', format='vtkhdf')" in model_py
    assert "atol=1e-09" in model_py


def test_generate_model_py_constant_velocity_advection() -> None:
    """A constant velocity literal emits the shared fem.Function helper and an outflow."""
    state = _constant_advection_diffusion_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "def _festim_constant_velocity(dx_mesh, values):" in model_py
    assert (
        "F.AdvectionTerm(velocity=lambda t: _festim_constant_velocity(mesh.mesh, [0.001, 0.0]), "
        "subdomain=vol_1, species=H)" in model_py
    )
    assert "F.OutflowBC(subdomain=surf_4, species=H)" in model_py
    assert "drift_terms = [" in model_py
    assert "F.SpeciesExport(filename='hydrogen.vtkhdf', field=[H], format='vtkhdf')" in model_py
    assert "F.HeatTransferProblem(" not in model_py
    assert "velocity_space = " not in model_py


def test_generate_model_py_spatial_velocity_expression() -> None:
    """A spatial velocity expression builds a vector fem.Function on the model mesh."""
    state = _parabolic_advection_diffusion_state()
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "import basix" in model_py
    assert "import dolfinx.fem" in model_py
    assert (
        "velocity_space = dolfinx.fem.functionspace(mesh.mesh, "
        'basix.ufl.element("Lagrange", mesh.mesh.topology.cell_name(), 2, '
        "shape=(mesh.mesh.geometry.dim,)))" in model_py
    )
    assert "velocity = dolfinx.fem.Function(velocity_space)" in model_py
    assert (
        "velocity.interpolate(lambda x: np.array([np.broadcast_to(component, "
        "x.shape[1]) for component in (-4 * 0.001 * x[1] * (x[1] - 1), 0.0)]))" in model_py
    )
    assert "F.AdvectionTerm(velocity=velocity, subdomain=vol_1, species=H)" in model_py
    assert "F.OutflowBC(subdomain=surf_4, species=H)" in model_py
    assert "_festim_constant_velocity" not in model_py


def test_generate_model_py_uploaded_velocity_checkpoint() -> None:
    """An uploaded fem.Function velocity is read on the model mesh."""
    state = _parabolic_advection_diffusion_state()
    state["driftTerms"][0]["velocity"] = {
        "kind": "fem-function",
        "filename": "velocity.h5",
        "checkpoint": {
            "filename": "velocity.h5",
            "name": "parabolic_velocity",
            "timestamp": 0.0,
            "backend": "h5py",
            "family": "P",
            "order": 1,
            "meshId": 1,
        },
    }
    validated = festim_service.validate_case({"state": state})
    assert validated["success"] is True
    assert validated["valid"] is True, validated["findings"]

    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "def _festim_velocity_from_checkpoint(" in model_py
    assert (
        "_festim_velocity_from_checkpoint(mesh.mesh, 'velocity.h5', 'parabolic_velocity', "
        "0.0, 'P', 1, 'h5py')" in model_py
    )
    assert "F.AdvectionTerm(velocity=_festim_velocity_from_checkpoint(" in model_py

    missing_name = json.loads(json.dumps(state))
    missing_name["driftTerms"][0]["velocity"]["checkpoint"].pop("name")
    missing = festim_service.validate_case({"state": missing_name})
    assert missing["success"] is False
    codes = {finding.get("code") for finding in missing.get("findings", [])}
    assert "checkpoint.missing-name" in codes


def test_generate_model_py_multiple_spatial_velocities() -> None:
    """Each spatial velocity term gets its own function so the drift list is not rebound."""
    state = _parabolic_advection_diffusion_state()
    second = json.loads(json.dumps(state["driftTerms"][0]))
    second["id"] = 2
    second["name"] = "second profile"
    second["velocity"]["components"] = ["0.0", "-4 * 0.002 * x[1] * (x[1] - 1)"]
    state["driftTerms"].append(second)

    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "velocity_space_0 = dolfinx.fem.functionspace(" in model_py
    assert "velocity_space_1 = dolfinx.fem.functionspace(" in model_py
    assert "velocity_0 = dolfinx.fem.Function(velocity_space_0)" in model_py
    assert "velocity_1 = dolfinx.fem.Function(velocity_space_1)" in model_py
    assert "F.AdvectionTerm(velocity=velocity_0, subdomain=vol_1, species=H)" in model_py
    assert "F.AdvectionTerm(velocity=velocity_1, subdomain=vol_1, species=H)" in model_py


def test_generate_model_py_heat_entry_settings_fallback() -> None:
    """Entry-level heat transient/finalTime are honored when settings are absent."""
    state = _heat_only_state()
    state["heatProblem"][0].pop("settings")
    state["heatProblem"][0]["transient"] = True
    state["heatProblem"][0]["finalTime"] = 42.0
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "transient=True" in model_py
    assert "final_time=42.0" in model_py


def test_generate_model_py_heat_only_transient_settings() -> None:
    """A transient heat-only case emits final time and stepsize from heat settings."""
    state = _heat_only_state()
    state["materials"][0].update({"density": 19000.0, "heatCapacity": 134.0})
    state["heatProblem"][0]["settings"].update(
        {"transient": True, "finalTime": 10.0, "stepsize": {"initialValue": 0.1}}
    )
    assert festim_service.validate_case({"state": state})["success"] is True
    result = festim_service.generate_model_py({"state": state})
    model_py = str(result["modelPy"])
    assert "transient=True" in model_py
    assert "final_time=10.0" in model_py
    assert "heat_settings.stepsize = F.Stepsize(initial_value=0.1)" in model_py


def test_run_case_heat_only_writes_model_py(tmp_path: Path) -> None:
    """run_case writes the primary heat script as model.py and nothing else."""
    result = festim_service.run_case(
        {"state": _heat_only_state(), "outputDirectory": str(tmp_path)}
    )
    assert result["success"] is True
    assert (tmp_path / "model.py").is_file()
    assert not (tmp_path / "heat_model.py").exists()
    assert "modelPy" in result
    assert "HydrogenTransportProblem" not in str(result["modelPy"])
    assert "HeatTransferProblem" in str(result["modelPy"])


def test_generate_model_py_heat_handoff_keeps_hydrogen_model() -> None:
    """The hydrogen handoff path still imports and splits the heat model."""
    state = _permeation_state()
    state["materials"][0]["thermalConductivity"] = 100.0
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1e6}]
    state["boundaryConditions"].append(
        {"id": 3, "kind": "fixed-temperature", "subdomainId": 2, "value": 500}
    )
    state["heatProblem"] = [{"id": 1, "handoff": True}]
    state["temperature"] = [{"id": 1, "kind": "heat-handoff"}]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    heat_py = str(result.get("heatModelPy", ""))
    assert "from heat_model import heat_model" in model_py
    assert "HydrogenTransportProblem" in model_py
    # Heat sources and heat BCs belong to the heat model only.
    assert "F.HeatSource(" not in model_py
    assert "F.FixedTemperatureBC(" not in model_py
    assert "F.HeatSource(" in heat_py
    assert "F.FixedTemperatureBC(" in heat_py
    assert "HeatTransferProblem" in heat_py


def test_validate_t_only_uses_x() -> None:
    """A t-only descriptor that references x mirrors the scalar error."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 2,
            "value": {"kind": "callable", "args": ["t"], "expression": "1 + x[0]"},
            "speciesId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "self.value should return a float or an int" in message for message in _messages(result)
    )


def test_validate_heat_source_refused() -> None:
    """Heat sources mirror the temperature-dependence error."""
    state = _permeation_state()
    state["sources"] = [
        {
            "id": 1,
            "kind": "heat",
            "volumeId": 1,
            "value": {"kind": "callable", "args": ["T"], "expression": "1 + T"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "HeatSource cannot be temperature dependent" in message for message in _messages(result)
    )


def test_validate_bad_stepsize() -> None:
    """A non-numeric stepsize mirrors the stepsize type error."""
    state = _permeation_state()
    state["settings"] = {"stepsize": "fast"}
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "stepsize must be an of type int, float or festim.Stepsize" in message
        for message in _messages(result)
    )


def test_validate_export_time_and_milestone_tolerances() -> None:
    """Export-time and milestone tolerances mirror the TS bounds."""
    ok = _permeation_state()
    ok["settings"] = dict(
        ok.get("settings", {}),
        exportTimeAtol=0,
        exportTimeRtol=1e-5,
        stepsize={"initialValue": 1.0, "milestoneTolerance": 1e-5},
    )
    assert festim_service.validate_case({"state": ok})["success"] is True

    bad_atol = _permeation_state()
    bad_atol["settings"] = dict(bad_atol.get("settings", {}), exportTimeAtol=-1)
    result = festim_service.validate_case({"state": bad_atol})
    assert result["success"] is False
    assert any("exportTimeAtol" in message for message in _messages(result))

    bad_rtol = _permeation_state()
    bad_rtol["settings"] = dict(bad_rtol.get("settings", {}), exportTimeRtol="wide")
    result = festim_service.validate_case({"state": bad_rtol})
    assert result["success"] is False
    assert any("exportTimeRtol" in message for message in _messages(result))

    bad_milestone = _permeation_state()
    bad_milestone["settings"] = dict(
        bad_milestone.get("settings", {}),
        stepsize={"initialValue": 1.0, "milestoneTolerance": 0},
    )
    result = festim_service.validate_case({"state": bad_milestone})
    assert result["success"] is False
    assert any("milestoneTolerance" in message for message in _messages(result))


def test_validate_callable_tolerances() -> None:
    """atol/rtol accept positive constants or t-only callables; x/T are refused."""
    callable_state = _permeation_state()
    callable_state["settings"] = dict(
        callable_state.get("settings", {}),
        atol={"kind": "tCallable", "expr": "1e10 if t < 100 else 1e8"},
        rtol={"kind": "tCallable", "expr": "1e-10"},
    )
    assert festim_service.validate_case({"state": callable_state})["success"] is True

    spatial = _permeation_state()
    spatial["settings"] = dict(
        spatial.get("settings", {}),
        atol={"kind": "tCallable", "expr": "1e10 * x[0]"},
    )
    result = festim_service.validate_case({"state": spatial})
    assert result["success"] is False
    assert "invalid-atol" in {finding.get("code") for finding in result["findings"]}

    negative = _permeation_state()
    negative["settings"] = dict(negative.get("settings", {}), rtol=0)
    result = festim_service.validate_case({"state": negative})
    assert result["success"] is False
    assert "invalid-rtol" in {finding.get("code") for finding in result["findings"]}


def test_validate_adaptive_stepsize_rules() -> None:
    """Every adaptive stepsize field mirrors the TS validation codes."""
    valid = _permeation_state()
    valid["settings"] = dict(
        valid.get("settings", {}),
        transient=True,
        finalTime=3600,
        stepsize={
            "initialValue": 0.5,
            "growthFactor": 1.2,
            "cutbackFactor": 0.5,
            "targetNbIterations": 4,
            "maxStepsize": 10,
            "milestones": [10, 100],
            "milestoneTolerance": 1e-6,
        },
    )
    assert festim_service.validate_case({"state": valid})["success"] is True

    bad_growth = _permeation_state()
    bad_growth["settings"] = dict(
        bad_growth.get("settings", {}),
        stepsize={"initialValue": 0.5, "growthFactor": 1, "cutbackFactor": 0.5},
    )
    result = festim_service.validate_case({"state": bad_growth})
    assert "invalid-stepsize-growth" in {finding.get("code") for finding in result["findings"]}

    bad_cutback = _permeation_state()
    bad_cutback["settings"] = dict(
        bad_cutback.get("settings", {}),
        stepsize={"initialValue": 0.5, "growthFactor": 1.2, "cutbackFactor": 1},
    )
    result = festim_service.validate_case({"state": bad_cutback})
    assert "invalid-stepsize-cutback" in {finding.get("code") for finding in result["findings"]}

    bad_target = _permeation_state()
    bad_target["settings"] = dict(
        bad_target.get("settings", {}),
        stepsize={"initialValue": 0.5, "targetNbIterations": 0},
    )
    result = festim_service.validate_case({"state": bad_target})
    assert "invalid-stepsize-target" in {finding.get("code") for finding in result["findings"]}

    max_below_initial = _permeation_state()
    max_below_initial["settings"] = dict(
        max_below_initial.get("settings", {}),
        stepsize={"initialValue": 1.0, "maxStepsize": 0.5},
    )
    result = festim_service.validate_case({"state": max_below_initial})
    assert "stepsize.max-below-initial" in {finding.get("code") for finding in result["findings"]}

    bad_callable_max = _permeation_state()
    bad_callable_max["settings"] = dict(
        bad_callable_max.get("settings", {}),
        stepsize={"initialValue": 1.0, "maxStepsize": {"kind": "tCallable", "expr": "10 * x[0]"}},
    )
    result = festim_service.validate_case({"state": bad_callable_max})
    assert "invalid-stepsize-max" in {finding.get("code") for finding in result["findings"]}

    non_adaptive = _permeation_state()
    non_adaptive["settings"] = dict(
        non_adaptive.get("settings", {}),
        stepsize={"initialValue": 1.0, "milestones": [10]},
    )
    result = festim_service.validate_case({"state": non_adaptive})
    assert "stepsize.milestones-not-adaptive" in {
        finding.get("code") for finding in result["findings"]
    }

    near_overlap = _permeation_state()
    near_overlap["settings"] = dict(
        near_overlap.get("settings", {}),
        stepsize={
            "initialValue": 0.5,
            "growthFactor": 1.2,
            "cutbackFactor": 0.5,
            "milestones": [10, 10.000005],
        },
    )
    result = festim_service.validate_case({"state": near_overlap})
    assert result["success"] is True
    assert "stepsize.milestone-overlap" in {finding.get("code") for finding in result["findings"]}


def test_validate_run_config() -> None:
    """The project run configuration validates processes and hosts."""
    ok = _permeation_state()
    ok["run"] = {"processes": 2, "hosts": ["node1", "node2"]}
    assert festim_service.validate_case({"state": ok})["success"] is True

    bad_processes = _permeation_state()
    bad_processes["run"] = {"processes": 0}
    result = festim_service.validate_case({"state": bad_processes})
    assert "invalid-run-processes" in {finding.get("code") for finding in result["findings"]}

    bad_hosts = _permeation_state()
    bad_hosts["run"] = {"processes": 2, "hosts": [" node1 ", "node1"]}
    result = festim_service.validate_case({"state": bad_hosts})
    assert "invalid-run-hosts" in {finding.get("code") for finding in result["findings"]}

    bad_shape = _permeation_state()
    bad_shape["run"] = "parallel"
    result = festim_service.validate_case({"state": bad_shape})
    assert "invalid-run-config" in {finding.get("code") for finding in result["findings"]}


def test_validate_stress_drift_fields() -> None:
    """StressDriftTerm requires V_H and sigma_h and warns on inert inputs."""
    valid = _drift_state()
    valid["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": 2e-6,
            "hydrostaticStress": {"kind": "spatial", "expr": "-1e8 * x[0]", "args": ["x"]},
        }
    ]
    assert festim_service.validate_case({"state": valid})["success"] is True

    missing = _drift_state()
    missing["driftTerms"] = [{"id": 1, "kind": "stress", "speciesId": 1, "subdomainId": 1}]
    result = festim_service.validate_case({"state": missing})
    assert result["success"] is False
    messages = _messages(result)
    assert any("partial molar volume" in message for message in messages)
    assert any("hydrostatic stress" in message for message in messages)

    zero = _drift_state()
    zero["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": 0,
            "hydrostaticStress": -1e8,
        }
    ]
    result = festim_service.validate_case({"state": zero})
    assert result["success"] is True
    codes = {finding.get("code") for finding in result["findings"]}
    assert "zero-velocity" in codes
    assert "uniform-stress" in codes

    time_only = _drift_state()
    time_only["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": 2e-6,
            "hydrostaticStress": {"kind": "tCallable", "expr": "-1e8 * t"},
        }
    ]
    result = festim_service.validate_case({"state": time_only})
    assert result["success"] is True
    assert "uniform-stress" in {finding.get("code") for finding in result["findings"]}

    temperature_only = _drift_state()
    temperature_only["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": 2e-6,
            "hydrostaticStress": {"kind": "callable", "expr": "-1e8 + 0.0 * T", "args": ["T"]},
        }
    ]
    result = festim_service.validate_case({"state": temperature_only})
    assert result["success"] is True
    assert "uniform-stress" not in {finding.get("code") for finding in result["findings"]}

    spatial_time_only = _drift_state()
    spatial_time_only["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": {"kind": "tCallable", "expr": "2e-6 * x[0]"},
            "hydrostaticStress": {"kind": "spatial", "expr": "-1e8 * x[0]", "args": ["x"]},
        }
    ]
    result = festim_service.validate_case({"state": spatial_time_only})
    assert result["success"] is False
    assert any("partial molar volume" in message for message in _messages(result))


def test_validate_bad_coordinate_system() -> None:
    """An unknown coordinate system mirrors the coordinate error."""
    state = _permeation_state()
    state["mesh"] = [{"id": 1, "kind": "mesh1d", "coordinateSystem": "polar", "vertices": [0, 1]}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("coordinate_system must be one of" in message for message in _messages(result))


def test_validate_unsupported_pressure_callable() -> None:
    """A pressure callable over unknown args is refused."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "sievert",
            "subdomainId": 2,
            "S_0": 1e-6,
            "E_S": 0.2,
            "pressure": {"kind": "callable", "args": ["y"], "expression": "1e5 + y"},
            "speciesId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("pressure function not supported" in message for message in _messages(result))


def test_validate_gas_species_refused() -> None:
    """GasSpecies pressures are refused until enclosures exist."""
    state = _permeation_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "sievert",
            "subdomainId": 2,
            "S_0": 1e-6,
            "E_S": 0.2,
            "pressure": {"kind": "gas", "args": ["T"]},
            "speciesId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("GasSpecies" in message for message in _messages(result))
    state2 = _permeation_state()
    state2["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "sievert",
            "subdomainId": 2,
            "S_0": 1e-6,
            "E_S": 0.2,
            "gasPressure": {"name": "H2"},
            "speciesId": 1,
        }
    ]
    result2 = festim_service.validate_case({"state": state2})
    assert result2["success"] is False
    assert any("GasSpecies" in message for message in _messages(result2))


def test_generate_model_py_permeation_shape() -> None:
    """Generation emits the 1D model graph in fixed order."""
    result = festim_service.generate_model_py({"state": _permeation_state()})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "import festim as F" in model_py
    assert "Mesh1D" in model_py
    assert "VolumeSubdomain1D" in model_py
    assert "SievertsBC" in model_py or "FixedConcentrationBC" in model_py
    assert "HydrogenTransportProblem" in model_py
    assert "initialise" in model_py
    assert "run" in model_py
    assert model_py.index("Mesh1D") < model_py.index("HydrogenTransportProblem")
    assert model_py.index("HydrogenTransportProblem") < model_py.index("initialise")
    assert model_py.index("initialise") < model_py.index("run")
    for section in (
        "# Mesh",
        "# Subdomains",
        "# Materials",
        "# Species",
        "# Sources",
        "# Boundary conditions",
        "# Temperature",
        "# Settings",
        "# Exports",
    ):
        assert section in model_py
    assert model_py.index("# Mesh") < model_py.index("# Subdomains")
    assert model_py.index("# Subdomains") < model_py.index("# Species")
    assert model_py.index("# Species") < model_py.index("# Exports")


def test_generate_model_py_empty_shape() -> None:
    """The empty case keeps the header and mesh stub."""
    result = festim_service.generate_model_py({"state": {"subdomains": []}})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert model_py.startswith("#!/usr/bin/env python3")
    assert "import festim as F" in model_py
    assert "# No mesh defined (empty project)" in model_py


def test_run_case_staged_success() -> None:
    """A valid case stages without executing the solver."""
    result = festim_service.run_case({"state": _permeation_state()})
    assert result["success"] is True
    assert "Execution is staged" in result["message"]
    assert result.get("staged") is True
    assert "artifacts" in result
    assert "findings" in result


def test_run_case_stages_model_artifact(tmp_path: Path) -> None:
    """Staging writes the model script to the output directory."""
    result = festim_service.run_case(
        {"state": _permeation_state(), "outputDirectory": str(tmp_path)}
    )
    assert result["success"] is True
    assert result["artifacts"]
    staged = tmp_path / "model.py"
    assert staged.is_file()
    assert "HydrogenTransportProblem" in staged.read_text(encoding="utf-8")


def test_run_case_validation_failure() -> None:
    """An invalid case is not staged."""
    state = _permeation_state()
    state["subdomains"][0] = {"id": 0, "kind": "volume", "borders": [0, 1], "material": "W"}
    result = festim_service.run_case({"state": state})
    assert result["success"] is False
    assert result["findings"]


def test_run_case_mpi_staged() -> None:
    """Multi-process staging runs under mpirun with the folded-CSV note."""
    result = festim_service.run_case({"state": _permeation_state(), "mpi": {"processes": 4}})
    assert result["success"] is True
    assert "mpirun -np 4" in result["message"]
    assert "folds" in result["message"] or "canonical" in result["message"]


def test_run_case_mpi_interior_manifold_refused() -> None:
    """Interior manifolds refuse multi-process runs with an explanation."""
    state = {
        "mesh": [
            {
                "id": 1,
                "kind": "mesh1d",
                "coordinateSystem": "cartesian",
                "vertices": [0, 0.5, 1],
                "meshDimension": 1,
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
            {"id": 2, "kind": "volume", "dim": 0, "material": "W", "placement": "interior"},
            {"id": 3, "kind": "surface", "x": 0},
        ],
        "materials": [{"id": 1, "name": "W", "d0": 1e-6, "eD": 0.5}],
        "species": [{"id": 1, "name": "H", "mobile": True, "subdomains": [1]}],
        "boundaryConditions": [
            {
                "id": 1,
                "kind": "fixed-concentration",
                "subdomainId": 3,
                "value": 1e20,
                "speciesId": 1,
            }
        ],
        "temperature": [{"id": 1, "kind": "constant", "value": 500}],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
            "stepsize": {"initialValue": 1.0},
        },
        "exports": [],
        "problemKind": "discontinuous",
    }
    result = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert result["success"] is False
    assert "parallel" in str(result["error"]).lower()


def test_run_case_mpi_profile_warning() -> None:
    """Profile exports warn about per-rank truncation under mpirun."""
    state = _permeation_state()
    state["exports"] = [
        {"id": 1, "kind": "profile1d", "speciesId": 1, "subdomainId": 1},
    ]
    result = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert result["success"] is True
    assert any(
        finding.get("severity") == "warning" and "truncated" in finding.get("message", "")
        for finding in result["findings"]
    )


def test_validate_settings_snes_key_refused() -> None:
    """SNES keys in petsc_options are refused with cause and fix."""
    state = _permeation_state()
    state["settings"] = dict(state["settings"], petscOptions={"snes_atol": 1e-10})
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("snes_atol" in message for message in _messages(result))


def test_validate_settings_convergence_criterion() -> None:
    """Unknown convergence criteria are refused."""
    state = _permeation_state()
    state["settings"] = dict(state["settings"], convergenceCriterion="bogus")
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("convergence_criterion" in message for message in _messages(result))
    good = _permeation_state()
    good["settings"] = dict(good["settings"], convergenceCriterion="incremental")
    assert festim_service.validate_case({"state": good})["success"] is True


def test_validate_settings_element_immobile_and_progress() -> None:
    """element_immobile accepts DG/CG/P; show_progress_bar must be a bool."""
    for value in ("DG", "CG", "P", "P→CG"):
        state = _permeation_state()
        state["settings"] = dict(state["settings"], elementImmobile=value)
        assert festim_service.validate_case({"state": state})["success"] is True, value
    bad = _permeation_state()
    bad["settings"] = dict(bad["settings"], elementImmobile="FE", showProgressBar="yes")
    result = festim_service.validate_case({"state": bad})
    assert result["success"] is False
    assert any("element_immobile" in message for message in _messages(result))
    assert any("show_progress_bar" in message for message in _messages(result))


def test_validate_settings_handoff_field_refused() -> None:
    """OpenMC handoff fields slip nothing through the settings validator."""
    state = _permeation_state()
    state["settings"] = dict(state["settings"], openmcTallyImport={"tallyId": 1})
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("not part of the FESTIM solver settings" in message for message in _messages(result))


def test_generate_model_py_petsc_and_progress_bar() -> None:
    """Generation emits petsc_options and show_progress_bar."""
    state = _permeation_state()
    state["settings"] = dict(
        state["settings"],
        petscOptions={"snes_type": "newtonls", "ksp_type": "preonly"},
        showProgressBar=False,
        elementImmobile="P",
    )
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "petsc_options={'snes_type': 'newtonls', 'ksp_type': 'preonly'}" in model_py
    assert "model.show_progress_bar = False" in model_py
    assert "element_immobile='CG'" in model_py


def test_generate_model_py_discontinuous_omits_element_immobile() -> None:
    """The discontinuous problem class does not accept element_immobile."""
    state = _permeation_state()
    state["problemKind"] = "discontinuous"
    volume_ids = [entry["id"] for entry in state["subdomains"] if entry.get("kind") == "volume"]
    state["species"][0]["subdomains"] = volume_ids
    state["settings"] = dict(state["settings"], elementImmobile="DG")
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.HydrogenTransportProblemDiscontinuous(" in model_py
    assert "element_immobile" not in model_py


def test_generate_heat_model_keeps_petsc_options_on_hydrogen_only() -> None:
    """HeatTransferProblem has no petsc_options argument on the supported 2.2 line."""
    state = _permeation_state()
    state["settings"] = dict(
        state["settings"],
        transient=True,
        finalTime=1.0,
        stepsize={"initialValue": 0.1},
        petscOptions={"snes_type": "newtonls", "pc_type": "gamg"},
    )
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1.0,
            "eD": 0.0,
            "thermalConductivity": 1.0,
            "density": 1.0,
            "heatCapacity": 1.0,
        }
    ]
    state["heatProblem"] = [{"id": 1, "name": "heat"}]
    state["sources"] = [{"id": 1, "kind": "heat", "volumeId": 1, "value": 1}]
    state["boundaryConditions"] = [
        {"id": 1, "kind": "fixed-temperature", "subdomainId": 2, "value": 500}
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    heat_py = str(result.get("heatModelPy", ""))
    assert "heat_model = F.HeatTransferProblem(" in heat_py
    assert "petsc_options=" not in heat_py
    assert "petsc_options={'snes_type': 'newtonls', 'pc_type': 'gamg'}" in str(result["modelPy"])


def test_fold_duplicate_csv_rows() -> None:
    """Repeated identical blocks fold to the first copy."""
    block = "t(s),Total\n0,1\n1,2\n"
    folded, removed = festim_service.fold_duplicate_csv_rows(block * 3)
    assert folded == block
    assert removed == 6
    unchanged, removed2 = festim_service.fold_duplicate_csv_rows(block)
    assert unchanged == block
    assert removed2 == 0


def test_fold_duplicate_csv_rows_single_header() -> None:
    """One header with repeated per-rank rows folds to one row set."""
    text = "t(s),Total\n0.0,0.5\n1.0,0.4\n0.0,0.5\n1.0,0.4\n"
    folded, removed = festim_service.fold_duplicate_csv_rows(text)
    assert folded == "t(s),Total\n0.0,0.5\n1.0,0.4\n"
    assert removed == 2


def test_validate_driver_state_flag(tmp_path: Path) -> None:
    """The standalone driver accepts a --state file."""
    state_file = tmp_path / "state.json"
    state_file.write_text(json.dumps(_permeation_state()))
    result = subprocess.run(
        [sys.executable, str(_SERVICE_DIR / "validate_festim_case.py"), "--state", str(state_file)],
        cwd=_SERVICE_DIR,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0
    parsed = json.loads(result.stdout)
    assert parsed["success"] is True
    assert parsed["findings"] == []


def _drift_state() -> dict:
    state = _permeation_state()
    state["temperature"] = [{"id": 1, "kind": "xt"}]
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 2,
            "value": 1e20,
            "speciesId": 1,
        },
        {"id": 2, "kind": "outflow", "subdomainId": 3, "speciesId": 1},
    ]
    return state


def _cfd_state() -> dict:
    """A valid same-mesh CFD import produced by the field handoff driver."""
    checkpoint = "channel.cfd-fields.h5"
    return {
        "metadata": {"name": "CFD channel"},
        "mesh": [
            {
                "id": 1,
                "kind": "xdmf",
                "volumeFile": "channel.cfd-mesh.xdmf",
                "facetFile": "channel.cfd-mesh.xdmf",
                "meshName": "mesh",
                "volumeMeshtagsName": "mesh_tags",
                "surfaceMeshtagsName": "mesh_tags",
                "coordinateSystem": "cartesian",
                "meshDimension": 3,
            }
        ],
        "subdomains": [
            {"id": 1, "kind": "volume", "materialId": 1},
            {"id": 1, "kind": "surface"},
            {"id": 2, "kind": "surface"},
        ],
        "materials": [
            {
                "id": 1,
                "name": "FLiBe",
                "d0": 1e-7,
                "eD": 0.2,
                "kS0": 1e20,
                "eKS": 0.1,
                "solubilityLaw": "sievert",
                "diffusivity": {
                    "kind": "checkpoint",
                    "checkpoint": {
                        "filename": checkpoint,
                        "name": "D_eff",
                        "timestamp": 0,
                        "backend": "h5py",
                        "family": "P",
                        "order": 1,
                        "meshId": 1,
                    },
                    "source": "cfd",
                    "cfdImportId": 1,
                    "materialId": 1,
                    "speciesId": 1,
                },
            }
        ],
        "species": [{"id": 1, "name": "H", "mobile": True}],
        "sources": [
            {
                "id": 2,
                "kind": "particle",
                "speciesId": 1,
                "volumeId": 1,
                "checkpoint": {
                    "filename": checkpoint,
                    "name": "tritProd",
                    "timestamp": 0,
                    "backend": "h5py",
                    "family": "P",
                    "order": 1,
                    "meshId": 1,
                },
            }
        ],
        "boundaryConditions": [{"id": 1, "kind": "outflow", "subdomainId": 2, "speciesId": 1}],
        "temperature": [
            {
                "id": 1,
                "kind": "checkpoint",
                "file": checkpoint,
                "checkpointName": "T",
                "checkpointTimestamp": 0,
                "checkpointBackend": "h5py",
                "checkpointMeshId": 1,
            }
        ],
        "settings": {
            "atol": 1e10,
            "rtol": 1e-10,
            "maxIterations": 30,
            "transient": False,
            "elementDegree": 1,
        },
        "exports": [],
        "driftTerms": [
            {
                "id": 2,
                "kind": "advection",
                "speciesId": 1,
                "subdomainId": 1,
                "velocity": {
                    "kind": "fem-function",
                    "filename": checkpoint,
                    "checkpoint": {
                        "filename": checkpoint,
                        "name": "U",
                        "timestamp": 0,
                        "backend": "h5py",
                        "family": "P",
                        "order": 1,
                        "meshId": 1,
                    },
                },
            }
        ],
        "cfd": [
            {
                "id": 1,
                "casePath": "channel.foam",
                "sourceTime": 2.5,
                "region": "default",
                "cellType": "hexahedron",
                "cellCount": 512,
                "meshFile": "channel.cfd-mesh.xdmf",
                "facetFile": "channel.cfd-mesh.xdmf",
                "checkpointFile": checkpoint,
                "fields": {
                    "velocity": "U",
                    "temperature": "T",
                    "turbulentViscosity": "nut",
                    "source": "tritProd",
                    "diffusivity": "D_eff",
                },
                "source": {
                    "kind": "particle",
                    "name": "tritProd",
                    "unit": "1/m^3/s",
                    "scale": 1,
                    "speciesId": 1,
                    "volumeId": 1,
                },
                "diffusivity": {
                    "materialId": 1,
                    "speciesId": 1,
                    "turbulentSchmidtNumber": 0.5,
                    "stabilizationDelta": 0.1,
                    "includeStabilization": True,
                },
                "patches": [
                    {"name": "inlet", "type": "patch", "tag": 1},
                    {"name": "outlet", "type": "patch", "tag": 2},
                ],
                "importedAt": "2026-01-01T00:00:00.000Z",
            }
        ],
    }


def test_validate_xdmf_mesh_missing_files() -> None:
    """XDMF meshes require volume and facet files."""
    state = _drift_state()
    state["mesh"] = [{"id": 1, "kind": "xdmf"}]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
        {"id": 3, "kind": "surface", "x": 1},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("MeshFromXDMF requires" in message for message in _messages(result))


def test_validate_xdmf_and_coordinate_dimension_rules() -> None:
    """XDMF meshes validate; spherical-3D and cylindrical-3D are refused."""
    ok = _drift_state()
    ok["mesh"] = [
        {
            "id": 1,
            "kind": "xdmf",
            "volumeFile": "mesh.xdmf",
            "facetFile": "mesh.xdmf",
            "meshName": "mesh",
            "volumeMeshtagsName": "mesh_tags",
            "surfaceMeshtagsName": "mesh_tags",
            "coordinateSystem": "cylindrical",
            "meshDimension": 2,
        }
    ]
    ok["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
        {"id": 3, "kind": "surface", "x": 1},
    ]
    ok["exports"] = [
        {"id": 1, "kind": "species-export", "filename": "field.vtkhdf", "format": "vtkhdf"}
    ]
    assert festim_service.validate_case({"state": ok})["success"] is True
    bad_spherical = dict(ok)
    bad_spherical["mesh"] = [dict(ok["mesh"][0], coordinateSystem="spherical", meshDimension=3)]
    result = festim_service.validate_case({"state": bad_spherical})
    assert result["success"] is False
    assert any("one-dimensional domains only" in message for message in _messages(result))
    bad_cylindrical = dict(ok)
    bad_cylindrical["mesh"] = [dict(ok["mesh"][0], coordinateSystem="cylindrical", meshDimension=3)]
    result2 = festim_service.validate_case({"state": bad_cylindrical})
    assert result2["success"] is False
    assert any("cannot be used for 3D" in message for message in _messages(result2))


def test_validate_disconnected_blocks_warning() -> None:
    """Disconnected blocks validate when tiled; gaps warn as uncoupled."""
    state = _drift_state()
    state["mesh"] = [
        {
            "id": 1,
            "kind": "mesh1d",
            "coordinateSystem": "cartesian",
            "blocks": [[0, 0.5, 1], [2, 2.5, 3]],
        }
    ]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
        {"id": 2, "kind": "volume", "borders": [2, 3], "material": "W"},
        {"id": 3, "kind": "surface", "x": 0},
        {"id": 4, "kind": "surface", "x": 3},
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert any(
        finding.get("severity") == "warning" and "gaps are uncoupled" in finding.get("message", "")
        for finding in result["findings"]
    )
    overlap = _drift_state()
    overlap["mesh"] = [
        {"id": 1, "kind": "mesh1d", "coordinateSystem": "cartesian", "blocks": [[0, 1], [0.5, 2]]}
    ]
    overlap["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 2], "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
    ]
    result2 = festim_service.validate_case({"state": overlap})
    assert result2["success"] is False
    assert any("must not overlap" in message for message in _messages(result2))


def test_validate_locator_fallback() -> None:
    """Several bare volumes on a DOLFINx mesh need locators; one bare volume is fine."""
    several = _drift_state()
    several["mesh"] = [
        {"id": 1, "kind": "dolfinx", "dolfinxMesh": "m", "coordinateSystem": "cartesian"}
    ]
    several["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W"},
        {"id": 2, "kind": "volume", "material": "W"},
        {"id": 3, "kind": "surface", "x": 0},
    ]
    result = festim_service.validate_case({"state": several})
    assert result["success"] is False
    assert any("must have a locator" in message for message in _messages(result))
    single = _drift_state()
    single["mesh"] = [
        {"id": 1, "kind": "dolfinx", "dolfinxMesh": "m", "coordinateSystem": "cartesian"}
    ]
    single["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
        {"id": 3, "kind": "surface", "x": 1},
    ]
    # A single bare volume claims all cells; 1D surface positions still locate surfaces.
    result_single = festim_service.validate_case({"state": single})
    assert result_single["success"] is True
    located = _drift_state()
    located["mesh"] = [
        {"id": 1, "kind": "dolfinx", "dolfinxMesh": "m", "coordinateSystem": "cartesian"}
    ]
    located["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W", "locator": {"kind": "x-le", "value": 0.5}},
        {"id": 2, "kind": "surface", "locator": {"kind": "isclose", "value": 0}},
        {"id": 3, "kind": "surface", "locator": {"kind": "x-le", "value": 1}},
    ]
    assert festim_service.validate_case({"state": located})["success"] is True


def test_validate_region_links() -> None:
    """Region links need unique selectors; unsorted order warns for remesh stability."""
    state = _drift_state()
    state["regionLinks"] = [
        {"selector": "b", "id": 1, "kind": "volume"},
        {"selector": "a", "id": 1, "kind": "volume"},
    ]
    result = festim_service.validate_case({"state": state})
    assert any(
        finding.get("severity") == "warning"
        and "sorted selector order" in finding.get("message", "")
        for finding in result["findings"]
    )
    duplicate = _drift_state()
    duplicate["regionLinks"] = [
        {"selector": "a", "id": 1, "kind": "volume"},
        {"selector": "a", "id": 1, "kind": "volume"},
    ]
    result2 = festim_service.validate_case({"state": duplicate})
    assert result2["success"] is False
    assert any("Duplicate region selector" in message for message in _messages(result2))


def test_validate_drift_uniform_and_outflow_hint() -> None:
    """Soret/EMT uniform warnings and the OutflowBC outlet hint."""
    state = _permeation_state()
    state["driftTerms"] = [
        {"id": 1, "kind": "soret", "speciesId": 1, "Q_star": 0.2, "subdomainId": 1}
    ]
    result = festim_service.validate_case({"state": state})
    assert any(
        finding.get("severity") == "warning" and "spatially uniform" in finding.get("message", "")
        for finding in result["findings"]
    )
    assert any(
        finding.get("severity") == "warning" and "closed end" in finding.get("message", "")
        for finding in result["findings"]
    )
    state["boundaryConditions"] = [
        {"id": 1, "kind": "fixed-concentration", "subdomainId": 2, "value": 1e20, "speciesId": 1},
        {"id": 2, "kind": "outflow", "subdomainId": 3, "speciesId": 1},
    ]
    result_ok = festim_service.validate_case({"state": state})
    assert not any("closed end" in finding.get("message", "") for finding in result_ok["findings"])


def test_validate_advection_velocity_guard() -> None:
    """Velocity callables must be exactly callable(t); x-bearing is refused."""
    state = _drift_state()
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {"kind": "callable", "args": ["x", "t"], "expr": "x[0]"},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("only be a function of time arg t" in message for message in _messages(result))


def test_validate_deprecated_advection_terms() -> None:
    """The deprecated advection_terms property is accepted with a warning."""
    state = _drift_state()
    state["advectionTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {"kind": "callable-t", "expr": "field", "args": ["t"]},
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert any(
        finding.get("severity") == "warning" and "deprecated" in finding.get("message", "").lower()
        for finding in result["findings"]
    )


def test_validate_high_peclet_advisory() -> None:
    """Large cell Peclet warns as a refinement advisory."""
    state = _drift_state()
    state["materials"] = [{"id": 1, "name": "W", "d0": 1e-10, "eD": 0.5}]
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {"kind": "callable-t", "expr": "field", "args": ["t"]},
            "velocityMagnitude": 1.0,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert any(
        finding.get("severity") == "warning" and "Peclet" in finding.get("message", "")
        for finding in result["findings"]
    )


def test_validate_spatial_velocity_expression() -> None:
    """Spatial velocity expressions need 2D/3D, one component per axis, and no t."""
    valid = _parabolic_advection_diffusion_state()
    valid_result = festim_service.validate_case({"state": valid})
    assert valid_result["success"] is True, valid_result["findings"]
    assert valid_result["valid"] is True, valid_result["findings"]

    one_dimensional = _drift_state()
    one_dimensional["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {"kind": "expression", "args": ["x"], "components": ["0.0"]},
        }
    ]
    one_dimensional_result = festim_service.validate_case({"state": one_dimensional})
    assert "drift.terms.unsupported-velocity-dimension" in {
        finding.get("code") for finding in one_dimensional_result["findings"]
    }

    missing = _parabolic_advection_diffusion_state()
    missing["driftTerms"][0]["velocity"].pop("components")
    missing_result = festim_service.validate_case({"state": missing})
    assert "drift.terms.invalid-velocity-components" in {
        finding.get("code") for finding in missing_result["findings"]
    }

    extra = _parabolic_advection_diffusion_state()
    extra["driftTerms"][0]["velocity"]["components"] = ["0.0", "0.0", "0.0"]
    extra_result = festim_service.validate_case({"state": extra})
    assert "drift.terms.invalid-velocity-components" in {
        finding.get("code") for finding in extra_result["findings"]
    }

    empty = _parabolic_advection_diffusion_state()
    empty["driftTerms"][0]["velocity"]["components"] = ["0.0", " "]
    empty_result = festim_service.validate_case({"state": empty})
    assert "drift.terms.invalid-velocity-components" in {
        finding.get("code") for finding in empty_result["findings"]
    }

    time_dependent = _parabolic_advection_diffusion_state()
    time_dependent["driftTerms"][0]["velocity"]["components"] = ["t", "0.0"]
    time_result = festim_service.validate_case({"state": time_dependent})
    assert "drift.terms.invalid-velocity-expression" in {
        finding.get("code") for finding in time_result["findings"]
    }


def test_validate_checkpoint_backend_and_viz_refusal() -> None:
    """Viz formats are refused with the dofmap explanation; backends must be adios2/h5py."""
    state = _drift_state()
    state["temperature"] = [
        {
            "id": 1,
            "kind": "checkpoint",
            "file": "field.vtkhdf",
            "checkpointBackend": "adios2",
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("interpolated onto mesh nodes" in message for message in _messages(result))
    source_format = _drift_state()
    source_format["temperature"] = [
        {
            "id": 1,
            "kind": "checkpoint",
            "file": "state.bp",
            "checkpointSourceFormat": "vtx",
        }
    ]
    result = festim_service.validate_case({"state": source_format})
    assert result["success"] is False
    assert any("interpolated onto mesh nodes" in message for message in _messages(result))
    backend = _drift_state()
    backend["initialConditions"] = [
        {"id": 1, "kind": "concentration", "checkpoint": {"filename": "state.bp", "backend": "vtx"}}
    ]
    result2 = festim_service.validate_case({"state": backend})
    assert result2["success"] is False
    assert any("Unknown backend" in message for message in _messages(result2))
    ok = _drift_state()
    ok["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {
                "filename": "state.h5",
                "name": "H",
                "timestamp": 1,
                "backend": "h5py",
                "family": "P",
                "order": 1,
                "meshId": 1,
            },
        }
    ]
    assert festim_service.validate_case({"state": ok})["success"] is True


def test_validate_source_and_ic_checkpoint_fields() -> None:
    """Source/IC checkpoints require a name and validate backend/timestamp."""
    ok = _permeation_state()
    ok["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {
                "filename": "state.h5",
                "name": "H",
                "timestamp": 1,
                "backend": "h5py",
                "family": "P",
                "order": 1,
                "meshId": 1,
            },
        }
    ]
    ok["sources"][0]["checkpoint"] = {
        "filename": "source.bp",
        "name": "H",
        "timestamp": 2,
        "backend": "adios2",
    }
    result = festim_service.validate_case({"state": ok})
    assert result["success"] is True
    assert "checkpoint-value-conflict" in {finding.get("code") for finding in result["findings"]}

    missing_name = _permeation_state()
    missing_name["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {"filename": "state.bp"},
        }
    ]
    result = festim_service.validate_case({"state": missing_name})
    assert "missing-checkpoint-name" in {finding.get("code") for finding in result["findings"]}

    mismatch = _permeation_state()
    mismatch["sources"][0]["checkpoint"] = {
        "filename": "state.h5",
        "name": "H",
        "backend": "adios2",
    }
    result = festim_service.validate_case({"state": mismatch})
    assert "checkpoint-backend-mismatch" in {finding.get("code") for finding in result["findings"]}

    timestamp = _permeation_state()
    timestamp["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {"filename": "state.bp", "name": "H", "timestamp": -1},
        }
    ]
    result = festim_service.validate_case({"state": timestamp})
    assert "invalid-checkpoint-timestamp" in {finding.get("code") for finding in result["findings"]}

    bad_file = _permeation_state()
    bad_file["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {"filename": "state.txt", "name": "H"},
        }
    ]
    result = festim_service.validate_case({"state": bad_file})
    assert "invalid-checkpoint-file" in {finding.get("code") for finding in result["findings"]}


def test_validate_export_times_and_post_processing_guards() -> None:
    """Export times are positive/sorted/deduped; derived and mixed-domain guards fire."""
    unsorted = _permeation_state()
    unsorted["exports"] = [
        {
            "id": 1,
            "kind": "species-export",
            "filename": "field.vtkhdf",
            "format": "vtkhdf",
            "times": [10, 1, 10],
        }
    ]
    result = festim_service.validate_case({"state": unsorted})
    assert "exports.unsorted-times" in {finding.get("code") for finding in result["findings"]}

    invalid = _permeation_state()
    invalid["exports"] = [
        {
            "id": 1,
            "kind": "species-export",
            "filename": "field.vtkhdf",
            "format": "vtkhdf",
            "times": [0, -1],
        }
    ]
    result = festim_service.validate_case({"state": invalid})
    assert "exports.invalid-times" in {finding.get("code") for finding in result["findings"]}

    near = _permeation_state()
    near["exports"] = [
        {
            "id": 1,
            "kind": "species-export",
            "filename": "field.vtkhdf",
            "format": "vtkhdf",
            "times": [1, 1.000001],
        }
    ]
    result = festim_service.validate_case({"state": near})
    assert "exports.near-duplicate-times" in {finding.get("code") for finding in result["findings"]}

    cylindrical = _permeation_state()
    cylindrical["mesh"][0]["coordinateSystem"] = "cylindrical"
    result = festim_service.validate_case({"state": cylindrical})
    assert "exports.non-cartesian-derived" in {
        finding.get("code") for finding in result["findings"]
    }
    cylindrical["exports"] = [
        {"id": 1, "kind": "surface-flux", "filename": "flux.csv", "surfaceId": 2, "speciesId": 1}
    ]
    result = festim_service.validate_case({"state": cylindrical})
    assert "exports.non-cartesian-derived" not in {
        finding.get("code") for finding in result["findings"]
    }

    mixed = _manifold_state()
    mixed["exports"] = [
        {
            "id": 1,
            "kind": "custom-field-export",
            "filename": "custom.vtkhdf",
            "format": "vtkhdf",
            "expression": "x[0]",
            "subdomainId": 2,
            "times": [1, 2],
        }
    ]
    result = festim_service.validate_case({"state": mixed})
    codes = {finding.get("code") for finding in result["findings"]}
    assert "exports.mixed-domain-times" in codes
    assert "exports.mixed-domain-time-expression" not in codes
    mixed["exports"][0]["expression"] = "t * x[0]"
    result = festim_service.validate_case({"state": mixed})
    assert "exports.mixed-domain-time-expression" in {
        finding.get("code") for finding in result["findings"]
    }


def test_validate_profile_parallel_finding_requires_mpi() -> None:
    """A serial manifold case does not get the Profile1D parallel finding."""
    state = _manifold_state()
    state["exports"] = [{"id": 1, "kind": "profile1d", "speciesId": 1}]
    result = festim_service.validate_case({"state": state})
    assert "exports.profile1d-parallel" not in {
        finding.get("code") for finding in result["findings"]
    }
    state["run"] = {"processes": 2}
    result = festim_service.validate_case({"state": state})
    assert "exports.profile1d-parallel" in {finding.get("code") for finding in result["findings"]}


def test_generate_model_py_source_checkpoint_and_export_times() -> None:
    """Source checkpoints take precedence and field exports emit times/backends."""
    state = _permeation_state()
    state["sources"][0]["checkpoint"] = {
        "filename": "source.h5",
        "name": "H",
        "timestamp": 1,
        "backend": "h5py",
        "family": "P",
        "order": 1,
        "meshId": 1,
    }
    state["exports"] = [
        {
            "id": 1,
            "kind": "species-export",
            "filename": "state.h5",
            "format": "checkpoint",
            "times": [10, 1, 10],
        },
        {
            "id": 2,
            "kind": "temperature-export",
            "filename": "temperature.bp",
            "format": "checkpoint",
            "times": [2],
        },
        {"id": 3, "kind": "profile1d", "speciesId": 1, "times": [3]},
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "read_function_from_file" in model_py
    assert "backend='h5py'" in model_py
    assert "times=[1, 10]" in model_py
    assert "times=[2]" in model_py
    assert "backend='adios2'" in model_py
    assert "F.Profile1DExport(field=H, times=[3])" in model_py


def test_validate_log_level() -> None:
    """Only INFO and DEBUG log levels validate."""
    state = _drift_state()
    state["settings"] = dict(state.get("settings", {}), logLevel="VERBOSE")
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("log level must be INFO or DEBUG" in message for message in _messages(result))
    state["settings"] = dict(state.get("settings", {}), logLevel="DEBUG")
    assert festim_service.validate_case({"state": state})["success"] is True


def test_generate_model_py_xdmf_drift_checkpoint() -> None:
    """Generation emits XDMF ingestion, drift terms, and checkpoint restarts."""
    state = _drift_state()
    state["mesh"] = [
        {
            "id": 1,
            "kind": "xdmf",
            "volumeFile": "mesh.xdmf",
            "facetFile": "mesh.xdmf",
            "meshName": "mesh",
            "volumeMeshtagsName": "mesh_tags",
            "surfaceMeshtagsName": "mesh_tags",
            "coordinateSystem": "cylindrical",
        }
    ]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "material": "W"},
        {"id": 2, "kind": "surface", "x": 0},
        {"id": 3, "kind": "surface", "x": 1},
    ]
    state["driftTerms"] = [
        {"id": 1, "kind": "soret", "speciesId": 1, "Q_star": 0.2, "subdomainId": 1},
        {
            "id": 2,
            "kind": "advection",
            "speciesId": 1,
            "subdomainId": 1,
            "velocity": {"kind": "callable-t", "expr": "field", "args": ["t"]},
        },
    ]
    state["initialConditions"] = [
        {
            "id": 1,
            "kind": "concentration",
            "volumeId": 1,
            "speciesId": 1,
            "checkpoint": {"filename": "state.h5", "name": "H", "timestamp": 1, "backend": "h5py"},
        }
    ]
    state["settings"] = dict(state.get("settings", {}), logLevel="DEBUG")
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "MeshFromXDMF" in model_py
    assert "mesh_name='mesh'" in model_py
    assert "volume_meshtags_name='mesh_tags'" in model_py
    assert "SoretTerm" in model_py
    assert "AdvectionTerm" in model_py
    assert "drift_terms=" in model_py
    assert "OutflowBC" in model_py
    assert "read_function_from_file" in model_py
    assert "backend='h5py'" in model_py
    assert "dolfinx.log.set_log_level" in model_py
    assert model_py.index("MeshFromXDMF") < model_py.index("HydrogenTransportProblem")
    assert model_py.index("SoretTerm") < model_py.index("HydrogenTransportProblem")


def test_generate_model_py_stress_drift_and_export_tolerances() -> None:
    """Generation emits StressDriftTerm, export-time tolerances, and milestone tolerance."""
    state = _drift_state()
    state["settings"] = dict(
        state.get("settings", {}),
        exportTimeAtol=1e-6,
        exportTimeRtol=0,
        stepsize={"initialValue": 0.5, "milestoneTolerance": 1e-6},
    )
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": 2e-6,
            "hydrostaticStress": {"kind": "spatial", "expr": "-1e8 * x[0]", "args": ["x"]},
        },
        {
            "id": 2,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": {"kind": "callable", "expr": "2e-6 + 0.0 * T", "args": ["T"]},
            "hydrostaticStress": {"kind": "tCallable", "expr": "-1e8 * t"},
        },
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.StressDriftTerm(" in model_py
    assert "partial_molar_volume=2e-06" in model_py
    assert "hydrostatic_stress=lambda x: -1e8 * x[0]" in model_py
    assert "hydrostatic_stress=lambda t: -1e8 * t" in model_py
    assert "export_time_atol=1e-06" in model_py
    assert "export_time_rtol=0.0" in model_py
    assert "milestone_tolerance=1e-06" in model_py
    assert model_py.index("F.StressDriftTerm(") < model_py.index("HydrogenTransportProblem")


def test_generate_model_py_export_time_defaults() -> None:
    """Absent export-time tolerances use FESTIM's defaults without emitting the keywords."""
    state = _permeation_state()
    state["settings"].pop("exportTimeAtol", None)
    state["settings"].pop("exportTimeRtol", None)
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "export_time_atol=" not in model_py
    assert "export_time_rtol=" not in model_py


def test_generate_model_py_adaptive_stepsize_and_callable_tolerances() -> None:
    """Generation emits every stepsize field, merged milestones, and t-only tolerances."""
    state = _permeation_state()
    state["settings"] = dict(
        state.get("settings", {}),
        atol={"kind": "tCallable", "expr": "1e10 if t < 100 else 1e8"},
        rtol={"kind": "tCallable", "expr": "1e-10"},
        transient=True,
        finalTime=3600,
        stepsize={
            "initialValue": 0.5,
            "growthFactor": 1.2,
            "cutbackFactor": 0.5,
            "targetNbIterations": 4,
            "maxStepsize": {"kind": "tCallable", "expr": "10 if t > 1 else 1"},
            "milestones": [100, 10, 10],
            "milestoneTolerance": 1e-6,
        },
    )
    state["exports"] = [
        {"id": 1, "kind": "total-volume", "filename": "inventory.csv", "times": [10, 1000]}
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "atol=lambda t: 1e10 if t < 100 else 1e8" in model_py
    assert "rtol=lambda t: 1e-10" in model_py
    assert "initial_value=0.5" in model_py
    assert "growth_factor=1.2" in model_py
    assert "cutback_factor=0.5" in model_py
    assert "target_nb_iterations=4" in model_py
    assert "max_stepsize=lambda t: 10 if t > 1 else 1" in model_py
    assert "milestones=[10.0, 100.0, 1000.0]" in model_py
    assert "milestone_tolerance=1e-06" in model_py

    numeric = festim_service.generate_model_py({"state": _permeation_state()})
    numeric_py = str(numeric["modelPy"])
    assert "atol=10000000000.0" in numeric_py
    assert "rtol=1e-10" in numeric_py


def test_run_case_uses_state_run_config() -> None:
    """The staging path honors the project run configuration when mpi is omitted."""
    state = _permeation_state()
    state["run"] = {"processes": 3}
    result = festim_service.run_case({"state": state})
    assert result["success"] is True
    assert "mpirun -np 3" in result["message"]


def test_generate_model_py_stress_drift_callable() -> None:  # noqa: D103
    state = _drift_state()
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "stress",
            "speciesId": 1,
            "subdomainId": 1,
            "partialMolarVolume": {"kind": "callable", "expr": "2e-6 + 0.0 * T", "args": ["T"]},
            "hydrostaticStress": {"kind": "spatial", "expr": "-1e8 * x[0]", "args": ["x"]},
        }
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "partial_molar_volume=lambda T: 2e-6 + 0.0 * T" in model_py
    assert "hydrostatic_stress=lambda x: -1e8 * x[0]" in model_py


# ---------------------------------------------------------------------------
# Discontinuous / enclosures / interfaces / manifolds (minimal profile)
# ---------------------------------------------------------------------------


def _discontinuous_state() -> dict:
    state = _permeation_state()
    state["problemKind"] = "discontinuous"
    state["species"] = [{"id": 1, "name": "H", "mobile": True, "subdomains": [1]}]
    state["settings"] = {
        "atol": 1e10,
        "rtol": 1e-10,
        "maxIterations": 30,
        "transient": True,
        "finalTime": 10.0,
        "elementDegree": 1,
        "stepsize": {"initialValue": 1.0},
    }
    return state


def _enclosure_state() -> dict:
    state = _discontinuous_state()
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500.0,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "surfaces": {"2": 0.5},
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    return state


def _interface_base_state() -> dict:
    state = _discontinuous_state()
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 0.5], "material": "W"},
        {"id": 2, "kind": "volume", "borders": [0.5, 1], "material": "W"},
        {"id": 3, "kind": "surface", "x": 0},
        {"id": 4, "kind": "surface", "x": 1},
    ]
    state["species"] = [{"id": 1, "name": "H", "mobile": True, "subdomains": [1, 2]}]
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 3,
            "value": 1e20,
            "speciesId": 1,
        },
        {
            "id": 2,
            "kind": "fixed-concentration",
            "subdomainId": 4,
            "value": 0,
            "speciesId": 1,
        },
    ]
    return state


def _manifold_state() -> dict:
    state = _discontinuous_state()
    state["mesh"] = [
        {
            "id": 1,
            "kind": "mesh1d",
            "coordinateSystem": "cartesian",
            "vertices": [0, 0.5, 1],
            "meshDimension": 1,
        }
    ]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 1], "material": "W"},
        {"id": 2, "kind": "volume", "dim": 0, "material": "W", "placement": "interior"},
        {"id": 3, "kind": "surface", "x": 0},
        {"id": 4, "kind": "surface", "x": 1},
    ]
    state["species"] = [
        {"id": 1, "name": "H", "mobile": True, "subdomains": [1]},
        {"id": 2, "name": "Hg", "mobile": True, "subdomains": [2]},
    ]
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 3,
            "value": 1e20,
            "speciesId": 1,
        },
        {
            "id": 2,
            "kind": "particle-flux",
            "subdomainId": 2,
            "value": 1.0,
            "speciesId": 1,
            "speciesDependentValue": {"c_bulk": 1, "c_man": 2},
        },
    ]
    state["sources"] = [
        {
            "id": 1,
            "kind": "particle",
            "volumeId": 2,
            "value": 1.0,
            "speciesId": 2,
            "speciesDependentValue": {"c_bulk": 1, "c_man": 2},
        }
    ]
    return state


def test_validate_discontinuous_species_subdomains() -> None:
    """Discontinuous problems require species subdomains; continuous does not."""
    state = _discontinuous_state()
    state["species"] = [{"id": 1, "name": "H", "mobile": True}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("must have a list of subdomains" in message for message in _messages(result))
    continuous = _permeation_state()
    assert festim_service.validate_case({"state": continuous})["success"] is True


def test_validate_changevar_refused() -> None:
    """ChangeVar solves in theta and is refused as deprecated."""
    state = _discontinuous_state()
    state["problemKind"] = "changevar"
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "DiscontinuousChangeVar is not supported" in message for message in _messages(result)
    )


def test_validate_discontinuous_species_subdomains_valid() -> None:
    """A discontinuous species with existing volume ids validates."""
    result = festim_service.validate_case({"state": _discontinuous_state()})
    assert result["success"] is True
    assert not any(
        finding.get("code", "").startswith("species.subdomains") for finding in result["findings"]
    )


def _with_problem_kind(state: dict, kind: str) -> dict:
    state["problemKind"] = kind
    return state


def _continuous_enclosure() -> dict:
    state = _permeation_state()
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500.0,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    return state


def _continuous_interface() -> dict:
    state = _permeation_state()
    state["interfaces"] = [{"id": 1, "subdomains": [1, 1], "method": "penalty"}]
    return state


def _continuous_manifold() -> dict:
    state = _permeation_state()
    state["subdomains"][0]["dim"] = 0
    return state


def _continuous_species_restriction() -> dict:
    state = _permeation_state()
    state["species"][0]["subdomains"] = [1]
    return state


def _continuous_implicit_restriction() -> dict:
    state = _permeation_state()
    state["implicitSpecies"] = [{"id": 1, "name": "sites", "n": 1e22, "subdomains": [1]}]
    return state


def _changevar() -> dict:
    return _with_problem_kind(_discontinuous_state(), "changevar")


def _missing_species_subdomains() -> dict:
    state = _discontinuous_state()
    state["species"] = [{"id": 1, "name": "H", "mobile": True}]
    return state


def _empty_species_subdomains() -> dict:
    state = _discontinuous_state()
    state["species"][0]["subdomains"] = []
    return state


def _duplicate_species_subdomains() -> dict:
    state = _interface_base_state()
    state["species"][0]["subdomains"] = [1, 1]
    return state


def _unknown_species_subdomains() -> dict:
    state = _discontinuous_state()
    state["species"][0]["subdomains"] = [99]
    return state


def _missing_implicit_subdomains() -> dict:
    state = _discontinuous_state()
    state["implicitSpecies"] = [{"id": 1, "name": "sites", "n": 1e22}]
    return state


def _drift_on_point_manifold() -> dict:
    state = _manifold_state()
    state["driftTerms"] = [
        {
            "id": 1,
            "kind": "soret",
            "speciesId": 2,
            "subdomainId": 2,
            "qStar": 0.2,
        }
    ]
    return state


def _manifold_facet_collision() -> dict:
    state = _discontinuous_state()
    state["subdomains"].append({"id": 2, "kind": "volume", "dim": 0})
    return state


def _interface_facet_collision() -> dict:
    state = _discontinuous_state()
    state["interfaces"] = [{"id": 2, "subdomains": [1, 1], "method": "penalty"}]
    return state


@pytest.mark.parametrize(
    ("build", "code"),
    [
        (_continuous_enclosure, "enclosures.requires-discontinuous"),
        (_continuous_interface, "interfaces.requires-discontinuous"),
        (_continuous_manifold, "subdomains.manifold-requires-discontinuous"),
        (_continuous_species_restriction, "species.subdomains-require-discontinuous"),
        (_continuous_implicit_restriction, "implicitSpecies.subdomains-require-discontinuous"),
        (_changevar, "problem.changevar-refused"),
        (_missing_species_subdomains, "species.subdomains-required"),
        (_empty_species_subdomains, "species.subdomains-required"),
        (_duplicate_species_subdomains, "species.subdomains-duplicate"),
        (_unknown_species_subdomains, "species.subdomains-unknown"),
        (_missing_implicit_subdomains, "implicitSpecies.subdomains-required"),
        (_drift_on_point_manifold, "drift.terms.point-manifold"),
        (_manifold_facet_collision, "subdomains.facet-duplicate"),
        (_interface_facet_collision, "subdomains.facet-duplicate"),
    ],
    ids=lambda value: value.__name__ if callable(value) else str(value),
)
def test_validate_problem_family_finding_codes(build, code: str) -> None:
    """Each problem-family rule emits the shared code as an error finding."""
    result = festim_service.validate_case({"state": build()})
    assert result["success"] is False
    matching = [
        finding
        for finding in result["findings"]
        if finding.get("code") == code and finding.get("severity") == "error"
    ]
    assert matching, f"missing {code} in {[finding.get('code') for finding in result['findings']]}"


def test_validate_enclosure_volume_species() -> None:
    """Enclosure volume must be positive and species at least one."""
    ok = _enclosure_state()
    assert festim_service.validate_case({"state": ok})["success"] is True
    bad_volume = _enclosure_state()
    bad_volume["enclosures"] = [
        {
            "id": 1,
            "volume": 0,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    result = festim_service.validate_case({"state": bad_volume})
    assert result["success"] is False
    assert any("Enclosure volume must be positive" in message for message in _messages(result))
    bad_species = _enclosure_state()
    bad_species["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    result2 = festim_service.validate_case({"state": bad_species})
    assert result2["success"] is False
    assert any("at least one GasSpecies" in message for message in _messages(result2))


def test_validate_enclosure_requires_discontinuous() -> None:
    """Enclosures on the continuous problem mirror the NotImplementedError."""
    state = _permeation_state()
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500.0,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any(
        "Gas enclosures are not supported by HydrogenTransportProblem" in message
        for message in _messages(result)
    )
    assert any("HydrogenTransportProblemDiscontinuous" in message for message in _messages(result))


def test_validate_enclosure_surface_and_area() -> None:
    """Surface must be in the model; list form needs area measurability."""
    bad_surface = _enclosure_state()
    bad_surface["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "surfaces": {"99": 0.5},
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    result = festim_service.validate_case({"state": bad_surface})
    assert result["success"] is False
    assert any("is not in the subdomains of the model" in message for message in _messages(result))
    list_form = _enclosure_state()
    list_form["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "surfaces": [2],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    result2 = festim_service.validate_case({"state": list_form})
    assert result2["success"] is False
    assert any("cannot be taken from the mesh" in message for message in _messages(result2))
    connection = _enclosure_state()
    connection["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "connection", "conductance": 1e-4, "species": [{"name": "H2"}]}],
        }
    ]
    result3 = festim_service.validate_case({"state": connection})
    assert result3["success"] is False
    assert any("exactly two gas species" in message for message in _messages(result3))


def test_validate_enclosure_weak_coupling_refusal() -> None:
    """GasSpecies Dirichlet coupling requires weak enforcement with penalty."""
    state = _enclosure_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "henry",
            "subdomainId": 2,
            "h0": 1e-6,
            "eH": 0.2,
            "pressure": {"kind": "gasSpecies", "name": "H2"},
            "speciesId": 1,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("can only be enforced weakly" in message for message in _messages(result))
    assert any("GasSpecies" in message or "H2" in message for message in _messages(result))
    ok = _enclosure_state()
    ok["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "henry",
            "subdomainId": 2,
            "h0": 1e-6,
            "eH": 0.2,
            "pressure": {"kind": "gasSpecies", "name": "H2"},
            "speciesId": 1,
            "enforceWeakly": True,
            "penalty": 50,
        }
    ]
    assert festim_service.validate_case({"state": ok})["success"] is True


def test_validate_enclosure_steady_undetermined() -> None:
    """Lone PrescribedFlowRate in steady state leaves pressure undetermined."""
    state = _enclosure_state()
    state["settings"] = dict(state["settings"], transient=False)
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "prescribed-flow-rate", "flowRate": 1e18}],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("is undetermined" in message for message in _messages(result))
    transient = _enclosure_state()
    transient["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "prescribed-flow-rate", "flowRate": 1e18}],
        }
    ]
    assert festim_service.validate_case({"state": transient})["success"] is True
    pumped = _enclosure_state()
    pumped["settings"] = dict(pumped["settings"], transient=False)
    assert festim_service.validate_case({"state": pumped})["success"] is True


def test_validate_enclosure_connection_mirror() -> None:
    """EnclosureConnection declares once and mirrors automatically."""
    state = _discontinuous_state()
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500,
            "species": [{"name": "H2_a", "initialPressure": 1e5}],
            "openings": [
                {
                    "kind": "connection",
                    "conductance": 1e-4,
                    "species": [{"name": "H2_a"}, {"name": "H2_b"}],
                }
            ],
        },
        {
            "id": 2,
            "volume": 2e-3,
            "temperature": 500,
            "species": [{"name": "H2_b", "initialPressure": 0}],
        },
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert any(
        finding.get("severity") == "info" and "mirrored term" in finding.get("message", "")
        for finding in result["findings"]
    )


def test_validate_interface_penalty_nitsche() -> None:
    """Interface method picker accepts penalty and nitsche; invalid fails."""
    for method in ("penalty", "nitsche"):
        state = _interface_base_state()
        state["interfaces"] = [
            {"id": 5, "subdomains": [1, 2], "method": method, "penaltyTerm": 10.0}
        ]
        assert festim_service.validate_case({"state": state})["success"] is True
    bad = _interface_base_state()
    bad["interfaces"] = [{"id": 5, "subdomains": [1, 2], "method": "bad"}]
    result = festim_service.validate_case({"state": bad})
    assert result["success"] is False
    assert any("must be one of 'nitsche' or 'penalty'" in message for message in _messages(result))
    bad_penalty = _interface_base_state()
    bad_penalty["interfaces"] = [{"id": 5, "subdomains": [1, 2], "penaltyTerm": "big"}]
    result2 = festim_service.validate_case({"state": bad_penalty})
    assert result2["success"] is False
    assert any("penalty_term must be a float" in message for message in _messages(result2))


def test_validate_interface_side_assignment() -> None:
    """Reactants must be on the first side, products on the second."""
    state = _interface_base_state()
    state["species"] = [
        {"id": 1, "name": "H", "mobile": True, "subdomains": [2]},
        {"id": 2, "name": "H2", "mobile": True, "subdomains": [1]},
    ]
    state["interfaces"] = [
        {
            "id": 5,
            "kind": "interface-reaction",
            "subdomains": [1, 2],
            "kPlus": 1,
            "kMinus": 1,
            "reactants": [1],
            "products": [2],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("must be defined in subdomain" in message for message in _messages(result))


def test_validate_interface_detailed_balance_warning() -> None:
    """k+/k- must match the solubility ratio (Sievert<->Henry worked example)."""
    state = _interface_base_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1e-6,
            "eD": 0.5,
            "kS0": 1e20,
            "eKS": 0.0,
            "solubilityLaw": "sievert",
        },
        {
            "id": 2,
            "name": "Salt",
            "d0": 1e-6,
            "eD": 0.5,
            "kS0": 1e20,
            "eKS": 0.0,
            "solubilityLaw": "henry",
        },
    ]
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 0.5], "material": "W"},
        {"id": 2, "kind": "volume", "borders": [0.5, 1], "material": "Salt"},
        {"id": 3, "kind": "surface", "x": 0},
        {"id": 4, "kind": "surface", "x": 1},
    ]
    state["species"] = [
        {"id": 1, "name": "H", "mobile": True, "subdomains": [1]},
        {"id": 2, "name": "H2", "mobile": True, "subdomains": [2]},
    ]
    state["interfaces"] = [
        {
            "id": 5,
            "kind": "interface-reaction",
            "subdomains": [1, 2],
            "kPlus": 1,
            "kMinus": 1,
            "reactants": [1, 1],
            "products": [2],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert any(
        finding.get("severity") == "warning" and "Detailed balance" in finding.get("message", "")
        for finding in result["findings"]
    )


def test_validate_interface_duplicate_squaring() -> None:
    """Duplicate reactants warn that the species is squared."""
    state = _interface_base_state()
    state["species"] = [
        {"id": 1, "name": "H", "mobile": True, "subdomains": [1]},
        {"id": 2, "name": "H2", "mobile": True, "subdomains": [2]},
    ]
    state["interfaces"] = [
        {
            "id": 5,
            "kind": "interface-reaction",
            "subdomains": [1, 2],
            "kPlus": 1,
            "kMinus": 1,
            "reactants": [1, 1],
            "products": [2],
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert any("appears squared" in message for message in _messages(result))


def test_validate_manifold_codim_rules() -> None:
    """Volume dim must be mesh_dim-1; surface dim must be mesh_dim-2."""
    state = _manifold_state()
    state["subdomains"][1] = {"id": 2, "kind": "volume", "dim": 5, "material": "W"}
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("codimension" in message for message in _messages(result))
    bad_surface = _manifold_state()
    bad_surface["subdomains"].append({"id": 9, "kind": "surface", "dim": 5, "x": 0})
    result2 = festim_service.validate_case({"state": bad_surface})
    assert result2["success"] is False
    assert any("codimension" in message for message in _messages(result2))


def test_validate_manifold_exchange_pair() -> None:
    """Paired bulk<->manifold exchange needs flux BC plus source with mapping."""
    ok = _manifold_state()
    result = festim_service.validate_case({"state": ok})
    assert result["success"] is True
    assert not any("Paired bulk" in finding.get("message", "") for finding in result["findings"])
    bare = _manifold_state()
    bare["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 3,
            "value": 1e20,
            "speciesId": 1,
        }
    ]
    bare["sources"] = []
    result2 = festim_service.validate_case({"state": bare})
    assert any("Paired bulk" in finding.get("message", "") for finding in result2["findings"])


def test_validate_manifold_ft_dirichlet_and_placement() -> None:
    """Strong Dirichlet on the manifold volume is refused; mixed placement fails."""
    state = _manifold_state()
    state["boundaryConditions"] = [
        {
            "id": 1,
            "kind": "fixed-concentration",
            "subdomainId": 2,
            "value": 1.0,
            "speciesId": 2,
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("ft is None" in message for message in _messages(result))
    mixed = _manifold_state()
    mixed["subdomains"][1] = {
        "id": 2,
        "kind": "volume",
        "dim": 0,
        "material": "W",
        "placement": "mixed",
    }
    result2 = festim_service.validate_case({"state": mixed})
    assert result2["success"] is False
    assert any("wholly inside" in message for message in _messages(result2))


def test_validate_manifold_outflow_and_point() -> None:
    """Point manifolds carry no tangential transport; outflow on codim-2 is allowed."""
    # A manifold-boundary outflow does not trigger the Dirichlet refusal.
    outflow = _manifold_state()
    outflow["subdomains"].append({"id": 9, "kind": "surface", "dim": 0, "x": 0})
    outflow["boundaryConditions"].append(
        {"id": 9, "kind": "outflow", "subdomainId": 9, "speciesId": 2}
    )
    result = festim_service.validate_case({"state": outflow})
    # Outflow on the manifold boundary is allowed; only errors are fatal.
    assert all(finding.get("severity") != "error" for finding in result["findings"])
    point = _manifold_state()
    point["driftTerms"] = [
        {
            "id": 1,
            "kind": "advection",
            "speciesId": 2,
            "subdomainId": 2,
            "velocity": {"kind": "callable-t", "expr": "field", "args": ["t"]},
        }
    ]
    point_result = festim_service.validate_case({"state": point})
    assert point_result["success"] is False
    assert any("Point manifolds" in message for message in _messages(point_result))


def test_validate_manifold_exports() -> None:
    """Manifold species surface flux is refused; bulk flux is allowed."""
    state = _manifold_state()
    state["exports"] = [
        {"id": 1, "kind": "surface-flux", "filename": "flux.csv", "surfaceId": 2, "speciesId": 2}
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("has no flux across it" in message for message in _messages(result))
    bulk = _manifold_state()
    bulk["exports"] = [
        {"id": 1, "kind": "surface-flux", "filename": "flux.csv", "surfaceId": 2, "speciesId": 1}
    ]
    result2 = festim_service.validate_case({"state": bulk})
    assert result2["success"] is True
    volume_export = _manifold_state()
    volume_export["exports"] = [
        {"id": 1, "kind": "total-volume", "filename": "manifold.csv", "volumeId": 2, "speciesId": 2}
    ]
    assert festim_service.validate_case({"state": volume_export})["success"] is True


def test_validate_surface_flux_with_surface_id_matching_a_volume() -> None:
    """Surface subdomains keep their own id namespace.

    A surface whose id also names a volume is still a valid SurfaceFlux target;
    only a volume id that is not a surface may be reported as not-a-manifold.
    """
    state = _permeation_state()
    state["subdomains"] = [
        {"id": 1, "kind": "volume", "borders": [0, 0.5], "materialId": 1},
        {"id": 2, "kind": "volume", "borders": [0.5, 1], "materialId": 1},
        {"id": 1, "kind": "surface", "x": 0},
        {"id": 2, "kind": "surface", "x": 1},
    ]
    state["initialConditions"] = [
        {"id": 1, "kind": "concentration", "volumeId": 1, "speciesId": 1, "value": 0},
        {"id": 2, "kind": "concentration", "volumeId": 2, "speciesId": 1, "value": 0},
    ]
    state["boundaryConditions"] = [
        {"id": 1, "kind": "fixed-concentration", "subdomainId": 1, "speciesId": 1, "value": 0},
        {"id": 2, "kind": "fixed-concentration", "subdomainId": 2, "speciesId": 1, "value": 0},
    ]
    state["exports"] = [
        {
            "id": 1,
            "kind": "SurfaceFlux",
            "speciesId": 1,
            "surfaceId": 2,
            "filename": "right_flux.csv",
        }
    ]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True, result["findings"]
    assert not any("not a manifold" in message for message in _messages(result))

    volume_only = _permeation_state()
    volume_only["exports"] = [
        {"id": 1, "kind": "SurfaceFlux", "speciesId": 1, "surfaceId": 1, "filename": "flux.csv"}
    ]
    volume_only_result = festim_service.validate_case({"state": volume_only})
    assert volume_only_result["success"] is False
    assert any("not a manifold" in message for message in _messages(volume_only_result))


def test_validate_manifold_interface_overlap() -> None:
    """Interface and manifold on the same facets are rejected."""
    state = _manifold_state()
    state["interfaces"] = [{"id": 2, "subdomains": [1, 2], "method": "nitsche"}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is False
    assert any("share facets" in message for message in _messages(result))


def test_validate_implicit_species_on_manifold() -> None:
    """On manifolds n must be float or callable(x, t), one per subdomain."""
    state = _manifold_state()
    state["implicitSpecies"] = [
        {"id": 1, "name": "empty", "n": 1e22, "others": [2], "subdomains": [2]}
    ]
    assert festim_service.validate_case({"state": state})["success"] is True
    bad = _manifold_state()
    bad["implicitSpecies"] = [
        {"id": 1, "name": "empty", "n": {"kind": "femFunction"}, "others": [2], "subdomains": [2]}
    ]
    result = festim_service.validate_case({"state": bad})
    assert result["success"] is False
    assert any("ready-made fem.Function" in message for message in _messages(result))
    shared = _manifold_state()
    shared["implicitSpecies"] = [
        {"id": 1, "name": "empty", "n": 1e22, "others": [2], "subdomains": [2]},
        {"id": 2, "name": "empty2", "n": 1e22, "others": [2], "subdomains": [2]},
    ]
    result2 = festim_service.validate_case({"state": shared})
    assert result2["success"] is False
    assert any("separate implicit species" in message for message in _messages(result2))


def test_health_check_reports_package_versions() -> None:
    """The health probe reports every required package in one process."""
    result = festim_service.health_check({})
    assert result["success"] is True
    assert isinstance(result["versions"], dict)
    assert isinstance(result["missingPackages"], list)
    for name in ["festim", "dolfinx", "scifem", "io4dolfinx", "h5py", "tqdm"]:
        if name in result["versions"]:
            assert result["versions"][name]
        else:
            assert name in result["missingPackages"]


def test_validate_implicit_species_without_others_is_a_warning() -> None:
    """A constant implicit-site density is valid; others is optional."""
    state = _permeation_state()
    state["implicitSpecies"] = [{"id": 1, "name": "sites", "n": 1e22}]
    result = festim_service.validate_case({"state": state})
    assert result["success"] is True
    assert any("constant" in message for message in _messages(result))


def test_validate_gas_pressure_export() -> None:
    """GasPressure needs enclosures with the discontinuous problem."""
    state = _enclosure_state()
    state["exports"] = [{"id": 1, "kind": "gas-pressure", "filename": "gas.csv", "field": "H2"}]
    assert festim_service.validate_case({"state": state})["success"] is True
    continuous = _permeation_state()
    continuous["exports"] = [
        {"id": 1, "kind": "gas-pressure", "filename": "gas.csv", "field": "H2"}
    ]
    result = festim_service.validate_case({"state": continuous})
    assert result["success"] is False
    assert any("GasPressure exports require enclosures" in message for message in _messages(result))


def test_generate_model_py_gas_pressure_prefers_the_export_name() -> None:
    """The export name wins over field, then the first enclosure species is the fallback."""
    state = _interface_base_state()
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500.0,
            "species": [
                {"id": 1, "name": "H2", "initialPressure": 0},
                {"id": 2, "name": "D2", "initialPressure": 0},
            ],
            "surfaces": {"3": 0.5},
        }
    ]
    state["exports"] = [
        {
            "id": 1,
            "kind": "gas-pressure",
            "name": "D2",
            "field": "H2",
            "filename": "gas_pressure.csv",
        }
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "gas_species_2 = F.GasSpecies(name='D2', initial_pressure=0)" in model_py
    assert "F.GasPressure(field=gas_species_2, filename='gas_pressure.csv')" in model_py

    state["exports"] = [{"id": 1, "kind": "gas-pressure", "filename": "gas.csv"}]
    fallback = festim_service.generate_model_py({"state": state})
    assert fallback["success"] is True
    assert "F.GasPressure(field=gas_species_1, filename='gas.csv')" in str(fallback["modelPy"])


def test_generate_model_py_top_level_gas_species_ids_and_gas_constant() -> None:
    """speciesIds resolve to top-level gas species and gas_constant is emitted."""
    state = _enclosure_state()
    state["enclosures"][0].pop("species")
    state["enclosures"][0]["speciesIds"] = [1]
    state["enclosures"][0]["gasConstant"] = "R"
    state["gasSpecies"] = [{"id": 1, "name": "H2", "initialPressure": 1e5}]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "gas_species_1 = F.GasSpecies(name='H2', initial_pressure=100000.0)" in model_py
    assert "species=[gas_species_1]" in model_py
    assert "gas_constant=F.R" in model_py

    missing = _enclosure_state()
    missing["enclosures"][0].pop("species")
    missing["enclosures"][0]["speciesIds"] = [99]
    validation = festim_service.validate_case({"state": missing})
    assert validation["success"] is False
    codes = {finding.get("code") for finding in validation.get("findings", [])}
    assert "enclosures.species-id" in codes


def test_generate_model_py_pumped_interspace_fixture() -> None:
    """The committed pumped-interspace state generates both membranes and the H2 enclosure."""
    fixture = (
        Path(__file__).resolve().parents[1] / "e2e" / "assets" / "pumped-interspace.nuke-festim"
    )
    state = json.loads(fixture.read_text(encoding="utf-8"))["state"]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.Mesh1D(vertices=[[0.0," in model_py
    assert "F.GasSpecies(name='H2', initial_pressure=0)" in model_py
    assert "F.Pump(pumping_speed=0.001)" in model_py
    assert model_py.count("F.SurfaceReactionBC(") == 2
    assert "gas_pressure=gas_species_1" in model_py
    assert "F.GasPressure(field=gas_species_1, filename='gas_pressure.csv')" in model_py
    assert "HydrogenTransportProblemDiscontinuous" in model_py


def test_generate_model_py_discontinuous_interfaces_enclosures() -> None:
    """Generation emits discontinuous interfaces, enclosures and GasPressure."""
    state = _interface_base_state()
    state["materials"] = [
        {
            "id": 1,
            "name": "W",
            "d0": 1e-6,
            "eD": 0.5,
            "kS0": 1e20,
            "eKS": 0.0,
            "solubilityLaw": "sievert",
        }
    ]
    state["interfaces"] = [
        {"id": 5, "subdomains": [1, 2], "method": "nitsche", "penaltyTerm": 10.0}
    ]
    state["enclosures"] = [
        {
            "id": 1,
            "volume": 1e-3,
            "temperature": 500.0,
            "species": [{"name": "H2", "initialPressure": 1e5}],
            "openings": [{"kind": "pump", "pumpingSpeed": 1e-4}],
        }
    ]
    state["exports"] = [
        dict(state["exports"][0]),
        {"id": 2, "kind": "gas-pressure", "filename": "gas.csv", "field": "H2"},
    ]
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "HydrogenTransportProblemDiscontinuous" in model_py
    assert "F.Interface(" in model_py
    assert "F.Enclosure(" in model_py
    assert "F.GasSpecies(" in model_py
    assert "F.GasPressure(" in model_py
    assert model_py.index("F.Interface(") < model_py.index("HydrogenTransportProblemDiscontinuous")
    assert model_py.index("F.Enclosure(") < model_py.index("HydrogenTransportProblemDiscontinuous")


def test_generate_model_py_point_manifold_and_species_subdomains() -> None:
    """The run path emits species subdomains and a dim=0 point manifold."""
    state = _manifold_state()
    result = festim_service.generate_model_py({"state": state})
    assert result["success"] is True
    model_py = str(result["modelPy"])
    assert "F.Species('H', mobile=True, subdomains=[vol_1])" in model_py
    assert "F.Species('Hg', mobile=True, subdomains=[vol_2])" in model_py
    assert "dim=0" in model_py
    assert "np.isclose" in model_py
    assert "HydrogenTransportProblemDiscontinuous" in model_py


def test_run_case_interior_manifold_parallel_refused() -> None:
    """Interior manifolds refuse mpirun while serial staging passes."""
    state = _manifold_state()
    result = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert result["success"] is False
    assert "parallel" in str(result["error"]).lower()
    serial = festim_service.run_case({"state": state, "mpi": {"processes": 1}})
    assert serial["success"] is True


def _findings_codes(result: dict) -> list[str]:
    return [str(finding.get("code", "")) for finding in result.get("findings", [])]


def test_validate_cfd_import_state_passes() -> None:
    """A complete same-mesh CFD import validates without findings."""
    result = festim_service.validate_case({"state": _cfd_state()})
    assert result["success"] is True
    assert result["findings"] == []


def test_validate_cfd_import_rejects_invalid_fields() -> None:
    """CFD path, time, cell, field, and patch errors mirror the state validator."""
    state = _cfd_state()
    cfd = state["cfd"][0]
    cfd["sourceTime"] = -1
    cfd["cellType"] = "polyhedron"
    cfd["cellCount"] = 0
    cfd["checkpointFile"] = "/absolute/checkpoint.h5"
    cfd["fields"]["velocity"] = "Ux"
    cfd["patches"] = [
        {"name": "wall", "type": "wall", "tag": 1},
        {"name": "wall", "type": "wall", "tag": 1},
    ]

    codes = _findings_codes(festim_service.validate_case({"state": state}))

    assert "cfd.invalid-source-time" in codes
    assert "cfd.invalid-cell-type" in codes
    assert "cfd.invalid-cell-count" in codes
    assert "cfd.missing-path" in codes
    assert "cfd.invalid-fields" in codes
    assert "cfd.duplicate-patches" in codes


def test_validate_cfd_import_requires_one_import_and_valid_source() -> None:
    """Multiple imports and bad source targets are refused."""
    state = _cfd_state()
    state["cfd"].append(dict(state["cfd"][0], id=2))
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "cfd.multiple-imports" in codes

    state = _cfd_state()
    state["cfd"][0]["source"]["speciesId"] = 99
    state["cfd"][0]["source"]["volumeId"] = 9
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "cfd.invalid-source" in codes
    assert "cfd.material-species" in codes


def test_validate_cfd_mesh_mismatch() -> None:
    """A different mesh than the CFD XDMF pair is refused."""
    state = _cfd_state()
    state["mesh"][0]["volumeFile"] = "other.xdmf"
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "cfd.mesh-mismatch" in codes


def test_validate_cfd_material_override_reference() -> None:
    """A material override without its import is refused."""
    state = _cfd_state()
    state["cfd"] = []
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "materials.cfd-diffusivity-reference" in codes

    state = _cfd_state()
    del state["cfd"]
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "materials.cfd-diffusivity-reference" in codes

    state = _cfd_state()
    state["materials"][0]["diffusivity"]["checkpoint"]["name"] = "D"
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "materials.cfd-diffusivity-reference" in codes


def test_validate_cfd_multiple_mobile_species() -> None:
    """A material with two mobile species cannot carry the single-species CFD diffusivity."""
    state = _cfd_state()
    state["species"].append({"id": 2, "name": "T", "mobile": True})
    codes = _findings_codes(festim_service.validate_case({"state": state}))
    assert "cfd.multiple-mobile-species" in codes


def test_generate_model_py_cfd_material_diffusivity() -> None:
    """Generation reads D_eff from the checkpoint and skips D_0/E_D on the material."""
    result = festim_service.generate_model_py({"state": _cfd_state()})
    assert result["success"] is True
    model_py = str(result["modelPy"])

    assert "# CFD-derived diffusivity (same-mesh checkpoint D_eff)" in model_py
    assert (
        "cfd_D_eff = F.read_function_from_file(filename='channel.cfd-fields.h5', "
        "name='D_eff', timestamp=0.0, family='P', order=1, mesh=mesh.mesh, backend='h5py')"
    ) in model_py
    assert "mat_1 = F.Material(D=cfd_D_eff, K_S_0=" in model_py
    assert "E_K_S=0.1" in model_py
    assert "solubility_law='sievert'" in model_py
    assert "D_0=" not in model_py
    assert "E_D=" not in model_py
    assert model_py.index("cfd_D_eff = F.read_function_from_file") < model_py.index(
        "mat_1 = F.Material("
    )
    assert "F.MeshFromXDMF(" in model_py
    assert "vol_1.material = mat_1" in model_py
    assert (
        "temperature = F.read_function_from_file(filename='channel.cfd-fields.h5', "
        "name='T', timestamp=0.0, mesh=mesh.mesh, backend='h5py')"
    ) in model_py
    assert (
        "F.ParticleSource(value=F.read_function_from_file(filename='channel.cfd-fields.h5', "
        "name='tritProd', timestamp=0.0, family='P', order=1, mesh=mesh.mesh, "
        "backend='h5py'), volume=vol_1, species=H)"
    ) in model_py
    assert (
        "_festim_velocity_from_checkpoint(mesh.mesh, 'channel.cfd-fields.h5', 'U', 0.0, "
        "'P', 1, 'h5py')"
    ) in model_py
    assert "F.AdvectionTerm(" in model_py
