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

import { describe, expect, it } from 'vitest';
import type { WoutSnapshot } from '../../common/wout-protocol';
import {
    buildWoutFigure,
    buildWoutFigureFilename,
    cloneWoutFigureIdentity,
    compareWoutFigureIdentity,
    computeWoutFigureCaptureSize,
    createWoutFigureExportGuard,
    describeWoutFigureGuardReason,
    fitWoutFigureScene,
    formatWoutFigureAngleToken,
    formatWoutFigureFieldQuantity,
    formatWoutFigureFieldSurface,
    getWoutFigureDiagnostics,
    renderWoutFigureSvg,
    resolveWoutFigureThemeColors,
    sanitizeWoutFigureFilenamePart,
    summarizeWoutFigureScenePixels,
    validateWoutFigureSceneFrame,
    woutFigureContrastRatio,
    WOUT_FIGURE_BASE_HEIGHT,
    WOUT_FIGURE_LEVEL_DASH_PATTERNS,
    WOUT_FIGURE_MAX_HEIGHT,
    WOUT_FIGURE_WIDTH,
    WoutFigureLayoutError,
    type WoutFigureFieldMetadata,
    type WoutFigureIdentitySnapshot
} from './wout-figure';

function figureSnapshot(overrides: Partial<WoutSnapshot> = {}): WoutSnapshot {
    const nfp = overrides.nfp ?? 5;
    const anglesPerPeriod = 72;
    const thetaCount = 4;
    const ns = 99;
    const levels = [
        { index: 6, s: 0.061224489795918366 },
        { index: 24, s: 0.24489795918367346 },
        { index: 55, s: 0.5612244897959183 },
        { index: 98, s: 1 }
    ];
    const rz: number[] = [];
    for (let angle = 0; angle < anglesPerPeriod; angle++) {
        for (let theta = 0; theta < thetaCount; theta++) {
            for (let level = 0; level < levels.length; level++) {
                rz.push(5 + angle * 0.002 + theta * 0.03 + level * 0.4, -0.5 + angle * 0.001 + theta * 0.02 + level * 0.1);
            }
        }
    }
    const s = Array.from({ length: ns }, (_value, index) => index / (ns - 1));
    const iotaf = s.map((value) => 0.8 - 0.15 * value);
    const presf = s.map((value) => 432 * (1 - value) ** 2);
    return {
        version: 1,
        vtkPath: '/private/nuke-visualizer/wout/derivative.vtp',
        nfp,
        ns,
        periodDeg: 360 / nfp,
        ierFlag: 0,
        levels,
        anglesPerPeriod,
        thetaCount,
        rz,
        profiles: { s, iotaf, presf },
        warnings: [],
        ...overrides
    };
}

function assertLayoutPrimitivesWrapped(layout: ReturnType<typeof buildWoutFigure>): void {
    expect(layout.width).toBe(WOUT_FIGURE_WIDTH);
    expect(layout.height).toBeGreaterThanOrEqual(WOUT_FIGURE_BASE_HEIGHT);
    expect(layout.height).toBeLessThanOrEqual(layout.maxHeight);
    for (const primitive of layout.primitives) {
        expect(primitive.bounds.x).toBeGreaterThanOrEqual(-0.01);
        expect(primitive.bounds.y).toBeGreaterThanOrEqual(-0.01);
        expect(primitive.bounds.x + primitive.bounds.width).toBeLessThanOrEqual(layout.width + 0.5);
        expect(primitive.bounds.y + primitive.bounds.height).toBeLessThanOrEqual(layout.height + 0.5);
    }
    expect(layout.texts.join('\n')).not.toContain('…');
    expect(layout.texts.every((line) => !line.includes('NaN') && !line.includes('undefined'))).toBe(true);
}

function sampleIdentity(overrides: Partial<WoutFigureIdentitySnapshot> = {}): WoutFigureIdentitySnapshot {
    return {
        sourcePath: '/workspace/wout_three_period.nc',
        sourceBasename: 'wout_three_period.nc',
        sourceGeneration: 4,
        rendererRevision: 12,
        selectedStep: 18,
        selectedLevel: 2,
        selectedLevelIndex: 55,
        selectedLevelS: 0.5612244897959183,
        nfp: 5,
        anglesPerPeriod: 72,
        sectionAngleDegrees: 18,
        physicalAzimuthDegrees: 18,
        contourAngleDegrees: 18,
        theme: 'dark',
        camera: {
            position: [8, 5, 9],
            target: [5, 0, 0],
            up: [0, 1, 0],
            orthographic: false,
            fovDegrees: 45,
            aspect: 16 / 9
        },
        clip: {
            X: { enabled: false, fraction: 0.5, invert: false },
            Y: { enabled: false, fraction: 0.5, invert: false },
            Z: { enabled: false, fraction: 0.5, invert: false },
            caps: true
        },
        viewKey: '{"shading":"shaded"}',
        profileVisibility: [
            { key: 'iotaf', available: true },
            { key: 'presf', available: true }
        ],
        field: null,
        ...overrides
    };
}

const SAMPLE_FIELD: WoutFigureFieldMetadata = {
    quantity: 'Magnetic field magnitude |B|',
    surface: { levelIndex: 55, arrayIndex: 2, s: 0.5612244897959183, label: 'Level 3 interior surface' },
    interpolation: 'linear half-grid',
    unit: 'T',
    range: { min: 1.95, max: 2.71, constant: false },
    digest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00'
};

