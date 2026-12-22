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
 * Pure placement-dimension model for sketch gestures.
 *
 * A placement draft describes the fields typed while a staged sketch anchor
 * waits for its final pointer position. The same resolved geometry feeds the
 * dashed preview, the final click target, and the typed driving constraints
 * committed by {@link SketchSession.commitPlacement}. No DOM, solver, or
 * three.js dependency lives here.
 *
 * @module nuke-cad/browser/sketch
 */

import type { Point2 } from './sketch-math';

/** Rounded-rectangle fillet radius as a fraction of the shorter outer span. */
export const ROUNDED_RECTANGLE_RADIUS_RATIO = 0.2;

/** Placement gestures that accept typed dimensions during the second click. */
export type PlacementToolKind = 'line' | 'circle' | 'rectangle-corner' | 'rectangle-center' | 'rectangle-rounded';

/** Editable placement fields. */
export type PlacementFieldKey = 'width' | 'height' | 'length' | 'angle' | 'radius';

/** Physical meaning of a placement field value. */
export type PlacementUnit = 'length' | 'angle';

/** Sign of the pointer delta relative to the staged rectangle anchor. */
export interface SignedQuadrant {
    readonly x: 1 | -1;
    readonly y: 1 | -1;
}

/** Static presentation metadata for one placement field. */
export interface PlacementFieldDefinition {
    readonly key: PlacementFieldKey;
    readonly label: string;
    readonly unit: PlacementUnit;
    readonly placementOnly: boolean;
}

/** Raw typed text and its lock state for one placement field. */
export interface PlacementFieldState {
    /** Raw user text; empty (or whitespace) means unlocked and pointer-supplied. */
    readonly text: string;
    /** True when non-empty text locks the field to the typed literal or parameter. */
    readonly locked: boolean;
}

/** Discriminated draft for a supported placement gesture. */
export type PlacementDraft =
    | {
          readonly tool: 'line';
          readonly anchor: Point2;
          readonly fields: { readonly length: PlacementFieldState; readonly angle: PlacementFieldState };
      }
    | {
          readonly tool: 'circle';
          readonly anchor: Point2;
          readonly fields: { readonly radius: PlacementFieldState };
      }
    | {
          readonly tool: 'rectangle-corner' | 'rectangle-center' | 'rectangle-rounded';
          readonly anchor: Point2;
          readonly quadrant: SignedQuadrant;
          readonly fields: { readonly width: PlacementFieldState; readonly height: PlacementFieldState };
      };

/** A typed driving value: a literal number or a preserved parameter name. */
export interface PlacementDrivingValue {
    /** Stored constraint value: literal number or existing parameter name. */
    readonly value: number | string;
    /** Numeric value used for geometry and post-solve verification. */
    readonly resolved: number;
    /** Parameter name when {@link value} is a parameter binding. */
    readonly parameter?: string;
}

/** Resolved request committed by a sketch session for a typed placement. */
export interface PlacementCommitRequest {
    readonly kind: PlacementToolKind;
    /** Exact second-click target point in sketch coordinates. */
    readonly target: Point2;
    /** Placement-only line angle in degrees; verified while locked. */
    readonly angleDegrees?: number;
    /** Suppress the near-axis horizontal/vertical auto constraint for a typed angle. */
    readonly skipAxisAuto?: boolean;
    readonly width?: PlacementDrivingValue;
    readonly height?: PlacementDrivingValue;
    readonly length?: PlacementDrivingValue;
    readonly radius?: PlacementDrivingValue;
}

/** Outcome of committing a typed placement to a sketch session. */
export interface PlacementCommitResult {
    readonly success: boolean;
    readonly error?: string;
    /** Newly created primitive ids (excluding the staged first click point). */
    readonly primitiveIds?: string[];
    /** Ids of driving constraints created from typed fields. */
    readonly constraintIds?: string[];
    /** Ids of dimension records created from typed fields. */
    readonly dimensionIds?: string[];
}

