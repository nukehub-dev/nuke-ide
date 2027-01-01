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
 * Pure equilibrium figure layout, text wrapping, theme, SVG, filename and
 * export-guard primitives for the VMEC viewer's composite equilibrium figure export. No DOM,
 * three.js, React or Theia imports so geometry, wrapping, bounds and stale
 * identity refusal stay unit-testable in Node.
 *
 * The figure is a solid-background 2400 px wide PNG layout: a 3D viewport
 * panel on the left, an equal-scale R–Z cut at upper right, profile plots
 * below it, and wrapped attribution/diagnostics at the bottom. Height starts
 * at 1600 px and grows with wrapped attribution up to a bounded pixel budget.
 */

import type { WoutSnapshot } from '../../common/wout-protocol';
import {
    buildWoutChartLayout,
    buildWoutProfilePlot,
    formatWoutDegrees,
    formatWoutNumber,
    formatWoutTick,
    getWoutProfileSeries,
    sampleWoutSection,
    woutAngleDegrees,
    woutFixedExtents,
    type WoutProfileKey
} from './wout-viewer-model';

export const WOUT_FIGURE_WIDTH = 2400;
export const WOUT_FIGURE_BASE_HEIGHT = 1600;
export const WOUT_FIGURE_MAX_HEIGHT = 6000;
export const WOUT_FIGURE_MARGIN = 80;
export const WOUT_FIGURE_COLUMN_GAP = 48;
export const WOUT_FIGURE_LEFT_WIDTH = 1340;
export const WOUT_FIGURE_RIGHT_WIDTH = WOUT_FIGURE_WIDTH - 2 * WOUT_FIGURE_MARGIN - WOUT_FIGURE_COLUMN_GAP - WOUT_FIGURE_LEFT_WIDTH;
export const WOUT_FIGURE_LEVEL_DASH_PATTERNS = ['', '7 4', '2 3', '8 3 2 3'] as const;
export const WOUT_FIGURE_DESCRIPTION =
    'The sweep is a spatial section of one computed equilibrium, not a time sequence. This figure shows computed equilibrium diagnostics only; no experimental or solver-accuracy claim.';

export type WoutFigureTheme = 'dark' | 'light';
export type WoutFigureAnchor = 'start' | 'middle' | 'end';
export type WoutFigureFontWeight = 'normal' | 'bold';
export type WoutFigureFontFamily = 'sans' | 'mono';

export interface WoutFigureFont {
    readonly size: number;
    readonly weight?: WoutFigureFontWeight;
    readonly family?: WoutFigureFontFamily;
    readonly lineHeight?: number;
}

