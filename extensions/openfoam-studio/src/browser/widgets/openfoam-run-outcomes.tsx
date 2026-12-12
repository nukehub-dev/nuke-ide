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
 * Independent saved-run outcomes for Results Overview.
 *
 * Completion describes the process. Convergence, conservation, and field
 * availability describe separate evidence, so a successful process can show a
 * failed numerical check without ambiguity.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeSection } from 'nuke-essentials/lib/theme/browser/components';
import type { OpenFOAMAssessment, OpenFOAMAssessmentState } from '../../common/openfoam-evidence';
import './openfoam-run-review.css';

export interface OpenFOAMRunOutcomesProps {
    /** Assessments from `deriveRunAssessments`, in any order. */
    assessments: readonly OpenFOAMAssessment[];
    title?: string;
}

const ASSESSMENT_ORDER: readonly OpenFOAMAssessment['id'][] = ['completion', 'convergence', 'conservation', 'fields'];

const ASSESSMENT_LABEL: Record<OpenFOAMAssessment['id'], string> = {
    completion: 'Completion',
    convergence: 'Convergence',
    conservation: 'Conservation',
    fields: 'Field availability'
};

const STATE_LABEL: Record<OpenFOAMAssessmentState, string> = {
    passed: 'Passed',
    failed: 'Failed',
    unavailable: 'Unavailable',
    notEvaluated: 'Not evaluated'
};

const STATE_TONE: Record<OpenFOAMAssessmentState, string> = {
    passed: 'openfoam-tone-ok',
    failed: 'openfoam-tone-error',
    unavailable: 'openfoam-tone-muted',
    notEvaluated: 'openfoam-tone-warning'
};

function ordered(assessments: readonly OpenFOAMAssessment[]): OpenFOAMAssessment[] {
    return ASSESSMENT_ORDER.map(
        (id) =>
            assessments.find((assessment) => assessment.id === id) ?? {
                id,
                label: ASSESSMENT_LABEL[id],
                state: 'unavailable',
                detail: 'No assessment was recorded for this attempt.'
            }
    );
}

function AssessmentRow({ assessment }: { assessment: OpenFOAMAssessment }): React.ReactElement {
    return (
        <li className="openfoam-outcome-row" data-assessment={assessment.id}>
            <div className="openfoam-outcome-head">
                <span className="openfoam-outcome-label">{assessment.label || ASSESSMENT_LABEL[assessment.id]}</span>
                <NukeBadge className={`openfoam-outcome-state ${STATE_TONE[assessment.state]}`}>{STATE_LABEL[assessment.state]}</NukeBadge>
            </div>
            <dl className="openfoam-outcome-meta">
                <div>
                    <dt>Criterion</dt>
                    <dd>{assessment.criterion ?? 'Not configured'}</dd>
                </div>
                <div>
                    <dt>Source</dt>
                    <dd>{assessment.source ?? 'Not recorded'}</dd>
                </div>
                <div>
                    <dt>Unit</dt>
                    <dd>{assessment.unit ?? 'Not applicable'}</dd>
                </div>
                <div>
                    <dt>Evaluated window</dt>
                    <dd>{assessment.window === undefined ? 'Not recorded' : `${assessment.window.from} → ${assessment.window.to}`}</dd>
                </div>
            </dl>
            {assessment.detail !== undefined && <p className="openfoam-outcome-detail">{assessment.detail}</p>}
        </li>
    );
}

/**
 * Render completion, convergence, conservation, and field availability as
 * separate rows with an explicit state, criterion, source, unit, and window.
 */
export function OpenFOAMRunOutcomes({ assessments, title = 'Run outcomes' }: OpenFOAMRunOutcomesProps): React.ReactElement {
    return (
        <NukeSection title={title} icon="checklist" className="openfoam-section openfoam-run-outcomes">
            <div role="status" aria-live="polite">
                <p className="openfoam-hint">
                    Completion is the process outcome. Convergence, conservation, and field availability are independent assessments of the
                    saved evidence.
                </p>
                <ul className="openfoam-outcome-list" aria-label="Saved run outcomes">
                    {ordered(assessments).map((assessment) => (
                        <AssessmentRow key={assessment.id} assessment={assessment} />
                    ))}
                </ul>
            </div>
        </NukeSection>
    );
}
