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
 * Coordinate-system guidance shared by the Mesh and Exports tabs.
 *
 * The sketch and the integration-weight sentence make the cylindrical
 * (`2πr`) and spherical (`4πr²`) assumptions visible before a run. The
 * derived-export note restates the rule enforced by validation; it never
 * duplicates the validator or changes state.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import type { FestimCoordinateSystem } from '../../../../common/festim-state-schema';
import { integrationWeightNote } from '../../../../common/festim-state-schema';
import './units.css';

export interface CoordinateSystemGuideProps {
    /** Mesh coordinate system; defaults to Cartesian. */
    system?: FestimCoordinateSystem;
    /** Show the non-Cartesian derived-quantity rule (Exports tab). */
    showDerivedRule?: boolean;
}

function systemTitle(system: FestimCoordinateSystem): string {
    return system === 'cylindrical' ? 'Cylindrical' : system === 'spherical' ? 'Spherical' : 'Cartesian';
}

function systemDescription(system: FestimCoordinateSystem): string {
    if (system === 'cylindrical') {
        return 'x[0] is the radius r and x[1] is the axial coordinate z. The axis is the r = 0 line.';
    }
    if (system === 'spherical') {
        return 'x[0] is the radius r. Spherical meshes are supported for one-dimensional domains only.';
    }
    return 'x is the position along the domain; 2D/3D predicates read x[0], x[1], and x[2].';
}

function CoordinateSketch(props: { system: FestimCoordinateSystem }): React.ReactElement {
    if (props.system === 'cylindrical') {
        return (
            <svg className="festim-coordinate-sketch" viewBox="0 0 112 68" role="img" aria-label="Cylindrical axis sketch">
                <path className="festim-axis" d="M28 14 V56" />
                <path className="festim-axis" d="M24 18 L28 12 L32 18" />
                <path className="festim-axis" d="M28 40 H96" />
                <path className="festim-axis" d="M92 36 L98 40 L92 44" />
                <path className="festim-axis-muted" d="M28 40 Q52 20 74 24" />
                <text x="34" y="12">
                    z
                </text>
                <text x="100" y="43">
                    r
                </text>
                <text x="60" y="37">
                    θ
                </text>
            </svg>
        );
    }
    if (props.system === 'spherical') {
        return (
            <svg className="festim-coordinate-sketch" viewBox="0 0 112 68" role="img" aria-label="Spherical axis sketch">
                <circle className="festim-axis-muted" cx="52" cy="36" r="22" />
                <path className="festim-axis" d="M52 36 L96 22" />
                <path className="festim-axis" d="M90 18 L98 22 L91 28" />
                <path className="festim-axis-muted" d="M52 14 V58" />
                <path className="festim-axis-muted" d="M30 36 H74" />
                <text x="100" y="20">
                    r
                </text>
                <text x="56" y="12">
                    θ
                </text>
                <text x="76" y="40">
                    φ
                </text>
            </svg>
        );
    }
    return (
        <svg className="festim-coordinate-sketch" viewBox="0 0 112 68" role="img" aria-label="Cartesian axis sketch">
            <path className="festim-axis" d="M24 50 H98" />
            <path className="festim-axis" d="M94 46 L100 50 L94 54" />
            <path className="festim-axis" d="M24 50 V12" />
            <path className="festim-axis" d="M20 16 L24 10 L28 16" />
            <path className="festim-axis-muted" d="M24 50 L48 62" />
            <path className="festim-axis-muted" d="M44 60 L50 63 L46 56" />
            <text x="102" y="53">
                x
            </text>
            <text x="16" y="14">
                y
            </text>
            <text x="50" y="66">
                z
            </text>
        </svg>
    );
}

/** Compact axis sketch plus the coordinate-system integration-weight note. */
export function CoordinateSystemGuide(props: CoordinateSystemGuideProps): React.ReactElement {
    const system = props.system ?? 'cartesian';
    return (
        <div className="festim-coordinate-guide" data-festim-coordinate-system={system}>
            <CoordinateSketch system={system} />
            <div className="festim-coordinate-guide-body">
                <span className="festim-coordinate-guide-title">{systemTitle(system)} coordinates</span>
                <p>{systemDescription(system)}</p>
                <p>{integrationWeightNote(system)}</p>
                {props.showDerivedRule === true && system !== 'cartesian' && (
                    <p>
                        Derived quantities (TotalVolume, AverageVolume, Maximum/Minimum, CustomQuantity) are implemented for Cartesian
                        meshes only; SurfaceFlux is the sole derived quantity allowed on a {system} mesh. Use Profile1D or a field export
                        for everything else.
                    </p>
                )}
            </div>
        </div>
    );
}

/**
 * CAD document units are converted to metres by the nuke-cad handoff. This
 * note names the fixed scales so a mesh authored in centimetres is not read
 * as metres.
 */
export function CadUnitScaleNote(): React.ReactElement {
    return (
        <p className="festim-hint festim-units-note">
            CAD coordinates are scaled to metres by the mesh handoff: mm → ×0.001, cm → ×0.01, m → ×1. A document without declared units
            uses the legacy centimetre default (×0.01). Mesh-size fields in the CAD dialog stay in CAD model units.
        </p>
    );
}