/** One field after resolving typed text and pointer fallbacks. */
export interface ResolvedPlacementField {
    readonly key: PlacementFieldKey;
    readonly definition: PlacementFieldDefinition;
    readonly text: string;
    readonly locked: boolean;
    /** Typed literal or resolved parameter value when locked and valid. */
    readonly value?: number;
    /** Existing parameter name when the text binds a parameter. */
    readonly parameter?: string;
    /** Value supplied by the live pointer in the field's unit. */
    readonly pointerValue: number;
    /** Value used by the preview/final geometry. */
    readonly effectiveValue: number;
    /** True when the effective value came from the pointer. */
    readonly fromPointer: boolean;
    /** Validation error for a locked invalid value. */
    readonly error?: string;
}

/** Resolved preview and exact target geometry. */
export type ResolvedPlacementGeometry =
    | {
          readonly kind: 'line';
          readonly p1: Point2;
          readonly p2: Point2;
          readonly length: number;
          readonly angleDegrees: number;
      }
    | {
          readonly kind: 'circle';
          readonly center: Point2;
          readonly radius: number;
          readonly target: Point2;
      }
    | {
          readonly kind: 'rectangle';
          readonly mode: 'corner' | 'center' | 'rounded';
          readonly anchor: Point2;
          readonly target: Point2;
          readonly width: number;
          readonly height: number;
          readonly min: Point2;
          readonly max: Point2;
          readonly corners: readonly [Point2, Point2, Point2, Point2];
          readonly roundedRadius?: number;
      };

/** Complete pure resolution for one draft/pointer/parameter snapshot. */
export interface PlacementResolution {
    readonly tool: PlacementToolKind;
    readonly fields: readonly ResolvedPlacementField[];
    readonly geometry: ResolvedPlacementGeometry;
    readonly constraints: {
        readonly width?: PlacementDrivingValue;
        readonly height?: PlacementDrivingValue;
        readonly length?: PlacementDrivingValue;
        readonly radius?: PlacementDrivingValue;
    };
    readonly angleDegrees?: number;
    readonly skipAxisAuto: boolean;
    readonly errors: Partial<Record<PlacementFieldKey, string>>;
    readonly valid: boolean;
    readonly focusField?: PlacementFieldKey;
    readonly hints: readonly string[];
    /** Exact request for {@link SketchSession.commitPlacement}. */
    readonly request: PlacementCommitRequest;
}

/** Options for {@link resolvePlacement}. */
export interface PlacementResolutionOptions {
    /** Near-axis automatic horizontal/vertical threshold in degrees. */
    readonly autoConstraintAngleThresholdDeg?: number;
}

const FIELD_DEFINITIONS: Readonly<Record<PlacementFieldKey, PlacementFieldDefinition>> = {
    width: { key: 'width', label: 'Width', unit: 'length', placementOnly: false },
    height: { key: 'height', label: 'Height', unit: 'length', placementOnly: false },
    length: { key: 'length', label: 'Length', unit: 'length', placementOnly: false },
    angle: { key: 'angle', label: 'Angle', unit: 'angle', placementOnly: true },
    radius: { key: 'radius', label: 'Radius', unit: 'length', placementOnly: false }
};

const TOOL_FIELD_KEYS: Readonly<Record<PlacementToolKind, readonly PlacementFieldKey[]>> = {
    line: ['length', 'angle'],
    circle: ['radius'],
    'rectangle-corner': ['width', 'height'],
    'rectangle-center': ['width', 'height'],
    'rectangle-rounded': ['width', 'height']
};

const DECIMAL_PATTERN = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;
const PARAMETER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const UNIT_LABEL: Readonly<Record<PlacementUnit, string>> = { length: '', angle: 'deg' };

function unlockedField(): PlacementFieldState {
    return { text: '', locked: false };
}

function fieldState(text: string): PlacementFieldState {
    return { text, locked: text.trim().length > 0 };
}

function clonePoint(point: Point2): Point2 {
    return { x: point.x, y: point.y };
}

