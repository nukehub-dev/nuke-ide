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
 * Presentational **Explain with AI** row action for one selected mesh finding
 * or thermal term/gap. The dashboard captures the evidence and supplies the
 * callbacks; this component never reads a file, resolves a destination, or
 * imports the AI runtime.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeAskAiButton, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import type { OpenFOAMEngineeringEvidenceSelection } from '../capabilities/openfoam-engineering-evidence-actions-model';
import './openfoam-engineering-evidence-actions.css';

/** Props for {@link OpenFOAMEngineeringEvidenceActions}. */
export interface OpenFOAMEngineeringEvidenceActionsProps {
    /** Selected mesh finding or thermal term/gap; absent hides the controls. */
    readonly selection?: OpenFOAMEngineeringEvidenceSelection;
    /** Resolved contextual action; absent when NukeAI is not installed. */
    readonly action?: NukeAskAiActionLike;
    /** Host capture and dispatch callback for **Explain with AI**. */
    readonly onExplain?: () => void;
    /**
     * Host revalidation and navigation callback for **Open evidence**. The
     * dashboard resolves the captured id with the shared resolver and opens
     * the returned exact destination. Omitted when no verified destination
     * exists for the selected row.
     */
    readonly onOpen?: () => void;
    /** Disable both controls while a capture or destination lookup is active. */
    readonly busy?: boolean;
    /** Host-provided reason that overrides the model's disabled text. */
    readonly disabledReason?: string;
    readonly className?: string;
}

/**
 * Render the contextual engineering-evidence controls.
 *
 * With no action or callback the component renders nothing, so a build
 * without NukeAI keeps the ordinary inspector and Results rows untouched.
 */
export function OpenFOAMEngineeringEvidenceActions({
    selection,
    action,
    onExplain,
    onOpen,
    busy = false,
    disabledReason,
    className
}: OpenFOAMEngineeringEvidenceActionsProps): React.ReactElement | null {
    if (selection === undefined || action === undefined || onExplain === undefined) {
        return null;
    }
    const resolvedAction: NukeAskAiActionLike = disabledReason === undefined ? action : { ...action, disabledReason };
    return (
        <div
            className={`openfoam-action-row openfoam-engineering-evidence-actions${className === undefined ? '' : ` ${className}`}`}
            data-openfoam-engineering-evidence={selection.kind}
        >
            <span className="openfoam-hint" data-openfoam-engineering-evidence-label>
                {selection.label}
                {selection.detail === undefined ? '' : ` · ${selection.detail}`}
            </span>
            <NukeAskAiButton
                action={resolvedAction}
                label="Explain with AI"
                tooltip="Explain the selected engineering evidence with NukeAI"
                disabled={busy}
                onExecute={() => onExplain()}
            />
            {onOpen !== undefined && (
                <Tooltip content="Open the exact retained evidence in Studio">
                    <button type="button" className="theia-button secondary" disabled={busy} onClick={() => onOpen()}>
                        Open evidence
                    </button>
                </Tooltip>
            )}
        </div>
    );
}