export interface WoutFigureBox {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface WoutFigureSceneSize {
    readonly width: number;
    readonly height: number;
}

export interface WoutFigureThemeColors {
    readonly background: string;
    readonly panel: string;
    readonly panelBorder: string;
    readonly foreground: string;
    readonly muted: string;
    readonly grid: string;
    readonly axis: string;
    readonly selectionBackground: string;
    readonly warningBackground: string;
    readonly warningBorder: string;
    readonly warningForeground: string;
    readonly accent: string;
    readonly contour: readonly [string, string, string, string];
    readonly profileIota: string;
    readonly profilePressure: string;
}

const DARK_COLORS: WoutFigureThemeColors = {
    background: '#1b1b22',
    panel: '#24242d',
    panelBorder: '#555566',
    foreground: '#f2f2f5',
    muted: '#c2c2ce',
    grid: '#3a3a47',
    axis: '#e0e0e8',
    selectionBackground: '#333340',
    warningBackground: '#3a2d12',
    warningBorder: '#d6a33a',
    warningForeground: '#fff4d6',
    accent: '#ffc44d',
    contour: ['#4aa8ff', '#ff9f43', '#5bd68a', '#c38bff'],
    profileIota: '#4aa8ff',
    profilePressure: '#c38bff'
};

const LIGHT_COLORS: WoutFigureThemeColors = {
    background: '#ffffff',
    panel: '#f4f5f7',
    panelBorder: '#aeb3bf',
    foreground: '#1c1e24',
    muted: '#4b5060',
    grid: '#d7dbe4',
    axis: '#2a2e38',
    selectionBackground: '#e4e8f2',
    warningBackground: '#fff4d6',
    warningBorder: '#8f5d00',
    warningForeground: '#3a2a00',
    accent: '#8f5d00',
    contour: ['#1565c0', '#b85400', '#18794e', '#7b3fb5'],
    profileIota: '#1565c0',
    profilePressure: '#7b3fb5'
};

export function resolveWoutFigureThemeColors(
    theme: WoutFigureTheme,
    overrides: Partial<WoutFigureThemeColors> = {}
): WoutFigureThemeColors {
    const base = theme === 'light' ? LIGHT_COLORS : DARK_COLORS;
    return { ...base, ...overrides };
}

function parseHexColor(color: string): [number, number, number] | undefined {
    const value = color.trim();
    const short = /^#([0-9a-f]{3})$/i.exec(value);
    if (short) {
        const [r, g, b] = short[1].split('').map((part) => parseInt(part + part, 16));
        return [r, g, b];
    }
    const full = /^#([0-9a-f]{6})$/i.exec(value);
    if (full) {
        return [parseInt(full[1].slice(0, 2), 16), parseInt(full[1].slice(2, 4), 16), parseInt(full[1].slice(4, 6), 16)];
    }
    return undefined;
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
    const channels = rgb.map((value) => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two `#rgb`/`#rrggbb` solid colors (pure). */
export function woutFigureContrastRatio(foreground: string, background: string): number {
    const fg = parseHexColor(foreground);
    const bg = parseHexColor(background);
    if (!fg || !bg) {
        return 0;
    }
    const foregroundLuminance = relativeLuminance(fg);
    const backgroundLuminance = relativeLuminance(bg);
    const lighter = Math.max(foregroundLuminance, backgroundLuminance);
    const darker = Math.min(foregroundLuminance, backgroundLuminance);
    return (lighter + 0.05) / (darker + 0.05);
}

export function woutFigureFontLineHeight(font: WoutFigureFont): number {
    return font.lineHeight ?? Math.ceil(font.size * 1.3);
}

function charWidthFactor(character: string, bold: boolean, family: WoutFigureFontFamily): number {
    if (family === 'mono') {
        return 0.62;
    }
    if (character === ' ') {
        return 0.28;
    }
    if ("ilI.,:;'|!".includes(character)) {
        return 0.28;
    }
    if ('mwMW'.includes(character)) {
        return 0.86;
    }
    if ('°·–—×'.includes(character)) {
        return 0.62;
    }
    if (character >= 'A' && character <= 'Z') {
        return 0.64;
    }
    if (character >= '0' && character <= '9') {
        return 0.58;
    }
    if (character >= 'a' && character <= 'z') {
        return 0.52;
    }
    return bold ? 0.64 : 0.6;
}

/** Conservative sans/mono text width estimate in px (pure, deterministic). */
export function measureWoutFigureText(text: string, font: WoutFigureFont): number {
    const bold = font.weight === 'bold';
    const family = font.family ?? 'sans';
    const scale = bold && family !== 'mono' ? 1.04 : 1;
    let width = 0;
    for (const character of Array.from(text)) {
        width += charWidthFactor(character, bold, family) * font.size * scale;
    }
    return width;
}

/**
 * Wrap text to `maxWidth` without ellipsis or dropped characters. Explicit
 * newlines split paragraphs; overlong tokens split by character.
 */
export function wrapWoutFigureText(text: string, font: WoutFigureFont, maxWidth: number): string[] {
    const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1;
    const paragraphs = String(text).replace(/\r\n?/g, '\n').split('\n');
    const lines: string[] = [];
    for (const paragraph of paragraphs) {
        const words = paragraph
            .trim()
            .split(/\s+/)
            .filter((word) => word.length > 0);
        if (words.length === 0) {
            lines.push('');
            continue;
        }
        let current = '';
        const pushCurrent = (): void => {
            if (current.length > 0) {
                lines.push(current);
                current = '';
            }
        };
        for (const word of words) {
            const candidate = current.length === 0 ? word : `${current} ${word}`;
            if (measureWoutFigureText(candidate, font) <= limit) {
                current = candidate;
                continue;
            }
            pushCurrent();
            if (measureWoutFigureText(word, font) <= limit) {
                current = word;
                continue;
            }
            let chunk = '';
            for (const character of Array.from(word)) {
                const next = chunk + character;
                if (chunk.length > 0 && measureWoutFigureText(next, font) > limit) {
                    lines.push(chunk);
                    chunk = character;
                } else {
                    chunk = next;
                }
            }
            current = chunk;
        }
        pushCurrent();
    }
    return lines.length > 0 ? lines : [''];
}

export interface WoutFigureBoxPrimitive {
    readonly kind: 'rect';
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: number;
    readonly bounds: WoutFigureBox;
}

export interface WoutFigureLinePrimitive {
    readonly kind: 'line';
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly stroke: string;
    readonly strokeWidth: number;
    readonly dash?: string;
    readonly bounds: WoutFigureBox;
}

export interface WoutFigureCirclePrimitive {
    readonly kind: 'circle';
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: number;
    readonly bounds: WoutFigureBox;
}

export interface WoutFigurePathPrimitive {
    readonly kind: 'path';
    readonly d: string;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: number;
    readonly dash?: string;
    readonly bounds: WoutFigureBox;
}

export interface WoutFigureTextPrimitive {
    readonly kind: 'text';
    /** Baseline anchor point. */
    readonly x: number;
    readonly y: number;
    readonly text: string;
    readonly fontSize: number;
    readonly fontWeight: WoutFigureFontWeight;
    readonly fontFamily: WoutFigureFontFamily;
    readonly fill: string;
    readonly anchor: WoutFigureAnchor;
    readonly bounds: WoutFigureBox;
}

export interface WoutFigureImagePrimitive {
    readonly kind: 'image';
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly box: WoutFigureBox;
    readonly fit: 'contain';
    readonly sourceAspect: number;
    readonly bounds: WoutFigureBox;
}

export type WoutFigurePrimitive =
    | WoutFigureBoxPrimitive
    | WoutFigureLinePrimitive
    | WoutFigureCirclePrimitive
    | WoutFigurePathPrimitive
    | WoutFigureTextPrimitive
    | WoutFigureImagePrimitive;

export interface WoutFigureFieldSurface {
    /** Geometry full-grid row index (WoutLevel.index). */
    readonly levelIndex: number;
    /** Zero-based position in the selected level list. */
    readonly arrayIndex: number;
    readonly s: number;
    readonly label: string;
}

/**
 * Optional frozen magnetic-field metadata for an active field surface. The boundary figure does not include it;
 * wrapped provenance/scale text when supplied; the identity guard compares it
 * field-by-field.
 */
export interface WoutFigureFieldMetadata {
    readonly quantity: string;
    readonly surface: WoutFigureFieldSurface;
    readonly interpolation: string;
    readonly unit: string;
    readonly range: {
        readonly min: number;
        readonly max: number;
        readonly constant: boolean;
    };
    readonly digest: string;
}

/**
 * Emit each surface identity component once. A full label such as
 * `Level 3 · s = 0.5612 · row 55` is printed as-is; short labels receive only
 * the missing canonical Level/s/full-grid-row components.
 */
export function formatWoutFigureFieldSurface(surface: WoutFigureFieldSurface): string {
    const label = typeof surface.label === 'string' ? surface.label.trim() : '';
    const parts: string[] = [];
    if (label.length > 0) {
        parts.push(label);
    }
    const hasLevel = /(?:^|[\s·,;])Level\s+\d+(?:$|[\s·,;])/i.test(label);
    const hasS = /(?:^|[\s·,;])s\s*=/i.test(label);
    const hasRow = /(?:^|[\s·,;])(?:full-grid\s+)?row\s+\d+(?:$|[\s·,;])/i.test(label);
    if (!hasLevel) {
        parts.push(`Level ${surface.arrayIndex + 1}`);
    }
    if (!hasS) {
        parts.push(`s = ${formatWoutNumber(surface.s)}`);
    }
    if (!hasRow) {
        parts.push(`full-grid row ${surface.levelIndex}`);
    }
    return parts.join(' · ');
}

/** Keep one "Magnetic field" prefix when the quantity text already carries it. */
export function formatWoutFigureFieldQuantity(quantity: string): string {
    const trimmed = typeof quantity === 'string' ? quantity.trim() : '';
    if (trimmed.length === 0) {
        return 'Magnetic field';
    }
    return /^magnetic field\b/i.test(trimmed) ? trimmed : `Magnetic field: ${trimmed}`;
}

export interface WoutFigureProfileVisibility {
    readonly key: WoutProfileKey;
    readonly available: boolean;
    readonly reason?: string;
}

export interface WoutFigureDiagnostics {
    readonly diagnosticWarning?: string;
    readonly warnings: readonly string[];
}

export interface WoutFigureLevelLegendEntry {
    readonly arrayIndex: number;
    readonly levelIndex: number;
    readonly s: number;
    readonly color: string;
    readonly dash: string;
    readonly label: string;
    readonly selected: boolean;
}

export interface WoutFigureProfileSummary {
    readonly key: WoutProfileKey;
    readonly label: string;
    readonly symbol: string;
    readonly unit: string;
    readonly available: boolean;
    readonly reason?: string;
    readonly selectedS: number;
    readonly selectedValue?: number;
}

export interface WoutFigureLayout {
    readonly width: number;
    readonly height: number;
    readonly baseHeight: number;
    readonly maxHeight: number;
    readonly theme: WoutFigureTheme;
    readonly colors: WoutFigureThemeColors;
    readonly sourceBasename: string;
    readonly selectedStep: number;
    readonly selectedLevel: number;
    readonly selectedLevelIndex: number;
    readonly selectedLevelS: number;
    readonly nfp: number;
    readonly anglesPerPeriod: number;
    readonly sectionAngleDegrees: number;
    readonly physicalAzimuthDegrees: number;
    readonly contourAngleDegrees: number;
    readonly endpoint: boolean;
    readonly sectionLabel: string;
    readonly markerLabel: string;
    readonly cutCaption: string;
    readonly boxes: {
        readonly heading: WoutFigureBox;
        readonly leftPanel: WoutFigureBox;
        readonly sceneBox: WoutFigureBox;
        readonly sceneImage: WoutFigureBox;
        readonly cutPanel: WoutFigureBox;
        readonly cutPlot: WoutFigureBox;
        readonly legend: WoutFigureBox;
        readonly profileIotaf: WoutFigureBox;
        readonly profilePresf: WoutFigureBox;
        readonly footer: WoutFigureBox;
    };
    readonly primitives: readonly WoutFigurePrimitive[];
    readonly texts: readonly string[];
    readonly diagnostics: WoutFigureDiagnostics;
    readonly profileVisibility: readonly WoutFigureProfileVisibility[];
    readonly profileSummaries: readonly WoutFigureProfileSummary[];
    readonly levelLegend: readonly WoutFigureLevelLegendEntry[];
    readonly field: WoutFigureFieldMetadata | null;
    readonly descriptionNote: string;
}

export interface WoutFigureInput {
    readonly sourceBasename: string;
    readonly snapshot: WoutSnapshot;
    readonly selectedStep: number;
    /** Zero-based array position in snapshot.levels. */
    readonly selectedLevel: number;
    readonly theme: WoutFigureTheme;
    readonly field?: WoutFigureFieldMetadata | null;
    readonly sceneImageSize?: WoutFigureSceneSize;
    readonly maxHeight?: number;
    readonly descriptionNote?: string;
}

export type WoutFigureLayoutErrorCode = 'pixel-budget' | 'invalid-input';

export class WoutFigureLayoutError extends Error {
    readonly code: WoutFigureLayoutErrorCode;

    constructor(code: WoutFigureLayoutErrorCode, message: string) {
        super(message);
        this.name = 'WoutFigureLayoutError';
        this.code = code;
    }
}

export function getWoutFigureDiagnostics(snapshot: WoutSnapshot): WoutFigureDiagnostics {
    const diagnosticWarning =
        snapshot.ierFlag === null
            ? 'VMEC status is unknown (ierFlag unavailable): geometry is diagnostic only; convergence is not established.'
            : snapshot.ierFlag !== 0
              ? `VMEC status ierFlag=${snapshot.ierFlag}: nonconverged or unknown status; geometry is diagnostic only.`
              : undefined;
    const warnings = snapshot.warnings.filter((warning) => !(diagnosticWarning !== undefined && /\bier[_ ]?flag\b/i.test(warning)));
    return { ...(diagnosticWarning !== undefined ? { diagnosticWarning } : {}), warnings };
}

export function getWoutFigureProfileVisibility(snapshot: WoutSnapshot): WoutFigureProfileVisibility[] {
    return (['iotaf', 'presf'] as const).map((key) => {
        const series = getWoutProfileSeries(snapshot, key);
        return {
            key,
            available: series.available,
            ...(series.reason !== undefined ? { reason: series.reason } : {})
        };
    });
}

/** Contain-fit a captured scene image inside its panel box without crop or stretch. */
export function fitWoutFigureScene(box: WoutFigureBox, sceneImage: WoutFigureSceneSize): WoutFigureBox {
    const imageWidth = Number.isFinite(sceneImage.width) && sceneImage.width > 0 ? sceneImage.width : 1;
    const imageHeight = Number.isFinite(sceneImage.height) && sceneImage.height > 0 ? sceneImage.height : 1;
    const boxWidth = Math.max(0, box.width);
    const boxHeight = Math.max(0, box.height);
    const scale = Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
    const width = imageWidth * scale;
    const height = imageHeight * scale;
    return {
        x: box.x + (boxWidth - width) / 2,
        y: box.y + (boxHeight - height) / 2,
        width,
        height
    };
}

/** Largest explicit capture size inside the scene box at the viewport aspect ratio. */
export function computeWoutFigureCaptureSize(sceneBox: WoutFigureBox, viewportAspect: number): WoutFigureSceneSize {
    const fallbackAspect = sceneBox.height > 0 ? sceneBox.width / sceneBox.height : 4 / 3;
    const aspect = Number.isFinite(viewportAspect) && viewportAspect > 0 ? viewportAspect : fallbackAspect;
    const boxAspect = sceneBox.height > 0 ? sceneBox.width / sceneBox.height : aspect;
    let width: number;
    let height: number;
    if (aspect >= boxAspect) {
        width = sceneBox.width;
        height = width / aspect;
    } else {
        height = sceneBox.height;
        width = height * aspect;
    }
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

function finiteOr(value: number, fallback: number): number {
    return Number.isFinite(value) ? value : fallback;
}

function normaliseBasename(value: string): string {
    const parts = String(value ?? '').split(/[\\/]/);
    const base = parts[parts.length - 1]?.trim() ?? '';
    return base.length > 0 ? base : 'wout';
}

function boxAround(x: number, y: number, width: number, height: number): WoutFigureBox {
    return { x, y, width, height };
}

function pathBounds(points: readonly { readonly x: number; readonly y: number }[]): WoutFigureBox {
    if (points.length === 0) {
        return { x: 0, y: 0, width: 0, height: 0 };
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of points) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function svgPathNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '0';
    }
    const rounded = Number(value.toFixed(2));
    return String(Object.is(rounded, -0) ? 0 : rounded);
}

interface BlockDrawResult {
    readonly height: number;
    readonly lines: readonly string[];
}

export function buildWoutFigure(input: WoutFigureInput): WoutFigureLayout {
    const snapshot = input.snapshot;
    if (!snapshot || !Array.isArray(snapshot.levels) || snapshot.levels.length === 0) {
        throw new WoutFigureLayoutError('invalid-input', 'Cannot export an equilibrium figure without selected levels.');
    }
    const sourceBasename = normaliseBasename(input.sourceBasename);
    const theme: WoutFigureTheme = input.theme === 'light' ? 'light' : 'dark';
    const colors = resolveWoutFigureThemeColors(theme);
    const maxHeight = Number.isFinite(input.maxHeight) ? Math.max(1, Math.floor(input.maxHeight as number)) : WOUT_FIGURE_MAX_HEIGHT;
    const anglesPerPeriod = Math.max(1, Math.floor(snapshot.anglesPerPeriod));
    const selectedStep = Math.min(anglesPerPeriod, Math.max(0, Math.round(finiteOr(input.selectedStep, 0))));
    const selectedLevelArray = Math.min(snapshot.levels.length - 1, Math.max(0, Math.round(finiteOr(input.selectedLevel, 0))));
    const selectedLevel = snapshot.levels[selectedLevelArray];
    const section = sampleWoutSection(snapshot, selectedStep);
    const periodDeg = snapshot.periodDeg;
    const endpoint = selectedStep === anglesPerPeriod;
    const contourAngleDegrees = woutAngleDegrees(section.angleIndex, periodDeg, anglesPerPeriod);
    const angleText = formatWoutDegrees(section.angleDegrees);
    const physicalText = formatWoutDegrees(section.physicalAzimuthDegrees);
    const contourText = formatWoutDegrees(contourAngleDegrees);
    const sectionLabel = endpoint ? `Section ${angleText}° (physical endpoint; contour repeats ${contourText}°)` : `Section ${angleText}°`;
    const markerLabel = `Physical marker azimuth ${physicalText}°`;
    const cutCaption =
        `Contour angle ${contourText}°${endpoint ? ' (repeats start contour)' : ''} · ${markerLabel}` + ' · equal R–Z scale in metres (m)';
    const descriptionNote = input.descriptionNote ?? WOUT_FIGURE_DESCRIPTION;
    const field = input.field ?? null;
    const diagnostics = getWoutFigureDiagnostics(snapshot);
    const profileVisibility = getWoutFigureProfileVisibility(snapshot);
    const profileSeries = {
        iotaf: getWoutProfileSeries(snapshot, 'iotaf'),
        presf: getWoutProfileSeries(snapshot, 'presf')
    } as const;
    const profilePadding = 12;
    const profilePlotWidth = WOUT_FIGURE_RIGHT_WIDTH - 2 * profilePadding;
    const profilePlotHeight = 130;
    const plot = (key: WoutProfileKey) => buildWoutProfilePlot(profileSeries[key], profilePlotWidth, profilePlotHeight);

    const contentWidth = WOUT_FIGURE_WIDTH - 2 * WOUT_FIGURE_MARGIN;
    const rightX = WOUT_FIGURE_MARGIN + WOUT_FIGURE_LEFT_WIDTH + WOUT_FIGURE_COLUMN_GAP;
    const primitives: WoutFigurePrimitive[] = [];
    const texts: string[] = [];

    const addRect = (
        x: number,
        y: number,
        width: number,
        height: number,
        fill?: string,
        stroke?: string,
        strokeWidth = 1
    ): WoutFigureBox => {
        primitives.push({
            kind: 'rect',
            x,
            y,
            width,
            height,
            ...(fill !== undefined ? { fill } : {}),
            ...(stroke !== undefined ? { stroke, strokeWidth } : {}),
            bounds: boxAround(x, y, width, height)
        });
        return boxAround(x, y, width, height);
    };

    const addLine = (x1: number, y1: number, x2: number, y2: number, stroke: string, strokeWidth: number, dash?: string): void => {
        primitives.push({
            kind: 'line',
            x1,
            y1,
            x2,
            y2,
            stroke,
            strokeWidth,
            ...(dash !== undefined ? { dash } : {}),
            bounds: boxAround(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
        });
    };

    const addCircle = (cx: number, cy: number, r: number, fill: string | undefined, stroke: string | undefined, strokeWidth = 1): void => {
        primitives.push({
            kind: 'circle',
            cx,
            cy,
            r,
            ...(fill !== undefined ? { fill } : {}),
            ...(stroke !== undefined ? { stroke, strokeWidth } : {}),
            bounds: boxAround(cx - r, cy - r, 2 * r, 2 * r)
        });
    };

    const addPath = (
        d: string,
        bounds: WoutFigureBox,
        stroke: string | undefined,
        strokeWidth: number,
        fill?: string,
        dash?: string
    ): void => {
        primitives.push({
            kind: 'path',
            d,
            ...(fill !== undefined ? { fill } : {}),
            ...(stroke !== undefined ? { stroke, strokeWidth } : {}),
            ...(dash !== undefined ? { dash } : {}),
            bounds
        });
    };

    const addTextLine = (
        text: string,
        x: number,
        yTop: number,
        font: WoutFigureFont,
        fill: string,
        anchor: WoutFigureAnchor = 'start'
    ): WoutFigureBox => {
        const fontSize = font.size;
        const lineHeight = woutFigureFontLineHeight(font);
        const weight = font.weight ?? 'normal';
        const family = font.family ?? 'sans';
        const measured = measureWoutFigureText(text, font);
        const left = anchor === 'middle' ? x - measured / 2 : anchor === 'end' ? x - measured : x;
        const baseline = yTop + fontSize * 0.82;
        const bounds = boxAround(left, yTop, measured, lineHeight);
        primitives.push({
            kind: 'text',
            x,
            y: baseline,
            text,
            fontSize,
            fontWeight: weight,
            fontFamily: family,
            fill,
            anchor,
            bounds
        });
        texts.push(text);
        return bounds;
    };

    const drawLines = (
        lines: readonly string[],
        x: number,
        yTop: number,
        maxWidth: number,
        font: WoutFigureFont,
        fill: string,
        anchor: WoutFigureAnchor = 'start'
    ): number => {
        const lineHeight = woutFigureFontLineHeight(font);
        let y = yTop;
        for (const line of lines) {
            if (line.length > 0) {
                addTextLine(line, x, y, font, fill, anchor);
                void maxWidth;
            }
            y += lineHeight;
        }
        return y;
    };

    const measureBlock = (text: string, font: WoutFigureFont, maxWidth: number): BlockDrawResult => {
        const lines = wrapWoutFigureText(text, font, maxWidth);
        return { lines, height: lines.length * woutFigureFontLineHeight(font) };
    };

    const drawBlock = (
        block: BlockDrawResult,
        x: number,
        yTop: number,
        maxWidth: number,
        font: WoutFigureFont,
        fill: string,
        anchor: WoutFigureAnchor = 'start'
    ): number => {
        void maxWidth;
        return drawLines(block.lines, x, yTop, maxWidth, font, fill, anchor);
    };

    // ---- Pre-compute header, main right column and footer measurements ----

    const headingFont: WoutFigureFont = { size: 44, weight: 'bold', lineHeight: 54 };
    const subtitleFont: WoutFigureFont = { size: 22, lineHeight: 28 };
    const headingText = `VMEC equilibrium — ${sourceBasename}`;
    const subtitleText = 'Computed equilibrium diagnostic figure · one field period spatial section';
    const headingBlock = measureBlock(headingText, headingFont, contentWidth);
    const subtitleBlock = measureBlock(subtitleText, subtitleFont, contentWidth);
    const headingTop = WOUT_FIGURE_MARGIN;
    const headingHeight = headingBlock.height + 6 + subtitleBlock.height;

    const panelPadding = 20;
    const cutTitleFont: WoutFigureFont = { size: 24, weight: 'bold', lineHeight: 32 };
    const cutSubtitleFont: WoutFigureFont = { size: 18, lineHeight: 24 };
    const cutCaptionFont: WoutFigureFont = { size: 16, lineHeight: 22 };
    const cutTitleBlock = measureBlock('R–Z cross-section', cutTitleFont, WOUT_FIGURE_RIGHT_WIDTH - 2 * panelPadding);
    const cutSubtitleBlock = measureBlock(sectionLabel, cutSubtitleFont, WOUT_FIGURE_RIGHT_WIDTH - 2 * panelPadding);
    const cutCaptionBlock = measureBlock(cutCaption, cutCaptionFont, WOUT_FIGURE_RIGHT_WIDTH - 2 * panelPadding);
    const cutChartWidth = WOUT_FIGURE_RIGHT_WIDTH - 2 * panelPadding;
    const cutChartHeight = Math.round(cutChartWidth * 0.65);
    const cutPanelHeight =
        panelPadding + cutTitleBlock.height + 4 + cutSubtitleBlock.height + 8 + cutChartHeight + 6 + cutCaptionBlock.height + panelPadding;

    const legendTitleFont: WoutFigureFont = { size: 22, weight: 'bold', lineHeight: 28 };
    const legendRowFont: WoutFigureFont = { size: 18, lineHeight: 24 };
    const legendRows = snapshot.levels.map((level, arrayIndex) => {
        const selected = arrayIndex === selectedLevelArray;
        const label = `Level ${arrayIndex + 1} · s = ${formatWoutNumber(level.s)}${selected ? ' · selected' : ''}`;
        return {
            arrayIndex,
            levelIndex: level.index,
            s: level.s,
            color: colors.contour[arrayIndex % colors.contour.length],
            dash: WOUT_FIGURE_LEVEL_DASH_PATTERNS[arrayIndex % WOUT_FIGURE_LEVEL_DASH_PATTERNS.length],
            label,
            selected
        };
    });
    const legendPadding = 14;
    const legendRowHeight = 22;
    const legendHeight =
        legendPadding + woutFigureFontLineHeight(legendTitleFont) + 6 + legendRows.length * legendRowHeight + legendPadding;

    const profileTitleFont: WoutFigureFont = { size: 20, weight: 'bold', lineHeight: 26 };
    const profileInfoFont: WoutFigureFont = { size: 18, lineHeight: 24 };

    const profilePlans = (['iotaf', 'presf'] as const).map((key) => {
        const series = profileSeries[key];
        const plotData = plot(key);
        const selectedPoint =
            plotData && selectedLevel.index >= 0 && selectedLevel.index < plotData.points.length
                ? plotData.points[selectedLevel.index]
                : undefined;
        const titleText = `${series.label} (${series.symbol}) · ${series.unit}`;
        const titleBlock = measureBlock(titleText, profileTitleFont, profilePlotWidth);
        const infoText = series.available
            ? selectedPoint
                ? `Selected s = ${formatWoutNumber(selectedLevel.s)}: ${formatWoutNumber(selectedPoint.value, 6)} ${series.unit}`
                : `Selected s = ${formatWoutNumber(selectedLevel.s)}`
            : (series.reason ?? 'Unavailable in this file');
        const infoBlock = measureBlock(infoText, profileInfoFont, profilePlotWidth);
        const height = profilePadding + titleBlock.height + 4 + infoBlock.height + (plotData ? 6 + profilePlotHeight : 0) + profilePadding;
        return {
            key,
            series,
            plot: plotData,
            selectedPoint,
            titleText,
            titleBlock,
            infoText,
            infoBlock,
            height
        };
    });
    const profileGap = 10;
    const rightGap = 12;
    const rightColumnHeight =
        cutPanelHeight + rightGap + legendHeight + rightGap + profilePlans[0].height + profileGap + profilePlans[1].height;
    const mainHeight = Math.max(520, rightColumnHeight);
    const mainTop = headingTop + headingHeight + 32;

    const leftTitleFont: WoutFigureFont = { size: 24, weight: 'bold', lineHeight: 30 };
    const leftSubtitleFont: WoutFigureFont = { size: 18, lineHeight: 24 };
    const leftTitle = field ? '3D interior magnetic field surface' : '3D equilibrium boundary';
    const leftTitleBlock = measureBlock(leftTitle, leftTitleFont, WOUT_FIGURE_LEFT_WIDTH - 2 * panelPadding);
    const leftSubtitleBlock = measureBlock(`${sectionLabel} · ${markerLabel}`, leftSubtitleFont, WOUT_FIGURE_LEFT_WIDTH - 2 * panelPadding);
    const leftPanelX = WOUT_FIGURE_MARGIN;
    const leftPanelY = mainTop;
    const sceneBoxX = leftPanelX + panelPadding;
    const sceneBoxY = leftPanelY + panelPadding + leftTitleBlock.height + 4 + leftSubtitleBlock.height + 10;
    const sceneBoxWidth = WOUT_FIGURE_LEFT_WIDTH - 2 * panelPadding;
    const sceneBoxHeight = Math.max(
        160,
        mainHeight - (panelPadding + leftTitleBlock.height + 4 + leftSubtitleBlock.height + 10) - panelPadding
    );
    const sceneBox = boxAround(sceneBoxX, sceneBoxY, sceneBoxWidth, sceneBoxHeight);
    const defaultSceneSize = { width: sceneBoxWidth, height: sceneBoxHeight };
    const sceneImageSize = input.sceneImageSize ?? defaultSceneSize;
    const imageBox = fitWoutFigureScene(sceneBox, sceneImageSize);

    const footerTop = mainTop + mainHeight + 28;
    const summaryFont: WoutFigureFont = { size: 20, lineHeight: 26 };
    const smallFont: WoutFigureFont = { size: 18, lineHeight: 24 };
    const warningFont: WoutFigureFont = { size: 18, lineHeight: 24 };
    const footerItems: Array<
        | {
              readonly kind: 'text';
              readonly block: BlockDrawResult;
              readonly font: WoutFigureFont;
              readonly fill: string;
          }
        | {
              readonly kind: 'box-text';
              readonly block: BlockDrawResult;
              readonly font: WoutFigureFont;
              readonly fill: string;
              readonly background: string;
              readonly border: string;
          }
    > = [];
    const pushText = (text: string, font: WoutFigureFont, fill: string): void => {
        footerItems.push({ kind: 'text', block: measureBlock(text, font, contentWidth), font, fill });
    };
    const pushBoxText = (text: string, font: WoutFigureFont, fill: string, background: string, border: string): void => {
        const block = measureBlock(text, font, contentWidth - 24);
        footerItems.push({ kind: 'box-text', block, font, fill, background, border });
    };

    pushText(`Source basename: ${sourceBasename}`, summaryFont, colors.foreground);
    pushText(
        `Section ${angleText}°${endpoint ? ` (physical endpoint; contour repeats ${contourText}°)` : ''} · Step ${selectedStep} of ${anglesPerPeriod} · Field periods (nfp): ${snapshot.nfp}`,
        summaryFont,
        colors.foreground
    );
    pushText(
        `Selected level: Level ${selectedLevelArray + 1} · full-grid row ${selectedLevel.index} · s = ${formatWoutNumber(selectedLevel.s)} · ${markerLabel} · Contour angle ${contourText}°`,
        summaryFont,
        colors.foreground
    );
    const unitsText =
        `Units: R, Z in metres (m); rotational transform ι dimensionless; pressure p in pascals (Pa)` +
        `${field ? `; magnetic field magnitude |B| in tesla (T)` : ''}.`;
    pushText(unitsText, smallFont, colors.muted);
    if (field) {
        pushBoxText(
            `${formatWoutFigureFieldQuantity(field.quantity)} · ${formatWoutFigureFieldSurface(field.surface)}`,
            smallFont,
            colors.foreground,
            colors.selectionBackground,
            colors.panelBorder
        );
        const rangeText = field.range.constant
            ? `constant ${formatWoutNumber(field.range.min, 6)}`
            : `${formatWoutNumber(field.range.min, 6)} to ${formatWoutNumber(field.range.max, 6)}`;
        pushBoxText(
            `Field interpolation: ${field.interpolation} · Fixed scale range: ${rangeText} ${field.unit}`,
            smallFont,
            colors.foreground,
            colors.selectionBackground,
            colors.panelBorder
        );
        pushBoxText(`Field digest: ${field.digest}`, smallFont, colors.muted, colors.selectionBackground, colors.panelBorder);
    }
    if (diagnostics.diagnosticWarning !== undefined) {
        pushBoxText(diagnostics.diagnosticWarning, warningFont, colors.warningForeground, colors.warningBackground, colors.warningBorder);
    }
    for (const warning of diagnostics.warnings) {
        pushBoxText(warning, warningFont, colors.warningForeground, colors.warningBackground, colors.warningBorder);
    }
    if (diagnostics.diagnosticWarning === undefined && diagnostics.warnings.length === 0) {
        pushText(`Diagnostics: no warnings reported (ierFlag = ${String(snapshot.ierFlag ?? 0)}).`, smallFont, colors.muted);
    }
    pushText(descriptionNote, summaryFont, colors.foreground);
    pushText(
        'Symbols: ι rotational transform (dimensionless), p pressure (Pa). Levels use the interactive contour colors and dash styles; selected level is highlighted. R–Z coordinates and 3D viewport are in metres (m); one field period is shown spatially.',
        smallFont,
        colors.muted
    );

    const footerGap = 8;
    let footerHeight = 0;
    for (const item of footerItems) {
        footerHeight += item.block.height + (item.kind === 'box-text' ? 16 : 0) + footerGap;
    }
    if (footerItems.length > 0) {
        footerHeight -= footerGap;
    }
    const requiredHeight = footerTop + footerHeight + WOUT_FIGURE_MARGIN;
    const height = Math.max(WOUT_FIGURE_BASE_HEIGHT, Math.ceil(requiredHeight));
    if (height > maxHeight) {
        throw new WoutFigureLayoutError(
            'pixel-budget',
            `Equilibrium figure needs ${height} px height to fit all attribution and warnings, exceeding the ${maxHeight} px budget. Shorten the source filename or warning text, or export a viewport screenshot instead.`
        );
    }

    // ---- Draw primitives in paint order ----

    primitives.push({
        kind: 'rect',
        x: 0,
        y: 0,
        width: WOUT_FIGURE_WIDTH,
        height,
        fill: colors.background,
        bounds: boxAround(0, 0, WOUT_FIGURE_WIDTH, height)
    });

    let y = headingTop;
    y = drawBlock(headingBlock, WOUT_FIGURE_MARGIN, y, contentWidth, headingFont, colors.foreground);
    y += 6;
    drawBlock(subtitleBlock, WOUT_FIGURE_MARGIN, y, contentWidth, subtitleFont, colors.muted);
    const headingBox = boxAround(WOUT_FIGURE_MARGIN, headingTop, contentWidth, headingHeight);

    // Left 3D panel.
    addRect(leftPanelX, leftPanelY, WOUT_FIGURE_LEFT_WIDTH, mainHeight, colors.panel, colors.panelBorder, 2);
    let leftY = leftPanelY + panelPadding;
    leftY = drawBlock(
        leftTitleBlock,
        leftPanelX + panelPadding,
        leftY,
        WOUT_FIGURE_LEFT_WIDTH - 2 * panelPadding,
        leftTitleFont,
        colors.foreground
    );
    leftY += 4;
    drawBlock(
        leftSubtitleBlock,
        leftPanelX + panelPadding,
        leftY,
        WOUT_FIGURE_LEFT_WIDTH - 2 * panelPadding,
        leftSubtitleFont,
        colors.muted
    );
    primitives.push({
        kind: 'image',
        x: imageBox.x,
        y: imageBox.y,
        width: imageBox.width,
        height: imageBox.height,
        box: sceneBox,
        fit: 'contain',
        sourceAspect: sceneImageSize.width > 0 && sceneImageSize.height > 0 ? sceneImageSize.width / sceneImageSize.height : 1,
        bounds: imageBox
    });

    // Right upper R–Z cut panel.
    const cutPanelX = rightX;
    const cutPanelY = mainTop;
    addRect(cutPanelX, cutPanelY, WOUT_FIGURE_RIGHT_WIDTH, cutPanelHeight, colors.panel, colors.panelBorder, 2);
    let cutY = cutPanelY + panelPadding;
    cutY = drawBlock(cutTitleBlock, cutPanelX + panelPadding, cutY, cutChartWidth, cutTitleFont, colors.foreground);
    cutY += 4;
    cutY = drawBlock(cutSubtitleBlock, cutPanelX + panelPadding, cutY, cutChartWidth, cutSubtitleFont, colors.foreground);
    cutY += 8;
    const chartX = cutPanelX + panelPadding;
    const chartY = cutY;
    const chartBox = boxAround(chartX, chartY, cutChartWidth, cutChartHeight);
    const chartLayout = buildWoutChartLayout(woutFixedExtents(snapshot), cutChartWidth, cutChartHeight);
    addRect(
        chartX + chartLayout.plotLeft,
        chartY + chartLayout.plotTop,
        chartLayout.plotWidth,
        chartLayout.plotHeight,
        colors.background,
        colors.panelBorder,
        1
    );
    for (const rTick of chartLayout.rTicks) {
        const px = chartX + chartLayout.xFor(rTick);
        addLine(px, chartY + chartLayout.plotTop, px, chartY + chartLayout.plotTop + chartLayout.plotHeight, colors.grid, 1);
        addTextLine(
            formatWoutTick(rTick, chartLayout.rTickStep),
            px,
            chartY + chartLayout.plotTop + chartLayout.plotHeight + 6,
            smallFont,
            colors.muted,
            'middle'
        );
    }
    for (const zTick of chartLayout.zTicks) {
        const py = chartY + chartLayout.yFor(zTick);
        addLine(chartX + chartLayout.plotLeft, py, chartX + chartLayout.plotLeft + chartLayout.plotWidth, py, colors.grid, 1);
        addTextLine(
            formatWoutTick(zTick, chartLayout.zTickStep),
            chartX + chartLayout.plotLeft - 8,
            py - 12,
            smallFont,
            colors.muted,
            'end'
        );
    }
    for (const [index, levelSection] of section.levels.entries()) {
        const color = colors.contour[index % colors.contour.length];
        const dash = WOUT_FIGURE_LEVEL_DASH_PATTERNS[index % WOUT_FIGURE_LEVEL_DASH_PATTERNS.length];
        const points = levelSection.points.map((point) => ({
            x: chartX + chartLayout.xFor(point.r),
            y: chartY + chartLayout.yFor(point.z)
        }));
        if (points.length === 0) {
            continue;
        }
        const d =
            points
                .map((point, pointIndex) => `${pointIndex === 0 ? 'M' : 'L'}${svgPathNumber(point.x)} ${svgPathNumber(point.y)}`)
                .join(' ') + ' Z';
        addPath(d, pathBounds(points), color, index === selectedLevelArray ? 3.4 : 1.8, undefined, dash.length > 0 ? dash : undefined);
        if (index === selectedLevelArray) {
            const sample = levelSection.points[0];
            if (sample) {
                addCircle(chartX + chartLayout.xFor(sample.r), chartY + chartLayout.yFor(sample.z), 6, color, colors.background, 2);
            }
        }
    }
    addLine(
        chartX + chartLayout.plotLeft,
        chartY + chartLayout.plotTop,
        chartX + chartLayout.plotLeft,
        chartY + chartLayout.plotTop + chartLayout.plotHeight,
        colors.axis,
        1.5
    );
    addLine(
        chartX + chartLayout.plotLeft,
        chartY + chartLayout.plotTop + chartLayout.plotHeight,
        chartX + chartLayout.plotLeft + chartLayout.plotWidth,
        chartY + chartLayout.plotTop + chartLayout.plotHeight,
        colors.axis,
        1.5
    );
    addTextLine('Z (m)', chartX + chartLayout.plotLeft + 10, chartY + chartLayout.plotTop + 4, smallFont, colors.foreground);
    addTextLine(
        'R (m)',
        chartX + chartLayout.plotLeft + chartLayout.plotWidth - 10,
        chartY + chartLayout.plotTop + 4,
        smallFont,
        colors.foreground,
        'end'
    );
    cutY = chartY + cutChartHeight + 6;
    drawBlock(cutCaptionBlock, cutPanelX + panelPadding, cutY, cutChartWidth, cutCaptionFont, colors.muted);

    // Level legend.
    const legendY = cutPanelY + cutPanelHeight + rightGap;
    addRect(rightX, legendY, WOUT_FIGURE_RIGHT_WIDTH, legendHeight, colors.panel, colors.panelBorder, 2);
    let legendCursor = legendY + legendPadding;
    legendCursor = drawBlock(
        measureBlock('Radial levels', legendTitleFont, WOUT_FIGURE_RIGHT_WIDTH - 2 * legendPadding),
        rightX + legendPadding,
        legendCursor,
        WOUT_FIGURE_RIGHT_WIDTH - 2 * legendPadding,
        legendTitleFont,
        colors.foreground
    );
    legendCursor += 6;
    for (const row of legendRows) {
        if (row.selected) {
            addRect(
                rightX + legendPadding - 6,
                legendCursor - 2,
                WOUT_FIGURE_RIGHT_WIDTH - 2 * legendPadding + 12,
                legendRowHeight,
                colors.selectionBackground
            );
        }
        const midY = legendCursor + legendRowHeight / 2;
        addLine(
            rightX + legendPadding,
            midY,
            rightX + legendPadding + 46,
            midY,
            row.color,
            row.selected ? 3 : 2,
            row.dash.length > 0 ? row.dash : undefined
        );
        addTextLine(row.label, rightX + legendPadding + 58, legendCursor, legendRowFont, row.selected ? colors.foreground : colors.muted);
        legendCursor += legendRowHeight;
    }
    const legendBox = boxAround(rightX, legendY, WOUT_FIGURE_RIGHT_WIDTH, legendHeight);

    // Profile plots below the cut.
    let profileY = legendY + legendHeight + rightGap;
    const profileBoxes: Record<WoutProfileKey, WoutFigureBox> = {
        iotaf: boxAround(rightX, profileY, WOUT_FIGURE_RIGHT_WIDTH, profilePlans[0].height),
        presf: boxAround(rightX, profileY, WOUT_FIGURE_RIGHT_WIDTH, 0)
    };
    for (const plan of profilePlans) {
        const box = boxAround(rightX, profileY, WOUT_FIGURE_RIGHT_WIDTH, plan.height);
        profileBoxes[plan.key] = box;
        addRect(box.x, box.y, box.width, box.height, colors.panel, colors.panelBorder, 2);
        let py = profileY + profilePadding;
        py = drawBlock(plan.titleBlock, rightX + profilePadding, py, profilePlotWidth, profileTitleFont, colors.foreground);
        py += 4;
        py = drawBlock(
            plan.infoBlock,
            rightX + profilePadding,
            py,
            profilePlotWidth,
            profileInfoFont,
            plan.series.available ? colors.foreground : colors.muted
        );
        if (plan.plot) {
            py += 6;
            const plotX = rightX + profilePadding;
            const plotY = py;
            const plotData = plan.plot;
            const stroke = plan.key === 'iotaf' ? colors.profileIota : colors.profilePressure;
            addRect(plotX, plotY, profilePlotWidth, profilePlotHeight, colors.background, colors.panelBorder, 1);
            for (const tick of plotData.yTicks) {
                const ty = plotY + plotData.plotTop + plotData.plotHeight * ((plotData.max - tick) / (plotData.max - plotData.min));
                addLine(plotX + plotData.plotLeft, ty, plotX + plotData.plotLeft + plotData.plotWidth, ty, colors.grid, 1);
                addTextLine(formatWoutNumber(tick, 5), plotX + plotData.plotLeft - 8, ty - 12, smallFont, colors.muted, 'end');
            }
            for (const tick of plotData.xTicks) {
                const tx = plotX + plotData.plotLeft + tick * plotData.plotWidth;
                addLine(tx, plotY + plotData.plotTop, tx, plotY + plotData.plotTop + plotData.plotHeight, colors.grid, 1);
                addTextLine(formatWoutTick(tick, 0.5), tx, plotY + plotData.height - 20, smallFont, colors.muted, 'middle');
            }
            addLine(
                plotX + plotData.plotLeft,
                plotY + plotData.plotTop,
                plotX + plotData.plotLeft,
                plotY + plotData.plotTop + plotData.plotHeight,
                colors.axis,
                1.5
            );
            addLine(
                plotX + plotData.plotLeft,
                plotY + plotData.plotTop + plotData.plotHeight,
                plotX + plotData.plotLeft + plotData.plotWidth,
                plotY + plotData.plotTop + plotData.plotHeight,
                colors.axis,
                1.5
            );
            const points = plotData.points.map((point) => ({ x: plotX + point.x, y: plotY + point.y }));
            if (points.length > 0) {
                const d = points
                    .map((point, index) => `${index === 0 ? 'M' : 'L'}${svgPathNumber(point.x)} ${svgPathNumber(point.y)}`)
                    .join(' ');
                addPath(d, pathBounds(points), stroke, 3);
            }
            if (plan.selectedPoint) {
                const sx = plotX + plan.selectedPoint.x;
                const sy = plotY + plan.selectedPoint.y;
                addLine(sx, plotY + plotData.plotTop, sx, plotY + plotData.plotTop + plotData.plotHeight, stroke, 1.25, '4 4');
                addCircle(sx, sy, 5.5, stroke, colors.background, 1.5);
            }
            addTextLine('s', plotX + plotData.width - 4, plotY + plotData.height - 20, smallFont, colors.foreground, 'end');
        }
        profileY += plan.height + profileGap;
    }

    // Footer wrapped attribution, diagnostics and provenance.
    let footerY = footerTop;
    primitives.push({
        kind: 'line',
        x1: WOUT_FIGURE_MARGIN,
        y1: footerTop - 14,
        x2: WOUT_FIGURE_MARGIN + contentWidth,
        y2: footerTop - 14,
        stroke: colors.panelBorder,
        strokeWidth: 1,
        bounds: boxAround(WOUT_FIGURE_MARGIN, footerTop - 14, contentWidth, 0)
    });
    for (const item of footerItems) {
        if (item.kind === 'box-text') {
            const boxHeight = item.block.height + 16;
            addRect(WOUT_FIGURE_MARGIN, footerY, contentWidth, boxHeight, item.background, item.border, 1.5);
            drawBlock(item.block, WOUT_FIGURE_MARGIN + 12, footerY + 8, contentWidth - 24, item.font, item.fill);
            footerY += boxHeight + footerGap;
        } else {
            drawBlock(item.block, WOUT_FIGURE_MARGIN, footerY, contentWidth, item.font, item.fill);
            footerY += item.block.height + footerGap;
        }
    }
    if (footerItems.length > 0) {
        footerY -= footerGap;
    }
    const footerBox = boxAround(WOUT_FIGURE_MARGIN, footerTop, contentWidth, Math.max(0, footerY - footerTop));

    const profileSummaries: WoutFigureProfileSummary[] = profilePlans.map((plan) => ({
        key: plan.key,
        label: plan.series.label,
        symbol: plan.series.symbol,
        unit: plan.series.unit,
        available: plan.series.available,
        ...(plan.series.reason !== undefined ? { reason: plan.series.reason } : {}),
        selectedS: selectedLevel.s,
        ...(plan.selectedPoint !== undefined ? { selectedValue: plan.selectedPoint.value } : {})
    }));

    return {
        width: WOUT_FIGURE_WIDTH,
        height,
        baseHeight: WOUT_FIGURE_BASE_HEIGHT,
        maxHeight,
        theme,
        colors,
        sourceBasename,
        selectedStep,
        selectedLevel: selectedLevelArray,
        selectedLevelIndex: selectedLevel.index,
        selectedLevelS: selectedLevel.s,
        nfp: snapshot.nfp,
        anglesPerPeriod,
        sectionAngleDegrees: section.angleDegrees,
        physicalAzimuthDegrees: section.physicalAzimuthDegrees,
        contourAngleDegrees,
        endpoint,
        sectionLabel,
        markerLabel,
        cutCaption,
        boxes: {
            heading: headingBox,
            leftPanel: boxAround(leftPanelX, leftPanelY, WOUT_FIGURE_LEFT_WIDTH, mainHeight),
            sceneBox,
            sceneImage: imageBox,
            cutPanel: boxAround(cutPanelX, cutPanelY, WOUT_FIGURE_RIGHT_WIDTH, cutPanelHeight),
            cutPlot: chartBox,
            legend: legendBox,
            profileIotaf: profileBoxes.iotaf,
            profilePresf: profileBoxes.presf,
            footer: footerBox
        },
        primitives,
        texts,
        diagnostics,
        profileVisibility,
        profileSummaries,
        levelLegend: legendRows,
        field,
        descriptionNote
    };
}

function escapeXml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function primitiveToSvg(primitive: WoutFigurePrimitive, sceneImageHref?: string): string {
    switch (primitive.kind) {
        case 'rect': {
            const fill = primitive.fill !== undefined ? ` fill="${escapeXml(primitive.fill)}"` : ' fill="none"';
            const stroke =
                primitive.stroke !== undefined
                    ? ` stroke="${escapeXml(primitive.stroke)}" stroke-width="${svgPathNumber(primitive.strokeWidth ?? 1)}"`
                    : '';
            return `<rect x="${svgPathNumber(primitive.x)}" y="${svgPathNumber(primitive.y)}" width="${svgPathNumber(primitive.width)}" height="${svgPathNumber(primitive.height)}"${fill}${stroke}/>`;
        }
        case 'line': {
            const dash =
                primitive.dash !== undefined && primitive.dash.length > 0 ? ` stroke-dasharray="${escapeXml(primitive.dash)}"` : '';
            return `<line x1="${svgPathNumber(primitive.x1)}" y1="${svgPathNumber(primitive.y1)}" x2="${svgPathNumber(primitive.x2)}" y2="${svgPathNumber(primitive.y2)}" stroke="${escapeXml(primitive.stroke)}" stroke-width="${svgPathNumber(primitive.strokeWidth)}"${dash}/>`;
        }
        case 'circle': {
            const fill = primitive.fill !== undefined ? ` fill="${escapeXml(primitive.fill)}"` : ' fill="none"';
            const stroke =
                primitive.stroke !== undefined
                    ? ` stroke="${escapeXml(primitive.stroke)}" stroke-width="${svgPathNumber(primitive.strokeWidth ?? 1)}"`
                    : '';
            return `<circle cx="${svgPathNumber(primitive.cx)}" cy="${svgPathNumber(primitive.cy)}" r="${svgPathNumber(primitive.r)}"${fill}${stroke}/>`;
        }
        case 'path': {
            const fill = primitive.fill !== undefined ? ` fill="${escapeXml(primitive.fill)}"` : ' fill="none"';
            const stroke =
                primitive.stroke !== undefined
                    ? ` stroke="${escapeXml(primitive.stroke)}" stroke-width="${svgPathNumber(primitive.strokeWidth ?? 1)}" stroke-linejoin="round" stroke-linecap="round"`
                    : '';
            const dash =
                primitive.dash !== undefined && primitive.dash.length > 0 ? ` stroke-dasharray="${escapeXml(primitive.dash)}"` : '';
            return `<path d="${escapeXml(primitive.d)}"${fill}${stroke}${dash}/>`;
        }
        case 'text': {
            return `<text x="${svgPathNumber(primitive.x)}" y="${svgPathNumber(primitive.y)}" font-family="${primitive.fontFamily === 'mono' ? 'monospace' : 'sans-serif'}" font-size="${svgPathNumber(primitive.fontSize)}" font-weight="${primitive.fontWeight}" fill="${escapeXml(primitive.fill)}" text-anchor="${primitive.anchor}">${escapeXml(primitive.text)}</text>`;
        }
        case 'image': {
            if (sceneImageHref !== undefined && sceneImageHref.length > 0) {
                return `<image x="${svgPathNumber(primitive.x)}" y="${svgPathNumber(primitive.y)}" width="${svgPathNumber(primitive.width)}" height="${svgPathNumber(primitive.height)}" href="${escapeXml(sceneImageHref)}" preserveAspectRatio="none"/>`;
            }
            return `<rect data-wout-scene-frame="true" x="${svgPathNumber(primitive.x)}" y="${svgPathNumber(primitive.y)}" width="${svgPathNumber(primitive.width)}" height="${svgPathNumber(primitive.height)}" fill="none" stroke="currentColor" stroke-dasharray="8 6"/>`;
        }
    }
}

/** Pure SVG serialization of the figure primitives (scene image optional for tests). */
export function renderWoutFigureSvg(layout: WoutFigureLayout, sceneImageHref?: string): string {
    const body = layout.primitives.map((primitive) => primitiveToSvg(primitive, sceneImageHref)).join('\n');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeXml(`VMEC equilibrium figure — ${layout.sourceBasename}`)}">\n${body}\n</svg>`;
}

/** Sanitize a filename token (no paths, control characters or OS-reserved symbols). */
export function sanitizeWoutFigureFilenamePart(value: string, maxLength = 96): string {
    const base =
        String(value ?? '')
            .split(/[\\/]/)
            .pop() ?? '';
    let safe = base
        .normalize('NFKD')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\.\.+/g, '_')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[._-]+/, '')
        .replace(/[._-]+$/, '');
    if (safe.length > maxLength) {
        safe = safe.slice(0, maxLength).replace(/[._-]+$/, '');
    }
    return safe.length > 0 ? safe : 'wout';
}

export function formatWoutFigureAngleToken(angleDegrees: number): string {
    if (!Number.isFinite(angleDegrees)) {
        return '0deg';
    }
    const rounded = Number(angleDegrees.toFixed(2));
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return `${String(normalized).replace('.', 'p')}deg`;
}

export interface WoutFigureFilenameInput {
    readonly sourceBasename: string;
    readonly selectedStep: number;
    readonly angleDegrees: number;
    readonly nfp: number;
    readonly now?: Date;
    readonly existing?: ReadonlySet<string>;
    readonly discriminator?: string;
}

function timestampToken(now: Date): string {
    const pad = (value: number): string => value.toString().padStart(2, '0');
    return (
        `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
        `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    );
}

/** Build a collision-safe figure filename containing source basename, step, angle and nfp. */
export function buildWoutFigureFilename(input: WoutFigureFilenameInput): string {
    const source = sanitizeWoutFigureFilenamePart(input.sourceBasename, 96);
    const step = Number.isFinite(input.selectedStep) ? Math.max(0, Math.round(input.selectedStep)) : 0;
    const angle = formatWoutFigureAngleToken(input.angleDegrees);
    const nfp = Number.isFinite(input.nfp) ? Math.max(1, Math.round(input.nfp)) : 1;
    const now = input.now ?? new Date();
    const stamp = timestampToken(now);
    const discriminator =
        input.discriminator !== undefined && input.discriminator.trim().length > 0
            ? `-${sanitizeWoutFigureFilenamePart(input.discriminator.replace(/[\\/]/g, '_'), 24)}`
            : '';
    const stem = `${source}-step${step}-${angle}-nfp${nfp}${discriminator}-${stamp}`;
    const existing = input.existing;
    let candidate = `${stem}.png`;
    let suffix = 2;
    while (existing?.has(candidate)) {
        candidate = `${stem}-${suffix}.png`;
        suffix += 1;
    }
    return candidate;
}

// ---------------------------------------------------------------------------
// Frozen export identity and stale-frame guard
// ---------------------------------------------------------------------------

export type WoutFigureGuardReason =
    | 'busy'
    | 'disposed'
    | 'context-loss'
    | 'source-generation'
    | 'reload'
    | 'step'
    | 'level'
    | 'camera'
    | 'clip'
    | 'theme'
    | 'profile-visibility'
    | 'field'
    | 'renderer-revision'
    | 'view-change'
    | 'environment'
    | 'export-invalidation'
    | 'stale'
    | 'blank-frame'
    | 'scene-error'
    | 'allocation-failed'
    | 'attribution-overflow';

export interface WoutFigureAxisClipFreeze {
    readonly enabled: boolean;
    readonly fraction: number;
    readonly invert: boolean;
}

export interface WoutFigureCameraFreeze {
    readonly position: readonly [number, number, number];
    readonly target: readonly [number, number, number];
    readonly up: readonly [number, number, number];
    readonly orthographic: boolean;
    readonly fovDegrees: number;
    readonly aspect: number;
}

export interface WoutFigureClipFreeze {
    readonly X: WoutFigureAxisClipFreeze;
    readonly Y: WoutFigureAxisClipFreeze;
    readonly Z: WoutFigureAxisClipFreeze;
    readonly caps: boolean;
}

export interface WoutFigureIdentitySnapshot {
    readonly sourcePath: string;
    readonly sourceBasename: string;
    readonly sourceGeneration: number;
    readonly rendererRevision: number;
    readonly selectedStep: number;
    /** Zero-based array position in snapshot.levels. */
    readonly selectedLevel: number;
    /** Geometry full-grid row index (WoutLevel.index). */
    readonly selectedLevelIndex: number;
    readonly selectedLevelS: number;
    readonly nfp: number;
    readonly anglesPerPeriod: number;
    readonly sectionAngleDegrees: number;
    readonly physicalAzimuthDegrees: number;
    readonly contourAngleDegrees: number;
    readonly theme: WoutFigureTheme;
    readonly camera: WoutFigureCameraFreeze;
    readonly clip: WoutFigureClipFreeze;
    readonly viewKey: string;
    readonly profileVisibility: readonly WoutFigureProfileVisibility[];
    readonly field: WoutFigureFieldMetadata | null;
}

export interface WoutFigureGuardFlags {
    readonly disposed: boolean;
    readonly contextLost: boolean;
}

export interface WoutFigureGuardVerification {
    readonly ok: boolean;
    readonly reason?: WoutFigureGuardReason;
    readonly message?: string;
}

export interface WoutFigureExportGuard {
    readonly identity: WoutFigureIdentitySnapshot;
    readonly reject: (reason: WoutFigureGuardReason) => void;
    readonly isCancelled: () => boolean;
    readonly getCancellationReason: () => WoutFigureGuardReason | undefined;
    readonly verify: (current: WoutFigureIdentitySnapshot, flags: WoutFigureGuardFlags) => WoutFigureGuardVerification;
}

function cloneCamera(camera: WoutFigureCameraFreeze): WoutFigureCameraFreeze {
    return {
        position: [camera.position[0], camera.position[1], camera.position[2]],
        target: [camera.target[0], camera.target[1], camera.target[2]],
        up: [camera.up[0], camera.up[1], camera.up[2]],
        orthographic: camera.orthographic,
        fovDegrees: camera.fovDegrees,
        aspect: camera.aspect
    };
}

function cloneClip(clip: WoutFigureClipFreeze): WoutFigureClipFreeze {
    const axis = (value: WoutFigureAxisClipFreeze): WoutFigureAxisClipFreeze => ({
        enabled: value.enabled,
        fraction: value.fraction,
        invert: value.invert
    });
    return { X: axis(clip.X), Y: axis(clip.Y), Z: axis(clip.Z), caps: clip.caps };
}

function cloneField(field: WoutFigureFieldMetadata | null): WoutFigureFieldMetadata | null {
    if (!field) {
        return null;
    }
    return {
        quantity: field.quantity,
        surface: { ...field.surface },
        interpolation: field.interpolation,
        unit: field.unit,
        range: { ...field.range },
        digest: field.digest
    };
}

export function cloneWoutFigureIdentity(identity: WoutFigureIdentitySnapshot): WoutFigureIdentitySnapshot {
    return {
        sourcePath: identity.sourcePath,
        sourceBasename: identity.sourceBasename,
        sourceGeneration: identity.sourceGeneration,
        rendererRevision: identity.rendererRevision,
        selectedStep: identity.selectedStep,
        selectedLevel: identity.selectedLevel,
        selectedLevelIndex: identity.selectedLevelIndex,
        selectedLevelS: identity.selectedLevelS,
        nfp: identity.nfp,
        anglesPerPeriod: identity.anglesPerPeriod,
        sectionAngleDegrees: identity.sectionAngleDegrees,
        physicalAzimuthDegrees: identity.physicalAzimuthDegrees,
        contourAngleDegrees: identity.contourAngleDegrees,
        theme: identity.theme,
        camera: cloneCamera(identity.camera),
        clip: cloneClip(identity.clip),
        viewKey: identity.viewKey,
        profileVisibility: identity.profileVisibility.map((entry) => ({ ...entry })),
        field: cloneField(identity.field)
    };
}

function numbersClose(a: number, b: number, tolerance = 1e-9): boolean {
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
        return Object.is(a, b);
    }
    return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}

