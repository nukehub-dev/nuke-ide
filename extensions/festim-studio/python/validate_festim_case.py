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
"""Structural validator driver for festim-studio cases.

Delegates to ``festim_service.validate_case`` so the service and the
standalone driver share one validator. Progress goes to stderr; exactly one
JSON object is printed on stdout.
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

try:
    from festim_service import _structural_findings as _service_findings  # noqa: E402
    from festim_service import validate_case as _service_validate_case  # noqa: E402

    _HAS_SERVICE = True
except ImportError:
    _service_findings = None  # type: ignore[assignment]
    _service_validate_case = None  # type: ignore[assignment]
    _HAS_SERVICE = False


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _structural_findings(state: Any) -> list[dict[str, Any]]:
    """Return structural findings for a case state (no solver needed)."""
    if _HAS_SERVICE and _service_findings is not None:
        return _service_findings(state)
    if not isinstance(state, dict):
        return [
            {
                "id": "state.shape",
                "severity": "error",
                "message": "Case state must be a JSON object.",
                "fix": "Provide the .nuke-festim project state object.",
            }
        ]
    findings: list[dict[str, Any]] = []
    for key in ("subdomains", "volumeSubdomains", "surfaceSubdomains"):
        entries = state.get(key)
        if isinstance(entries, list):
            for entry in entries:
                if isinstance(entry, dict) and entry.get("id") == 0:
                    findings.append(
                        {
                            "id": f"{key}.id",
                            "severity": "error",
                            "message": f"{key} id must not be 0.",
                            "fix": "Assign a non-zero id to the subdomain.",
                        }
                    )
    return findings


def validate_case(request: dict[str, Any]) -> dict[str, Any]:
    """Validate structural fields of a case state; return findings."""
    if _HAS_SERVICE and _service_validate_case is not None:
        return _service_validate_case(request)
    if "state" not in request:
        return {
            "success": False,
            "error": "Request must include a 'state' object.",
            "findings": [
                {
                    "id": "state.missing",
                    "severity": "error",
                    "message": "Request must include a 'state' object.",
                    "fix": "Provide the .nuke-festim project state object.",
                }
            ],
        }
    _print_progress("Validating FESTIM case structure")
    findings = _structural_findings(request.get("state"))
    success = all(finding.get("severity") != "error" for finding in findings)
    return {"success": success, "findings": findings}


def main() -> int:
    """CLI entry point: read a JSON request or state file and validate it."""
    parser = argparse.ArgumentParser(description="FESTIM case validator for festim-studio.")
    parser.add_argument("--request", required=False, help="Path to JSON request file.")
    parser.add_argument("--state", required=False, help="Path to a JSON state file.")
    args = parser.parse_args()

    if not args.request and not args.state:
        parser.error("--request or --state is required")

    request: dict[str, Any] = {}
    if args.request:
        request_path = Path(args.request).resolve()
        try:
            with open(request_path, encoding="utf-8") as handle:
                file_request = json.load(handle)
        except Exception as exc:  # noqa: BLE001
            print(
                json.dumps(
                    {"success": False, "error": str(exc), "traceback": traceback.format_exc()}
                )
            )
            return 1
        if not isinstance(file_request, dict):
            print(
                json.dumps(
                    {
                        "success": False,
                        "error": "Request file must contain a JSON object.",
                        "traceback": traceback.format_exc(),
                    }
                )
            )
            return 1
        request = file_request
    if args.state:
        try:
            with open(Path(args.state).resolve(), encoding="utf-8") as handle:
                state_data = json.load(handle)
        except Exception as exc:  # noqa: BLE001
            print(
                json.dumps(
                    {"success": False, "error": str(exc), "traceback": traceback.format_exc()}
                )
            )
            return 1
        request["state"] = state_data

    try:
        result = validate_case(request)
    except Exception as exc:  # noqa: BLE001
        _print_progress(traceback.format_exc())
        result = {"success": False, "error": str(exc), "traceback": traceback.format_exc()}

    print(json.dumps(result))
    return 0 if result.get("success") else 1


if __name__ == "__main__":
    sys.exit(main())
