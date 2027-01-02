# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Read-only magnetic field magnitude command for symmetric VMEC files.

Exposes ``plugins.base.lib.wout_field`` as
``base.wout-field --file <path> --artifact-basename <name>``. On success one
finite JSON object is printed on stdout; on failure one ``{"error": ...}``
object is printed on stderr and the handler returns 1, never a traceback.
"""

import json
import sys

from nuke_viz.plugin import arg, command


@command(
    "base.wout-field",
    help="Read bounded interior magnetic field magnitudes from a symmetric VMEC wout file",
)
@arg("--file", required=True, help="Path to a symmetric VMEC wout NetCDF file")
@arg(
    "--artifact-basename",
    required=True,
    help="Expected validated geometry artifact basename derived from the source digest",
)
def cmd_wout_field(args):
    """Evaluate bounded interior |B| values for the validated geometry snapshot."""
    try:
        from plugins.base.lib.wout import WoutError
        from plugins.base.lib.wout_field import FIELD_MAX_JSON_BYTES, read_wout_field
    except Exception as exc:
        print(
            json.dumps({"error": f"WOUT field reader library not available: {exc}"}),
            file=sys.stderr,
        )
        return 1

    try:
        payload = read_wout_field(args.file, args.artifact_basename)
        encoded = json.dumps(payload, separators=(",", ":"), allow_nan=False)
        if len(encoded.encode("utf-8")) > FIELD_MAX_JSON_BYTES:
            raise WoutError(
                f"WOUT field JSON exceeds the {FIELD_MAX_JSON_BYTES // (1024 * 1024)} MiB limit"
            )
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1

    print(encoded)
    return 0
