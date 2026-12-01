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
 * Problem-family notice shared by the Enclosures, Interfaces, and Manifolds
 * tabs. The continuous family cannot host those sections, so the warning card
 * offers the one-click switch; the discontinuous family gets a short
 * confirmation instead. The switch preserves authored content and only fills
 * missing species subdomain lists (see `applyProblemFamily`).
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import { applyProblemFamily, problemKindOf, speciesSubdomainDefaults } from './festim-permeation-state';

export interface ProblemFamilyNoticeProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

export const PROBLEM_FAMILY_SWITCH_LABEL = 'Switch to discontinuous';

/** Warn (continuous) or confirm (discontinuous) the problem family for a dependent tab. */
export function ProblemFamilyNotice(props: ProblemFamilyNoticeProps): React.ReactElement {
    const discontinuous = problemKindOf(props.state) === 'discontinuous';
    const switchFamily = (): void => {
        const next = JSON.parse(JSON.stringify(props.state)) as FestimState;
        applyProblemFamily(next, 'discontinuous');
        props.onChange(next);
    };
    if (discontinuous) {
        return (
            <div className="festim-problem-family-notice is-info" role="status" aria-label="Discontinuous problem family">
                <i className="codicon codicon-info" aria-hidden="true" />
                <span className="festim-problem-family-text">
                    Discontinuous problem family: this section solves per-subdomain spaces and hosts enclosures, interfaces, and manifolds.
                </span>
            </div>
        );
    }
    const volumes = speciesSubdomainDefaults(props.state);
    return (
        <div className="festim-problem-family-notice is-warning" role="status" aria-label="Continuous problem family">
            <i className="codicon codicon-warning" aria-hidden="true" />
            <span className="festim-problem-family-text">
                {volumes.length > 0
                    ? 'This section belongs to the discontinuous problem family. Switching fills every empty species subdomain list with all volume ids and keeps your authored content.'
                    : 'This section belongs to the discontinuous problem family. Add at least one volume subdomain first, then switch.'}
            </span>
            <Tooltip content="Select HydrogenTransportProblemDiscontinuous and fill empty species subdomain lists." position="bottom">
                <button
                    type="button"
                    className="theia-button primary festim-action-button"
                    aria-label={PROBLEM_FAMILY_SWITCH_LABEL}
                    onClick={switchFamily}
                >
                    <i className="codicon codicon-arrow-swap" aria-hidden="true" />
                    <span className="festim-action-label">{PROBLEM_FAMILY_SWITCH_LABEL}</span>
                </button>
            </Tooltip>
        </div>
    );
}