/** Field keys in presentation/tab order for a placement tool. */
export function getPlacementFieldKeys(tool: PlacementToolKind): readonly PlacementFieldKey[] {
    return TOOL_FIELD_KEYS[tool];
}

/** Static field definitions in presentation/tab order for a placement tool. */
export function getPlacementFieldDefinitions(tool: PlacementToolKind): readonly PlacementFieldDefinition[] {
    return TOOL_FIELD_KEYS[tool].map((key) => FIELD_DEFINITIONS[key]);
}

/** Map a sketch tool + rectangle mode to the placement draft tool kind. */
export function placementToolKindFor(
    tool: 'line' | 'circle' | 'rectangle',
    rectangleMode: 'corner' | 'center' | 'rounded' = 'corner'
): PlacementToolKind {
    if (tool === 'rectangle') {
        return `rectangle-${rectangleMode}`;
    }
    return tool;
}

/** Create an empty draft for a staged anchor; all fields start unlocked. */
export function createPlacementDraft(tool: PlacementToolKind, anchor: Point2, quadrant: SignedQuadrant = { x: 1, y: 1 }): PlacementDraft {
    const point = clonePoint(anchor);
    if (tool === 'line') {
        return { tool, anchor: point, fields: { length: unlockedField(), angle: unlockedField() } };
    }
    if (tool === 'circle') {
        return { tool, anchor: point, fields: { radius: unlockedField() } };
    }
    return {
        tool,
        anchor: point,
        quadrant: { x: quadrant.x, y: quadrant.y },
        fields: { width: unlockedField(), height: unlockedField() }
    };
}

/** Read one field state from a draft. */
export function getPlacementField(draft: PlacementDraft, key: PlacementFieldKey): PlacementFieldState | undefined {
    if (draft.tool === 'line') {
        return key === 'length' || key === 'angle' ? draft.fields[key] : undefined;
    }
    if (draft.tool === 'circle') {
        return key === 'radius' ? draft.fields.radius : undefined;
    }
    return key === 'width' || key === 'height' ? draft.fields[key] : undefined;
}

/**
 * Update the rectangle quadrant from the latest pointer delta.
 *
 * Each component only changes when its delta component is non-zero, so the
 * last meaningful quadrant survives pointer motion along an axis or a return
 * to the anchor.
 */
export function updatePlacementQuadrant(draft: PlacementDraft, pointer: Point2): PlacementDraft {
    if (draft.tool === 'line' || draft.tool === 'circle') {
        return draft;
    }
    const dx = pointer.x - draft.anchor.x;
    const dy = pointer.y - draft.anchor.y;
    const x = dx > 0 ? 1 : dx < 0 ? -1 : draft.quadrant.x;
    const y = dy > 0 ? 1 : dy < 0 ? -1 : draft.quadrant.y;
    if (x === draft.quadrant.x && y === draft.quadrant.y) {
        return draft;
    }
    return { ...draft, quadrant: { x, y } };
}

/** Set one field's raw text. Non-empty text locks the field; empty unlocks it. */
export function setPlacementFieldText(draft: PlacementDraft, key: PlacementFieldKey, text: string): PlacementDraft {
    if (getPlacementField(draft, key) === undefined) {
        return draft;
    }
    const next = fieldState(text);
    if (draft.tool === 'line') {
        return { ...draft, fields: { ...draft.fields, [key]: next } };
    }
    if (draft.tool === 'circle') {
        return { ...draft, fields: { ...draft.fields, [key]: next } };
    }
    return { ...draft, fields: { ...draft.fields, [key]: next } };
}

/** Clear every typed field, keeping the staged anchor and last quadrant. */
export function clearPlacementFieldTexts(draft: PlacementDraft): PlacementDraft {
    if (draft.tool === 'line') {
        return { ...draft, fields: { length: unlockedField(), angle: unlockedField() } };
    }
    if (draft.tool === 'circle') {
        return { ...draft, fields: { radius: unlockedField() } };
    }
    return { ...draft, fields: { width: unlockedField(), height: unlockedField() } };
}

