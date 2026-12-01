#!/usr/bin/env python3
"""End-to-end: gas enclosures with pump, reservoir and connection openings.

Shapes mirror system tests for enclosures: a pumped enclosure decays as
P(t) = P0 exp(-S t / V) (backward-Euler form), a reservoir relaxes towards
its external pressure, and two connected enclosures equalise while
conserving the volume-weighted mean. The steady guard mirrors the case where
a lone PrescribedFlowRate leaves the pressure undetermined.

Gates:
    NUKE_TEST_PYTHON    Full-dependency Python environment.
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs.

Skips cleanly in the minimal profile (pytest + numpy only).
"""

from __future__ import annotations

import os
import sys

import pytest

pytestmark = pytest.mark.e2e

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)


def _require_profile() -> None:
    """Run the shared e2e gate (direct import with a local fallback)."""
    try:
        from conftest import require_e2e_profile

        require_e2e_profile()
        return
    except ImportError:
        pass
    if not os.environ.get("NUKE_TEST_PYTHON"):
        pytest.skip(
            "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment"
        )
    if os.environ.get("NUKE_E2E_FESTIM") != "1":
        pytest.skip("NUKE_E2E_FESTIM not set to 1 — FESTIM e2e is opt-in")


def _require_dolfinx_011() -> None:
    dolfinx = pytest.importorskip("dolfinx", reason="DOLFINx is not installed")
    version_text = str(getattr(dolfinx, "__version__", ""))
    try:
        parts = [
            int(part)
            for part in "".join(c if c.isdigit() or c == "." else " " for c in version_text).split(
                "."
            )
            if part
        ]
    except ValueError:
        parts = [0, 0]
    while len(parts) < 2:
        parts.append(0)
    if tuple(parts[:2]) < (0, 11):
        pytest.skip(f"Enclosures require dolfinx >= 0.11, found {version_text}")


def _make_model(enclosures, final_time: float = 20.0, dt: float = 1.0):
    import dolfinx
    import festim as F
    from mpi4py import MPI

    mesh = dolfinx.mesh.create_unit_interval(MPI.COMM_WORLD, 16)
    model = F.HydrogenTransportProblemDiscontinuous()
    model.mesh = F.Mesh(mesh=mesh)
    material = F.Material(name="mat", D_0=1e-9, E_D=0.0)
    volume = F.VolumeSubdomain1D(id=1, borders=[0.0, 1.0], material=material)
    left = F.SurfaceSubdomain1D(id=1, x=0.0)
    right = F.SurfaceSubdomain1D(id=2, x=1.0)
    model.subdomains = [volume, left, right]
    hydrogen = F.Species("H", subdomains=[volume])
    model.species = [hydrogen]
    model.temperature = 500.0
    model.enclosures = enclosures
    model.settings = F.Settings(
        atol=1e-10,
        rtol=1e-10,
        transient=True,
        final_time=final_time,
        stepsize=F.Stepsize(dt),
    )
    model.show_progress_bar = False
    return model


def _backward_euler_decay(p0: float, rate: float, dt: float, nsteps: int) -> float:
    return p0 * (1 + rate * dt) ** (-nsteps)


def test_pump_exponential_decay_e2e() -> None:
    """A closed enclosure pumped at speed S decays as P0 exp(-S t / V)."""
    _require_profile()
    _require_dolfinx_011()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")

    import festim as F

    p0, speed, volume = 1e5, 1e-4, 1e-3
    dt, final_time = 1.0, 20.0
    gas = F.GasSpecies(name="H2", initial_pressure=p0)
    enclosure = F.Enclosure(
        volume=volume, species=[gas], temperature=500.0, openings=[F.Pump(pumping_speed=speed)]
    )
    model = _make_model([enclosure], final_time=final_time, dt=dt)
    model.initialise()
    model.run()
    nsteps = round(final_time / dt)
    expected = _backward_euler_decay(p0, speed / volume, dt, nsteps)
    assert gas.value == pytest.approx(expected, rel=1e-8)


def test_reservoir_relaxation_e2e() -> None:
    """A reservoir relaxes the enclosure towards its external pressure."""
    _require_profile()
    _require_dolfinx_011()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")

    import festim as F

    p0, p_ext, conductance, volume = 1e5, 1e3, 1e-4, 1e-3
    dt, final_time = 1.0, 20.0
    gas = F.GasSpecies(name="H2", initial_pressure=p0)
    enclosure = F.Enclosure(
        volume=volume,
        species=[gas],
        temperature=500.0,
        openings=[F.Reservoir(conductance=conductance, pressure=p_ext)],
    )
    model = _make_model([enclosure], final_time=final_time, dt=dt)
    model.initialise()
    model.run()
    nsteps = round(final_time / dt)
    expected = p_ext + _backward_euler_decay(p0 - p_ext, conductance / volume, dt, nsteps)
    assert gas.value == pytest.approx(expected, rel=1e-8)


def test_enclosure_connection_mirroring_e2e() -> None:
    """Two connected enclosures equalise and conserve the weighted mean.

    Note the thermal-energy asymmetry: each side divides by the thermal
    energy of the enclosure that owns the species, so the difference decays
    with rate C (1/V1 + 1/V2) while the volume-weighted mean is conserved.
    """
    _require_profile()
    _require_dolfinx_011()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")

    import festim as F

    p1_0, p2_0 = 1e5, 0.0
    volume1, volume2, conductance = 1e-3, 2e-3, 1e-4
    dt, final_time = 1.0, 20.0
    gas_a = F.GasSpecies(name="H2_a", initial_pressure=p1_0)
    gas_b = F.GasSpecies(name="H2_b", initial_pressure=p2_0)
    connection = F.EnclosureConnection(conductance=conductance, species=(gas_a, gas_b))
    enclosure_a = F.Enclosure(
        volume=volume1, species=[gas_a], temperature=500.0, openings=[connection]
    )
    # Declared only on side a: the mirror is added automatically.
    enclosure_b = F.Enclosure(volume=volume2, species=[gas_b], temperature=500.0)
    model = _make_model([enclosure_a, enclosure_b], final_time=final_time, dt=dt)
    model.initialise()
    model.run()
    nsteps = round(final_time / dt)
    expected_diff = _backward_euler_decay(
        p1_0 - p2_0, conductance * (1 / volume1 + 1 / volume2), dt, nsteps
    )
    assert gas_a.value - gas_b.value == pytest.approx(expected_diff, rel=1e-8)
    assert gas_a.value * volume1 + gas_b.value * volume2 == pytest.approx(
        p1_0 * volume1 + p2_0 * volume2, rel=1e-8
    )


def test_steady_lone_flow_rate_is_undetermined_e2e() -> None:
    """A lone PrescribedFlowRate in steady state raises ValueError."""
    _require_profile()
    _require_dolfinx_011()
    pytest.importorskip("festim", reason="FESTIM is not installed in this environment")

    import festim as F

    gas = F.GasSpecies(name="H2", initial_pressure=1e3)
    enclosure = F.Enclosure(
        volume=1e-3,
        species=[gas],
        temperature=500.0,
        openings=[F.PrescribedFlowRate(flow_rate=1e18)],
    )
    model = _make_model([enclosure], final_time=0.0, dt=1.0)
    model.settings = F.Settings(atol=1e-10, rtol=1e-10, transient=False)
    with pytest.raises(ValueError, match="is undetermined"):
        model.initialise()
