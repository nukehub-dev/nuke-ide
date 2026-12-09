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

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import './openfoam-benchmark.css';

/** One artifact path returned by a report export. */
export interface OpenFOAMEngineeringReportArtifacts {
    /** Absolute HTML artifact path resolved by the backend. */
    html?: string;
    /** Absolute JSON artifact path resolved by the backend. */
    json?: string;
}

/** Props for the report export card. */
export interface OpenFOAMEngineeringReportCardProps {
    /** Card heading; defaults to Engineering report. */
    title?: string;
    /** One-line scope of the selected attempt or study. */
    summary?: string;
    /** Named evidence gaps that will be recorded in the portable report. */
    gaps?: readonly { id: string; label: string; detail: string }[];
    /** Last written artifact paths. */
    artifacts?: OpenFOAMEngineeringReportArtifacts;
    busy?: boolean;
    error?: string;
    /** Why export is unavailable, shown in the action tooltip. */
    disabledReason?: string;
    onExport?(): void;
    /** Open a written artifact through the shared opener. */
    open?(path: string): void;
}

/**
 * Engineering-report export card.
 *
 * One export writes a self-contained HTML file and the matching JSON evidence
 * inside the selected attempt or sweep directory. The card only collects the
 * action and artifact links; the dashboard and backend own the evidence and the
 * atomic write.
 */
export function OpenFOAMEngineeringReportCard({
    title = 'Engineering report',
    summary,
    gaps = [],
    artifacts,
    busy = false,
    error,
    disabledReason,
    onExport,
    open
}: OpenFOAMEngineeringReportCardProps): React.ReactElement {
    const disabled = busy || disabledReason !== undefined || !onExport;
    const artifact = (path: string | undefined, label: string) =>
        path && open ? (
            <Tooltip content={path} position="bottom">
                <button type="button" className="theia-button secondary" onClick={() => open(path)}>
                    {label}
                </button>
            </Tooltip>
        ) : null;
    return (
        <NukeSection title={title} icon="export" className="openfoam-section openfoam-report-export">
            <p className="openfoam-hint">
                Export one self-contained HTML report and matching JSON evidence. The HTML is legible offline with inline styles and charts;
                it makes no network requests and contains no scripts, credentials, or operator-local absolute paths.
            </p>
            {summary && <p className="openfoam-hint">{summary}</p>}
            <p className="openfoam-hint">
                Re-exporting replaces the pair atomically. The recorded evidence stays readable after the project changes.
            </p>
            {gaps.length > 0 && (
                <div className="openfoam-benchmark-gaps" role="note" aria-label="Report evidence gaps">
                    <p className="openfoam-hint">Named gaps recorded in this export ({gaps.length})</p>
                    <ul>
                        {gaps.map((gap) => (
                            <li key={gap.id}>
                                <NukeBadge className="openfoam-tone-warning">{gap.label}</NukeBadge>
                                <span>{gap.detail}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {error && (
                <p className="openfoam-status is-error" role="alert">
                    {error}
                </p>
            )}
            {busy && (
                <p className="openfoam-status is-info" role="status">
                    Writing the engineering report…
                </p>
            )}
            <div className="openfoam-action-row openfoam-report-actions">
                <Tooltip
                    content={
                        disabledReason ?? 'Write engineering-report.html and engineering-report.json beside the selected attempt or study.'
                    }
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={disabled}
                        aria-busy={busy}
                        onClick={() => onExport?.()}
                    >
                        Export engineering report
                    </button>
                </Tooltip>
                {artifact(artifacts?.html, 'Open HTML report')}
                {artifact(artifacts?.json, 'Open JSON evidence')}
            </div>
            {!disabledReason && !onExport && <p className="openfoam-hint">Report export is wired by the dashboard.</p>}
        </NukeSection>
    );
}