function vectorClose(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((value, index) => numbersClose(value, b[index]));
}

function fieldsEqual(a: WoutFigureFieldMetadata | null, b: WoutFigureFieldMetadata | null): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    return (
        a.quantity === b.quantity &&
        a.interpolation === b.interpolation &&
        a.unit === b.unit &&
        a.digest === b.digest &&
        a.surface.levelIndex === b.surface.levelIndex &&
        a.surface.arrayIndex === b.surface.arrayIndex &&
        a.surface.label === b.surface.label &&
        numbersClose(a.surface.s, b.surface.s) &&
        a.range.constant === b.range.constant &&
        numbersClose(a.range.min, b.range.min) &&
        numbersClose(a.range.max, b.range.max)
    );
}

function profileVisibilityEqual(a: readonly WoutFigureProfileVisibility[], b: readonly WoutFigureProfileVisibility[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let index = 0; index < a.length; index++) {
        if (a[index].key !== b[index].key || a[index].available !== b[index].available || a[index].reason !== b[index].reason) {
            return false;
        }
    }
    return true;
}

function clipEqual(a: WoutFigureClipFreeze, b: WoutFigureClipFreeze): boolean {
    if (a.caps !== b.caps) {
        return false;
    }
    for (const axis of ['X', 'Y', 'Z'] as const) {
        if (a[axis].enabled !== b[axis].enabled || a[axis].invert !== b[axis].invert || !numbersClose(a[axis].fraction, b[axis].fraction)) {
            return false;
        }
    }
    return true;
}

