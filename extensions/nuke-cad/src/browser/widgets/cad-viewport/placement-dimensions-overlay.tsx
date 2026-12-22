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
 * Live placement readout and field strip for typed sketch dimensions.
 *
 * The controller owns all draft, lock, validation and solver state; this
 * component only renders its PlacementState, manages field focus/Tab order,
 * and stops field keystrokes from reaching viewport shortcuts. Values are
 * applied only through the explicit Apply button or Enter.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import type { DocumentUnits } from '../../../common/cad-document';
import type { PlacementFieldKey, PlacementState, SketchModeController } from '../../sketch/sketch-mode-controller';
import type { PlacementFieldView } from '../../sketch/sketch-mode-controller';

export interface PlacementDimensionsOverlayProps {
    readonly controller: SketchModeController;
    readonly documentUnits?: DocumentUnits;
}

function placementUnitSuffix(field: PlacementFieldView, documentUnits: DocumentUnits | undefined): string {
    if (field.unit === 'angle') {
        return '°';
    }
    return documentUnits ?? 'model units';
}

function focusViewport(): void {
    const viewport = document.querySelector<HTMLElement>('.cad-viewport');
    viewport?.focus({ preventScroll: true });
}

function readoutPosition(state: PlacementState): React.CSSProperties {
    const anchor = state.overlayAnchor;
    if (anchor === undefined) {
        return {};
    }
    return { left: `${Math.max(12, anchor.x + 16)}px`, top: `${Math.max(12, anchor.y + 16)}px` };
}

