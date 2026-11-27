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


def test_fold_duplicate_csv_rows() -> None:
    """Repeated identical blocks fold to the first copy."""
    block = "t(s),Total\n0,1\n1,2\n"
    folded, removed = festim_service.fold_duplicate_csv_rows(block * 3)
    assert folded == block
    assert removed == 6
    unchanged, removed2 = festim_service.fold_duplicate_csv_rows(block)
    assert unchanged == block
    assert removed2 == 0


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


def test_run_case_interior_manifold_parallel_refused() -> None:
    """Interior manifolds refuse mpirun while serial staging passes."""
    state = _manifold_state()
    result = festim_service.run_case({"state": state, "mpi": {"processes": 2}})
    assert result["success"] is False
    assert "parallel" in str(result["error"]).lower()
    serial = festim_service.run_case({"state": state, "mpi": {"processes": 1}})
    assert serial["success"] is True
