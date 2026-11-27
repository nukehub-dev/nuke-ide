"""Pytest configuration for the festim-studio Python test suite.

Adds the extension's ``python/`` directory to ``sys.path`` so that
``festim_service`` and ``validate_festim_case`` are importable.
"""

import os
import sys

_PYTHON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "python")
_PYTHON_DIR = os.path.abspath(_PYTHON_DIR)
if _PYTHON_DIR not in sys.path:
    sys.path.insert(0, _PYTHON_DIR)
