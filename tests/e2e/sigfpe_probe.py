#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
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
"""Build the reduced SmallESFR case for the SIGFPE gdb capture.

Builds the ``3d-small-esfr`` template through the same
``ffn_service.build_case`` call as ``test_ffn_small_esfr_e2e.py``,
generates both region meshes with ``blockMesh`` (mirroring the
``Allrun.prerun`` sequence the run path executes), and prints the
built case directory as the final stdout line. The
``openfoam-solver`` workflow diagnostics step runs
``GeN-Foam -initializeMappedFields`` in that directory under gdb to
capture the tet-overlap SIGFPE fault facts on the runner.

Usage:
    python tests/e2e/sigfpe_probe.py <output-directory>
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SERVICE_DIR = _REPO_ROOT / "extensions" / "openfoam-studio" / "python"
if str(_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(_SERVICE_DIR))

import ffn_service  # noqa: E402


def main() -> int:
    """Build the SmallESFR case under the given directory and print its path."""
    if len(sys.argv) != 2:
        print("usage: sigfpe_probe.py <output-directory>", file=sys.stderr)
        return 2

    output_directory = Path(sys.argv[1])
    built = ffn_service.build_case(
        {
            "outputDirectory": str(output_directory),
            "workingDirectory": str(output_directory),
            "projectName": "ffn-small-esfr-e2e",
            "templateId": "3d-small-esfr",
            "parameters": {"transient": True, "endTime": 0.1, "deltaT": 0.05},
        }
    )
    if built.get("success") is not True:
        print(f"sigfpe_probe: build failed: {built.get('error')}", file=sys.stderr)
        print(f"sigfpe_probe: findings: {built.get('findings')}", file=sys.stderr)
        return 1

    case_directory = Path(built["caseDirectory"])
    # GeN-Foam -initializeMappedFields needs generated polyMeshes; the run
    # path creates them via blockMesh per region (Allrun.prerun sequence).
    if shutil.which("blockMesh") is None:
        print("sigfpe_probe: blockMesh not on PATH; skipping mesh generation", file=sys.stderr)
    else:
        for region in ("neutroRegion", "fluidRegion"):
            result = subprocess.run(
                ["blockMesh", "-region", region, "-merge-points"],
                cwd=case_directory,
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode != 0:
                print(
                    f"sigfpe_probe: blockMesh for {region} failed:\n{result.stdout}\n{result.stderr}",
                    file=sys.stderr,
                )
                return 1

    print(built["caseDirectory"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