function cameraEqual(a: WoutFigureCameraFreeze, b: WoutFigureCameraFreeze): boolean {
    return (
        a.orthographic === b.orthographic &&
        numbersClose(a.fovDegrees, b.fovDegrees) &&
        numbersClose(a.aspect, b.aspect) &&
        vectorClose(a.position, b.position) &&
        vectorClose(a.target, b.target) &&
        vectorClose(a.up, b.up)
    );
}

export function compareWoutFigureIdentity(
    frozen: WoutFigureIdentitySnapshot,
    current: WoutFigureIdentitySnapshot
): WoutFigureGuardReason | undefined {
    if (frozen.sourcePath !== current.sourcePath) {
        return 'reload';
    }
    if (frozen.sourceGeneration !== current.sourceGeneration) {
        return 'source-generation';
    }
    if (frozen.rendererRevision !== current.rendererRevision) {
        return 'renderer-revision';
    }
    if (frozen.theme !== current.theme) {
        return 'theme';
    }
    if (frozen.selectedStep !== current.selectedStep) {
        return 'step';
    }
    if (
        frozen.selectedLevel !== current.selectedLevel ||
        frozen.selectedLevelIndex !== current.selectedLevelIndex ||
        !numbersClose(frozen.selectedLevelS, current.selectedLevelS)
    ) {
        return 'level';
    }
    if (
        frozen.nfp !== current.nfp ||
        frozen.anglesPerPeriod !== current.anglesPerPeriod ||
        !numbersClose(frozen.sectionAngleDegrees, current.sectionAngleDegrees) ||
        !numbersClose(frozen.physicalAzimuthDegrees, current.physicalAzimuthDegrees) ||
        !numbersClose(frozen.contourAngleDegrees, current.contourAngleDegrees)
    ) {
        return 'view-change';
    }
    if (!cameraEqual(frozen.camera, current.camera)) {
        return 'camera';
    }
    if (!clipEqual(frozen.clip, current.clip)) {
        return 'clip';
    }
    if (frozen.viewKey !== current.viewKey) {
        return 'view-change';
    }
    if (!profileVisibilityEqual(frozen.profileVisibility, current.profileVisibility)) {
        return 'profile-visibility';
    }
    if (!fieldsEqual(frozen.field, current.field)) {
        return 'field';
    }
    return undefined;
}