function isAxisAlignedDegrees(degrees: number): boolean {
    const normalized = ((degrees % 90) + 90) % 90;
    return normalized < 1e-7 || 90 - normalized < 1e-7;
}

function normalizeDegrees(degrees: number): number {
    let value = degrees % 360;
    if (value > 180) {
        value -= 360;
    } else if (value <= -180) {
        value += 360;
    }
    return value;
}

interface FieldResolution {
    readonly field: ResolvedPlacementField;
    readonly driving?: PlacementDrivingValue;
}

function resolveDrivingField(
    key: 'width' | 'height' | 'length' | 'radius',
    state: PlacementFieldState,
    pointerValue: number,
    parameters: Record<string, number>
): FieldResolution {
    const definition = FIELD_DEFINITIONS[key];
    const trimmed = state.text.trim();
    const locked = state.locked && trimmed.length > 0;
    if (!locked) {
        return {
            field: {
                key,
                definition,
                text: state.text,
                locked: false,
                pointerValue,
                effectiveValue: pointerValue,
                fromPointer: true
            }
        };
    }

    if (DECIMAL_PATTERN.test(trimmed)) {
        const value = Number(trimmed);
        if (!Number.isFinite(value)) {
            const error = `${definition.label} must be a finite number`;
            return {
                field: {
                    key,
                    definition,
                    text: state.text,
                    locked: true,
                    pointerValue,
                    effectiveValue: pointerValue,
                    fromPointer: true,
                    error
                }
            };
        }
        if (value <= 0) {
            const error = `${definition.label} must be greater than 0`;
            return {
                field: {
                    key,
                    definition,
                    text: state.text,
                    locked: true,
                    pointerValue,
                    effectiveValue: pointerValue,
                    fromPointer: true,
                    error
                }
            };
        }
        return {
            field: {
                key,
                definition,
                text: state.text,
                locked: true,
                value,
                pointerValue,
                effectiveValue: value,
                fromPointer: false
            },
            driving: { value, resolved: value }
        };
    }

    if (Object.prototype.hasOwnProperty.call(parameters, trimmed)) {
        const resolved = parameters[trimmed];
        if (typeof resolved !== 'number' || !Number.isFinite(resolved)) {
            const error = `Parameter '${trimmed}' is not a finite number`;
            return {
                field: {
                    key,
                    definition,
                    text: state.text,
                    locked: true,
                    pointerValue,
                    effectiveValue: pointerValue,
                    fromPointer: true,
                    error
                }
            };
        }
        if (resolved <= 0) {
            const error = `${definition.label} parameter '${trimmed}' must resolve to a positive value`;
            return {
                field: {
                    key,
                    definition,
                    text: state.text,
                    locked: true,
                    parameter: trimmed,
                    pointerValue,
                    effectiveValue: pointerValue,
                    fromPointer: true,
                    error
                }
            };
        }
        return {
            field: {
                key,
                definition,
                text: state.text,
                locked: true,
                value: resolved,
                parameter: trimmed,
                pointerValue,
                effectiveValue: resolved,
                fromPointer: false
            },
            driving: { value: trimmed, resolved, parameter: trimmed }
        };
    }

    const error = PARAMETER_NAME_PATTERN.test(trimmed)
        ? `Unknown parameter '${trimmed}'`
        : `Invalid value '${state.text}': enter a finite decimal or an existing parameter name`;
    return {
        field: { key, definition, text: state.text, locked: true, pointerValue, effectiveValue: pointerValue, fromPointer: true, error }
    };
}

