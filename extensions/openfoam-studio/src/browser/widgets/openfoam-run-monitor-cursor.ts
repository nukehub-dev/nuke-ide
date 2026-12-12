// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Viewer-frame to monitor-cursor mapping.
 *
 * The monitor marks the plotted sample at the exact frame the saved-run
 * Visualizer shows. The mapping stays pure so a project switch, a missing
 * frame, or an attempt mismatch cannot leave a stale cursor behind.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMRunMonitorViewerCursor } from './openfoam-run-monitor';

/** One Visualizer frame tracked by the monitor. */
export interface OpenFOAMTrackedViewerFrame {
    /** Project that owns the viewer source. */
    project: string;
    /** Saved attempt whose write is displayed. */
    runId: string;
    /** Exact written time id currently displayed, when the frame is ready. */
    timeId?: string;
}

/** Cursor for the displayed frame, or undefined when it does not belong to the active project. */
export function openFOAMViewerCursor(
    project: string | undefined,
    frame: OpenFOAMTrackedViewerFrame | undefined
): OpenFOAMRunMonitorViewerCursor | undefined {
    if (project === undefined || frame === undefined || frame.project !== project) {
        return undefined;
    }
    if (frame.timeId === undefined || frame.timeId.length === 0) {
        return undefined;
    }
    return { runId: frame.runId, write: frame.timeId };
}
