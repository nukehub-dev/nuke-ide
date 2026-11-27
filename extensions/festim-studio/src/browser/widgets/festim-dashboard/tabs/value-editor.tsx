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
 * Shared value editor for boundary/source magnitudes.
 *
 * A constant number, a time-only callable (`t`-only), a spatial (`x`/`T`)
 * expression, or a conditional step. Time-only expressions are functions of
 * `t` only: any `x` or `T` reference is rejected inline because spatial
 * expressions need `ufl` operators. Spatial expressions must use `ufl`
 * operators (`ufl.exp`, `ufl.sin`, `ufl.conditional`) — never numpy or
 * Python conditionals — except on the conditional-step pick, which renders
 * the `ufl.conditional` wrapper. The editor is pure UI — it never evaluates
 * Python. Supports the legacy `FestimBCValue` shape as well as the
 * extended descriptor kinds.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeFormRow, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimBCValue, FestimCheckpointImport, FestimMesh } from '../../../../common/festim-state-schema';
import type { FestimDisplayUnits, FestimQuantity } from '../../../../common/units';
import { canonicalUnitLabel, unitLabel } from '../../../../common/units';
import type { FestimValueDescriptorExt } from './festim-permeation-state';
import { readCallableExpression, readConstantValue, validateTOnlyExpression } from './festim-permeation-state';
import { CheckpointEditor } from './checkpoint-editor';
import { UnitNumberInput } from './units-field';

type ValueKind = 'constant' | 't-only' | 'spatial' | 'conditional' | 'checkpoint';

function kindOf(value: FestimValueDescriptorExt | FestimBCValue, hasCheckpoint: boolean): ValueKind {
    if (hasCheckpoint) {
        return 'checkpoint';
    }
    if (typeof value === 'number') {
        return 'constant';
    }
    if (value.kind === 'tCallable') {
        return 't-only';
    }
    if (value.kind === 'spatial' || value.kind === 'conditional' || value.kind === 'callable') {
        return 'spatial';
    }
    return 't-only';
}

export interface ValueEditorProps {
    /** Label shown above the control. */
    label: string;
    /** Accessible name for the kind/constant/expression controls; defaults to `label`. */
    ariaLabel?: string;
    /** Unit hint shown under the control. */
    unit?: string;
    /** Quantity kind; constants display in the project unit and write the canonical value back. */
    quantity?: FestimQuantity;
    /** Project display preferences (constants only; expression text stays canonical). */
    displayUnits?: FestimDisplayUnits;
    /** Current value (constant number or an expression descriptor). */
    value: FestimValueDescriptorExt | FestimBCValue;
    /** Change handler for the new value. */
    onChange: (value: FestimValueDescriptorExt) => void;
    /** When true, offer spatial (`x`/`T`) and conditional-step picks with `ufl` notes. */
    allowSpatial?: boolean;
    /** Callable args the expression may use (for the hint text). */
    callableArgs?: string;
    /** When true, offer a checkpoint import (`read_function_from_file`) pick. */
    allowCheckpoint?: boolean;
    /** Current checkpoint import (checkpoint pick only). */
    checkpoint?: FestimCheckpointImport;
    /** Change handler for the checkpoint import; `value` is set when the pick leaves the checkpoint source. */
    onCheckpointChange?: (checkpoint: FestimCheckpointImport | undefined, value?: FestimValueDescriptorExt) => void;
    /** Case meshes for the checkpoint editor. */
    meshes?: FestimMesh[];
    /** Default stored function name for the checkpoint import. */
    checkpointDefaultName?: string;
    /** Optional native picker for the checkpoint file. */
    onBrowseCheckpoint?: () => Promise<string | undefined>;
}

/**
 * Constant vs time-only vs spatial vs conditional vs checkpoint editor for one value.
 */
