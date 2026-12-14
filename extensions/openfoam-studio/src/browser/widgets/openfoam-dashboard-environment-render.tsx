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
 * Environment card render for the OpenFOAM dashboard.
 *
 * Owns the Environment section (status badge, runtime facts, the toolchain
 * summary slot, probe state, and the setup checklist with its probe-details
 * findings) and its checklist rows that were inline in
 * `renderEnvironmentCard` and `renderEnvironmentRow`. The widget supplies
 * protected state and actions through the callback-shaped host and keeps
 * owning the state; its two render methods delegate one line each.
 *
 * The card and its rows read 14 distinct widget members (15 host callbacks,
 * because the checklist expanded flag needs a getter and a direct setter for
 * the native toggle handler). The toolchain summary render stays in the
 * widget for now: the summary and panel renders together read 24 distinct
 * widget members (summary 8, panel 18, sharing the toolchain list and busy
 * flag), and the panel render is a thin props-forwarding wrapper over
 * `OpenFOAMToolchainPanel`, so neither toolchain render moves until its host
 * surface shrinks. `renderFindings` likewise stays a shared widget render
 * supplied through the host. Deviations from the inline renders are hoisted
 * pure calls only: the environment status was already a local, and the busy
 * flag and error are read once per render through the host instead of per
 * JSX expression; the toggle handler stores the native open state through
 * the host setter instead of assigning the widget field directly.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FfnEnvironmentStatus, FfnFinding } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMSolver } from '../../common/openfoam-state-schema';
import { describeEnvironment, environmentLabel, environmentTone } from './openfoam-dashboard-model';
import { environmentChecklist, environmentMissingSummary } from './openfoam-dashboard-tabs';
import type { EnvironmentChecklistRow } from './openfoam-dashboard-tabs';

/** Widget surface the Environment card reads; state stays in the widget. */
export interface OpenFOAMDashboardEnvironmentRenderHost {
    /** Environment status for the active solver, or undefined before a check. */
    getActiveEnvironment: () => FfnEnvironmentStatus | undefined;
    /** Active solver label used to build the setup checklist. */
    getActiveSolver: () => OpenFOAMSolver;
    /** Whether an environment probe is currently running. */
    getEnvironmentBusy: () => boolean;
    /** Latest environment probe error, or undefined when there is none. */
    getEnvironmentError: () => string | undefined;
    /** Whether the setup checklist is expanded. */
    getEnvironmentExpanded: () => boolean;
    /** Current checklist toggle-sequence lock; positive while a toggle settles. */
    getEnvironmentToggleLock: () => number;
    /**
     * Store the checklist open state from the native toggle event. This is a
     * direct field store, unlike the widget's refresh-and-DOM-syncing setter
     * of a similar name, which this host deliberately does not call.
     */
    setEnvironmentExpanded: (expanded: boolean) => void;
    /** Whether a solver run is currently busy. */
    getRunBusy: () => boolean;
    /** Whether a case build is currently busy. */
    getBuildBusy: () => boolean;
    /** Probe the selected Python environment again. */
    checkEnvironment: () => Promise<void>;
    /** Choose the Nuke Utils Python environment used by the probe. */
    selectEnvironment: () => Promise<void>;
    /** Edit the project runtime (Python path or source script). */
    editProjectRuntime: () => Promise<void>;
    /** Toolchain summary slot rendered inside the card. */
    renderToolchainSummary: () => React.ReactNode;
    /** Shared findings render used for the raw probe findings. */
    renderFindings: (findings: readonly FfnFinding[], label: string) => React.ReactNode;
    /** DOM id of one environment checklist row. */
    environmentRowDomId: (rowId: EnvironmentChecklistRow['id']) => string;
}

/** Environment card for the Case tab and landing page; all state is read through the host. */
export class OpenFOAMDashboardEnvironmentRenderController {
    constructor(private readonly host: OpenFOAMDashboardEnvironmentRenderHost) {}