describe('WOUT figure theme and text primitives', () => {
    it('resolves readable dark and light palettes and contrast ratios', () => {
        for (const theme of ['dark', 'light'] as const) {
            const colors = resolveWoutFigureThemeColors(theme);
            expect(colors.background).toMatch(/^#[0-9a-f]{6}$/i);
            expect(woutFigureContrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(7);
            expect(woutFigureContrastRatio(colors.muted, colors.background)).toBeGreaterThanOrEqual(4.5);
            expect(woutFigureContrastRatio(colors.warningForeground, colors.warningBackground)).toBeGreaterThanOrEqual(4.5);
            for (const contour of colors.contour) {
                expect(woutFigureContrastRatio(contour, colors.panel)).toBeGreaterThanOrEqual(3);
            }
        }
        const dark = resolveWoutFigureThemeColors('dark');
        const light = resolveWoutFigureThemeColors('light');
        expect(dark.background).not.toBe(light.background);
        expect(dark.foreground).not.toBe(light.foreground);
        const overridden = resolveWoutFigureThemeColors('light', { accent: '#123456' });
        expect(overridden.accent).toBe('#123456');
        expect(woutFigureContrastRatio('not-a-color', '#ffffff')).toBe(0);
    });

    it('fits compact and wide captured scenes without cropping or stretching', () => {
        const box = { x: 100, y: 200, width: 1200, height: 800 };
        const compact = fitWoutFigureScene(box, { width: 480, height: 360 });
        expect(compact.x).toBeGreaterThanOrEqual(box.x);
        expect(compact.y).toBeGreaterThanOrEqual(box.y);
        expect(compact.width).toBeLessThanOrEqual(box.width + 1e-9);
        expect(compact.height).toBeLessThanOrEqual(box.height + 1e-9);
        expect(compact.width / compact.height).toBeCloseTo(480 / 360, 10);
        expect(compact.width).toBeCloseTo(1066.6666666667, 6);
        expect(compact.y).toBeCloseTo(box.y + (box.height - compact.height) / 2, 9);

        const wide = fitWoutFigureScene(box, { width: 1600, height: 700 });
        expect(wide.width).toBeLessThanOrEqual(box.width + 1e-9);
        expect(wide.height).toBeLessThanOrEqual(box.height + 1e-9);
        expect(wide.width / wide.height).toBeCloseTo(1600 / 700, 10);
        expect(wide.width).toBeCloseTo(1200, 6);
        expect(wide.x).toBeCloseTo(box.x, 9);
        expect(wide.y).toBeCloseTo(box.y + (box.height - wide.height) / 2, 9);

        const compactCapture = computeWoutFigureCaptureSize(box, 4 / 3);
        expect(compactCapture.width / compactCapture.height).toBeCloseTo(4 / 3, 2);
        expect(compactCapture.width).toBeLessThanOrEqual(box.width);
        expect(compactCapture.height).toBeLessThanOrEqual(box.height);
        const wideCapture = computeWoutFigureCaptureSize(box, 16 / 9);
        expect(wideCapture.width / wideCapture.height).toBeCloseTo(16 / 9, 2);
        expect(wideCapture.width).toBeLessThanOrEqual(box.width);
        expect(wideCapture.height).toBeLessThanOrEqual(box.height);
    });
});

describe('WOUT figure layout, content and SVG primitives', () => {
    it('lays out the normal dark figure with a large equal-axis cross-section, all required panels and provenance', () => {
        const snapshot = figureSnapshot();
        const layout = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'dark'
        });
        expect(layout.width).toBe(2400);
        expect(layout.boxes.cutPlot.height).toBeGreaterThan(layout.boxes.cutPlot.width * 0.6);
        expect(layout.theme).toBe('dark');
        expect(layout.colors.background).toBe(resolveWoutFigureThemeColors('dark').background);
        assertLayoutPrimitivesWrapped(layout);

        expect(layout.boxes.leftPanel.x).toBeLessThan(layout.boxes.cutPanel.x);
        expect(layout.boxes.cutPanel.y).toBeLessThan(layout.boxes.profileIotaf.y);
        expect(layout.boxes.profilePresf.y).toBeGreaterThan(layout.boxes.profileIotaf.y);
        expect(layout.boxes.sceneImage.x).toBeGreaterThanOrEqual(layout.boxes.sceneBox.x - 1e-9);
        expect(layout.boxes.sceneImage.y).toBeGreaterThanOrEqual(layout.boxes.sceneBox.y - 1e-9);
        expect(layout.boxes.sceneImage.x + layout.boxes.sceneImage.width).toBeLessThanOrEqual(
            layout.boxes.sceneBox.x + layout.boxes.sceneBox.width + 1e-9
        );
        expect(layout.boxes.sceneImage.y + layout.boxes.sceneImage.height).toBeLessThanOrEqual(
            layout.boxes.sceneBox.y + layout.boxes.sceneBox.height + 1e-9
        );

        const allText = layout.texts.join('\n');
        expect(allText).toContain('VMEC equilibrium — wout_three_period.nc');
        expect(allText).toContain('Computed equilibrium diagnostic figure · one field period spatial section');
        expect(allText).toContain('Source basename: wout_three_period.nc');
        expect(allText).toContain('Section 18°');
        expect(allText).toContain('Step 18 of 72');
        expect(allText).toContain('Field periods (nfp): 5');
        expect(allText).toContain('Selected level: Level 3');
        expect(allText).toContain('full-grid row 55');
        expect(allText).toContain('s = 0.5612');
        expect(allText).toContain('Physical marker azimuth 18°');
        expect(allText).toContain('Contour angle 18°');
        expect(allText).toContain('Units: R, Z in metres (m)');
        expect(allText).toContain('pressure p in pascals (Pa)');
        expect(allText).toContain('rotational transform ι dimensionless');
        expect(allText).toContain('The sweep is a spatial section');
        expect(allText).toContain('no experimental or solver-accuracy claim');
        expect(allText).toContain('Symbols: ι rotational transform (dimensionless), p pressure (Pa)');
        expect(allText).toContain('selected level is highlighted');
        expect(allText).toContain('equal R–Z scale in metres (m)');
        expect(allText).toContain('Diagnostics: no warnings reported (ierFlag = 0).');
        expect(allText).toContain('3D equilibrium boundary');
        expect(allText).not.toContain('3D interior magnetic field surface');
        expect(allText).toContain('Rotational transform (ι) · dimensionless');
        expect(allText).toContain('Pressure (p) · Pa');
        expect(allText).toContain('Selected s = 0.5612:');
        expect(allText).not.toContain('Magnetic field magnitude');

        // Level styles and selected level legend.
        expect(layout.levelLegend).toHaveLength(4);
        expect(layout.levelLegend.map((entry) => entry.levelIndex)).toEqual([6, 24, 55, 98]);
        expect(layout.levelLegend.map((entry) => entry.selected)).toEqual([false, false, true, false]);
        for (let index = 0; index < 4; index++) {
            expect(layout.levelLegend[index].color).toBe(layout.colors.contour[index]);
            expect(layout.levelLegend[index].dash).toBe(WOUT_FIGURE_LEVEL_DASH_PATTERNS[index]);
        }
        expect(layout.levelLegend[2].label).toContain('Level 3 · s = 0.5612 · selected');
        const contourPaths = layout.primitives.filter(
            (primitive): primitive is Extract<(typeof layout.primitives)[number], { kind: 'path' }> =>
                primitive.kind === 'path' && primitive.strokeWidth === 3.4
        );
        expect(contourPaths).toHaveLength(1);
        expect(contourPaths[0].stroke).toBe(layout.colors.contour[2]);
        const profilePaths = layout.primitives.filter((primitive) => primitive.kind === 'path' && primitive.strokeWidth === 3);
        expect(profilePaths).toHaveLength(2);
        expect(layout.primitives.some((primitive) => primitive.kind === 'image')).toBe(true);
    });

    it('fills the available profile panel width with readable, uncropped ticks and labels', () => {
        const layout = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot: figureSnapshot(),
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'dark'
        });
        const profiles = [
            { key: 'iotaf', box: layout.boxes.profileIotaf },
            { key: 'presf', box: layout.boxes.profilePresf }
        ] as const;
        for (const { key, box } of profiles) {
            const curves = layout.primitives.filter(
                (primitive): primitive is Extract<(typeof layout.primitives)[number], { kind: 'path' }> =>
                    primitive.kind === 'path' &&
                    primitive.strokeWidth === 3 &&
                    primitive.bounds.y >= box.y - 1 &&
                    primitive.bounds.y + primitive.bounds.height <= box.y + box.height + 1
            );
            expect(curves, `${key} profile curve`).toHaveLength(1);
            const numbers = (curves[0].d.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) ?? []).map(Number);
            expect(numbers.length).toBeGreaterThanOrEqual(4);
            const xs = numbers.filter((_value, index) => index % 2 === 0);
            const ys = numbers.filter((_value, index) => index % 2 === 1);
            expect(Math.min(...xs)).toBeGreaterThanOrEqual(box.x);
            expect(Math.max(...xs)).toBeLessThanOrEqual(box.x + box.width + 1e-9);
            expect(Math.min(...ys)).toBeGreaterThanOrEqual(box.y);
            expect(Math.max(...ys)).toBeLessThanOrEqual(box.y + box.height + 1e-9);
            expect(Math.max(...xs) - Math.min(...xs), `${key} curve width occupancy`).toBeGreaterThanOrEqual(box.width * 0.8);
            expect(Math.max(...ys) - Math.min(...ys), `${key} curve height occupancy`).toBeGreaterThan(20);

            const textsInBox = layout.primitives.filter(
                (primitive): primitive is Extract<(typeof layout.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' && primitive.bounds.y >= box.y - 1 && primitive.bounds.y <= box.y + box.height
            );
            expect(textsInBox.length).toBeGreaterThanOrEqual(5);
            for (const text of textsInBox) {
                expect(text.bounds.x, `${key} text "${text.text}" left`).toBeGreaterThanOrEqual(box.x - 1);
                expect(text.bounds.x + text.bounds.width, `${key} text "${text.text}" right`).toBeLessThanOrEqual(box.x + box.width + 1);
                expect(text.bounds.y, `${key} text "${text.text}" top`).toBeGreaterThanOrEqual(box.y - 1);
                expect(text.bounds.y + text.bounds.height, `${key} text "${text.text}" bottom`).toBeLessThanOrEqual(box.y + box.height + 1);
            }
            const axisLines = layout.primitives.filter(
                (primitive): primitive is Extract<(typeof layout.primitives)[number], { kind: 'line' }> =>
                    primitive.kind === 'line' &&
                    primitive.bounds.y >= box.y - 1 &&
                    primitive.bounds.y <= box.y + box.height &&
                    primitive.bounds.x >= box.x - 1 &&
                    primitive.bounds.x + primitive.bounds.width <= box.x + box.width + 1
            );
            expect(
                axisLines.some((line) => line.bounds.width >= box.width * 0.8),
                `${key} axis/grid occupancy`
            ).toBe(true);
        }
        const svg = renderWoutFigureSvg(layout);
        expect(svg).not.toMatch(/NaN|Infinity/);
    });

    it('renders a light-theme figure with the same geometry content and readable colors', () => {
        const snapshot = figureSnapshot();
        const dark = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark'
        });
        const light = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'light'
        });
        expect(light.width).toBe(2400);
        expect(light.height).toBe(dark.height);
        expect(light.colors.background).toBe(resolveWoutFigureThemeColors('light').background);
        expect(light.colors.foreground).not.toBe(dark.colors.foreground);
        assertLayoutPrimitivesWrapped(light);
        const backgroundRect = light.primitives.find((primitive) => primitive.kind === 'rect' && primitive.x === 0 && primitive.y === 0);
        expect(backgroundRect?.kind === 'rect' ? backgroundRect.fill : undefined).toBe(light.colors.background);
    });

    it('labels 0/18/72 steps with actual physical endpoint behavior and repeats contours at N', () => {
        const snapshot = figureSnapshot({ nfp: 3, periodDeg: 120 });
        const labels = [0, 18, 72].map((step) =>
            buildWoutFigure({
                sourceBasename: 'wout_three_period.nc',
                snapshot,
                selectedStep: step,
                selectedLevel: 1,
                theme: 'dark'
            })
        );
        expect(labels.map((layout) => layout.sectionAngleDegrees)).toEqual([0, 30, 120]);
        expect(labels.map((layout) => layout.physicalAzimuthDegrees)).toEqual([0, 30, 120]);
        expect(labels.map((layout) => layout.contourAngleDegrees)).toEqual([0, 30, 0]);
        expect(labels.map((layout) => layout.endpoint)).toEqual([false, false, true]);
        expect(labels[0].sectionLabel).toBe('Section 0°');
        expect(labels[1].sectionLabel).toBe('Section 30°');
        expect(labels[1].markerLabel).toBe('Physical marker azimuth 30°');
        expect(labels[2].sectionLabel).toBe('Section 120° (physical endpoint; contour repeats 0°)');
        expect(labels[2].markerLabel).toBe('Physical marker azimuth 120°');
        expect(labels[2].texts.join('\n')).toContain('contour repeats 0°');
        expect(labels[2].texts.join('\n')).toContain('repeats start contour');
        expect(labels[2].cutCaption).toContain('equal R–Z scale in metres (m)');

        // The end-step contour paths repeat the start-step shape; the marker label keeps 120°.
        const contourPaths = (layout: (typeof labels)[number]) =>
            layout.primitives
                .filter((primitive) => primitive.kind === 'path' && primitive.strokeWidth === 3.4)
                .map((primitive) => (primitive.kind === 'path' ? primitive.d : ''));
        expect(contourPaths(labels[2])).toEqual(contourPaths(labels[0]));
        expect(labels[2].boxes.sceneImage).toEqual(labels[0].boxes.sceneImage);
        expect(labels[2].texts.join('\n')).toContain('Section 120° (physical endpoint; contour repeats 0°)');

        const nfp5 = figureSnapshot({ nfp: 5, periodDeg: 72 });
        const nfp5Labels = [0, 18, 72].map((step) =>
            buildWoutFigure({
                sourceBasename: 'wout_three_period.nc',
                snapshot: nfp5,
                selectedStep: step,
                selectedLevel: 1,
                theme: 'dark'
            })
        );
        expect(nfp5Labels.map((layout) => layout.sectionAngleDegrees)).toEqual([0, 18, 72]);
        expect(nfp5Labels.map((layout) => layout.physicalAzimuthDegrees)).toEqual([0, 18, 72]);
        expect(nfp5Labels[0].sectionLabel).toBe('Section 0°');
        expect(nfp5Labels[1].sectionLabel).toBe('Section 18°');
        expect(nfp5Labels[2].sectionLabel).toBe('Section 72° (physical endpoint; contour repeats 0°)');
        expect(nfp5Labels[2].markerLabel).toBe('Physical marker azimuth 72°');
        expect(contourPaths(nfp5Labels[2])).toEqual(contourPaths(nfp5Labels[0]));
    });

    it('includes SI units and optional frozen field metadata with interpolation, range and T', () => {
        const snapshot = figureSnapshot();
        const withField = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'dark',
            field: SAMPLE_FIELD
        });
        const allText = withField.texts.join('\n');
        expect(allText).toContain('Magnetic field magnitude |B|');
        expect(allText).toContain('Level 3 interior surface');
        expect(allText).toContain('s = 0.5612');
        expect(allText).toContain('linear half-grid');
        expect(allText).toContain('Fixed scale range: 1.95 to 2.71 T');
        expect(allText).not.toContain('Unit: T');
        expect(allText).toContain('magnetic field magnitude |B| in tesla (T)');
        expect(allText).toContain('Field digest: a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00');
        expect(allText).toContain('3D interior magnetic field surface');
        expect(allText).not.toContain('3D equilibrium boundary');
        expect(withField.field).toEqual(SAMPLE_FIELD);
        assertLayoutPrimitivesWrapped(withField);
        const sampleFieldLine = withField.texts.find((line) => line.startsWith('Magnetic field'));
        expect(sampleFieldLine).toBe('Magnetic field magnitude |B| · Level 3 interior surface · s = 0.5612 · full-grid row 55');
        expect(sampleFieldLine?.split('Level 3 interior surface')).toHaveLength(2);
        expect(sampleFieldLine?.split('s = 0.5612')).toHaveLength(2);
        expect(sampleFieldLine?.split('full-grid row 55')).toHaveLength(2);

        const constant = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'light',
            field: { ...SAMPLE_FIELD, range: { min: 2.3, max: 2.3, constant: true } }
        });
        expect(constant.texts.join('\n')).toContain('constant 2.3 T');

        const widgetMetadata = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'dark',
            field: {
                ...SAMPLE_FIELD,
                quantity: '|B|',
                surface: { levelIndex: 55, arrayIndex: 2, s: 0.5612244897959183, label: 'Level 3 · s = 0.5612 · row 55' }
            }
        });
        const widgetFieldLine = widgetMetadata.texts.find((line) => line.startsWith('Magnetic field'));
        expect(widgetFieldLine).toBe('Magnetic field: |B| · Level 3 · s = 0.5612 · row 55');
        expect(widgetFieldLine?.split('Level 3')).toHaveLength(2);
        expect(widgetFieldLine?.split('s = 0.5612')).toHaveLength(2);
        expect(widgetFieldLine?.split('row 55')).toHaveLength(2);
        const interpolationLine = widgetMetadata.texts.find((line) => line.startsWith('Field interpolation'));
        expect(interpolationLine).toBe('Field interpolation: linear half-grid · Fixed scale range: 1.95 to 2.71 T');
        expect(interpolationLine?.split('linear half-grid')).toHaveLength(2);
        expect(interpolationLine?.split('T')).toHaveLength(2);
        const widgetSvg = renderWoutFigureSvg(widgetMetadata);
        expect((widgetSvg.match(/Magnetic field: \|B\|/g) ?? []).length).toBe(1);
        expect(widgetSvg).not.toContain('Magnetic field: |B| (T)');
        expect(widgetSvg).not.toContain('Unit: T');
        expect(widgetSvg).not.toContain('row 55 · s = 0.5612 · Level');
        expect(widgetSvg).not.toContain('row 55 · s = 0.5612 · row');
        expect(widgetSvg).toContain('3D interior magnetic field surface');

        // Updated active field metadata is used verbatim with no stale surface label.
        const updatedSurface = {
            levelIndex: 24,
            arrayIndex: 1,
            s: 0.24489795918367346,
            label: 'Level 2 · s = 0.2449 · row 24'
        };
        const updated = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'dark',
            field: {
                ...SAMPLE_FIELD,
                quantity: '|B|',
                surface: updatedSurface
            }
        });
        const updatedText = updated.texts.join('\n');
        expect(updatedText).toContain('Magnetic field: |B| · Level 2 · s = 0.2449 · row 24');
        expect(updatedText).not.toContain('Level 3 · s = 0.5612 · row 55');
        const updatedSvg = renderWoutFigureSvg(updated);
        expect(updatedSvg).toContain('Level 2 · s = 0.2449 · row 24');
        expect(updatedSvg).not.toContain('Level 3 · s = 0.5612 · row 55');
        expect(formatWoutFigureFieldSurface(updatedSurface)).toBe('Level 2 · s = 0.2449 · row 24');
        expect(formatWoutFigureFieldSurface({ levelIndex: 55, arrayIndex: 2, s: 0.5612244897959183, label: '' })).toBe(
            'Level 3 · s = 0.5612 · full-grid row 55'
        );
        expect(formatWoutFigureFieldQuantity('|B|')).toBe('Magnetic field: |B|');
        expect(formatWoutFigureFieldQuantity('Magnetic field magnitude |B|')).toBe('Magnetic field magnitude |B|');
        expect(formatWoutFigureFieldQuantity('')).toBe('Magnetic field');
    });

    it('shows diagnostic and residual warnings and wraps missing-profile reasons', () => {
        const snapshot = figureSnapshot({
            ierFlag: 2,
            warnings: [
                'Stored VMEC residuals exceed reported tolerance ftolv=1e-08 (fsq=1e-04); geometry is diagnostic.',
                'ier_flag=2 duplicate diagnostic wording',
                'Optional full-grid iotaf profile unavailable'
            ],
            profiles: { s: Array.from({ length: 99 }, (_value, index) => index / 98) }
        });
        expect(getWoutFigureDiagnostics(snapshot).diagnosticWarning).toMatch(/ierFlag=2/);
        const layout = buildWoutFigure({
            sourceBasename: 'wout_nonconverged.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark'
        });
        const allText = layout.texts.join('\n');
        expect(allText).toContain('VMEC status ierFlag=2');
        expect(allText).toContain('Stored VMEC residuals exceed reported tolerance');
        expect(allText).toContain('Optional full-grid iotaf profile unavailable');
        expect(layout.diagnostics.warnings).toHaveLength(2);
        expect(layout.diagnostics.warnings.some((warning) => /ier_flag/i.test(warning))).toBe(false);
        expect(layout.profileVisibility).toEqual([
            { key: 'iotaf', available: false, reason: 'Unavailable in this file' },
            { key: 'presf', available: false, reason: 'Unavailable in this file' }
        ]);
        const presfSummary = layout.profileSummaries.find((summary) => summary.key === 'presf');
        expect(presfSummary?.available).toBe(false);
        expect(presfSummary?.reason).toBe('Unavailable in this file');
        // Contour paths only (no available profile curves).
        const curves = layout.primitives.filter((primitive) => primitive.kind === 'path' && primitive.strokeWidth === 3);
        expect(curves).toHaveLength(0);
        assertLayoutPrimitivesWrapped(layout);

        const malformed = figureSnapshot({
            warnings: ['Stored VMEC residuals exceed tolerance'],
            ierFlag: null,
            profiles: { s: [0, 0.5, 1], iotaf: [0.7, 0.8] }
        });
        const malformedLayout = buildWoutFigure({
            sourceBasename: 'wout_missing.nc',
            snapshot: malformed,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'light'
        });
        const malformedText = malformedLayout.texts.join('\n');
        expect(malformedText).toContain('VMEC status is unknown (ierFlag unavailable)');
        expect(malformedText).toContain('Unavailable in this file (profile length does not match the radius grid)');
        assertLayoutPrimitivesWrapped(malformedLayout);
    });

    it('grows height for wrapped attribution and long source names, and fails beyond the pixel budget', () => {
        const snapshot = figureSnapshot();
        const normal = buildWoutFigure({
            sourceBasename: 'wout.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark'
        });
        expect(normal.height).toBeGreaterThanOrEqual(WOUT_FIGURE_BASE_HEIGHT);

        const longName = `equilibrium-${'very-long-segment-'.repeat(24)}final.nc`;
        const long = buildWoutFigure({
            sourceBasename: longName,
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark'
        });
        expect(long.height).toBeGreaterThan(normal.height);
        expect(long.height).toBeLessThanOrEqual(WOUT_FIGURE_MAX_HEIGHT);
        expect(long.texts.join('').replace(/\s+/g, '')).toContain(longName.replace(/\s+/g, ''));
        expect(long.texts.join('\n')).not.toContain('…');
        assertLayoutPrimitivesWrapped(long);

        const warnings = Array.from(
            { length: 140 },
            (_value, index) => `Diagnostic warning ${index + 1}: ${'equilibrium detail '.repeat(24)}`
        );
        expect(() =>
            buildWoutFigure({
                sourceBasename: 'wout.nc',
                snapshot: figureSnapshot({ warnings }),
                selectedStep: 0,
                selectedLevel: 0,
                theme: 'dark'
            })
        ).toThrowError(WoutFigureLayoutError);
        try {
            buildWoutFigure({
                sourceBasename: 'wout.nc',
                snapshot: figureSnapshot({ warnings }),
                selectedStep: 0,
                selectedLevel: 0,
                theme: 'dark'
            });
        } catch (error) {
            expect(error).toBeInstanceOf(WoutFigureLayoutError);
            if (error instanceof WoutFigureLayoutError) {
                expect(error.code).toBe('pixel-budget');
                expect(error.message).toMatch(/6000 px budget/i);
                expect(error.message).toMatch(/Shorten the source filename or warning text/i);
            }
        }

        expect(() =>
            buildWoutFigure({
                sourceBasename: 'wout.nc',
                snapshot: figureSnapshot({
                    warnings: [`A long warning: ${'attribution text '.repeat(35)}`]
                }),
                selectedStep: 0,
                selectedLevel: 0,
                theme: 'dark',
                maxHeight: WOUT_FIGURE_BASE_HEIGHT
            })
        ).toThrowError(/1600 px budget/i);

        expect(() =>
            buildWoutFigure({
                sourceBasename: 'wout.nc',
                snapshot: figureSnapshot({ levels: [] }),
                selectedStep: 0,
                selectedLevel: 0,
                theme: 'dark'
            })
        ).toThrowError(WoutFigureLayoutError);
    });

    it('keeps compact and wide simulated dock captures in the same fixed figure geometry', () => {
        const snapshot = figureSnapshot();
        const sceneBox = { x: 100, y: 300, width: 1300, height: 900 };
        const compact = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark',
            sceneImageSize: { width: 640, height: 480 }
        });
        const wide = buildWoutFigure({
            sourceBasename: 'wout_three_period.nc',
            snapshot,
            selectedStep: 0,
            selectedLevel: 0,
            theme: 'dark',
            sceneImageSize: { width: 1600, height: 700 }
        });
        expect(compact.width).toBe(wide.width);
        expect(compact.height).toBe(wide.height);
        for (const layout of [compact, wide]) {
            const image = layout.boxes.sceneImage;
            const box = layout.boxes.sceneBox;
            expect(image.x).toBeGreaterThanOrEqual(box.x - 1e-9);
            expect(image.y).toBeGreaterThanOrEqual(box.y - 1e-9);
            expect(image.x + image.width).toBeLessThanOrEqual(box.x + box.width + 1e-9);
            expect(image.y + image.height).toBeLessThanOrEqual(box.y + box.height + 1e-9);
            const primitive = layout.primitives.find((entry) => entry.kind === 'image');
            expect(primitive?.kind).toBe('image');
            if (primitive?.kind === 'image') {
                expect(primitive.fit).toBe('contain');
                expect(primitive.bounds).toEqual(image);
            }
        }
        expect(compact.boxes.sceneImage.width / compact.boxes.sceneImage.height).toBeCloseTo(4 / 3, 4);
        expect(wide.boxes.sceneImage.width / wide.boxes.sceneImage.height).toBeCloseTo(16 / 7, 4);
        // capture sizes respect each viewport aspect without overflowing the scene box
        expect(computeWoutFigureCaptureSize(sceneBox, 4 / 3).height).toBeLessThanOrEqual(sceneBox.height);
        expect(computeWoutFigureCaptureSize(sceneBox, 16 / 7).width).toBeLessThanOrEqual(sceneBox.width);
    });

    it('exports pure SVG text and paths without DOM and escapes XML', () => {
        const snapshot = figureSnapshot({
            ierFlag: 0,
            warnings: ['Residual <tolerance & "quoted" check>']
        });
        const layout = buildWoutFigure({
            sourceBasename: 'wout_<three>&period.nc',
            snapshot,
            selectedStep: 18,
            selectedLevel: 2,
            theme: 'light',
            field: SAMPLE_FIELD
        });
        const svg = renderWoutFigureSvg(layout, 'data:image/png;base64,AAAA');
        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(svg).toContain(`width="${WOUT_FIGURE_WIDTH}"`);
        expect(svg).toContain(`height="${layout.height}"`);
        expect(svg).toContain('<path ');
        expect(svg).toContain('<image ');
        expect(svg).toContain('preserveAspectRatio="none"');
        expect(svg).toContain('data:image/png;base64,AAAA');
        expect(svg).toContain('VMEC equilibrium — wout_&lt;three&gt;&amp;period.nc');
        expect(svg).toContain('Residual &lt;tolerance &amp; &quot;quoted&quot; check&gt;');
        expect(svg).toContain('Symbols: ι rotational transform (dimensionless)');
        expect(svg).not.toContain('NaN');
        expect(svg).not.toContain('undefined');
        const withoutImage = renderWoutFigureSvg(layout);
        expect(withoutImage).toContain('data-wout-scene-frame="true"');
        expect(withoutImage).not.toContain('<image ');
    });
});