export function describeWoutFigureGuardReason(reason: WoutFigureGuardReason): string {
    switch (reason) {
        case 'busy':
            return 'An equilibrium figure export is already in progress.';
        case 'disposed':
            return 'The equilibrium viewer closed before the figure export finished.';
        case 'context-loss':
            return 'The 3D graphics context was lost; the figure was not exported. Retry after the view is restored.';
        case 'reload':
        case 'source-generation':
            return 'The equilibrium source changed during the figure export; the stale figure was discarded.';
        case 'step':
            return 'The selected section changed during the figure export; the stale figure was discarded.';
        case 'level':
            return 'The selected level changed during the figure export; the stale figure was discarded.';
        case 'camera':
            return 'The camera moved during the figure export; the stale figure was discarded.';
        case 'clip':
            return 'The clipping planes changed during the figure export; the stale figure was discarded.';
        case 'theme':
            return 'The color theme changed during the figure export; the stale figure was discarded.';
        case 'profile-visibility':
        case 'field':
        case 'view-change':
        case 'renderer-revision':
        case 'environment':
        case 'export-invalidation':
        case 'stale':
            return `The equilibrium view changed during the figure export (${reason}); the stale figure was discarded.`;
        case 'blank-frame':
            return 'The captured 3D scene was blank; adjust the camera or clipping and retry the figure export.';
        case 'scene-error':
            return 'The 3D scene is not ready for figure capture; wait for the equilibrium to finish loading and retry.';
        case 'allocation-failed':
            return 'Could not allocate the figure canvas; close other large views or lower the display resolution and retry.';
        case 'attribution-overflow':
            return 'The figure attribution did not fit inside the pixel budget; shorten the source filename or warning text and retry.';
    }
}

