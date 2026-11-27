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
 * Unit-aware numeric inputs for the FESTIM dashboard.
 *
 * The input shows the project's display unit and writes the canonical/stored
 * number back through `onChange`. Conversion happens at the input boundary
 * only: external state updates re-render the display text, and the
 * `focused` guard prevents a parent echo from rewriting text mid-typing or
 * double-converting a value.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeFormRow } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimDisplayUnits, FestimQuantity } from '../../../../common/units';
import { canonicalUnitLabel, formatQuantityInput, parseQuantityInput, unitLabel } from '../../../../common/units';
import { numberInputValue, parseNumberInput } from './festim-permeation-state';
import './units.css';

export interface UnitNumberInputProps {
    /** Accessible label; defaults to the visible label in the form-row wrapper. */
    ariaLabel: string;
    /** Quantity kind; absent means the input stays in the stored canonical unit. */
    quantity?: FestimQuantity;
    /** Project display preferences. */
    displayUnits?: FestimDisplayUnits;
    /** Stored/canonical value. */
    value: number | undefined;
    /** Called with the converted canonical value. */
    onChange: (value: number) => void;
    /** Placeholder shown while the value is empty. */
    placeholder?: string;
    /** Extra class on the input. */
    className?: string;
    /** Disable the input. */
    disabled?: boolean;
    /** Significant digits used to format the display text. */
    significantDigits?: number;
}

/** Compare two canonical values without treating float echo as a user edit. */
function sameValue(left: number | undefined, right: number): boolean {
    if (left === undefined) {
        return false;
    }
    if (left === right) {
        return true;
    }
    return Math.abs(left - right) <= 1e-12 * Math.max(1, Math.abs(left), Math.abs(right));
}

/**
 * A text input that displays `value` in the selected unit and emits the
 * canonical value. With no `quantity`, it preserves the classic SI text input
 * (the raw text stays while typing; finite numbers commit immediately).
 */
export function UnitNumberInput(props: UnitNumberInputProps): React.ReactElement {
    const unit = props.quantity !== undefined ? unitLabel(props.quantity, props.displayUnits) : undefined;
    const format = (value: number | undefined): string =>
        props.quantity !== undefined
            ? formatQuantityInput(props.quantity, value, props.displayUnits, props.significantDigits)
            : numberInputValue(value);
    const [text, setText] = React.useState<string>(() => format(props.value));
    const [focused, setFocused] = React.useState(false);
    const edited = React.useRef(false);

    React.useEffect(() => {
        if (!focused) {
            setText(format(props.value));
            edited.current = false;
        }
        // `format` closes over the current quantity/display preference.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.value, props.quantity, props.displayUnits, props.significantDigits, focused]);

    // Re-express the current stored value when the display unit changes, even
    // while focused: the number keeps its meaning and only the label changes.
    React.useEffect(() => {
        setText(format(props.value));
        edited.current = false;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [unit]);

    const parse = (raw: string): number | undefined =>
        props.quantity !== undefined
            ? parseQuantityInput(props.quantity, raw, props.displayUnits)
            : Number.isFinite(parseNumberInput(raw))
              ? parseNumberInput(raw)
              : undefined;

    const commit = (raw: string, canonicalize: boolean): void => {
        const parsed = parse(raw);
        if (parsed !== undefined && !sameValue(props.value, parsed)) {
            props.onChange(parsed);
        }
        if (canonicalize) {
            setText(format(parsed ?? props.value));
        }
    };

    return (
        <span className="festim-unit-input">
            <input
                aria-label={props.ariaLabel}
                className={`theia-input festim-number-input${props.className !== undefined ? ` ${props.className}` : ''}`}
                type="text"
                inputMode="decimal"
                value={text}
                placeholder={props.placeholder}
                disabled={props.disabled}
                onChange={(event) => {
                    edited.current = true;
                    setText(event.target.value);
                    commit(event.target.value, false);
                }}
                onFocus={() => {
                    edited.current = false;
                    setFocused(true);
                }}
                onBlur={(event) => {
                    setFocused(false);
                    if (edited.current) {
                        commit(event.target.value, true);
                    } else {
                        setText(format(props.value));
                    }
                    edited.current = false;
                }}
            />
            {unit !== undefined && <span className="festim-unit-suffix">{unit}</span>}
        </span>
    );
}

export interface UnitAwareNumberFieldProps extends Omit<UnitNumberInputProps, 'ariaLabel'> {
    /** Visible row label. */
    label: string;
    /** Optional helper text. */
    hint?: React.ReactNode;
    /** Accessible label; defaults to the visible label. */
    ariaLabel?: string;
}

/**
 * `NukeFormRow` wrapper around {@link UnitNumberInput}. The label carries the
 * active display unit, and a muted note names the stored unit whenever the
 * two differ.
 */
export function UnitAwareNumberField(props: UnitAwareNumberFieldProps): React.ReactElement {
    const displayUnit = props.quantity !== undefined ? unitLabel(props.quantity, props.displayUnits) : undefined;
    const storedUnit = props.quantity !== undefined ? canonicalUnitLabel(props.quantity) : undefined;
    const conversionNote =
        displayUnit !== undefined && storedUnit !== undefined && displayUnit !== storedUnit
            ? `Displayed in ${displayUnit}; stored in ${storedUnit}.`
            : undefined;
    const hint =
        conversionNote !== undefined ? (
            <React.Fragment>
                {props.hint}
                {props.hint !== undefined ? ' ' : ''}
                {conversionNote}
            </React.Fragment>
        ) : (
            props.hint
        );
    return (
        <NukeFormRow label={displayUnit !== undefined ? `${props.label} (${displayUnit})` : props.label} hint={hint}>
            <UnitNumberInput
                ariaLabel={props.ariaLabel ?? props.label}
                quantity={props.quantity}
                displayUnits={props.displayUnits}
                value={props.value}
                onChange={props.onChange}
                placeholder={props.placeholder}
                className={props.className}
                disabled={props.disabled}
                significantDigits={props.significantDigits}
            />
        </NukeFormRow>
    );
}