    /** Environment status, runtime facts, toolchain summary, and setup checklist. */
    public renderEnvironmentCard(): React.ReactNode {
        const status = this.host.getActiveEnvironment();
        const rows = environmentChecklist(status, this.host.getActiveSolver());
        const tone = environmentTone(status);
        const environmentBusy = this.host.getEnvironmentBusy();
        const environmentError = this.host.getEnvironmentError();
        return (
            <>
                <NukeSection title="Environment" icon="pulse" className="openfoam-section openfoam-environment-card">
                    <div className="openfoam-section-head">
                        <div className="openfoam-environment-status">
                            <NukeBadge className={`openfoam-tone-${tone}`}>{environmentLabel(status)}</NukeBadge>
                            <span className="openfoam-hint">
                                {status === undefined
                                    ? 'Run a check to detect the selected Python environment and OpenFOAM installation.'
                                    : environmentMissingSummary(status)}
                            </span>
                        </div>
                        <div className="openfoam-action-row openfoam-environment-actions">
                            <Tooltip content="Probe the selected Python environment again." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary openfoam-action-button"
                                    aria-label="Check again"
                                    aria-busy={environmentBusy}
                                    onClick={() => void this.host.checkEnvironment()}
                                >
                                    <i
                                        className={`codicon ${environmentBusy ? 'codicon-sync codicon-spin' : 'codicon-refresh'}`}
                                        aria-hidden="true"
                                    />
                                    <span className="openfoam-action-label">Check again</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Choose the Nuke Utils Python environment used by the probe." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary openfoam-action-button"
                                    aria-label="Select environment"
                                    onClick={() => void this.host.selectEnvironment()}
                                >
                                    <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                    <span className="openfoam-action-label">Select environment</span>
                                </button>
                            </Tooltip>
                            <button
                                type="button"
                                className="theia-button secondary openfoam-action-button"
                                aria-label="Project runtime"
                                disabled={this.host.getRunBusy() || this.host.getBuildBusy()}
                                onClick={() => void this.host.editProjectRuntime()}
                            >
                                <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                <span className="openfoam-action-label">Project runtime</span>
                            </button>
                        </div>
                    </div>
                    <div className="openfoam-runtime-facts" aria-label="Project runtime">
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">Project Python</span>
                            <code>{status?.pythonCommand ?? 'Not selected'}</code>
                        </div>
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">OpenFOAM source</span>
                            <code>{status?.bashrc ?? (status === undefined ? 'Not checked' : 'Inherited backend environment')}</code>
                        </div>
                        <div className="openfoam-runtime-fact">
                            <span className="openfoam-runtime-label">OpenFOAM version</span>
                            <span className="openfoam-runtime-value">{status?.openfoamVersion ?? 'Not detected'}</span>
                        </div>
                    </div>
                    {this.host.renderToolchainSummary()}
                    {environmentBusy && (
                        <p className="openfoam-hint" role="status">
                            Probing the selected Python environment…
                        </p>
                    )}
                    {environmentError !== undefined && (
                        <p className="openfoam-error" role="alert">
                            {environmentError}
                        </p>
                    )}
                    <details
                        className="openfoam-details openfoam-environment-checklist"
                        open={this.host.getEnvironmentExpanded()}
                        onToggle={(event) => {
                            if (this.host.getEnvironmentToggleLock() > 0) {
                                return;
                            }
                            this.host.setEnvironmentExpanded(event.currentTarget.open);
                        }}
                    >
                        <summary>Setup checklist</summary>
                        <ul className="openfoam-env-checklist" aria-label="foamForNuclear setup checklist">
                            {rows.map((row) => this.renderEnvironmentRow(row))}
                        </ul>
                        <details className="openfoam-details openfoam-environment-details">
                            <summary>Probe details and raw findings</summary>
                            {status === undefined ? (
                                <p className="openfoam-hint">Run the environment check to populate the raw findings.</p>
                            ) : (
                                <div className="openfoam-details-body">
                                    {status.pythonCommand !== undefined && status.pythonCommand.trim().length > 0 && (
                                        <p className="openfoam-hint openfoam-interpreter">
                                            Interpreter: <code>{status.pythonCommand}</code>
                                        </p>
                                    )}
                                    <dl className="openfoam-env-grid">
                                        {describeEnvironment(status).map((row) => (
                                            <div className="openfoam-env-item" key={row.id}>
                                                <dt>{row.label}</dt>
                                                <dd className={`openfoam-tone-${row.tone}`}>{row.value}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                    {this.host.renderFindings(status.findings, 'Environment findings')}
                                    {status.error !== undefined && status.error.trim().length > 0 && (
                                        <p className="openfoam-error" role="alert">
                                            {status.error}
                                        </p>
                                    )}
                                </div>
                            )}
                        </details>
                    </details>
                </NukeSection>
            </>
        );
    }

    /** One setup-checklist row with its tone icon and blocking badge. */
    public renderEnvironmentRow(row: EnvironmentChecklistRow): React.ReactNode {
        const icon =
            row.tone === 'ok' ? 'pass-filled' : row.tone === 'warning' ? 'warning' : row.tone === 'error' ? 'error' : 'circle-outline';
        return (
            <li
                key={row.id}
                id={this.host.environmentRowDomId(row.id)}
                className={`openfoam-env-row openfoam-tone-${row.tone}${row.blocking === 'optional' ? ' is-optional' : ' is-blocking'}`}
                tabIndex={-1}
                aria-label={`${row.label}: ${row.value}`}
            >
                <i className={`codicon codicon-${icon}`} aria-hidden="true" />
                <div className="openfoam-env-row-body">
                    <div className="openfoam-env-row-head">
                        <span className="openfoam-env-row-label">{row.label}</span>
                        <NukeBadge className={row.blocking === 'optional' ? 'openfoam-tone-muted' : `openfoam-tone-${row.tone}`}>
                            {row.blocking === 'optional' ? 'Optional' : row.blocking === 'build' ? 'Required to build' : 'Required to run'}
                        </NukeBadge>
                    </div>
                    <span className="openfoam-env-row-value">{row.value}</span>
                    <span className="openfoam-env-row-fix">{row.fix}</span>
                </div>
            </li>
        );
    }
}