export function createWoutFigureExportGuard(identity: WoutFigureIdentitySnapshot): WoutFigureExportGuard {
    const frozen = cloneWoutFigureIdentity(identity);
    let cancelled = false;
    let cancellationReason: WoutFigureGuardReason | undefined;
    const reject = (reason: WoutFigureGuardReason): void => {
        if (!cancelled) {
            cancelled = true;
            cancellationReason = reason;
        }
    };
    return {
        identity: frozen,
        reject,
        isCancelled: () => cancelled,
        getCancellationReason: () => cancellationReason,
        verify: (current, flags) => {
            if (cancelled) {
                const reason = cancellationReason ?? 'export-invalidation';
                return { ok: false, reason, message: describeWoutFigureGuardReason(reason) };
            }
            if (flags.disposed) {
                return { ok: false, reason: 'disposed', message: describeWoutFigureGuardReason('disposed') };
            }
            if (flags.contextLost) {
                return { ok: false, reason: 'context-loss', message: describeWoutFigureGuardReason('context-loss') };
            }
            const mismatch = compareWoutFigureIdentity(frozen, current);
            if (mismatch !== undefined) {
                return { ok: false, reason: mismatch, message: describeWoutFigureGuardReason(mismatch) };
            }
            return { ok: true };
        }
    };
}

