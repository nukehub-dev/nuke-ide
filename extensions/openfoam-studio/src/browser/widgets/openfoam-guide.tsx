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

import * as React from '@theia/core/shared/react';
import './openfoam-guide.css';

/** Props for {@link OpenFOAMGuide}. */
export interface OpenFOAMGuideProps {
    /** Codicon name without the `codicon-` prefix. */
    readonly icon: string;
    readonly title: string;
    readonly children: React.ReactNode;
    /** Optional numbered recipe. */
    readonly steps?: readonly string[];
}

/** Tinted "how to" banner used at the top of an OpenFOAM case flow. */
export const OpenFOAMGuide = ({ icon, title, children, steps }: OpenFOAMGuideProps): React.ReactElement => (
    <section className="openfoam-guide" role="note" aria-label={title}>
        <i className={`codicon codicon-${icon}`} aria-hidden="true" />
        <div className="openfoam-guide-body">
            <strong>{title}</strong>
            <p>{children}</p>
            {steps !== undefined && steps.length > 0 && (
                <ol>
                    {steps.map((step) => (
                        <li key={step}>{step}</li>
                    ))}
                </ol>
            )}
        </div>
    </section>
);