export function ValueEditor(props: ValueEditorProps): React.ReactElement {
    const kind: ValueKind = kindOf(props.value, props.checkpoint !== undefined);
    const [expression, setExpression] = React.useState<string>(readCallableExpression(props.value as FestimBCValue));
    const argsHint = props.callableArgs ?? 't';
    const expressionError = kind === 't-only' ? validateTOnlyExpression(expression) : undefined;
    const spatialError =
        kind === 'spatial' && expression.trim().length === 0 ? 'Enter a spatial expression using `ufl` operators.' : undefined;
    const constantValue = readConstantValue(props.value as FestimBCValue, 0);
    const accessibleLabel = props.ariaLabel ?? props.label;
    const displayNote =
        props.quantity !== undefined
            ? `Constants display in ${unitLabel(props.quantity, props.displayUnits)} and are stored in ${canonicalUnitLabel(props.quantity)}.`
            : undefined;
    const hint = [props.unit ?? 'Constant magnitude.', displayNote].filter((part) => part !== undefined).join(' ');

    const options = [
        { value: 'constant', label: 'Constant' },
        { value: 't-only', label: 'Time-dependent (t-only)' },
        ...(props.allowSpatial === true
            ? [
                  { value: 'spatial', label: 'Spatial (x/T, ufl)' },
                  { value: 'conditional', label: 'Conditional step (ufl)' }
              ]
            : []),
        ...(props.allowCheckpoint === true ? [{ value: 'checkpoint', label: 'Checkpoint import (read_function_from_file)' }] : [])
    ];

    return (
        <div className="festim-value-editor">
            <NukeFormRow label={props.label} hint={hint}>
                <div className="festim-inline-controls">
                    <Tooltip
                        content="Pick a constant value, a time-only expression, a spatial expression, or a checkpoint import."
                        position="bottom"
                    >
                        <NukeSelect
                            ariaLabel={`${accessibleLabel} kind`}
                            value={kind}
                            options={options}
                            onChange={(next) => {
                                if (next === 'checkpoint') {
                                    props.onCheckpointChange?.({
                                        filename: props.checkpoint?.filename ?? '',
                                        name: props.checkpoint?.name ?? props.checkpointDefaultName,
                                        timestamp: props.checkpoint?.timestamp ?? 0,
                                        backend: props.checkpoint?.backend ?? 'adios2',
                                        meshId: props.checkpoint?.meshId ?? props.meshes?.[0]?.id
                                    });
                                    return;
                                }
                                let nextValue: FestimValueDescriptorExt;
                                if (next === 'constant') {
                                    nextValue = constantValue;
                                } else if (next === 't-only') {
                                    nextValue = { kind: 'tCallable', expr: expression };
                                } else if (next === 'spatial') {
                                    nextValue = { kind: 'spatial', expr: expression };
                                } else {
                                    nextValue = { kind: 'conditional', expr: expression };
                                }
                                if (props.checkpoint !== undefined) {
                                    props.onCheckpointChange?.(undefined, nextValue);
                                } else {
                                    props.onChange(nextValue);
                                }
                            }}
                        />
                    </Tooltip>
                    {kind === 'constant' && (
                        <Tooltip
                            content="Finite constant in the project display unit; state always stores the canonical value."
                            position="bottom"
                        >
                            <UnitNumberInput
                                ariaLabel={`${accessibleLabel} constant`}
                                quantity={props.quantity}
                                displayUnits={props.displayUnits}
                                value={constantValue}
                                onChange={(next) => props.onChange(next)}
                            />
                        </Tooltip>
                    )}
                    {(kind === 't-only' || kind === 'spatial' || kind === 'conditional') && (
                        <Tooltip
                            content={
                                kind === 't-only'
                                    ? 'Time-only Python expression (e.g. `1e20 if t < 100 else 0`). It must return a number; `x` and `T` are rejected.'
                                    : kind === 'conditional'
                                      ? 'Conditional step rendered with `ufl.conditional`. Use `ufl` operators, never Python conditionals, for spatial tests.'
                                      : `Spatial expression over ${argsHint}. Use ` +
                                        '`ufl` operators (`ufl.exp`, `ufl.sin`, `ufl.conditional`); numpy and Python conditionals are rejected.'
                            }
                            position="bottom"
                        >
                            <textarea
                                aria-label={`${accessibleLabel} expression`}
                                className="theia-input festim-mono-input"
                                rows={3}
                                placeholder={kind === 't-only' ? '1e20 if t < 100 else 0' : '1e20 * (1 - x[0] / 0.001)'}
                                value={expression}
                                onChange={(event) => {
                                    setExpression(event.target.value);
                                    if (kind === 'spatial') {
                                        props.onChange({ kind: 'spatial', expr: event.target.value });
                                    } else if (kind === 'conditional') {
                                        props.onChange({ kind: 'conditional', expr: event.target.value });
                                    } else {
                                        props.onChange({ kind: 'tCallable', expr: event.target.value });
                                    }
                                }}
                            />
                        </Tooltip>
                    )}
                </div>
            </NukeFormRow>
            {kind === 'checkpoint' && props.onCheckpointChange !== undefined && (
                <CheckpointEditor
                    label={`${props.label} checkpoint`}
                    checkpoint={props.checkpoint}
                    meshes={props.meshes ?? []}
                    defaultName={props.checkpointDefaultName}
                    onChange={props.onCheckpointChange}
                    onClear={() => props.onCheckpointChange?.(undefined)}
                    onBrowse={props.onBrowseCheckpoint}
                />
            )}
            {(expressionError ?? spatialError) !== undefined && <p className="festim-error">{expressionError ?? spatialError}</p>}
            {kind === 'spatial' && (
                <p className="festim-hint">
                    Spatial expressions are emitted with `ufl` operators; Python `if` is only allowed in time-only values.
                </p>
            )}
            {kind === 'conditional' && (
                <p className="festim-hint">Conditional steps are emitted as `ufl.conditional(condition, a, b)`; keep the test spatial.</p>
            )}
            {props.quantity !== undefined && kind !== 'constant' && kind !== 'checkpoint' && (
                <p className="festim-hint">
                    Expression is SI ({canonicalUnitLabel(props.quantity)}); display units apply to constant values only.
                </p>
            )}
        </div>
    );
}

/** Whether a value sets a live (non-constant) magnitude. */
export function isExpressionValue(value: FestimValueDescriptorExt | FestimBCValue | undefined): boolean {
    return value !== undefined && typeof value === 'object';
}
