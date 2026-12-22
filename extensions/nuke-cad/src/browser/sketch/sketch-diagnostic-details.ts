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

import type { SketchPrimitive } from '../../common/sketch-solver';
import type { ConstraintKind, ConstraintRecord } from './sketch-session';

export type SketchDiagnosticKind = 'conflicting' | 'redundant';

export interface SketchDiagnosticDetails {
    readonly label: string;
    readonly targets: string;
    readonly explanation: string;
    readonly canHighlight: boolean;
}

const relations: Record<ConstraintKind, [label: string, requirement: string]> = {
    coincident: ['Coincident', 'These points must meet.'],
    fix: ['Fixed', 'This point must stay in place.'],
    horizontal: ['Horizontal', 'The endpoints must have the same height.'],
    vertical: ['Vertical', 'The endpoints must have the same horizontal position.'],
    parallel: ['Parallel', 'These lines must run parallel.'],
    perpendicular: ['Perpendicular', 'These lines must be at right angles.'],
    tangent: ['Tangent', 'These shapes must touch tangentially.'],
    equal: ['Equal', 'The lengths or radii must match.'],
    concentric: ['Concentric', 'These curves must share a center.'],
    distance: ['Distance', 'These points must maintain the specified distance.'],
    angle: ['Angle', 'These lines must maintain the specified angle.'],
    radius: ['Radius', 'The curve must keep the specified radius.'],
    symmetry: ['Symmetry', 'The first two points must mirror each other about the third target.'],
    pointOnObject: ['Point on object', 'The point must lie on the other shape.']
};

function relation(record: ConstraintRecord): [string, string] {
    if (record.kind === 'distance') {
        if (record.direction === 'horizontal') {
            return ['Horizontal distance', 'The horizontal offset between these points is fixed.'];
        }
        if (record.direction === 'vertical') {
            return ['Vertical distance', 'The vertical offset between these points is fixed.'];
        }
    }
    if (record.kind === 'radius' && record.diameter) {
        return ['Diameter', 'The curve must keep the specified diameter.'];
    }
    return relations[record.kind];
}

function geometryLabel(primitive: SketchPrimitive): string {
    const { type, id } = primitive;
    const name = type === 'bspline' ? 'B-spline' : type[0].toUpperCase() + type.slice(1);
    // Make generated ids readable, preserving custom ids and the sketch's original numbering.
    return name + ' ' + (id.startsWith(type + '-') ? id.slice(type.length + 1) : id);
}

// A signed offset depends on pick order. Only compare plain point-to-point distances.
function otherDistance(record: ConstraintRecord, constraints: readonly ConstraintRecord[]): number | undefined {
    const isLength = (c: ConstraintRecord) =>
        c.kind === 'distance' && c.driving && (c.direction ?? 'point-point') === 'point-point' && typeof c.value === 'number';
    if (!isLength(record)) {
        return undefined;
    }
    const other = constraints.find(
        (c) => isLength(c) && c.value !== record.value && record.targetIds.every((id) => c.targetIds.includes(id))
    );
    return typeof other?.value === 'number' ? other.value : undefined;
}

/** Describe what the constraint asks for without guessing which other relation caused a conflict. */
export function sketchDiagnosticDetails(
    id: string,
    kind: SketchDiagnosticKind,
    constraints: readonly ConstraintRecord[],
    primitives: readonly SketchPrimitive[]
): SketchDiagnosticDetails {
    const record = constraints.find((item) => item.id === id);
    if (!record) {
        return {
            label: 'Unknown constraint',
            targets: '',
            explanation: 'The reported constraint is unavailable in this sketch.',
            canHighlight: false
        };
    }
    const [name, requirement] = relation(record);
    const label = record.value === undefined ? name : `${name} = ${record.value}`;
    const targets = record.targetIds.map((target) => primitives.find((item) => item.id === target));
    const canHighlight = targets.length > 0 && targets.every((target) => target !== undefined);
    const hint = kind === 'conflicting' ? 'Check other constraints on this geometry.' : 'Other constraints already enforce this.';
    const other = kind === 'conflicting' ? otherDistance(record, constraints) : undefined;
    const explanation =
        other === undefined
            ? `${requirement} ${hint}`
            : `Another dimension sets this distance to ${other}. Edit a value or turn off Driving for one dimension.`;
    return {
        label,
        targets: targets.map((target) => (target ? geometryLabel(target) : 'Missing geometry')).join(', '),
        explanation: canHighlight ? explanation : 'Some of the referenced geometry is unavailable.',
        canHighlight
    };
}
