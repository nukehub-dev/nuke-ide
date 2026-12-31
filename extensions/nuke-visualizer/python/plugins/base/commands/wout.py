# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Read-only symmetric VMEC wout equilibrium command (no server).

Exposes ``plugins.base.lib.wout`` as ``base.wout --file <path>``. On success
one finite JSON object is printed on stdout; on failure one JSON
``{"error": ...}`` object is printed on stderr and the handler returns 1,
never a traceback. Heavy dependencies stay lazy inside the library import so
a missing optional reader cannot break plugin discovery.
"""

import json
import sys

from nuke_viz.plugin import arg, command


@command(
    "base.wout",
    help="Read a symmetric VMEC wout file and write a native equilibrium snapshot",
)
@arg("--file", required=True, help="Path to a symmetric VMEC wout NetCDF file")
def cmd_wout(args):
    """Convert a symmetric VMEC wout equilibrium to the v1 snapshot JSON."""
    try:
        from plugins.base.lib.wout import MAX_JSON_BYTES, WoutError, read_wout_snapshot
    except Exception as exc:
        print(json.dumps({"error": f"WOUT reader library not available: {exc}"}), file=sys.stderr)
        return 1

    try:
        snapshot = read_wout_snapshot(args.file)
        payload = json.dumps(snapshot, separators=(",", ":"), allow_nan=False)
        if len(payload.encode("utf-8")) > MAX_JSON_BYTES:
            raise WoutError(
                f"WOUT snapshot JSON exceeds the {MAX_JSON_BYTES // (1024 * 1024)} MiB limit"
            )
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1

    print(payload)
    return 0
