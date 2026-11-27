"""Pytest configuration for the festim-studio end-to-end suite.

These tests run REAL FESTIM simulations. They only run in the
full-dependency profile (festim + dolfinx installed); every test
skips cleanly in the minimal pytest+numpy profile.

Environment (no defaults — tests skip when these are unset):
    NUKE_TEST_PYTHON    Path to the full-dependency Python environment
    NUKE_E2E_FESTIM     Set to ``1`` to enable FESTIM end-to-end runs
"""

import os
import sys

import pytest

# Backend modules live in python/ (same convention as tests/python/conftest.py)
_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)


def require_e2e_profile() -> None:
    """Skip when the FESTIM e2e gates are unset."""
    if not os.environ.get("NUKE_TEST_PYTHON"):
        pytest.skip(
            "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment"
        )
    if os.environ.get("NUKE_E2E_FESTIM") != "1":
        pytest.skip("NUKE_E2E_FESTIM not set to 1 — FESTIM e2e is opt-in")


@pytest.fixture(autouse=True)
def _restore_cwd():
    """Backends may chdir into their working directory; undo that per test."""
    cwd = os.getcwd()
    yield
    os.chdir(cwd)