export function PlacementDimensionsOverlay(props: PlacementDimensionsOverlayProps): React.ReactElement | null {
    const { controller, documentUnits } = props;
    const state = controller.getPlacementState();
    const inputRefs = React.useRef(new Map<PlacementFieldKey, HTMLInputElement>());
    const lastFocusedToken = React.useRef(-1);

    React.useEffect(() => {
        if (state?.active !== true) {
            lastFocusedToken.current = -1;
            return;
        }
        if (lastFocusedToken.current === state.focusToken) {
            return;
        }
        lastFocusedToken.current = state.focusToken;
        const targetKey = state.focusField ?? state.fields[0]?.key;
        if (targetKey === undefined) {
            return;
        }
        const handle = window.requestAnimationFrame(() => {
            const input = inputRefs.current.get(targetKey);
            if (input === undefined) {
                return;
            }
            input.focus({ preventScroll: true });
            if (input.value.length > 0) {
                // A typed digit already seeded the field; keep the caret after it
                // so fast entry like "30" appends instead of replacing the first key.
                input.setSelectionRange(input.value.length, input.value.length);
            } else {
                input.select();
            }
        });
        return () => window.cancelAnimationFrame(handle);
    }, [state?.active, state?.focusToken, state?.focusField, state?.fields]);

    if (state === undefined || !state.available) {
        return null;
    }

    const apply = async (): Promise<void> => {
        const result = await controller.applyPlacementDimensions();
        if (result.ok) {
            focusViewport();
        }
    };

    const moveFocus = (currentKey: PlacementFieldKey, direction: 1 | -1): void => {
        const fields = state.fields;
        const index = fields.findIndex((field) => field.key === currentKey);
        if (index < 0) {
            return;
        }
        const next = fields[(index + direction + fields.length) % fields.length];
        if (next !== undefined) {
            inputRefs.current.get(next.key)?.focus({ preventScroll: true });
            inputRefs.current.get(next.key)?.select();
        }
    };

    if (!state.active) {
        const readout = state.fields.map((field) => `${field.label} ${field.displayValue}${field.unit === 'angle' ? '°' : ''}`).join(' · ');
        return (
            <div
                className="cad-sketch-placement-readout"
                role="group"
                aria-label="Live placement dimensions"
                style={readoutPosition(state)}
            >
                <span className="cad-sketch-placement-readout-values">{readout}</span>
                <span className="cad-sketch-placement-readout-hint">{state.hint ?? 'Type a value to lock dimensions'}</span>
                <button
                    type="button"
                    className="theia-button secondary cad-sketch-placement-enter"
                    onClick={() => {
                        const result = controller.startPlacementEntry();
                        if (result.started) {
                            const key = result.focusField ?? state.fields[0]?.key;
                            if (key !== undefined) {
                                window.requestAnimationFrame(() => {
                                    inputRefs.current.get(key)?.focus({ preventScroll: true });
                                    inputRefs.current.get(key)?.select();
                                });
                            }
                        }
                    }}
                >
                    Enter dimensions
                </button>
            </div>
        );
    }

    return (
        <div className="cad-sketch-placement-entry" role="group" aria-label="Placement dimensions" style={readoutPosition(state)}>
            <div className="cad-sketch-placement-fields">
                {state.fields.map((field, index) => {
                    const suffix = placementUnitSuffix(field, documentUnits);
                    const errorId = `cad-placement-error-${field.key}`;
                    return (
                        <label key={field.key} className="cad-sketch-placement-field">
                            <span className="cad-sketch-placement-label">{field.label}</span>
                            <span className="cad-sketch-placement-input-wrap">
                                <input
                                    ref={(element) => {
                                        if (element === null) {
                                            inputRefs.current.delete(field.key);
                                        } else {
                                            inputRefs.current.set(field.key, element);
                                        }
                                    }}
                                    type="text"
                                    inputMode={field.unit === 'angle' ? 'decimal' : 'text'}
                                    aria-label={field.label}
                                    aria-invalid={field.error !== undefined}
                                    aria-describedby={field.error !== undefined ? errorId : undefined}
                                    data-placement-field={field.key}
                                    value={field.text}
                                    placeholder={field.displayValue}
                                    onChange={(event) => controller.updatePlacementField(field.key, event.target.value)}
                                    onPointerDown={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Tab') {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            moveFocus(field.key, event.shiftKey ? -1 : 1);
                                        } else if (event.key === 'Enter') {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            void apply();
                                        } else if (event.key === 'Escape') {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            controller.cancelPlacementEntry();
                                            focusViewport();
                                        }
                                    }}
                                />
                                <span className="cad-sketch-placement-unit">{suffix}</span>
                            </span>
                            <span className="cad-sketch-placement-meta">
                                {field.parameter !== undefined && (
                                    <span className="cad-sketch-placement-badge cad-sketch-placement-param">= {field.parameter}</span>
                                )}
                                {field.placementOnly && (
                                    <span className="cad-sketch-placement-badge cad-sketch-placement-only">placement only</span>
                                )}
                                {field.locked && field.parameter === undefined && field.error === undefined && (
                                    <span className="cad-sketch-placement-badge">locked</span>
                                )}
                            </span>
                            {field.error !== undefined && (
                                <span id={errorId} className="cad-sketch-placement-field-error" role="alert">
                                    {field.error}
                                </span>
                            )}
                        </label>
                    );
                })}
            </div>
            {state.error !== undefined && (
                <div className="cad-sketch-placement-error" role="alert">
                    {state.error}
                </div>
            )}
            {state.hint !== undefined && <div className="cad-sketch-placement-hint">{state.hint}</div>}
            <div className="cad-sketch-placement-actions">
                <button
                    type="button"
                    className="theia-button cad-sketch-placement-apply"
                    disabled={!state.canApply}
                    onClick={() => void apply()}
                >
                    <span aria-hidden="true" className="codicon codicon-check" /> Apply
                </button>
                <button
                    type="button"
                    className="theia-button secondary cad-sketch-placement-cancel"
                    onClick={() => {
                        controller.cancelPlacementEntry();
                        focusViewport();
                    }}
                >
                    <span aria-hidden="true" className="codicon codicon-close" /> Cancel
                </button>
            </div>
        </div>
    );
}
