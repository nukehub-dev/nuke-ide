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
 * Shared in-tab guide banner.
 *
 * Mirrors OpenMC Studio's blue "how to" boxes: one icon, a short explainer,
 * and an optional numbered recipe. Keep the copy action-oriented so a new
 * user can complete the tab without leaving it.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';

export interface FestimGuideProps {
    /** Codicon name without the `codicon-` prefix. */
    icon: string;
    /** Guide title. */
    title: string;
    /** Short explainer paragraph. */
    children: React.ReactNode;
    /** Optional numbered steps. */
    steps?: readonly string[];
}

/** Blue guide banner used at the top of dashboard tabs. */
export function FestimGuide(props: FestimGuideProps): React.ReactElement {
    return (
        <div className="festim-info-banner festim-guide" role="note">
            <i className={`codicon codicon-${props.icon}`} aria-hidden="true" />
            <div>
                <strong>{props.title}</strong>
                <p>{props.children}</p>
                {props.steps !== undefined && props.steps.length > 0 && (
                    <ol>
                        {props.steps.map((step) => (
                            <li key={step}>{step}</li>
                        ))}
                    </ol>
                )}
            </div>
        </div>
    );
}
