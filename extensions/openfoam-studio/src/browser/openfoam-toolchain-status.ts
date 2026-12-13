// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Shared OpenFOAM toolchain status.
 *
 * The dashboard publishes the latest environment probe and whether it is
 * visible; the status-bar contribution and NukeAI capabilities read the same
 * snapshot. Keeping one source avoids a second probe and keeps the status-bar
 * label aligned with the inline Case checklist.
 *
 * @module openfoam-studio/browser
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { FfnEnvironmentStatus } from '../common/openfoam-studio-protocol';
import type { OpenFOAMSolver } from '../common/openfoam-state-schema';

/** Status-bar element id owned by OpenFOAM Studio. */
export const OPENFOAM_TOOLCHAIN_STATUS_ID = 'openfoam-studio.toolchain';

/** Use the selected solver's executable and readiness in the shared toolchain summary. */
export function environmentForSolver(status: FfnEnvironmentStatus | undefined, solver: OpenFOAMSolver): FfnEnvironmentStatus | undefined {
    if (status === undefined || !status.success || solver === 'GeN-Foam') {
        return status;
    }
    const missing = status.missing.filter((label) => label !== 'GeN-Foam');
    const findings = status.findings.filter((finding) => finding.code !== 'openfoam.missing-solver');
    if (status.offbeatAvailable !== true) {
        missing.push('OFFBEAT');
        findings.push({
            severity: 'error',
            code: 'openfoam.missing-offbeat',
            message: 'The OFFBEAT executable (offbeat) is not on PATH.'
        });
    }
    return { ...status, solverAvailable: status.offbeatAvailable === true, ready: status.offbeatReady === true, missing, findings };
}

/** Toolchain readiness tone shared by the status bar and cards. */
export type OpenFOAMToolchainTone = 'ok' | 'warning' | 'error' | 'muted';

/** Rendered status-bar label. */
export interface OpenFOAMToolchainLabel {
    /** Short status-bar text. */
    text: string;
    /** Readiness tone. */
    tone: OpenFOAMToolchainTone;
    /** Multi-line tooltip with the missing components. */
    tooltip: string;
}

/** First required missing component, when the probe reports one. */
export function firstMissingToolchainLabel(status: FfnEnvironmentStatus | undefined): string | undefined {
    if (status === undefined) {
        return undefined;
    }
    for (const entry of status.missing ?? []) {
        const trimmed = entry.trim();
        if (trimmed.length > 0) {
            return trimmed;
        }
    }
    // Some probes only report availability flags. Fall back to the first
    // required component that is not available so the status bar still names
    // the actionable gap.
    if (!status.ffnAvailable) {
        return 'foamForNuclear';
    }
    if (status.foamlibAvailable === false) {
        return 'foamlib';
    }
    if (!status.openfoamAvailable) {
        return 'OpenFOAM';
    }
    if (!status.solverAvailable) {
        return 'GeN-Foam';
    }
    return undefined;
}

/**
 * Derive the status-bar label from the last probe.
 *
 * A missing probe is muted rather than an error: the dashboard has not run
 * the check yet. A failed probe names the first missing component.
 */
export function toolchainStatusLabel(
    status: FfnEnvironmentStatus | undefined,
    solver: OpenFOAMSolver = 'GeN-Foam'
): OpenFOAMToolchainLabel {
    if (status === undefined) {
        return {
            text: 'OpenFOAM: Not checked',
            tone: 'muted',
            tooltip: 'Open the OpenFOAM Studio Case tab and check the environment.'
        };
    }
    if (status.ready) {
        return {
            text: 'OpenFOAM: Ready',
            tone: 'ok',
            tooltip: `foamForNuclear, OpenFOAM, foamlib, and ${solver} are ready.`
        };
    }
    const missing = firstMissingToolchainLabel(status);
    const label = missing ?? 'toolchain incomplete';
    const detail =
        status.error?.trim() ??
        status.findings.find((finding) => finding.severity === 'error')?.message ??
        'Review the environment checklist in the OpenFOAM Studio Case tab.';
    return {
        text: `OpenFOAM: Missing ${label}`,
        tone: status.success ? 'warning' : 'error',
        tooltip: `Missing: ${label}\n${detail}\nClick to review the environment checklist.`
    };
}

/**
 * Process-wide toolchain snapshot shared by the dashboard, status bar, and
 * read-only NukeAI capabilities.
 */
@injectable()
export class OpenFOAMToolchainStatusService {
    protected visible = false;
    protected current?: FfnEnvironmentStatus;
    protected probe?: FfnEnvironmentStatus;
    protected activeSolver: OpenFOAMSolver = 'GeN-Foam';

    private readonly onDidChangeEmitter = new Emitter<void>();
    /** Fires when visibility or the last probe changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Whether the OpenFOAM dashboard is currently shown. */
    get dashboardVisible(): boolean {
        return this.visible;
    }

    /** Latest probe, if the dashboard has run one. */
    get status(): FfnEnvironmentStatus | undefined {
        return this.current;
    }

    get solver(): OpenFOAMSolver {
        return this.activeSolver;
    }

    /** Track dashboard visibility without probing. */
    setDashboardVisible(visible: boolean): void {
        if (this.visible === visible) {
            return;
        }
        this.visible = visible;
        this.onDidChangeEmitter.fire();
    }

    /** Publish the latest probe result. */
    publish(status: FfnEnvironmentStatus | undefined, solver: OpenFOAMSolver = 'GeN-Foam'): void {
        if (this.probe === status && this.activeSolver === solver) {
            return;
        }
        this.probe = status;
        this.activeSolver = solver;
        this.current = environmentForSolver(status, solver);
        this.onDidChangeEmitter.fire();
    }
}