/** Pure RGBA pixel summary shared by the DOM scene-frame sampler and tests. */
export function summarizeWoutFigureScenePixels(pixels: ArrayLike<number>): {
    readonly nonBlank: boolean;
    readonly sample: { readonly distinctColors: number; readonly luminanceRange: number };
} {
    const colors = new Set<number>();
    let minLuminance = Number.POSITIVE_INFINITY;
    let maxLuminance = Number.NEGATIVE_INFINITY;
    for (let index = 0; index + 3 < pixels.length; index += 4) {
        const r = pixels[index];
        const g = pixels[index + 1];
        const b = pixels[index + 2];
        colors.add((r << 16) | (g << 8) | b);
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (luminance < minLuminance) minLuminance = luminance;
        if (luminance > maxLuminance) maxLuminance = luminance;
    }
    const luminanceRange = Number.isFinite(minLuminance) && Number.isFinite(maxLuminance) ? maxLuminance - minLuminance : 0;
    return {
        nonBlank: colors.size > 1 && luminanceRange > 1,
        sample: { distinctColors: colors.size, luminanceRange }
    };
}

export interface WoutFigureSceneFrame {
    readonly dataUrl: string;
    readonly width: number;
    readonly height: number;
    readonly pixelWidth?: number;
    readonly pixelHeight?: number;
    readonly nonBlank?: boolean;
    readonly sample?: {
        readonly distinctColors?: number;
        readonly luminanceRange?: number;
    };
    /** Set when the captured image could not be inspected for blank pixels; fails closed. */
    readonly samplingError?: string;
}

