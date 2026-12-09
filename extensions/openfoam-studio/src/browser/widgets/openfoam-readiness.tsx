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
import { CUSTOM_ACTION_LABEL, readinessFixes } from './openfoam-readiness-model';
import type { CustomReadiness, CustomReadinessAction, CustomReadinessFix } from './openfoam-readiness-model';

const STATE_LABEL: Record<CustomReadiness['state'], string> = {
    unchecked: 'Runtime unchecked',
    checking: 'Checking runtime…',
    ready: 'Ready',
    blocked: 'Requirements missing'
};

const FIX_LABEL: Record<CustomReadinessFix, string> = {
    choosePython: 'Choose Python environment',
    reviewSource: 'Review OpenFOAM source',
    editRemote: 'Edit remote profile',
    testConnection: 'Test connection',
    checkAgain: 'Check again'
};

export function OpenFOAMReadiness({
    action,
    readiness,
    compact,
    actions
}: {
    action: CustomReadinessAction;
    readiness: CustomReadiness;
    compact?: boolean;
    actions?: {
        onChoosePython?(): void;
        onReviewSource?(): void;
        onEditRemote?(): void;
        onTestConnection?(): void;
        onCheckAgain?(): void;
    };
}): React.ReactElement {
    const { runtime, requirements, findings, state } = readiness;
    const missing = requirements.filter(({ available }) => !available);
    const otherFindings = findings.filter(({ severity, code }) => severity === 'error' && code !== 'openfoam.action-tool-unavailable');
    const requirementsByLocation = [
        { label: 'Project Python', items: requirements.filter(({ kind }) => kind === 'python' || kind === 'reader') },
        { label: 'Local OpenFOAM shell', items: requirements.filter(({ kind }) => kind === 'openfoam' || kind === 'mesh') },
        { label: 'IDE backend', items: requirements.filter(({ kind }) => kind === 'remote') }
    ];
    const callbacks: Record<CustomReadinessFix, (() => void) | undefined> = {
        choosePython: actions?.onChoosePython,
        reviewSource: actions?.onReviewSource,
        editRemote: actions?.onEditRemote,
        testConnection: actions?.onTestConnection,
        checkAgain: actions?.onCheckAgain
    };
    const fixes = readinessFixes(action, readiness).filter((fix) => callbacks[fix] !== undefined);
    const details = (
        <>
            {runtime && (
                <p className="openfoam-hint">
                    Python <code>{runtime.pythonCommand ?? 'No interpreter selected'}</code>
                    {action !== 'fields' && (
                        <>
                            {' '}
                            · OpenFOAM source <code>{runtime.bashrc ?? 'Inherited backend environment'}</code>
                        </>
                    )}
                    {runtime.openfoamVersion && <> · OpenFOAM {runtime.openfoamVersion}</>}
                </p>
            )}
            {requirementsByLocation.map(
                ({ label, items }) =>
                    items.length > 0 && (
                        <p className="openfoam-hint" key={label}>
                            <strong>{label}</strong>
                            {' · '}
                            {items.map(({ name, available }) => name + (available ? ' available' : ' missing')).join(' · ')}
                        </p>
                    )
            )}
        </>
    );
    return (
        <div className="openfoam-action-readiness">
            <p className="openfoam-hint" role="status">
                <strong>{CUSTOM_ACTION_LABEL[action]}</strong> ·{' '}
                {action === 'remote' && state === 'ready' ? 'Local preparation ready' : STATE_LABEL[state]}
            </p>
            {compact && state === 'ready' ? (
                <details>
                    <summary>Runtime details</summary>
                    {details}
                </details>
            ) : (
                details
            )}
            {otherFindings.map(({ code, message, suggestion }, index) => (
                <p className="openfoam-hint" key={`${code}-${index}`}>
                    {message} {suggestion}
                </p>
            ))}
            {missing.some(({ kind }) => kind === 'remote') && (
                <p className="openfoam-hint">The SSH client belongs on the machine running the IDE backend.</p>
            )}
            {fixes.length > 0 && (
                <div className="openfoam-form-footer">
                    {fixes.map((fix) => (
                        <button
                            key={fix}
                            type="button"
                            className="theia-button secondary"
                            disabled={state === 'checking'}
                            aria-label={`${FIX_LABEL[fix]} for ${CUSTOM_ACTION_LABEL[action]}`}
                            onClick={callbacks[fix]}
                        >
                            {FIX_LABEL[fix]}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