function resolveAngleField(state: PlacementFieldState, pointerDegrees: number): FieldResolution {
    const definition = FIELD_DEFINITIONS.angle;
    const trimmed = state.text.trim();
    const locked = state.locked && trimmed.length > 0;
    if (!locked) {
        return {
            field: {
                key: 'angle',
                definition,
                text: state.text,
                locked: false,
                pointerValue: pointerDegrees,
                effectiveValue: pointerDegrees,
                fromPointer: true
            }
        };
    }
    if (!DECIMAL_PATTERN.test(trimmed)) {
        const error = PARAMETER_NAME_PATTERN.test(trimmed)
            ? `Angle accepts decimal degrees only; parameter '${trimmed}' is not supported`
            : `Invalid angle '${state.text}': enter decimal degrees`;
        return {
            field: {
                key: 'angle',
                definition,
                text: state.text,
                locked: true,
                pointerValue: pointerDegrees,
                effectiveValue: pointerDegrees,
                fromPointer: true,
                error
            }
        };
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value)) {
        const error = 'Angle must be a finite number of degrees';
        return {
            field: {
                key: 'angle',
                definition,
                text: state.text,
                locked: true,
                pointerValue: pointerDegrees,
                effectiveValue: pointerDegrees,
                fromPointer: true,
                error
            }
        };
    }
    return {
        field: {
            key: 'angle',
            definition,
            text: state.text,
            locked: true,
            value,
            pointerValue: pointerDegrees,
            effectiveValue: value,
            fromPointer: false
        }
    };
}

function resolveLineDraft(
    draft: Extract<PlacementDraft, { tool: 'line' }>,
    pointer: Point2,
    parameters: Record<string, number>,
    options: PlacementResolutionOptions
): PlacementResolution {
    const dx = pointer.x - draft.anchor.x;
    const dy = pointer.y - draft.anchor.y;
    const pointerLength = Math.hypot(dx, dy);
    const pointerAngleDegrees = pointerLength > 1e-12 ? normalizeDegrees((Math.atan2(dy, dx) * 180) / Math.PI) : 0;
    const lengthResolution = resolveDrivingField('length', draft.fields.length, pointerLength, parameters);
    const angleResolution = resolveAngleField(draft.fields.angle, pointerAngleDegrees);
    const errors: Partial<Record<PlacementFieldKey, string>> = {};
    if (lengthResolution.field.error !== undefined) {
        errors.length = lengthResolution.field.error;
    }
    if (angleResolution.field.error !== undefined) {
        errors.angle = angleResolution.field.error;
    }

    const lengthValue = lengthResolution.field.effectiveValue;
    const angleLockedValid = angleResolution.field.locked && angleResolution.field.error === undefined;
    let effectiveAngle = angleResolution.field.effectiveValue;
    const threshold = options.autoConstraintAngleThresholdDeg ?? 5;
    if (!angleLockedValid && pointerLength > 1e-12 && threshold > 0) {
        const thresholdRad = (threshold * Math.PI) / 180;
        const absAngle = Math.atan2(Math.abs(dy), Math.abs(dx));
        if (absAngle < thresholdRad) {
            effectiveAngle = dx >= 0 ? 0 : 180;
        } else if (Math.PI / 2 - absAngle < thresholdRad) {
            effectiveAngle = dy >= 0 ? 90 : -90;
        }
    }

    if (lengthResolution.field.error === undefined && !Number.isFinite(lengthValue)) {
        errors.length = 'Length must be a finite number';
    } else if (lengthResolution.field.error === undefined && lengthValue <= 0) {
        errors.length = 'Length must be greater than 0 — move the pointer or type a value';
    }

    const angleRadians = (effectiveAngle * Math.PI) / 180;
    const p2 = {
        x: draft.anchor.x + lengthValue * Math.cos(angleRadians),
        y: draft.anchor.y + lengthValue * Math.sin(angleRadians)
    };
    const fields = [
        {
            ...lengthResolution.field,
            effectiveValue: lengthValue,
            error: errors.length
        },
        {
            ...angleResolution.field,
            effectiveValue: effectiveAngle,
            fromPointer: !angleLockedValid,
            error: errors.angle
        }
    ];
    const skipAxisAuto = angleLockedValid && !isAxisAlignedDegrees(angleResolution.field.effectiveValue);
    const constraints = { length: lengthResolution.driving };
    const request: PlacementCommitRequest = {
        kind: 'line',
        target: p2,
        angleDegrees: angleLockedValid ? angleResolution.field.effectiveValue : undefined,
        skipAxisAuto,
        length: lengthResolution.driving
    };
    const hints = ['Angle is placement-only: it sets the initial direction; a persistent angle requires two lines.'];
    const focusField = getPlacementFieldKeys('line').find((key) => errors[key] !== undefined);
    return {
        tool: 'line',
        fields,
        geometry: { kind: 'line', p1: clonePoint(draft.anchor), p2: clonePoint(p2), length: lengthValue, angleDegrees: effectiveAngle },
        constraints,
        angleDegrees: request.angleDegrees,
        skipAxisAuto,
        errors,
        valid: Object.keys(errors).length === 0,
        focusField,
        hints,
        request
    };
}