export function validateWoutFigureSceneFrame(frame: WoutFigureSceneFrame | undefined): WoutFigureGuardVerification {
    if (!frame || typeof frame.dataUrl !== 'string' || !frame.dataUrl.startsWith('data:image/png;base64,')) {
        return {
            ok: false,
            reason: 'blank-frame',
            message: 'The captured 3D scene image is missing or not a PNG; adjust the view and retry.'
        };
    }
    const payload = frame.dataUrl.slice('data:image/png;base64,'.length);
    if (payload.length < 64) {
        return {
            ok: false,
            reason: 'blank-frame',
            message: 'The captured 3D scene image is empty; adjust the view and retry.'
        };
    }
    if (
        !Number.isFinite(frame.width) ||
        !Number.isFinite(frame.height) ||
        frame.width <= 0 ||
        frame.height <= 0 ||
        (frame.pixelWidth !== undefined && (!Number.isFinite(frame.pixelWidth) || frame.pixelWidth <= 0)) ||
        (frame.pixelHeight !== undefined && (!Number.isFinite(frame.pixelHeight) || frame.pixelHeight <= 0))
    ) {
        return {
            ok: false,
            reason: 'scene-error',
            message: 'The captured 3D scene has invalid dimensions; retry the figure export.'
        };
    }
    if (typeof frame.samplingError === 'string') {
        return {
            ok: false,
            reason: 'blank-frame',
            message:
                'The captured 3D scene could not be inspected for blank pixels; adjust the camera, lighting or clipping and retry the figure export.'
        };
    }
    if (
        frame.nonBlank === false ||
        (frame.sample?.distinctColors !== undefined && frame.sample.distinctColors <= 1) ||
        (frame.sample?.luminanceRange !== undefined && frame.sample.luminanceRange <= 1)
    ) {
        return {
            ok: false,
            reason: 'blank-frame',
            message: 'The captured 3D scene is blank; adjust the camera or clipping and retry the figure export.'
        };
    }
    return { ok: true };
}