describe('WOUT figure filename and export guard', () => {
    it('builds sanitized collision-safe filenames with source, step, angle, nfp and .png', () => {
        const now = new Date(2027, 0, 2, 3, 4, 5);
        const first = buildWoutFigureFilename({
            sourceBasename: '../secret/wout_unsafe name;.nc',
            selectedStep: 18,
            angleDegrees: 18,
            nfp: 5,
            now
        });
        expect(first).toMatch(/^wout_unsafe_name_\.nc-step18-18deg-nfp5-20270102-030405\.png$/);
        expect(first).not.toContain('/');
        expect(first).not.toContain('\\');
        expect(first).not.toContain('..');
        expect(first).not.toMatch(/[<>:"|?*]/);
        expect(first.endsWith('.png')).toBe(true);

        const existing = new Set([first]);
        const second = buildWoutFigureFilename({
            sourceBasename: '../secret/wout_unsafe name;.nc',
            selectedStep: 18,
            angleDegrees: 18,
            nfp: 5,
            now,
            existing
        });
        expect(second).toBe(first.replace(/\.png$/, '-2.png'));
        existing.add(second);
        const third = buildWoutFigureFilename({
            sourceBasename: 'wout_unsafe name;.nc',
            selectedStep: 18,
            angleDegrees: 18,
            nfp: 5,
            now,
            existing,
            discriminator: 'field/<v3>'
        });
        expect(third).toContain('-field_v3-');
        expect(third).not.toContain('/');
        expect(third.endsWith('-2.png')).toBe(false);

        expect(formatWoutFigureAngleToken(0)).toBe('0deg');
        expect(formatWoutFigureAngleToken(-0)).toBe('0deg');
        expect(formatWoutFigureAngleToken(1.67)).toBe('1p67deg');
        expect(formatWoutFigureAngleToken(Number.NaN)).toBe('0deg');
        expect(sanitizeWoutFigureFilenamePart('../../..')).toBe('wout');
        expect(sanitizeWoutFigureFilenamePart('a/b\\c:d*e?.nc', 12)).not.toMatch(/[/\\:*?]/);
    });

    it('freezes export identity and refuses stale, disposed, context-loss and invalidated states', () => {
        const identity = sampleIdentity();
        const guard = createWoutFigureExportGuard(identity);
        // Mutating the caller's object must not alter the frozen guard snapshot.
        (identity as { selectedStep: number }).selectedStep = 99;
        expect(guard.identity.selectedStep).toBe(18);
        const current = sampleIdentity();
        expect(guard.verify(current, { disposed: false, contextLost: false })).toEqual({ ok: true });
        expect(compareWoutFigureIdentity(guard.identity, cloneWoutFigureIdentity(current))).toBeUndefined();

        const cases: Array<[Partial<WoutFigureIdentitySnapshot>, string]> = [
            [{ sourceGeneration: 5 }, 'source-generation'],
            [{ sourcePath: '/workspace/other.nc' }, 'reload'],
            [{ rendererRevision: 13 }, 'renderer-revision'],
            [{ selectedStep: 19 }, 'step'],
            [{ selectedLevel: 1, selectedLevelIndex: 24, selectedLevelS: 0.24489795918367346 }, 'level'],
            [
                {
                    camera: {
                        ...current.camera,
                        position: [8.5, 5, 9]
                    }
                },
                'camera'
            ],
            [
                {
                    clip: {
                        ...current.clip,
                        X: { enabled: true, fraction: 0.5, invert: false }
                    }
                },
                'clip'
            ],
            [{ theme: 'light' }, 'theme'],
            [{ viewKey: '{"shading":"wireframe"}' }, 'view-change'],
            [
                {
                    profileVisibility: [
                        { key: 'iotaf', available: false, reason: 'missing' },
                        { key: 'presf', available: true }
                    ]
                },
                'profile-visibility'
            ],
            [{ field: SAMPLE_FIELD }, 'field']
        ];
        for (const [patch, expectedReason] of cases) {
            const changed = sampleIdentity(patch);
            expect(compareWoutFigureIdentity(guard.identity, changed)).toBe(expectedReason);
            const verification = guard.verify(changed, { disposed: false, contextLost: false });
            expect(verification.ok).toBe(false);
            expect(verification.reason).toBe(expectedReason);
            expect(verification.message).toBeTruthy();
        }

        const disposed = guard.verify(current, { disposed: true, contextLost: false });
        expect(disposed).toMatchObject({ ok: false, reason: 'disposed' });
        expect(disposed.message).toMatch(/closed/i);
        const lost = guard.verify(current, { disposed: false, contextLost: true });
        expect(lost).toMatchObject({ ok: false, reason: 'context-loss' });
        expect(lost.message).toMatch(/context/i);

        // Explicit invalidation refuses even the unchanged identity (no download).
        guard.reject('export-invalidation');
        expect(guard.isCancelled()).toBe(true);
        expect(guard.getCancellationReason()).toBe('export-invalidation');
        const afterInvalidation = guard.verify(current, { disposed: false, contextLost: false });
        expect(afterInvalidation.ok).toBe(false);
        expect(afterInvalidation.reason).toBe('export-invalidation');
        expect(afterInvalidation.message).toMatch(/changed during/i);

        // Field metadata comparison covers surface, interpolation, scale and digest.
        const fieldGuard = createWoutFigureExportGuard(sampleIdentity({ field: SAMPLE_FIELD }));
        expect(
            fieldGuard.verify(sampleIdentity({ field: { ...SAMPLE_FIELD, range: { min: 1.9, max: 2.7, constant: false } } }), {
                disposed: false,
                contextLost: false
            }).reason
        ).toBe('field');
        expect(
            fieldGuard.verify(sampleIdentity({ field: { ...SAMPLE_FIELD, digest: 'different' } }), {
                disposed: false,
                contextLost: false
            }).reason
        ).toBe('field');
        for (const changedField of [
            { ...SAMPLE_FIELD, quantity: '|B|' },
            { ...SAMPLE_FIELD, interpolation: 'linear half grid' },
            { ...SAMPLE_FIELD, surface: { ...SAMPLE_FIELD.surface, label: 'Row 55 interior' } },
            { ...SAMPLE_FIELD, surface: { ...SAMPLE_FIELD.surface, levelIndex: 56 } },
            { ...SAMPLE_FIELD, range: { min: 2.3, max: 2.3, constant: true } }
        ]) {
            expect(
                fieldGuard.verify(sampleIdentity({ field: changedField }), {
                    disposed: false,
                    contextLost: false
                }).reason
            ).toBe('field');
        }
        expect(describeWoutFigureGuardReason('camera')).toMatch(/camera moved/i);
        expect(describeWoutFigureGuardReason('blank-frame')).toMatch(/blank/i);
        expect(describeWoutFigureGuardReason('allocation-failed')).toMatch(/allocate/i);
    });

    it('rejects missing, invalid or blank captured scene frames', () => {
        const good = {
            dataUrl: `data:image/png;base64,${'A'.repeat(128)}`,
            width: 640,
            height: 480,
            pixelWidth: 640,
            pixelHeight: 480,
            nonBlank: true,
            sample: { distinctColors: 8, luminanceRange: 90 }
        };
        expect(validateWoutFigureSceneFrame(good)).toEqual({ ok: true });
        expect(validateWoutFigureSceneFrame(undefined).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, dataUrl: '' }).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, dataUrl: 'data:image/jpeg;base64,AAAA' }).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, dataUrl: 'data:image/png;base64,AAAA' }).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, width: 0 }).reason).toBe('scene-error');
        expect(validateWoutFigureSceneFrame({ ...good, nonBlank: false }).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, sample: { distinctColors: 1, luminanceRange: 0 } }).reason).toBe('blank-frame');
        expect(validateWoutFigureSceneFrame({ ...good, sample: { distinctColors: 3, luminanceRange: 0.5 } }).reason).toBe('blank-frame');
        const samplingFailure = validateWoutFigureSceneFrame({ ...good, samplingError: 'sample context unavailable' });
        expect(samplingFailure.ok).toBe(false);
        expect(samplingFailure.reason).toBe('blank-frame');
        expect(samplingFailure.message).toMatch(/could not be inspected|blank pixels/i);

        expect(summarizeWoutFigureScenePixels(new Uint8ClampedArray(0))).toEqual({
            nonBlank: false,
            sample: { distinctColors: 0, luminanceRange: 0 }
        });
        expect(summarizeWoutFigureScenePixels(new Uint8ClampedArray([10, 20, 30, 255, 10, 20, 30, 255]))).toEqual({
            nonBlank: false,
            sample: { distinctColors: 1, luminanceRange: 0 }
        });
        const variedPixels = summarizeWoutFigureScenePixels(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]));
        expect(variedPixels.nonBlank).toBe(true);
        expect(variedPixels.sample.distinctColors).toBe(2);
        expect(variedPixels.sample.luminanceRange).toBeGreaterThan(1);
        expect(validateWoutFigureSceneFrame({ ...good, ...variedPixels }).ok).toBe(true);
    });
});
