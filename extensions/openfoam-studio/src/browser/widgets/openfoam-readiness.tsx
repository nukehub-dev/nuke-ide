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
import { CUSTOM_ACTION_LABEL, CustomReadiness, CustomReadinessAction } from './openfoam-readiness-model';

const STATE_LABEL: Record<CustomReadiness['state'], string> = {
    unchecked: 'Runtime unchecked',
    checking: 'Checking runtime…',
    ready: 'Ready',
    blocked: 'Requirements missing'
};

export function OpenFOAMReadiness({
    action,
    readiness
}: {
    action: CustomReadinessAction;
    readiness: CustomReadiness;
}): React.ReactElement {
    const { runtime, tools, findings, state } = readiness;
    const first = findings.find(({ severity }) => severity === 'error');
    return (
        <div className="openfoam-action-readiness">
            <p className="openfoam-hint" role="status">
                <strong>{CUSTOM_ACTION_LABEL[action]}</strong> ·{' '}
                {action === 'remote' && state === 'ready' ? 'Local preparation ready' : STATE_LABEL[state]}
            </p>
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
            {tools.length > 0 && (
                <p className="openfoam-hint">
                    {tools.map(({ name, available }) => name + (available ? ' available' : ' missing')).join(' · ')}
                </p>
            )}
            {first && (
                <p className="openfoam-hint">
                    {first.message} {first.suggestion}
                </p>
            )}
        </div>
    );
}
