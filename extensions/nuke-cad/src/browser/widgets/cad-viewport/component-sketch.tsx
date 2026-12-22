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

/** Schematic profiles for identification only. No geometry build or model loading in the picker. */
function profile(id: string): React.ReactElement | null {
    switch (id) {
        case 'box':
            return <path d="M4 12 19 5 36 13 21 21 4 12V27L21 36 36 28V13M21 21V36" />;
        case 'cone':
            return (
                <>
                    <ellipse cx="20" cy="8" rx="7" ry="3" />
                    <path d="M13 8 5 30C5 38 35 38 35 30L27 8" />
                </>
            );
        case 'cylinder':
        case 'tube':
        case 'pipe-with-bore':
        case 'control-rod-guide-tube':
            return (
                <>
                    <ellipse cx="20" cy="10" rx="12" ry="5" />
                    {id !== 'cylinder' && <ellipse cx="20" cy="10" rx={id === 'control-rod-guide-tube' ? 9 : 7} ry="2.4" />}
                    <path d="M8 10V30C8 37 32 37 32 30V10" />
                </>
            );
        case 'sphere':
            return (
                <>
                    <circle cx="20" cy="20" r="15" />
                    <ellipse cx="20" cy="20" rx="15" ry="5" transform="rotate(-24 20 20)" />
                </>
            );
        case 'plate-with-hole':
            return (
                <>
                    <path d="M3 17 17 9 37 19 23 27 3 17V22L23 32 37 24V19M23 27V32" />
                    <ellipse cx="20" cy="18" rx="5" ry="2.5" />
                </>
            );
        case 'l-bracket':
            return (
                <>
                    <path d="M5 5H15V25H35V35H5Z" />
                    <circle cx="10" cy="11" r="2" />
                    <circle cx="29" cy="30" r="2" />
                </>
            );
        case 'flange':
        case 'bolt-circle-plate': {
            const count = id === 'flange' ? 6 : 4;
            return (
                <>
                    <circle cx="20" cy="20" r="17" />
                    {id === 'flange' && <circle cx="20" cy="20" r="8" />}
                    {Array.from({ length: count }, (_, i) => (
                        <circle key={i} cx="20" cy="8" r="1.8" transform={`rotate(${(360 * i) / count} 20 20)`} />
                    ))}
                </>
            );
        }
        case 'stepped-shaft':
            return <path d="M4 10H22V14H36V26H22V30H4ZM22 14V26" />;
        case 'assembly-grid-plate':
            return (
                <>
                    <rect x="4" y="4" width="32" height="32" />
                    {Array.from({ length: 9 }, (_, i) => (
                        <circle key={i} cx={11 + 9 * (i % 3)} cy={11 + 9 * Math.floor(i / 3)} r="3" />
                    ))}
                </>
            );
        case 'hex-cell':
        case 'pincell':
            return (
                <>
                    {id === 'hex-cell' ? <path d="M20 2 36 11V29L20 38 4 29V11Z" /> : <rect x="4" y="4" width="32" height="32" />}
                    <circle cx="20" cy="20" r="11" />
                    <circle cx="20" cy="20" r="8" />
                </>
            );
        default:
            return null;
    }
}

export function ComponentSketch({ id }: { id: string }): React.ReactElement | null {
    const shape = profile(id);
    return (
        shape && (
            <svg
                className="cad-template-sketch"
                aria-hidden="true"
                viewBox="0 0 40 40"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
            >
                {shape}
            </svg>
        )
    );
}
