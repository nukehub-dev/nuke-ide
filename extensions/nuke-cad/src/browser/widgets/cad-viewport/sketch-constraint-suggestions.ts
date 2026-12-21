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

import { ownedPointIds, type ConstraintRecord, type ConstraintToolKind, type SketchPrimitive } from '../../sketch/sketch-session';
import { sketchConstraintChoices, uniqueSketchTargets, type SketchContextTarget, type SketchPrimitiveType } from './sketch-context-menu';

export interface SketchConstraintSuggestion {
    readonly label: string;
    readonly kind: ConstraintToolKind;
    readonly targetIds: readonly string[];
    readonly disabledReason?: string;
}

export interface SketchConstraintSuggestions {
    readonly selectionLabel: string;
    readonly guidance: string;
    readonly suggestions: readonly SketchConstraintSuggestion[];
}

/** Adapt live primitives for both selection suggestions and the right-click menu. */
export function sketchContextTargets(selection: readonly SketchPrimitive[]): SketchContextTarget[] {
    return selection.map((primitive) => ({
        id: primitive.id,
        type: primitive.type,
        construction: primitive.construction,
        linePointIds: primitive.type === 'line' ? [primitive.p1Id, primitive.p2Id] : undefined
    }));
}

const TYPE_NAMES: Record<SketchPrimitiveType, string> = {
    point: 'point',
    line: 'line',
    circle: 'circle',
    arc: 'arc',
    ellipse: 'ellipse',
    bspline: 'B-spline'
};

function describe(selection: readonly SketchPrimitive[]): string {
    if (selection.length === 0) {
        return 'No selection';
    }
    const name = TYPE_NAMES[selection[0].type];
    if (selection.every((item) => item.type === selection[0].type)) {
        return `${selection.length} ${name}${selection.length === 1 ? '' : 's'}`;
    }
    return selection.length === 2
        ? `${name[0].toUpperCase()}${name.slice(1)} + ${TYPE_NAMES[selection[1].type]}`
        : `${selection.length} selected`;
}

function guidanceFor(selection: readonly SketchPrimitive[], suggestions: readonly SketchConstraintSuggestion[]): string {
    if (selection.length === 0) {
        return 'Select geometry to see available constraints.';
    }
    if (selection.length > 2) {
        return 'Select one or two items for suggestions.';
    }
    if (selection.some((item) => item.type === 'ellipse' || item.type === 'bspline')) {
        return 'Use individual points for ellipse and B-spline constraints.';
    }
    if (suggestions.length && suggestions.every((item) => item.disabledReason)) {
        return 'These constraints are already applied.';
    }
    if (selection.length === 1) {
        return 'Ctrl/Cmd-click a second item to see more constraints.';
    }
    if (selection.every((item) => item.type === 'line') && !suggestions.some((item) => item.kind === 'angle')) {
        return 'Angle requires lines that share an endpoint.';
    }
    return 'Choose a constraint for the selected pair.';
}

/** Axis distances share the persisted distance kind with point-to-point dimensions. */
function toolKind(record: ConstraintRecord): ConstraintToolKind {
    if (record.kind === 'distance') {
        if (record.direction === 'horizontal') {
            return 'distanceX';
        }
        if (record.direction === 'vertical') {
            return 'distanceY';
        }
    }
    return record.kind;
}

/** Only mark known duplicates. Feasibility of a new relation belongs to the solver. */
export function buildSketchConstraintSuggestions(
    primitives: readonly SketchPrimitive[],
    constraints: readonly ConstraintRecord[] = []
): SketchConstraintSuggestions {
    const selection = uniqueSketchTargets(primitives);
    const suggestions = sketchConstraintChoices(sketchContextTargets(selection)).map(({ label, action }) => {
        const { constraint: kind, targetIds } = action;
        const applied =
            kind === 'block'
                ? ownedPointIds(selection[0]).every((id) => constraints.some((c) => c.driving && c.kind === 'fix' && c.targetIds[0] === id))
                : constraints.some(
                      (c) =>
                          c.driving &&
                          toolKind(c) === kind &&
                          c.targetIds.length === targetIds.length &&
                          targetIds.every((id) => c.targetIds.includes(id))
                  );
        return { label, kind, targetIds, disabledReason: applied ? `${label} is already applied.` : undefined };
    });
    return { selectionLabel: describe(selection), suggestions, guidance: guidanceFor(selection, suggestions) };
}