function resolveCircleDraft(
    draft: Extract<PlacementDraft, { tool: 'circle' }>,
    pointer: Point2,
    parameters: Record<string, number>
): PlacementResolution {
    const dx = pointer.x - draft.anchor.x;
    const dy = pointer.y - draft.anchor.y;
    const pointerRadius = Math.hypot(dx, dy);
    const radiusResolution = resolveDrivingField('radius', draft.fields.radius, pointerRadius, parameters);
    const errors: Partial<Record<PlacementFieldKey, string>> = {};
    if (radiusResolution.field.error !== undefined) {
        errors.radius = radiusResolution.field.error;
    }
    const radius = radiusResolution.field.effectiveValue;
    if (radiusResolution.field.error === undefined && !Number.isFinite(radius)) {
        errors.radius = 'Radius must be a finite number';
    } else if (radiusResolution.field.error === undefined && radius <= 0) {
        errors.radius = 'Radius must be greater than 0 — move the pointer or type a value';
    }
    const directionLength = pointerRadius > 1e-12 ? pointerRadius : 1;
    const dirX = pointerRadius > 1e-12 ? dx / directionLength : 1;
    const dirY = pointerRadius > 1e-12 ? dy / directionLength : 0;
    const target = { x: draft.anchor.x + dirX * radius, y: draft.anchor.y + dirY * radius };
    const constraints = { radius: radiusResolution.driving };
    const request: PlacementCommitRequest = { kind: 'circle', target, radius: radiusResolution.driving };
    const focusField = errors.radius !== undefined ? 'radius' : undefined;
    return {
        tool: 'circle',
        fields: [{ ...radiusResolution.field, effectiveValue: radius, error: errors.radius }],
        geometry: { kind: 'circle', center: clonePoint(draft.anchor), radius, target: clonePoint(target) },
        constraints,
        skipAxisAuto: false,
        errors,
        valid: Object.keys(errors).length === 0,
        focusField,
        hints: [],
        request
    };
}

