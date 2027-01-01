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
 * Coordinator composition of Reference setup and the frozen applied result.
 *
 * The setup owns draft editing and applied-pair status; the figure receives
 * only the frozen applied snapshot, active metric and review callback. Neither
 * ordinary Results comparison state nor the notebook model is touched here.
 *
 * @module nuke-notebook/browser/results/reference
 */

import * as React from '@theia/core/shared/react';
import type { ReferenceCalculationOption } from './reference-types';
import type { ReferenceSessionController, ReferenceSessionView } from './reference-session';
import { ReferenceSetup } from './reference-setup';
import { ReferenceFigure } from './reference-figure';

export interface ReferencePanelProps {
    readonly controller: ReferenceSessionController;
    readonly snapshot: ReferenceSessionView;
    readonly calculationOptions: readonly ReferenceCalculationOption[];
    readonly host?: 'browser' | 'electron';
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

export function ReferencePanel(props: ReferencePanelProps): React.ReactElement {
    const { controller, snapshot, calculationOptions, onNotice } = props;
    const applied = snapshot.session.applied;
    return (
        <div className="nuke-reference-panel-content">
            <ReferenceSetup controller={controller} calculationOptions={calculationOptions} host={props.host ?? 'browser'} />
            {applied && (
                <ReferenceFigure
                    applied={applied}
                    metric={snapshot.session.activeMetric}
                    onMetricChange={(metric) => {
                        controller.setMetric(metric);
                    }}
                    pendingChanges={snapshot.diverged}
                    exportGuard={() => {
                        const current = controller.getSnapshot();
                        return current.trusted && !current.disposed && current.session.applied === applied;
                    }}
                    onNotice={onNotice}
                />
            )}
        </div>
    );
}