function resolveRectangleDraft(
    draft: Extract<PlacementDraft, { tool: 'rectangle-corner' | 'rectangle-center' | 'rectangle-rounded' }>,
    pointer: Point2,
    parameters: Record<string, number>
): PlacementResolution {
    const mode = draft.tool === 'rectangle-corner' ? 'corner' : draft.tool === 'rectangle-center' ? 'center' : 'rounded';
    const dx = pointer.x - draft.anchor.x;
    const dy = pointer.y - draft.anchor.y;
    const scale = mode === 'center' ? 2 : 1;
    const pointerWidth = Math.abs(dx) * scale;
    const pointerHeight = Math.abs(dy) * scale;
    const widthResolution = resolveDrivingField('width', draft.fields.width, pointerWidth, parameters);
    const heightResolution = resolveDrivingField('height', draft.fields.height, pointerHeight, parameters);
    const errors: Partial<Record<PlacementFieldKey, string>> = {};
    if (widthResolution.field.error !== undefined) {
        errors.width = widthResolution.field.error;
    }
    if (heightResolution.field.error !== undefined) {
        errors.height = heightResolution.field.error;
    }
    const width = widthResolution.field.effectiveValue;
    const height = heightResolution.field.effectiveValue;
    if (widthResolution.field.error === undefined && !Number.isFinite(width)) {
        errors.width = 'Width must be a finite number';
    } else if (widthResolution.field.error === undefined && width <= 0) {
        errors.width = 'Width must be greater than 0 — move the pointer or type a value';
    }
    if (heightResolution.field.error === undefined && !Number.isFinite(height)) {
        errors.height = 'Height must be a finite number';
    } else if (heightResolution.field.error === undefined && height <= 0) {
        errors.height = 'Height must be greater than 0 — move the pointer or type a value';
    }

    const sx = draft.quadrant.x;
    const sy = draft.quadrant.y;
    let corners: [Point2, Point2, Point2, Point2];
    let target: Point2;
    let roundedRadius: number | undefined;
    if (mode === 'center') {
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        const k = { x: draft.anchor.x + sx * halfWidth, y: draft.anchor.y + sy * halfHeight };
        const mirror = { x: draft.anchor.x - sx * halfWidth, y: draft.anchor.y - sy * halfHeight };
        corners = [k, { x: mirror.x, y: k.y }, mirror, { x: k.x, y: mirror.y }];
        target = k;
    } else {
        const corner = { x: draft.anchor.x + sx * width, y: draft.anchor.y + sy * height };
        corners = [clonePoint(draft.anchor), { x: corner.x, y: draft.anchor.y }, corner, { x: draft.anchor.x, y: corner.y }];
        target = corner;
        if (mode === 'rounded') {
            roundedRadius = ROUNDED_RECTANGLE_RADIUS_RATIO * Math.min(width, height);
        }
    }
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const min = { x: Math.min(...xs), y: Math.min(...ys) };
    const max = { x: Math.max(...xs), y: Math.max(...ys) };
    const constraints = { width: widthResolution.driving, height: heightResolution.driving };
    const request: PlacementCommitRequest = {
        kind: draft.tool,
        target,
        width: widthResolution.driving,
        height: heightResolution.driving
    };
    const hints =
        mode === 'rounded' ? ['Rounded rectangle width and height are outer spans; the corner radius follows the shorter span (20%).'] : [];
    const focusField = getPlacementFieldKeys(draft.tool).find((key) => errors[key] !== undefined);
    return {
        tool: draft.tool,
        fields: [
            { ...widthResolution.field, effectiveValue: width, error: errors.width },
            { ...heightResolution.field, effectiveValue: height, error: errors.height }
        ],
        geometry: {
            kind: 'rectangle',
            mode,
            anchor: clonePoint(draft.anchor),
            target: clonePoint(target),
            width,
            height,
            min,
            max,
            corners: corners.map(clonePoint) as [Point2, Point2, Point2, Point2],
            roundedRadius
        },
        constraints,
        skipAxisAuto: false,
        errors,
        valid: Object.keys(errors).length === 0,
        focusField,
        hints,
        request
    };
}

/**
 * Resolve a draft with the live pointer and parameter table.
 *
 * Locked valid fields override the pointer; unlocked or partially typed fields
 * fall back to pointer values so typing never mutates committed geometry. The
 * same result supplies the preview and the exact request passed to the session.
 */
export function resolvePlacement(
    draft: PlacementDraft,
    pointer: Point2,
    parameters: Record<string, number> = {},
    options: PlacementResolutionOptions = {}
): PlacementResolution {
    if (draft.tool === 'line') {
        return resolveLineDraft(draft, pointer, parameters, options);
    }
    if (draft.tool === 'circle') {
        return resolveCircleDraft(draft, pointer, parameters);
    }
    return resolveRectangleDraft(draft, pointer, parameters);
}

/** Format a placement field unit for hints and labels. */
export function placementUnitLabel(unit: PlacementUnit): string {
    return UNIT_LABEL[unit];
}
