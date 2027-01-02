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
 * Native equilibrium viewer for symmetric VMEC `wout*.nc` files.
 *
 * The source NetCDF URI owns the tab identity, title and reloads. Each load
 * runs through the typed backend `loadWout` bridge, validates the bounded v1
 * snapshot, reads the backend-owned derivative VTP through the shared bounded
 * native VTK reader, parses it explicitly and installs only the current
 * generation. The angle controls, R–Z contours and full-grid profiles
 * use the loaded snapshot without further backend calls.
 * A closed boundary ring under `dataGroup` follows the selected physical
 * azimuth and is excluded from dataset picking as a derived overlay.
 */

import * as React from 'react';
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell, Message } from '@theia/core/lib/browser';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { getThemeMode } from '@theia/core/lib/common/theme';
import URI from '@theia/core/lib/common/uri';
import { ViewBadge } from 'nuke-essentials/lib/theme/browser/components';
import { NukeCoreService } from 'nuke-core/lib/common';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import {
    ViewerExportMenuExtraActionsContext,
    type ViewerActionCapabilities,
    type ViewerExportMenuExtraAction
} from '../plugins/openmc/widgets/viewer-export-menu';
import { parseNativeVtk, readVtkText } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { WOUT_ANGLES_PER_PERIOD, decodeWoutSnapshot } from '../../common/wout-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';
import type { WoutField } from '../../common/wout-field-protocol';
import type { ScreenshotOptions } from '../viewer-core/canvas-screenshot';
import type { ViewerContextMenuItem } from '../viewer-core/viewer-context-menu';
import { resolveViewerShadingFlags } from '../viewer-core/shading-mode';
import {
    WOUT_PLAYBACK_SPEEDS,
    createWoutPlaybackController,
    shouldPauseWoutPlaybackForContextLoss,
    shouldPauseWoutPlaybackForShellActivity,
    shouldPauseWoutPlaybackForVisibility,
    woutAngleAnnouncementSemantics,
    woutPlaybackMotionPreferenceChanged,
    type WoutPlaybackChange,
    type WoutPlaybackController,
    type WoutPlaybackPauseReason,
    type WoutPlaybackSpeed
} from './wout-playback';
import {
    buildWoutFigure,
    buildWoutFigureFilename,
    computeWoutFigureCaptureSize,
    createWoutFigureExportGuard,
    describeWoutFigureGuardReason,
    getWoutFigureProfileVisibility,
    summarizeWoutFigureScenePixels,
    validateWoutFigureSceneFrame,
    WoutFigureLayoutError,
    type WoutFigureExportGuard,
    type WoutFigureFieldMetadata,
    type WoutFigureGuardReason,
    type WoutFigureIdentitySnapshot,
    type WoutFigureLayout,
    type WoutFigureTheme
} from './wout-figure';
import { buildWoutFieldSurface, computeWoutFieldRange, sampleWoutFieldColor, type WoutFieldRange } from './wout-field-surface';
import {
    boundWoutFieldErrorMessage,
    buildWoutFieldLegend,
    createWoutFieldLoader,
    isWoutBoundaryDerivedClipCap,
    planWoutContextRestore,
    shouldSuppressWoutBoundaryClipCaps,
    woutFieldSelectValue,
    woutFieldSurfaceLevels,
    type WoutFieldLegend,
    type WoutFieldLoader,
    type WoutFieldLoaderState
} from './wout-field-view';
import {
    WoutLoadTracker,
    buildWoutChartLayout,
    buildWoutMarkerIndices,
    buildWoutMarkerPositions,
    buildWoutProfilePlot,
    clampWoutStep,
    formatWoutDegrees,
    formatWoutNumber,
    formatWoutTick,
    getWoutProfileSeries,
    sampleWoutSection,
    snapWoutStep,
    woutAngleDegrees,
    woutContourPath,
    woutFixedExtents,
    woutSectionTableRows
} from './wout-viewer-model';
import type { WoutChartLayout, WoutProfileKey } from './wout-viewer-model';
import './wout-viewer.css';

const LEVEL_DASH_PATTERNS = ['', '7 4', '2 3', '8 3 2 3'] as const;
const LEVEL_COLORS = [
    'var(--wout-contour-1, var(--theia-charts-blue, #4aa8ff))',
    'var(--wout-contour-2, var(--theia-charts-orange, #ff9f43))',
    'var(--wout-contour-3, var(--theia-charts-green, #5bd68a))',
    'var(--wout-contour-4, var(--theia-charts-purple, #c38bff))'
] as const;

interface WoutPlaybackControlsProps {
    readonly playing: boolean;
    readonly speed: WoutPlaybackSpeed;
    readonly loop: boolean;
    readonly reducedMotion: boolean;
    readonly announcement: string;
    readonly onPlay: () => void;
    readonly onPause: () => void;
    readonly onSpeedChange: (speed: WoutPlaybackSpeed) => void;
    readonly onLoopChange: (loop: boolean) => void;
}

interface WoutAngleControlsProps {
    readonly periodDeg: number;
    readonly anglesPerPeriod: number;
    readonly selectedStep: number;
    readonly onChangeStep: (step: number) => void;
    readonly onManualInteraction: () => void;
    readonly playback: WoutPlaybackControlsProps;
}

function WoutPlaybackControls(props: WoutPlaybackControlsProps): React.ReactElement {
    const { playing, speed, loop, reducedMotion, announcement, onPlay, onPause, onSpeedChange, onLoopChange } = props;
    return (
        <div className="wout-playback-row">
            <span className="wout-field-label wout-playback-label">Spatial section sweep</span>
            <div
                className="wout-playback-controls"
                role="group"
                aria-label={
                    reducedMotion ? 'Spatial section sweep controls (reduced motion: explicit Play)' : 'Spatial section sweep controls'
                }
            >
                <button type="button" className="wout-playback-button wout-playback-play" onClick={onPlay}>
                    Play section
                </button>
                <button type="button" className="wout-playback-button wout-playback-pause" onClick={onPause}>
                    Pause
                </button>
                <div className="wout-playback-speeds" role="group" aria-label="Sweep speed">
                    {WOUT_PLAYBACK_SPEEDS.map((option) => (
                        <button
                            type="button"
                            key={option}
                            className={`wout-playback-speed wout-playback-speed-${String(option).replace('.', '-')}`}
                            aria-pressed={speed === option}
                            onClick={() => onSpeedChange(option)}
                        >
                            {`${option}×`}
                        </button>
                    ))}
                </div>
                <label className="wout-playback-loop">
                    <input
                        type="checkbox"
                        className="wout-playback-loop-input"
                        checked={loop}
                        onChange={(event) => onLoopChange(event.target.checked)}
                    />
                    <span>Loop</span>
                </label>
                <span className="wout-playback-state">{playing ? 'Playing' : 'Paused'}</span>
            </div>
            <span className="wout-playback-announcement wout-announcement" role="status" aria-live="polite" aria-atomic="true">
                {announcement}
            </span>
        </div>
    );
}

function WoutAngleControls(props: WoutAngleControlsProps): React.ReactElement {
    const { periodDeg, anglesPerPeriod, selectedStep, onChangeStep, onManualInteraction, playback } = props;
    const angleDegrees = woutAngleDegrees(selectedStep, periodDeg, anglesPerPeriod);
    const stepDegrees = anglesPerPeriod > 0 ? periodDeg / anglesPerPeriod : 1;
    const [draft, setDraft] = React.useState<string | undefined>(undefined);

    React.useEffect(() => {
        setDraft(undefined);
    }, [selectedStep]);

    const commitDraft = (): void => {
        if (draft === undefined) {
            return;
        }
        const trimmed = draft.trim();
        const snapped = trimmed.length > 0 ? snapWoutStep(Number(trimmed), periodDeg, anglesPerPeriod) : undefined;
        if (snapped !== undefined) {
            onChangeStep(snapped);
        }
        setDraft(undefined);
    };

    const handleSliderKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
        const max = Math.floor(anglesPerPeriod);
        let next: number | undefined;
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            next = clampWoutStep(selectedStep + 1, anglesPerPeriod);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            next = clampWoutStep(selectedStep - 1, anglesPerPeriod);
        } else if (event.key === 'Home') {
            next = 0;
        } else if (event.key === 'End') {
            next = max;
        } else if (event.key === 'PageUp') {
            next = clampWoutStep(selectedStep + 6, anglesPerPeriod);
        } else if (event.key === 'PageDown') {
            next = clampWoutStep(selectedStep - 6, anglesPerPeriod);
        }
        if (next !== undefined) {
            event.preventDefault();
            onChangeStep(next);
        }
    };

    const displayValue = draft ?? formatWoutDegrees(angleDegrees);
    const angleAnnouncement = woutAngleAnnouncementSemantics(playback.playing);
    return (
        <section className="wout-section-controls" aria-label="Section angle and boundary marker">
            <div className="wout-angle-row">
                <span className="wout-field-label">Toroidal angle φ</span>
                <input
                    className="wout-angle-slider"
                    type="range"
                    aria-label="Section angle"
                    aria-valuetext={`${formatWoutDegrees(angleDegrees)} degrees`}
                    aria-valuenow={angleDegrees}
                    aria-valuemin={0}
                    aria-valuemax={periodDeg}
                    min={0}
                    max={periodDeg}
                    step={stepDegrees}
                    value={angleDegrees}
                    onPointerDown={onManualInteraction}
                    onChange={(event) => {
                        const snapped = snapWoutStep(Number(event.target.value), periodDeg, anglesPerPeriod);
                        if (snapped !== undefined) {
                            onChangeStep(snapped);
                        }
                    }}
                    onKeyDown={handleSliderKeyDown}
                />

                <label className="wout-angle-field-number">
                    <input
                        className="wout-angle-number"
                        type="number"
                        aria-label="Section angle in degrees"
                        min={0}
                        max={periodDeg}
                        step={stepDegrees}
                        value={displayValue}
                        onFocus={onManualInteraction}
                        onChange={(event) => setDraft(event.target.value)}
                        onBlur={commitDraft}
                        onKeyDown={(event) => {
                            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                                event.preventDefault();
                                setDraft(undefined);
                                onChangeStep(clampWoutStep(selectedStep + (event.key === 'ArrowUp' ? 1 : -1), anglesPerPeriod));
                            } else if (event.key === 'Enter') {
                                event.preventDefault();
                                commitDraft();
                            } else if (event.key === 'Escape') {
                                event.preventDefault();
                                event.stopPropagation();
                                setDraft(undefined);
                            }
                        }}
                    />
                    <span aria-hidden="true">°</span>
                </label>
                <div className="wout-angle-stops" role="group" aria-label="Field period shortcuts">
                    {[0, 1, 2, 3, 4].map((quarter) => {
                        const step = (quarter * anglesPerPeriod) / 4;
                        const degrees = formatWoutDegrees(woutAngleDegrees(step, periodDeg, anglesPerPeriod));
                        return (
                            <button type="button" key={quarter} aria-pressed={step === selectedStep} onClick={() => onChangeStep(step)}>
                                {degrees}°
                            </button>
                        );
                    })}
                </div>
            </div>
            <WoutPlaybackControls {...playback} />
            <span
                className="wout-announcement"
                role={angleAnnouncement.role}
                aria-live={angleAnnouncement.ariaLive}
                aria-atomic={angleAnnouncement.ariaAtomic ? true : undefined}
            >
                {`Section ${formatWoutDegrees(angleDegrees)} degrees`}
            </span>
        </section>
    );
}

/**
 * Memoized profile chart: props include the shared snapshot reference, profile
 * key and selected-level row only. Playback sweep steps never enter these
 * props, so a step change skips this subtree instead of rebuilding charts.
 */
const WoutProfileSection = React.memo(function WoutProfileSection(props: {
    readonly snapshot: WoutSnapshot;
    readonly profileKey: WoutProfileKey;
    readonly row: number;
}): React.ReactElement {
    const { snapshot, profileKey, row } = props;
    const series = React.useMemo(() => getWoutProfileSeries(snapshot, profileKey), [snapshot, profileKey]);
    const plot = React.useMemo(() => buildWoutProfilePlot(series), [series]);
    const [expanded, setExpanded] = React.useState(false);
    const point = plot?.points[row];
    const color = profileKey === 'iotaf' ? LEVEL_COLORS[0] : LEVEL_COLORS[3];
    return (
        <section className={`wout-profile-section wout-profile-${profileKey}`} aria-label={series.label}>
            <h3>
                <span>
                    {series.label} ({series.symbol}) <span className="wout-profile-unit">{series.unit}</span>
                </span>
                {point && <strong>{formatWoutNumber(point.value, 6)}</strong>}
            </h3>
            {plot && point ? (
                <>
                    <svg
                        className="wout-profile-chart"
                        viewBox={`0 0 ${plot.width} ${plot.height}`}
                        role="img"
                        aria-label={`${series.label} versus normalized toroidal flux s. At s = ${point.s}, ${point.value} ${series.unit}`}
                    >
                        {plot.yTicks.map((tick) => {
                            const y = plot.plotTop + plot.plotHeight * ((plot.max - tick) / (plot.max - plot.min));
                            return (
                                <g key={tick}>
                                    <line
                                        className="wout-chart-grid"
                                        x1={plot.plotLeft}
                                        x2={plot.plotLeft + plot.plotWidth}
                                        y1={y}
                                        y2={y}
                                    />
                                    <text className="wout-chart-tick-label" x={plot.plotLeft - 8} y={y + 4} textAnchor="end">
                                        {formatWoutNumber(tick, 5)}
                                    </text>
                                </g>
                            );
                        })}
                        <path
                            className="wout-chart-axis"
                            fill="none"
                            d={`M${plot.plotLeft} ${plot.plotTop}v${plot.plotHeight}h${plot.plotWidth}`}
                        />
                        {plot.xTicks.map((tick) => (
                            <text
                                key={tick}
                                className="wout-chart-tick-label"
                                x={plot.plotLeft + tick * plot.plotWidth}
                                y={plot.height - 6}
                                textAnchor="middle"
                            >
                                {formatWoutTick(tick, 0.5)}
                            </text>
                        ))}
                        <text className="wout-axis-label" x={plot.width - 3} y={plot.height - 6} textAnchor="end">
                            s
                        </text>
                        <line
                            stroke={color}
                            strokeDasharray="3 3"
                            x1={point.x}
                            x2={point.x}
                            y1={plot.plotTop}
                            y2={plot.plotTop + plot.plotHeight}
                        />
                        <path
                            className="wout-profile-curve"
                            d={plot.path}
                            fill="none"
                            stroke={color}
                            strokeWidth="2"
                            strokeLinejoin="round"
                            strokeLinecap="round"
                        />
                        <circle className="wout-sample" cx={point.x} cy={point.y} r={4.5} fill={color} />
                    </svg>
                    <details className="wout-profile-details" onToggle={(event) => setExpanded(event.currentTarget.open)}>
                        <summary>{`${series.label} values (${series.s.length})`}</summary>
                        {expanded && (
                            <div className="wout-table-scroll">
                                <table className="wout-profile-table">
                                    <thead>
                                        <tr>
                                            <th scope="col">s</th>
                                            <th scope="col">{`${series.symbol} (${series.unit})`}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {series.s.map((s, index) => (
                                            <tr key={index} aria-current={row === index}>
                                                <td>{s}</td>
                                                <td>{series.values[index]}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </details>
                </>
            ) : (
                <p className="wout-profile-unavailable">{series.reason ?? 'Unavailable in this file'}</p>
            )}
        </section>
    );
});

interface WoutSidePanelProps {
    readonly sourceName: string;
    readonly snapshot: WoutSnapshot;
    readonly layout: WoutChartLayout;
    readonly selectedStep: number;
    readonly selectedLevel: number;
    readonly onLevelChange: (level: number) => void;
    readonly fieldState: WoutFieldLoaderState;
    readonly fieldLegend: WoutFieldLegend | undefined;
    readonly fieldRenderError: string | undefined;
    readonly onFieldSurfaceChange: (value: string) => void;
}

function WoutSidePanel(props: WoutSidePanelProps): React.ReactElement {
    const { sourceName, snapshot, layout, selectedStep, onLevelChange, fieldState, fieldLegend, fieldRenderError, onFieldSurfaceChange } =
        props;
    const selectedLevel = Math.min(Math.max(0, props.selectedLevel), Math.max(0, snapshot.levels.length - 1));
    const section = sampleWoutSection(snapshot, selectedStep);
    const rows = woutSectionTableRows(section);
    const level = section.levels[selectedLevel] ?? section.levels[0];
    const sample = level.points[0];
    const selectedFlux = formatWoutNumber(level.level.s);
    const fieldLevels = woutFieldSurfaceLevels(snapshot);
    const selectedFieldValue =
        fieldRenderError !== undefined &&
        fieldState.selectedLevelIndex !== undefined &&
        fieldLevels.some((level) => level.levelIndex === fieldState.selectedLevelIndex)
            ? String(fieldState.selectedLevelIndex)
            : woutFieldSelectValue(fieldState, fieldLevels);
    const fieldError = fieldRenderError ?? fieldState.error;
    const fieldSurfaceLevelIndex = fieldLegend?.surface.levelIndex;
    const diagnosticWarning =
        snapshot.ierFlag === null
            ? 'VMEC status is unknown (ierFlag unavailable): geometry is diagnostic only; convergence is not established.'
            : snapshot.ierFlag !== 0
              ? `VMEC status ierFlag=${snapshot.ierFlag}: nonconverged or unknown status; geometry is diagnostic only.`
              : undefined;
    const visibleWarnings = snapshot.warnings.filter((warning) => !(diagnosticWarning !== undefined && /\bier[_ ]?flag\b/i.test(warning)));
    const periodLabel = `${snapshot.nfp} field ${snapshot.nfp === 1 ? 'period' : 'periods'}`;
    const levelLabel = `${snapshot.levels.length} levels`;

    return (
        <div className="wout-panel">
            <header className="wout-panel-header">
                <span className="wout-source-name">{sourceName}</span>
                <span className="wout-status" role="status">{`${periodLabel} · ${levelLabel}`}</span>
            </header>

            {diagnosticWarning && (
                <div className="wout-warning wout-warning-diagnostic" role="alert">
                    {diagnosticWarning}
                </div>
            )}
            {visibleWarnings.map((warning, index) => {
                const diagnostic = /residual|tolerance|converged|diagnostic|ier[_ ]?flag/i.test(warning);
                return (
                    <div key={`wout-warning-${index}`} className="wout-warning" role={diagnostic ? 'alert' : 'status'}>
                        {warning}
                    </div>
                );
            })}

            <section className="wout-field-controls" aria-label="Magnetic field surface">
                <label className="wout-field-control">
                    <span className="wout-field-label">Field surface</span>
                    <select
                        className="wout-field-select"
                        aria-label="Field surface"
                        value={selectedFieldValue}
                        disabled={fieldLevels.length === 0}
                        aria-busy={fieldState.status === 'loading' ? 'true' : undefined}
                        onChange={(event) => onFieldSurfaceChange(event.target.value)}
                    >
                        <option value="boundary">Boundary</option>
                        {fieldLevels.map((surface) => (
                            <option key={surface.levelIndex} value={String(surface.levelIndex)}>
                                {surface.optionLabel}
                            </option>
                        ))}
                    </select>
                </label>
                {fieldState.status === 'loading' && (
                    <p className="wout-field-status" role="status" aria-live="polite">
                        Loading interior field magnitudes…
                    </p>
                )}
                {fieldError && (
                    <p className="wout-field-status wout-field-error" role="alert">
                        {boundWoutFieldErrorMessage(fieldError)}
                    </p>
                )}
            </section>

            <section className="wout-contour-panel" aria-label="R–Z cross-section contours">
                <h2>
                    R–Z cross-section <span className="wout-section-label">Section {formatWoutDegrees(section.angleDegrees)}°</span>
                    {fieldLegend && <span className="wout-field-cut-label">{fieldLegend.selectedSurfaceLabel}</span>}
                </h2>
                <svg
                    className="wout-contour-chart"
                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                    role="img"
                    aria-label={`R–Z cross-section contours at section ${formatWoutDegrees(section.angleDegrees)} degrees`}
                >
                    <rect
                        className="wout-chart-plot-bg"
                        x={layout.plotLeft}
                        y={layout.plotTop}
                        width={layout.plotWidth}
                        height={layout.plotHeight}
                    />
                    {layout.rTicks.map((value) => (
                        <line
                            key={`r-grid-${value}`}
                            className="wout-chart-grid"
                            x1={layout.xFor(value)}
                            x2={layout.xFor(value)}
                            y1={layout.plotTop}
                            y2={layout.plotTop + layout.plotHeight}
                        />
                    ))}
                    {layout.zTicks.map((value) => (
                        <line
                            key={`z-grid-${value}`}
                            className="wout-chart-grid"
                            x1={layout.plotLeft}
                            x2={layout.plotLeft + layout.plotWidth}
                            y1={layout.yFor(value)}
                            y2={layout.yFor(value)}
                        />
                    ))}
                    {section.levels.map((levelSection, index) => {
                        const fieldSurface = fieldSurfaceLevelIndex !== undefined && levelSection.levelIndex === fieldSurfaceLevelIndex;
                        return (
                            <path
                                key={`contour-${levelSection.levelIndex}-${index}`}
                                className={`wout-contour-curve${fieldSurface ? ' wout-contour-field-surface' : ''}`}
                                data-level={levelSection.levelIndex}
                                data-field-surface={fieldSurface ? 'true' : undefined}
                                d={woutContourPath(levelSection.points, layout)}
                                fill="none"
                                stroke={LEVEL_COLORS[index % LEVEL_COLORS.length]}
                                strokeWidth={fieldSurface ? 4 : index === selectedLevel ? 2.8 : 1.7}
                                onClick={() => onLevelChange(index)}
                                strokeDasharray={LEVEL_DASH_PATTERNS[index % LEVEL_DASH_PATTERNS.length] || undefined}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                            />
                        );
                    })}
                    <circle
                        className="wout-sample"
                        cx={layout.xFor(sample.r)}
                        cy={layout.yFor(sample.z)}
                        fill={LEVEL_COLORS[selectedLevel]}
                        r={4.5}
                    />
                    <line
                        className="wout-chart-axis"
                        x1={layout.plotLeft}
                        y1={layout.plotTop}
                        x2={layout.plotLeft}
                        y2={layout.plotTop + layout.plotHeight}
                    />
                    <line
                        className="wout-chart-axis"
                        x1={layout.plotLeft}
                        y1={layout.plotTop + layout.plotHeight}
                        x2={layout.plotLeft + layout.plotWidth}
                        y2={layout.plotTop + layout.plotHeight}
                    />
                    {layout.rTicks.map((value) => (
                        <g key={`r-tick-${value}`}>
                            <line
                                className="wout-chart-tick"
                                x1={layout.xFor(value)}
                                x2={layout.xFor(value)}
                                y1={layout.plotTop + layout.plotHeight}
                                y2={layout.plotTop + layout.plotHeight + 4}
                            />
                            <text
                                className="wout-chart-tick-label"
                                x={layout.xFor(value)}
                                y={layout.plotTop + layout.plotHeight + 18}
                                textAnchor="middle"
                            >
                                {formatWoutTick(value, layout.rTickStep)}
                            </text>
                        </g>
                    ))}
                    {layout.zTicks.map((value) => (
                        <g key={`z-tick-${value}`}>
                            <line
                                className="wout-chart-tick"
                                x1={layout.plotLeft - 4}
                                x2={layout.plotLeft}
                                y1={layout.yFor(value)}
                                y2={layout.yFor(value)}
                            />
                            <text className="wout-chart-tick-label" x={layout.plotLeft - 8} y={layout.yFor(value) + 4} textAnchor="end">
                                {formatWoutTick(value, layout.zTickStep)}
                            </text>
                        </g>
                    ))}
                    <text className="wout-axis-label" x={layout.plotLeft + layout.plotWidth / 2} y={layout.height - 6} textAnchor="middle">
                        R (m)
                    </text>
                    <text
                        className="wout-axis-label"
                        x={layout.plotLeft - 46}
                        y={layout.plotTop + layout.plotHeight / 2}
                        textAnchor="middle"
                        transform={`rotate(-90 ${layout.plotLeft - 46} ${layout.plotTop + layout.plotHeight / 2})`}
                    >
                        Z (m)
                    </text>
                </svg>

                {fieldLegend && (
                    <section className="wout-field-legend" aria-label="Interior magnetic field legend">
                        <div className="wout-field-surface-label">{fieldLegend.selectedSurfaceLabel}</div>
                        <div
                            className="wout-field-gradient"
                            role="img"
                            aria-label={`Viridis color scale from ${fieldLegend.minLabel} to ${fieldLegend.maxLabel}`}
                            style={{ background: fieldLegend.gradient }}
                        />
                        <div className="wout-field-range" role="group" aria-label={fieldLegend.rangeLabel}>
                            <span className="wout-field-range-min">{fieldLegend.minLabel}</span>
                            <span className="wout-field-range-max">{fieldLegend.maxLabel}</span>
                        </div>
                        <div className="wout-field-meta">
                            Interpolation: {fieldLegend.interpolationLabel} · Unit: {fieldLegend.unit}
                        </div>
                        {fieldLegend.constantNote && <div className="wout-field-constant">{fieldLegend.constantNote}</div>}
                    </section>
                )}

                <ul className="wout-level-list" aria-label="Radial levels">
                    {section.levels.map((levelSection, index) => (
                        <li key={`level-${levelSection.levelIndex}-${index}`}>
                            <button
                                type="button"
                                className="wout-level-button"
                                aria-pressed={index === selectedLevel}
                                onClick={() => onLevelChange(index)}
                            >
                                <svg className="wout-level-swatch" width="26" height="10" aria-hidden="true">
                                    <line
                                        x1="0"
                                        y1="5"
                                        x2="26"
                                        y2="5"
                                        stroke={LEVEL_COLORS[index % LEVEL_COLORS.length]}
                                        strokeWidth="2"
                                        strokeDasharray={LEVEL_DASH_PATTERNS[index % LEVEL_DASH_PATTERNS.length] || undefined}
                                    />
                                </svg>
                                <span>{`Level ${index + 1} · s = ${formatWoutNumber(levelSection.level.s)}`}</span>
                            </button>
                        </li>
                    ))}
                </ul>

                <div className="wout-level-readout" role="group" aria-label={`Level ${selectedLevel + 1} sample, s = ${selectedFlux}`}>
                    <span>θ = 0°</span>
                    <span>R = {formatWoutNumber(sample.r)} m</span>
                    <span>Z = {formatWoutNumber(sample.z)} m</span>
                </div>
                <details className="wout-coordinates-details">
                    <summary>Section coordinates</summary>
                    <div className="wout-table-scroll">
                        <table className="wout-coordinates-table">
                            <thead>
                                <tr>
                                    <th scope="col">Level</th>
                                    <th scope="col">s</th>
                                    <th scope="col">θ (°)</th>
                                    <th scope="col">R (m)</th>
                                    <th scope="col">Z (m)</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row) => (
                                    <tr
                                        key={`coord-${row.levelIndex}-${row.thetaDegrees}`}
                                        aria-current={row.levelIndex === level.levelIndex}
                                    >
                                        <td>{row.levelNumber}</td>
                                        <td>{formatWoutNumber(row.s)}</td>
                                        <td>{row.thetaDegrees}</td>
                                        <td>{formatWoutNumber(row.r)}</td>
                                        <td>{formatWoutNumber(row.z)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </details>
            </section>

            <section className="wout-profiles" aria-label="Equilibrium profiles">
                <h2>
                    Radial profiles <span>s = {selectedFlux}</span>
                </h2>
                <p>Normalized toroidal flux s</p>
                <WoutProfileSection snapshot={snapshot} profileKey="iotaf" row={level.levelIndex} />
                <WoutProfileSection snapshot={snapshot} profileKey="presf" row={level.levelIndex} />
            </section>
        </div>
    );
}

class WoutFigureExportError extends Error {
    readonly reason: WoutFigureGuardReason;

    constructor(reason: WoutFigureGuardReason, message: string) {
        super(message);
        this.name = 'WoutFigureExportError';
        this.reason = reason;
    }
}

function nextWoutAnimationFrame(): Promise<void> {
    return new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => resolve());
        } else {
            resolve();
        }
    });
}

function loadWoutFigureImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () =>
            reject(
                new WoutFigureExportError(
                    'scene-error',
                    'Could not decode the captured 3D scene image; adjust the view and retry the figure export.'
                )
            );
        image.src = dataUrl;
    });
}

function sampleWoutFigureSceneImage(image: HTMLImageElement): {
    readonly nonBlank: boolean;
    readonly sample?: { readonly distinctColors: number; readonly luminanceRange: number };
    readonly samplingError?: string;
} {
    let canvas: HTMLCanvasElement | undefined;
    try {
        canvas = document.createElement('canvas');
        canvas.width = 96;
        canvas.height = 72;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) {
            return { nonBlank: false, samplingError: 'The 2D sample context is unavailable.' };
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        return summarizeWoutFigureScenePixels(data);
    } catch {
        return { nonBlank: false, samplingError: 'The captured scene pixels could not be sampled.' };
    } finally {
        if (canvas) {
            canvas.width = 1;
            canvas.height = 1;
        }
    }
}

function canvasToWoutFigurePng(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        try {
            canvas.toBlob((blob) => {
                if (!blob || blob.size <= 0) {
                    reject(
                        new WoutFigureExportError(
                            'allocation-failed',
                            'Could not encode the equilibrium figure PNG; close other large views or lower the display resolution and retry.'
                        )
                    );
                    return;
                }
                resolve(blob);
            }, 'image/png');
        } catch {
            reject(
                new WoutFigureExportError(
                    'allocation-failed',
                    'Could not encode the equilibrium figure PNG; close other large views or lower the display resolution and retry.'
                )
            );
        }
    });
}

function drawWoutFigurePrimitives(context: CanvasRenderingContext2D, layout: WoutFigureLayout, sceneImage: HTMLImageElement): void {
    context.save();
    context.textBaseline = 'alphabetic';
    for (const primitive of layout.primitives) {
        switch (primitive.kind) {
            case 'rect': {
                context.setLineDash([]);
                if (primitive.fill !== undefined) {
                    context.fillStyle = primitive.fill;
                    context.fillRect(primitive.x, primitive.y, primitive.width, primitive.height);
                }
                if (primitive.stroke !== undefined) {
                    context.strokeStyle = primitive.stroke;
                    context.lineWidth = primitive.strokeWidth ?? 1;
                    context.strokeRect(primitive.x, primitive.y, primitive.width, primitive.height);
                }
                break;
            }
            case 'line': {
                context.strokeStyle = primitive.stroke;
                context.lineWidth = primitive.strokeWidth;
                context.setLineDash(primitive.dash !== undefined ? primitive.dash.split(' ').map(Number) : []);
                context.beginPath();
                context.moveTo(primitive.x1, primitive.y1);
                context.lineTo(primitive.x2, primitive.y2);
                context.stroke();
                break;
            }
            case 'circle': {
                context.setLineDash([]);
                context.beginPath();
                context.arc(primitive.cx, primitive.cy, primitive.r, 0, Math.PI * 2);
                if (primitive.fill !== undefined) {
                    context.fillStyle = primitive.fill;
                    context.fill();
                }
                if (primitive.stroke !== undefined) {
                    context.strokeStyle = primitive.stroke;
                    context.lineWidth = primitive.strokeWidth ?? 1;
                    context.stroke();
                }
                break;
            }
            case 'path': {
                if (typeof Path2D === 'undefined') {
                    break;
                }
                const path = new Path2D(primitive.d);
                if (primitive.fill !== undefined) {
                    context.fillStyle = primitive.fill;
                    context.fill(path);
                }
                if (primitive.stroke !== undefined) {
                    context.strokeStyle = primitive.stroke;
                    context.lineWidth = primitive.strokeWidth ?? 1;
                    context.setLineDash(primitive.dash !== undefined ? primitive.dash.split(' ').map(Number) : []);
                    context.lineJoin = 'round';
                    context.lineCap = 'round';
                    context.stroke(path);
                }
                break;
            }
            case 'text': {
                context.fillStyle = primitive.fill;
                context.font = `${primitive.fontWeight} ${primitive.fontSize}px ${primitive.fontFamily === 'mono' ? 'monospace' : 'sans-serif'}`;
                context.textAlign = primitive.anchor === 'middle' ? 'center' : primitive.anchor === 'end' ? 'right' : 'left';
                context.setLineDash([]);
                context.fillText(primitive.text, primitive.x, primitive.y);
                break;
            }
            case 'image': {
                context.setLineDash([]);
                context.drawImage(sceneImage, primitive.x, primitive.y, primitive.width, primitive.height);
                break;
            }
        }
    }
    context.restore();
}

function boundWoutFigureMessage(message: string): string {
    const singleLine = message.replace(/\s+/g, ' ').trim();
    return singleLine.length > 360 ? singleLine.slice(0, 360) : singleLine;
}

@injectable()
export class WoutViewerWidget extends NativeVtkViewerWidget {
    static override readonly ID = 'wout-viewer-widget';
    static override readonly LABEL = 'Equilibrium Viewer';

    protected sourceUri: URI | undefined;
    protected snapshot: WoutSnapshot | undefined;
    protected chartLayout: WoutChartLayout | undefined;
    protected selectedStep = 0;
    protected selectedLevel = 0;
    @inject(NukeCoreService)
    protected readonly nukeCoreService!: NukeCoreService;
    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;
    @inject(ThemeService)
    protected readonly themeService!: ThemeService;

    protected readonly loadTracker = new WoutLoadTracker();
    protected playback!: WoutPlaybackController;
    protected playbackAnnouncement = 'Sweep paused.';
    protected figureExportBusy = false;
    protected figureExportMessage: { readonly kind: 'status' | 'error'; readonly text: string } | undefined;
    protected figureExportGuard: WoutFigureExportGuard | undefined;
    protected fieldLoader!: WoutFieldLoader;
    protected fieldState!: WoutFieldLoaderState;
    protected fieldRenderError: string | undefined;
    protected woutRenderRevision = 0;
    protected woutContextLost = false;
    private figureExportToken = 0;
    private readonly usedFigureFilenames = new Set<string>();
    private fieldSurfaceMesh: THREE.Mesh | undefined;
    private readonly hiddenBoundaryMaterials = new Map<THREE.Material, boolean>();
    private renderedFieldKey: string | undefined;
    private fieldViewSuspended = false;
    private documentVisibilityListener: (() => void) | undefined;
    private windowBlurListener: (() => void) | undefined;
    private contextLostListener: ((event: Event) => void) | undefined;
    private contextRestoredListener: (() => void) | undefined;
    private contextRestoreFrame: number | undefined;
    private reducedMotionQuery: MediaQueryList | undefined;
    protected override solidColor = '#289fa8';
    protected markerGroup: THREE.Group | undefined;
    protected markerGeometry: LineSegmentsGeometry | undefined;

    @postConstruct()
    protected override init(): void {
        super.init();
        this.id = WoutViewerWidget.ID;
        this.title.label = WoutViewerWidget.LABEL;
        this.title.iconClass = codicon('graph-line');
        this.title.closable = true;
        this.addClass('wout-viewer-widget');
        this.playback = createWoutPlaybackController({
            stepCount: WOUT_ANGLES_PER_PERIOD,
            nfp: 1,
            reducedMotion: this.prefersReducedMotion(),
            onChange: (change) => this.handleWoutPlaybackChange(change)
        });
        this.fieldLoader = createWoutFieldLoader({
            loadField: (sourcePath, artifactBasename) => this.visualizerBackend.loadWoutField(sourcePath, artifactBasename),
            onChange: (state) => this.handleWoutFieldStateChange(state)
        });
        this.fieldState = this.fieldLoader.getState();
        this.toDispose.push(
            this.nukeCoreService.onEnvironmentChanged(() => {
                this.invalidateForEnvironmentChange();
            })
        );
        this.toDispose.push(this.shell.onDidChangeActiveWidget(() => this.handleWoutShellActivityChange()));
        this.toDispose.push(this.shell.onDidChangeCurrentWidget(() => this.handleWoutShellActivityChange()));
        this.toDispose.push(
            this.themeService.onDidColorThemeChange(() => {
                this.woutRenderRevision++;
                this.invalidateWoutFigureExport('theme');
                if (!this.isDisposed) {
                    this.update();
                }
            })
        );
        this.toDispose.push(
            this.onDidChangeViewerSettings(() => {
                this.woutRenderRevision++;
                this.invalidateWoutFigureExport('view-change');
            })
        );
        this.attachReducedMotionPreferenceListener();
    }

    protected prefersReducedMotion(): boolean {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return false;
        }
        try {
            return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch {
            return false;
        }
    }

    private attachReducedMotionPreferenceListener(): void {
        if (this.reducedMotionQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return;
        }
        let query: MediaQueryList;
        try {
            query = window.matchMedia('(prefers-reduced-motion: reduce)');
        } catch {
            return;
        }
        const listener = (event: MediaQueryListEvent): void => {
            const current = this.playback?.getState().reducedMotion ?? false;
            if (woutPlaybackMotionPreferenceChanged(current, event.matches)) {
                this.playback?.setReducedMotion(event.matches);
            }
        };
        if (typeof query.addEventListener === 'function') {
            query.addEventListener('change', listener);
            this.toDispose.push({ dispose: () => query.removeEventListener('change', listener) });
        } else if (typeof query.addListener === 'function') {
            query.addListener(listener);
            this.toDispose.push({ dispose: () => query.removeListener(listener) });
        }
        this.reducedMotionQuery = query;
    }

    private attachWoutPlaybackActivityListeners(): void {
        if (typeof document !== 'undefined' && !this.documentVisibilityListener) {
            const listener = (): void => {
                if (shouldPauseWoutPlaybackForVisibility(document.hidden, document.visibilityState)) {
                    this.pauseWoutPlayback('hidden');
                }
            };
            document.addEventListener('visibilitychange', listener);
            this.documentVisibilityListener = listener;
        }
        if (typeof window !== 'undefined' && !this.windowBlurListener) {
            const listener = (): void => {
                this.pauseWoutPlayback('inactive');
            };
            window.addEventListener('blur', listener);
            this.windowBlurListener = listener;
        }
        if (!this.contextLostListener) {
            const listener = (event: Event): void => {
                if (!shouldPauseWoutPlaybackForContextLoss(event.type)) {
                    return;
                }
                this.cancelWoutContextRestoreRepaint();
                this.woutContextLost = true;
                this.woutRenderRevision++;
                this.pauseWoutPlayback('context-loss');
                this.invalidateWoutFigureExport('context-loss');
            };
            this.node.addEventListener('webglcontextlost', listener, true);
            this.contextLostListener = listener;
        }
        if (!this.contextRestoredListener) {
            const listener = (): void => {
                this.woutContextLost = false;
                this.woutRenderRevision++;
                this.scheduleWoutContextRestoreRepaint();
            };
            this.node.addEventListener('webglcontextrestored', listener, true);
            this.contextRestoredListener = listener;
        }
    }

    private cancelWoutContextRestoreRepaint(): void {
        if (this.contextRestoreFrame !== undefined) {
            if (typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(this.contextRestoreFrame);
            }
            this.contextRestoreFrame = undefined;
        }
    }

    private scheduleWoutContextRestoreRepaint(): void {
        this.cancelWoutContextRestoreRepaint();
        const repaint = (): void => {
            this.contextRestoreFrame = undefined;
            this.performWoutContextRestoreRepaint();
        };
        if (typeof requestAnimationFrame === 'function') {
            this.contextRestoreFrame = requestAnimationFrame(repaint);
        } else {
            repaint();
        }
    }

    protected refreshWoutFieldRendererState(): void {
        const mesh = this.fieldSurfaceMesh;
        if (!mesh) {
            return;
        }
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) {
            material.needsUpdate = true;
        }
    }

    protected performWoutContextRestoreRepaint(): void {
        const plan = planWoutContextRestore({
            disposed: this.isDisposed,
            hasDataGroup: this.dataGroup !== undefined,
            hasFieldSurface: this.isWoutFieldSurfaceActive()
        });
        if (plan.repaint === 'none') {
            return;
        }
        if (plan.repaint === 'update') {
            this.update();
            return;
        }
        if (plan.refreshFieldRenderer) {
            this.refreshWoutFieldRendererState();
        }
        this.reapplyClip();
    }

    private detachWoutPlaybackActivityListeners(): void {
        this.cancelWoutContextRestoreRepaint();
        if (this.documentVisibilityListener) {
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', this.documentVisibilityListener);
            }
            this.documentVisibilityListener = undefined;
        }
        if (this.windowBlurListener) {
            if (typeof window !== 'undefined') {
                window.removeEventListener('blur', this.windowBlurListener);
            }
            this.windowBlurListener = undefined;
        }
        if (this.contextLostListener) {
            this.node.removeEventListener('webglcontextlost', this.contextLostListener, true);
            this.contextLostListener = undefined;
        }
        if (this.contextRestoredListener) {
            this.node.removeEventListener('webglcontextrestored', this.contextRestoredListener, true);
            this.contextRestoredListener = undefined;
        }
    }

    protected handleWoutShellActivityChange(): void {
        if (this.isDisposed) {
            return;
        }
        queueMicrotask(() => {
            if (this.isDisposed || !this.isAttached) {
                return;
            }
            const active = this.shell.activeWidget === this;
            const current = this.shell.currentWidget === this;
            if (shouldPauseWoutPlaybackForShellActivity(active, current)) {
                this.pauseWoutPlayback('inactive');
            }
        });
    }

    protected handleWoutPlaybackChange(change: WoutPlaybackChange): void {
        if (this.isDisposed) {
            return;
        }
        if (change.message !== undefined) {
            this.playbackAnnouncement = change.message;
        }
        if (change.stepChanged) {
            const previousStep = this.selectedStep;
            this.setWoutStep(change.state.step);
            if (this.selectedStep === previousStep && change.message !== undefined) {
                this.update();
            }
            return;
        }
        if (change.kind !== 'step') {
            this.update();
        }
    }

    protected pauseWoutPlayback(reason: WoutPlaybackPauseReason): void {
        this.playback?.pause(reason);
    }

    protected pauseWoutPlaybackForExport(): void {
        this.pauseWoutPlayback('export');
    }

    protected handleWoutManualStep(step: number): void {
        const snapshot = this.snapshot;
        if (!snapshot || this.isLoading || this.error) {
            return;
        }
        this.playback?.manualStep(clampWoutStep(step, snapshot.anglesPerPeriod));
    }

    protected handleWoutPlay(): void {
        if (!this.snapshot || this.isLoading || this.error) {
            return;
        }
        this.playback?.play();
    }

    protected handleWoutPause(): void {
        this.playback?.pause('user');
    }

    protected handleWoutSpeedChange(speed: WoutPlaybackSpeed): void {
        this.playback?.setSpeed(speed);
    }

    protected handleWoutLoopChange(loop: boolean): void {
        this.playback?.setLoop(loop);
    }

    protected handleWoutFieldSelection(value: string): void {
        if (this.isDisposed) {
            return;
        }
        if (value === 'boundary') {
            this.fieldLoader.boundary();
            return;
        }
        const levelIndex = Number(value);
        if (!Number.isInteger(levelIndex)) {
            return;
        }
        this.fieldLoader.load(levelIndex);
    }

    protected clearWoutFieldMesh(): void {
        const mesh = this.fieldSurfaceMesh;
        if (mesh) {
            mesh.removeFromParent();
            const geometry = mesh.geometry;
            const material = mesh.material;
            geometry?.dispose();
            if (Array.isArray(material)) {
                material.forEach((entry) => entry.dispose());
            } else {
                material?.dispose();
            }
        }
        this.fieldSurfaceMesh = undefined;
        this.renderedFieldKey = undefined;
    }

    protected hideBoundaryMaterials(): void {
        const group = this.dataGroup;
        if (!group) {
            return;
        }
        const hideMaterial = (material: THREE.Material | THREE.Material[]): void => {
            const entries = Array.isArray(material) ? material : [material];
            for (const entry of entries) {
                if (!entry || this.hiddenBoundaryMaterials.has(entry)) {
                    continue;
                }
                this.hiddenBoundaryMaterials.set(entry, entry.visible);
                entry.visible = false;
            }
        };
        group.traverse((child) => {
            if (!(child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Points)) {
                return;
            }
            if (child === this.fieldSurfaceMesh || child.userData?.['role'] === 'wout-field-surface') {
                return;
            }
            if (isWoutBoundaryDerivedClipCap(child)) {
                // Boundary-derived clip caps are dynamically rebuilt by the base
                // clip pipeline; the WOUT override below suppresses them while a
                // field surface is active and clears any existing cap group.
                return;
            }
            let ancestor: THREE.Object3D | null = child;
            while (ancestor) {
                if (ancestor === this.markerGroup) {
                    return;
                }
                ancestor = ancestor.parent;
            }
            const material = (child as THREE.Mesh).material;
            if (material) {
                hideMaterial(material);
            }
        });
    }

    protected restoreBoundaryGeometry(render: boolean): void {
        this.clearWoutFieldMesh();
        for (const [material, visible] of this.hiddenBoundaryMaterials) {
            material.visible = visible;
        }
        this.hiddenBoundaryMaterials.clear();
        if (render && this.dataGroup) {
            this.reapplyClip();
        }
    }

    protected resetWoutFieldPresentation(): void {
        this.clearWoutFieldMesh();
        for (const [material, visible] of this.hiddenBoundaryMaterials) {
            material.visible = visible;
        }
        this.hiddenBoundaryMaterials.clear();
        this.fieldRenderError = undefined;
    }

    protected invalidateWoutFieldCache(): void {
        this.fieldViewSuspended = true;
        try {
            this.fieldLoader?.invalidate();
        } finally {
            this.fieldViewSuspended = false;
        }
        this.fieldState = this.fieldLoader?.getState() ?? this.fieldState;
        this.resetWoutFieldPresentation();
    }

    protected isWoutFieldSurfaceActive(): boolean {
        return this.fieldSurfaceMesh !== undefined && this.dataGroup !== undefined && this.fieldSurfaceMesh.parent === this.dataGroup;
    }

    /**
     * Boundary triangle-soup clip caps would sit over the colored interior
     * field surface. Suppress them while the field surface replaces the outer
     * boundary; the base clip planes still clip the field mesh and returning to
     * Boundary rebuilds normal caps from the unchanged base clip state.
     */
    protected override rebuildClipCaps(planes: readonly THREE.Plane[]): void {
        if (shouldSuppressWoutBoundaryClipCaps(this.isWoutFieldSurfaceActive())) {
            this.clearClipCaps();
            return;
        }
        super.rebuildClipCaps(planes);
    }

    protected installWoutFieldSurface(
        snapshot: WoutSnapshot,
        field: WoutField,
        levelIndex: number,
        range: WoutFieldRange | undefined
    ): void {
        const group = this.dataGroup;
        if (!group) {
            return;
        }
        const sourceGeneration = this.loadTracker.currentGeneration;
        const key = `${sourceGeneration}:${levelIndex}:${field.digest}`;
        if (this.renderedFieldKey === key && this.fieldSurfaceMesh && this.fieldSurfaceMesh.parent === group) {
            return;
        }
        this.clearWoutFieldMesh();
        this.hideBoundaryMaterials();
        const resolvedRange = range ?? computeWoutFieldRange(field);
        const surface = buildWoutFieldSurface(snapshot, field, levelIndex);
        const colors = new Float32Array(surface.pointCount * 3);
        for (let index = 0; index < surface.pointCount; index++) {
            const [r, g, b] = sampleWoutFieldColor(surface.scalars[index], resolvedRange);
            colors[index * 3] = r;
            colors[index * 3 + 1] = g;
            colors[index * 3 + 2] = b;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.setIndex(new THREE.BufferAttribute(surface.indices, 1));
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        geometry.userData = { role: 'wout-field-surface' };
        const flags = resolveViewerShadingFlags(this.shading, this.opacity);
        const material = new THREE.MeshLambertMaterial({
            vertexColors: true,
            side: THREE.DoubleSide,
            transparent: flags.transparent,
            opacity: flags.opacity,
            depthWrite: flags.depthWrite,
            wireframe: flags.wireframe
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'wout-field-surface';
        mesh.userData = {
            role: 'wout-field-surface',
            levelIndex,
            digest: field.digest,
            sourceGeneration
        };
        mesh.visible = !flags.pointsOnly;
        group.add(mesh);
        this.fieldSurfaceMesh = mesh;
        this.renderedFieldKey = key;
        this.reapplyClip();
    }

    protected handleWoutFieldStateChange(state: WoutFieldLoaderState): void {
        this.fieldState = state;
        if (this.fieldViewSuspended) {
            return;
        }
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('field');
        if (state.status === 'ready' && state.field && state.selectedLevelIndex !== undefined) {
            const snapshot = this.snapshot;
            if (snapshot && state.source?.snapshot === snapshot) {
                const arrayIndex = snapshot.levels.findIndex((level) => level.index === state.selectedLevelIndex);
                if (arrayIndex >= 0 && arrayIndex !== this.selectedLevel) {
                    this.selectedLevel = arrayIndex;
                    this.invalidateWoutFigureExport('level');
                }
                try {
                    this.fieldRenderError = undefined;
                    this.installWoutFieldSurface(snapshot, state.field, state.selectedLevelIndex, state.range);
                } catch (error) {
                    this.fieldRenderError = boundWoutFieldErrorMessage(
                        error,
                        'Could not render the interior field surface; boundary geometry remains active.'
                    );
                    this.restoreBoundaryGeometry(true);
                }
            } else {
                this.restoreBoundaryGeometry(true);
            }
        } else {
            this.fieldRenderError = undefined;
            this.restoreBoundaryGeometry(true);
        }
        if (!this.isDisposed) {
            this.update();
        }
    }

    protected ensureWoutFieldSource(): void {
        const snapshot = this.snapshot;
        const sourceUri = this.sourceUri;
        if (!snapshot || !sourceUri || this.fieldViewSuspended) {
            return;
        }
        const current = this.fieldLoader.getState();
        if (
            current.source?.snapshot === snapshot &&
            current.source.sourceGeneration === this.loadTracker.currentGeneration &&
            current.source.sourcePath === sourceUri.path.toString()
        ) {
            return;
        }
        this.fieldViewSuspended = true;
        try {
            this.fieldLoader.setSource({
                sourcePath: sourceUri.path.toString(),
                snapshot,
                sourceGeneration: this.loadTracker.currentGeneration
            });
        } finally {
            this.fieldViewSuspended = false;
        }
        this.fieldState = this.fieldLoader.getState();
    }

    protected currentWoutFieldLegend(): WoutFieldLegend | undefined {
        const snapshot = this.snapshot;
        const field = this.fieldState.field;
        const levelIndex = this.fieldState.selectedLevelIndex;
        if (
            !snapshot ||
            !field ||
            this.fieldState.status !== 'ready' ||
            levelIndex === undefined ||
            this.fieldRenderError !== undefined ||
            !this.fieldSurfaceMesh
        ) {
            return undefined;
        }
        try {
            return buildWoutFieldLegend(snapshot, field, levelIndex);
        } catch {
            return undefined;
        }
    }

    protected currentWoutFigureTheme(): WoutFigureTheme {
        try {
            return getThemeMode(this.themeService.getCurrentTheme().type) === 'light' ? 'light' : 'dark';
        } catch {
            if (typeof document !== 'undefined' && document.body) {
                if (document.body.classList.contains('theia-light') || document.body.classList.contains('theia-hcLight')) {
                    return 'light';
                }
            }
            return 'dark';
        }
    }

    protected woutViewportAspect(): number {
        const canvas = this.node.querySelector('canvas');
        if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
            return canvas.clientWidth / canvas.clientHeight;
        }
        if (canvas && canvas.width > 0 && canvas.height > 0) {
            return canvas.width / canvas.height;
        }
        return 4 / 3;
    }

    /** Optional frozen field metadata for the active interior surface. */
    protected figureFieldMetadata(): WoutFigureFieldMetadata | undefined {
        const snapshot = this.snapshot;
        const field = this.fieldState.field;
        const levelIndex = this.fieldState.selectedLevelIndex;
        if (
            !snapshot ||
            !field ||
            this.fieldState.status !== 'ready' ||
            levelIndex === undefined ||
            this.fieldRenderError !== undefined ||
            !this.fieldSurfaceMesh
        ) {
            return undefined;
        }
        try {
            const legend = buildWoutFieldLegend(snapshot, field, levelIndex);
            return {
                quantity: legend.quantity,
                surface: {
                    levelIndex: legend.surface.levelIndex,
                    arrayIndex: legend.surface.arrayIndex,
                    s: legend.surface.s,
                    label: legend.surfaceLabel
                },
                interpolation: legend.interpolationLabel,
                unit: legend.unit,
                range: { min: legend.range.minT, max: legend.range.maxT, constant: legend.range.constant },
                digest: field.digest
            };
        } catch {
            return undefined;
        }
    }

    protected freezeWoutFigureIdentity(): WoutFigureIdentitySnapshot {
        const snapshot = this.snapshot;
        if (!snapshot) {
            throw new WoutFigureExportError('scene-error', describeWoutFigureGuardReason('scene-error'));
        }
        const viewerState = this.getViewerState();
        if (!viewerState) {
            throw new WoutFigureExportError(
                'scene-error',
                'The 3D camera is not ready for figure export; wait for the viewer to finish loading and retry.'
            );
        }
        const anglesPerPeriod = snapshot.anglesPerPeriod;
        const selectedStep = clampWoutStep(this.selectedStep, anglesPerPeriod);
        const selectedLevelArray = Math.min(Math.max(0, this.selectedLevel), snapshot.levels.length - 1);
        const level = snapshot.levels[selectedLevelArray];
        const section = sampleWoutSection(snapshot, selectedStep);
        const contourAngleDegrees = woutAngleDegrees(section.angleIndex, snapshot.periodDeg, anglesPerPeriod);
        const viewKey = JSON.stringify({ ...viewerState, camera: undefined, clip: undefined });
        return {
            sourcePath: this.sourceUri?.path.toString() ?? '',
            sourceBasename: this.sourceUri?.path.base ?? 'wout',
            sourceGeneration: this.loadTracker.currentGeneration,
            rendererRevision: this.woutRenderRevision,
            selectedStep,
            selectedLevel: selectedLevelArray,
            selectedLevelIndex: level.index,
            selectedLevelS: level.s,
            nfp: snapshot.nfp,
            anglesPerPeriod,
            sectionAngleDegrees: section.angleDegrees,
            physicalAzimuthDegrees: section.physicalAzimuthDegrees,
            contourAngleDegrees,
            theme: this.currentWoutFigureTheme(),
            camera: {
                position: [viewerState.camera.position[0], viewerState.camera.position[1], viewerState.camera.position[2]],
                target: [viewerState.camera.target[0], viewerState.camera.target[1], viewerState.camera.target[2]],
                up: [viewerState.camera.up[0], viewerState.camera.up[1], viewerState.camera.up[2]],
                orthographic: viewerState.camera.orthographic,
                fovDegrees: 45,
                aspect: this.woutViewportAspect()
            },
            clip: {
                X: { ...viewerState.clip.planes.X },
                Y: { ...viewerState.clip.planes.Y },
                Z: { ...viewerState.clip.planes.Z },
                caps: viewerState.clip.caps
            },
            viewKey,
            profileVisibility: getWoutFigureProfileVisibility(snapshot),
            field: this.figureFieldMetadata() ?? null
        };
    }

    protected invalidateWoutFigureExport(reason: WoutFigureGuardReason): void {
        this.figureExportGuard?.reject(reason);
    }

    /** Pause playback and export a solid-background composite equilibrium figure PNG. */
    async exportWoutFigure(): Promise<void> {
        if (this.figureExportBusy || this.isDisposed) {
            return;
        }
        const snapshot = this.snapshot;
        if (!snapshot || !this.model || this.isLoading || this.error) {
            return;
        }
        this.pauseWoutPlaybackForExport();
        const token = ++this.figureExportToken;
        this.figureExportBusy = true;
        this.figureExportMessage = { kind: 'status', text: 'Exporting equilibrium figure…' };
        this.update();
        let guard: WoutFigureExportGuard | undefined;
        let figureCanvas: HTMLCanvasElement | undefined;
        let sceneImage: HTMLImageElement | undefined;
        let objectUrl: string | undefined;
        try {
            const identity = this.freezeWoutFigureIdentity();
            guard = createWoutFigureExportGuard(identity);
            this.figureExportGuard = guard;
            const assertGuard = (): void => {
                if (!guard) {
                    throw new WoutFigureExportError('stale', describeWoutFigureGuardReason('stale'));
                }
                if (this.isDisposed || this.woutContextLost || guard.isCancelled()) {
                    const reason: WoutFigureGuardReason = this.isDisposed
                        ? 'disposed'
                        : this.woutContextLost
                          ? 'context-loss'
                          : (guard.getCancellationReason() ?? 'stale');
                    throw new WoutFigureExportError(reason, describeWoutFigureGuardReason(reason));
                }
                let current: WoutFigureIdentitySnapshot;
                try {
                    current = this.freezeWoutFigureIdentity();
                } catch (error) {
                    throw error instanceof WoutFigureExportError
                        ? error
                        : new WoutFigureExportError('scene-error', describeWoutFigureGuardReason('scene-error'));
                }
                const outcome = guard.verify(current, { disposed: false, contextLost: false });
                if (!outcome.ok) {
                    const reason = outcome.reason ?? 'stale';
                    throw new WoutFigureExportError(reason, outcome.message ?? describeWoutFigureGuardReason(reason));
                }
            };

            // Let the last paused section step paint before freezing and capturing.
            await nextWoutAnimationFrame();
            assertGuard();
            const provisional = buildWoutFigure({
                sourceBasename: identity.sourceBasename,
                snapshot,
                selectedStep: identity.selectedStep,
                selectedLevel: identity.selectedLevel,
                theme: identity.theme,
                ...(identity.field ? { field: identity.field } : {})
            });
            const captureSize = computeWoutFigureCaptureSize(provisional.boxes.sceneBox, identity.camera.aspect);
            const sceneCapture = this.captureSceneImageAtSize({
                width: captureSize.width,
                height: captureSize.height,
                pixelRatio: 1,
                background: provisional.colors.panel
            });
            if (!sceneCapture) {
                throw new WoutFigureExportError('scene-error', describeWoutFigureGuardReason('scene-error'));
            }
            assertGuard();
            const image = await loadWoutFigureImage(sceneCapture.dataUrl);
            sceneImage = image;
            assertGuard();
            const sceneSample = sampleWoutFigureSceneImage(image);
            const frameValidation = validateWoutFigureSceneFrame({
                ...sceneCapture,
                nonBlank: sceneSample.nonBlank,
                ...(sceneSample.sample ? { sample: sceneSample.sample } : {}),
                ...(sceneSample.samplingError ? { samplingError: sceneSample.samplingError } : {})
            });
            if (!frameValidation.ok) {
                const reason = frameValidation.reason ?? 'blank-frame';
                throw new WoutFigureExportError(reason, frameValidation.message ?? describeWoutFigureGuardReason(reason));
            }
            const figure = buildWoutFigure({
                sourceBasename: identity.sourceBasename,
                snapshot,
                selectedStep: identity.selectedStep,
                selectedLevel: identity.selectedLevel,
                theme: identity.theme,
                ...(identity.field ? { field: identity.field } : {}),
                sceneImageSize: { width: sceneCapture.pixelWidth, height: sceneCapture.pixelHeight }
            });
            try {
                figureCanvas = document.createElement('canvas');
                figureCanvas.width = figure.width;
                figureCanvas.height = figure.height;
            } catch {
                figureCanvas = undefined;
                throw new WoutFigureExportError('allocation-failed', describeWoutFigureGuardReason('allocation-failed'));
            }
            const context = figureCanvas.getContext('2d');
            if (!context) {
                throw new WoutFigureExportError('allocation-failed', describeWoutFigureGuardReason('allocation-failed'));
            }
            drawWoutFigurePrimitives(context, figure, image);
            assertGuard();
            const blob = await canvasToWoutFigurePng(figureCanvas);
            assertGuard();
            const filename = buildWoutFigureFilename({
                sourceBasename: identity.sourceBasename,
                selectedStep: identity.selectedStep,
                angleDegrees: identity.sectionAngleDegrees,
                nfp: identity.nfp,
                now: new Date(),
                existing: this.usedFigureFilenames
            });
            assertGuard();
            objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = filename;
            anchor.style.display = 'none';
            document.body.appendChild(anchor);
            try {
                anchor.click();
            } finally {
                anchor.remove();
            }
            this.usedFigureFilenames.add(filename);
            this.figureExportMessage = { kind: 'status', text: `Exported ${filename}` };
        } catch (error) {
            if (!this.isDisposed) {
                let message: string;
                if (error instanceof WoutFigureLayoutError) {
                    message = error.message;
                } else if (error instanceof WoutFigureExportError) {
                    message = error.message;
                } else {
                    const raw = error instanceof Error ? error.message : String(error);
                    message = raw.length > 0 ? `Equilibrium figure export failed: ${raw}` : 'Equilibrium figure export failed.';
                }
                const bounded = boundWoutFigureMessage(message);
                this.figureExportMessage = { kind: 'error', text: bounded };
                this.messageService.warn(bounded);
            }
        } finally {
            if (figureCanvas) {
                figureCanvas.width = 1;
                figureCanvas.height = 1;
            }
            if (sceneImage) {
                sceneImage.onload = null;
                sceneImage.onerror = null;
                sceneImage.src = '';
            }
            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
            }
            if (this.figureExportGuard === guard) {
                this.figureExportGuard = undefined;
            }
            if (token === this.figureExportToken) {
                this.figureExportBusy = false;
                if (!this.isDisposed) {
                    this.update();
                }
            }
        }
    }

    /**
     * A Python target switch invalidates pending work, geometry, profiles and
     * overlays together; the tab stays on the original source with Retry.
     */
    protected invalidateForEnvironmentChange(): void {
        if (!this.sourceUri) {
            return;
        }
        this.invalidateWoutFieldCache();
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('environment');
        const wasPlaying = this.playback?.getState().playing === true;
        this.playback?.pause('environment');
        this.playback?.reset({ stepCount: WOUT_ANGLES_PER_PERIOD, nfp: 1, step: 0, silent: true });
        this.playbackAnnouncement = wasPlaying ? 'Sweep paused: Python environment changed.' : 'Sweep paused.';
        const hadWork = this.isLoading || this.model !== undefined || this.snapshot !== undefined || this.error !== undefined;
        this.loadTracker.invalidate();
        if (!hadWork && !this.snapshot) {
            return;
        }
        this.snapshot = undefined;
        this.chartLayout = undefined;
        this.selectedStep = 0;
        this.selectedLevel = 0;
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        this.model = undefined;
        this.classified = undefined;
        this.voxelLayout = undefined;
        this.note = '';
        this.isLoading = false;
        this.statusMessage = '';
        this.error = 'Python environment changed. Reload to convert this equilibrium with the selected environment.';
        this.update();
    }

    /** Open/reload one source NetCDF file; the derivative VTP never owns identity. */
    async openSource(uri: URI): Promise<void> {
        if (this.isDisposed) {
            return;
        }
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('reload');
        this.figureExportMessage = undefined;
        const wasPlaying = this.playback?.getState().playing === true;
        this.playback?.pause('reload');
        this.playback?.reset({ stepCount: WOUT_ANGLES_PER_PERIOD, nfp: 1, step: 0, silent: true });
        this.playbackAnnouncement = wasPlaying ? 'Sweep paused for reload at section 0 degrees.' : 'Sweep paused.';
        const sourcePath = uri.path.toString();
        this.loadTracker.setSource(sourcePath);
        const token = this.loadTracker.start();
        if (!token) {
            return;
        }
        this.sourceUri = uri;
        this.fileUri = uri;
        this.setCameraLinkKey(sourcePath);
        this.title.label = `${WoutViewerWidget.LABEL}: ${uri.path.base}`;
        this.title.caption = sourcePath;
        this.snapshot = undefined;
        this.chartLayout = undefined;
        this.selectedStep = 0;
        this.selectedLevel = 0;
        this.error = undefined;
        this.isLoading = true;
        this.statusMessage = 'Preparing equilibrium…';
        this.note = '';
        this.model = undefined;
        this.classified = undefined;
        this.voxelLayout = undefined;
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        this.update();

        try {
            const rawSnapshot = await this.visualizerBackend.loadWout(sourcePath);
            if (!this.loadTracker.isCurrent(token) || this.isDisposed) {
                return;
            }
            const snapshot = decodeWoutSnapshot(rawSnapshot);
            if (!this.loadTracker.isCurrent(token) || this.isDisposed) {
                return;
            }
            const vtkUri = new URI(snapshot.vtkPath);
            const vtkText = await readVtkText(this.fileService, vtkUri);
            if (!this.loadTracker.isCurrent(token) || this.isDisposed) {
                return;
            }
            const model = await parseNativeVtk(vtkText, '.vtp');
            if (!this.loadTracker.isCurrent(token) || this.isDisposed) {
                return;
            }
            this.snapshot = snapshot;
            this.chartLayout = buildWoutChartLayout(woutFixedExtents(snapshot));
            this.selectedStep = 0;
            this.selectedLevel = 0;
            this.woutRenderRevision++;
            this.fieldViewSuspended = true;
            try {
                this.fieldLoader.setSource({
                    sourcePath,
                    snapshot,
                    sourceGeneration: this.loadTracker.currentGeneration
                });
            } finally {
                this.fieldViewSuspended = false;
            }
            this.fieldState = this.fieldLoader.getState();
            this.resetWoutFieldPresentation();
            this.playback?.reset({ stepCount: snapshot.anglesPerPeriod, nfp: snapshot.nfp, step: 0, silent: true });
            this.error = undefined;
            this.installVtkModel(model);
        } catch (error) {
            if (!this.loadTracker.isCurrent(token) || this.isDisposed) {
                return;
            }
            this.failWoutLoad(error);
        }
    }

    protected failWoutLoad(error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('reload');
        this.playback?.reset({ stepCount: WOUT_ANGLES_PER_PERIOD, nfp: 1, step: 0, silent: true });
        this.playbackAnnouncement = 'Sweep paused.';
        this.snapshot = undefined;
        this.chartLayout = undefined;
        this.selectedStep = 0;
        this.selectedLevel = 0;
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        this.model = undefined;
        this.classified = undefined;
        this.voxelLayout = undefined;
        this.note = '';
        this.isLoading = false;
        this.statusMessage = '';
        this.error = message || 'Equilibrium conversion failed.';
        this.update();
    }

    /** Retry reloads the original NetCDF source, never a derivative VTP. */
    protected override reloadDataset(): void {
        const source = this.sourceUri;
        if (source) {
            this.pauseWoutPlayback('reload');
            void this.openSource(source);
        }
    }

    protected setWoutStep(step: number): void {
        const snapshot = this.snapshot;
        if (!snapshot || this.isLoading || this.error) {
            return;
        }
        const next = clampWoutStep(step, snapshot.anglesPerPeriod);
        this.playback?.syncStep(next);
        if (next === this.selectedStep) {
            return;
        }
        this.selectedStep = next;
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('step');
        this.writeMarkerPositions(snapshot);
        this.reapplyClip();
        this.update();
    }

    protected setWoutLevel(level: number): void {
        const snapshot = this.snapshot;
        if (!snapshot) {
            return;
        }
        const max = Math.max(0, snapshot.levels.length - 1);
        const next = Number.isFinite(level) ? Math.min(max, Math.max(0, Math.round(level))) : 0;
        if (next === this.selectedLevel) {
            return;
        }
        this.selectedLevel = next;
        this.woutRenderRevision++;
        this.invalidateWoutFigureExport('level');
        this.update();
    }

    protected override onDataGroupRebuilt(): void {
        this.resetWoutFieldPresentation();
        this.ensureWoutFieldSource();
        this.rebuildWoutMarker();
        this.invalidateWoutFigureExport('view-change');
        const snapshot = this.snapshot;
        const state = this.fieldState;
        if (
            snapshot &&
            state.status === 'ready' &&
            state.field &&
            state.selectedLevelIndex !== undefined &&
            state.source?.snapshot === snapshot
        ) {
            try {
                this.fieldRenderError = undefined;
                this.installWoutFieldSurface(snapshot, state.field, state.selectedLevelIndex, state.range);
            } catch (error) {
                this.fieldRenderError = boundWoutFieldErrorMessage(
                    error,
                    'Could not render the interior field surface; boundary geometry remains active.'
                );
                this.restoreBoundaryGeometry(false);
            }
        }
        if (this.markerGroup && this.dataGroup) {
            this.reapplyClip();
        }
    }

    protected rebuildWoutMarker(): void {
        this.clearWoutMarker();
        const snapshot = this.snapshot;
        const dataGroup = this.dataGroup;
        if (!snapshot || !dataGroup) {
            return;
        }
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(new Float32Array(snapshot.thetaCount * 6));
        this.markerGeometry = geometry;
        this.writeMarkerPositions(snapshot);

        // Screen-space widths keep the physical cut visible at any zoom.
        const group = new THREE.Group();
        group.name = 'wout-section-marker';
        group.userData = { role: 'derived-overlay' };
        for (const [color, linewidth, order] of [
            [0x17313b, 4.5, 5],
            [0xffc44d, 2.5, 6]
        ]) {
            const material = new LineMaterial({ color, linewidth, transparent: true, depthTest: false, depthWrite: false });
            const line = new LineSegments2(geometry, material);
            line.userData = { role: 'derived-overlay' };
            line.renderOrder = order;
            line.frustumCulled = false;
            group.add(line);
        }
        dataGroup.add(group);
        this.markerGroup = group;
    }

    protected writeMarkerPositions(snapshot: WoutSnapshot): void {
        const geometry = this.markerGeometry;
        if (!geometry) return;
        const positions = buildWoutMarkerPositions(snapshot, this.selectedStep);
        const indices = buildWoutMarkerIndices(snapshot.thetaCount);
        const start = geometry.getAttribute('instanceStart');
        const end = geometry.getAttribute('instanceEnd');
        for (let i = 0; i < snapshot.thetaCount; i++) {
            const a = indices[2 * i] * 3;
            const b = indices[2 * i + 1] * 3;
            start.setXYZ(i, positions[a], positions[a + 1], positions[a + 2]);
            end.setXYZ(i, positions[b], positions[b + 1], positions[b + 2]);
        }
        start.needsUpdate = true;
        end.needsUpdate = true;
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
    }

    protected clearWoutMarker(): void {
        this.markerGroup?.removeFromParent();
        this.markerGroup?.children.forEach((line) => {
            if (line instanceof LineSegments2) line.material.dispose();
        });
        this.markerGeometry?.dispose();
        this.markerGroup = undefined;
        this.markerGeometry = undefined;
    }

    /** Dispose scene-owned geometry/material when the dataset is invalidated. */
    protected clearWoutDataGroup(): void {
        this.fieldViewSuspended = true;
        try {
            this.fieldLoader?.invalidate();
        } finally {
            this.fieldViewSuspended = false;
        }
        this.fieldState = this.fieldLoader?.getState() ?? this.fieldState;
        this.resetWoutFieldPresentation();
        this.clearClipCaps();
        const group = this.dataGroup;
        this.dataGroup = undefined;
        if (!group) {
            return;
        }
        group.parent?.remove(group);
        group.traverse((child) => {
            if (
                child instanceof THREE.Mesh ||
                child instanceof THREE.Points ||
                child instanceof THREE.Line ||
                child instanceof THREE.LineSegments
            ) {
                child.geometry?.dispose();
                const material = child.material as THREE.Material | THREE.Material[] | undefined;
                if (Array.isArray(material)) {
                    material.forEach((entry) => entry.dispose());
                } else {
                    material?.dispose();
                }
            }
        });
        group.clear();
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.ensureWoutFieldSource();
        this.attachWoutPlaybackActivityListeners();
    }

    protected override onBeforeDetach(msg: Message): void {
        this.invalidateWoutFigureExport('view-change');
        this.detachWoutPlaybackActivityListeners();
        this.pauseWoutPlayback('detach');
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        super.onBeforeDetach(msg);
    }

    protected override handleVisiblityChanged(isNowVisible: boolean): void {
        if (!isNowVisible) {
            this.pauseWoutPlayback('hidden');
            this.invalidateWoutFigureExport('view-change');
        }
        super.handleVisiblityChanged(isNowVisible);
    }

    override saveScreenshot(options: ScreenshotOptions = {}): void {
        this.pauseWoutPlaybackForExport();
        this.invalidateWoutFigureExport('export-invalidation');
        super.saveScreenshot(options);
    }

    override async copyScreenshot(options: ScreenshotOptions = {}): Promise<void> {
        this.pauseWoutPlaybackForExport();
        this.invalidateWoutFigureExport('export-invalidation');
        await super.copyScreenshot(options);
    }

    override async exportData(format: 'csv' | 'vtk'): Promise<void> {
        this.pauseWoutPlaybackForExport();
        this.invalidateWoutFigureExport('export-invalidation');
        await super.exportData(format);
    }

    override dispose(): void {
        this.figureExportToken++;
        this.figureExportBusy = false;
        this.figureExportGuard?.reject('disposed');
        this.figureExportGuard = undefined;
        this.fieldLoader?.dispose();
        this.playback?.dispose();
        this.detachWoutPlaybackActivityListeners();
        this.loadTracker.dispose();
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        this.snapshot = undefined;
        this.chartLayout = undefined;
        this.sourceUri = undefined;
        super.dispose();
    }

    /**
     * The derivative VTP is display-only: the source is not a VTK dataset
     * for inherited export/mesh commands and has no point/cell arrays.
     */
    protected override viewerActionCapabilities(): ViewerActionCapabilities {
        return {
            datasetExport: false,
            meshQuality: false,
            findData: false,
            probe: false,
            datasetInspector: false
        };
    }

    protected override describeModel(): string {
        const field = this.currentWoutFieldLegend();
        return field ? 'VMEC interior |B| · ' + field.surfaceLabel + '.' : 'VMEC plasma boundary.';
    }

    protected woutFigureExportActions(): readonly ViewerExportMenuExtraAction[] {
        const busy = this.figureExportBusy;
        const unavailable = busy || this.isLoading || !this.snapshot || !this.model || this.error !== undefined;
        return [
            {
                id: 'export-equilibrium-figure',
                label: 'Export equilibrium figure',
                busyLabel: 'Exporting equilibrium figure…',
                busy,
                disabled: unavailable,
                className: 'viewer-export-equilibrium-figure',
                onSelect: () => {
                    void this.exportWoutFigure();
                }
            }
        ];
    }

    protected override buildContextMenuItems(): ViewerContextMenuItem[] {
        const items = super.buildContextMenuItems();
        const busy = this.figureExportBusy;
        const action: ViewerContextMenuItem = {
            id: 'wout-export-figure',
            label: busy ? 'Exporting equilibrium figure…' : 'Export equilibrium figure',
            icon: 'codicon-graph-line',
            disabled: busy || this.isLoading || !this.snapshot || !this.model || this.error !== undefined
        };
        const screenshotIndex = items.findIndex((item) => item.id === 'screenshot');
        const next = [...items];
        next.splice(screenshotIndex >= 0 ? screenshotIndex + 1 : next.length, 0, action);
        return next;
    }

    protected override handleExtraContextMenuAction(id: string): void {
        if (id === 'wout-export-figure') {
            void this.exportWoutFigure();
            return;
        }
        super.handleExtraContextMenuAction(id);
    }

    protected override renderViewBadge(): React.ReactNode {
        if (!this.snapshot) return undefined;
        const degrees = woutAngleDegrees(this.selectedStep, this.snapshot.periodDeg, this.snapshot.anglesPerPeriod);
        return (
            <div className="wout-marker-readout">
                <ViewBadge text={`Section ${formatWoutDegrees(degrees)}°`} />
            </div>
        );
    }

    protected override renderError(): React.ReactNode {
        return (
            <div className="wout-error-layout">
                <div className="openmc-output-viewer-status error wout-error" role="alert">
                    <i className={codicon('error')} aria-hidden="true" />
                    <div>
                        <h2>Unable to open equilibrium</h2>
                        <span className="wout-source-name">{this.sourceUri?.path.base}</span>
                        <p className="wout-error-message">{this.error}</p>
                        <button className="theia-button wout-retry" type="button" onClick={() => this.reloadDataset()}>
                            <i className={codicon('refresh')} aria-hidden="true" /> Retry
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    protected override render(): React.ReactNode {
        const snapshot = this.snapshot;
        if (this.error || !snapshot || !this.model || !this.chartLayout || this.isLoading) {
            return (
                <div className="openmc-output-viewer-container wout-viewer">{this.error ? this.renderError() : super.renderContent()}</div>
            );
        }
        const playbackState = this.playback.getState();
        const figureExportActions = this.woutFigureExportActions();
        return (
            <div className="openmc-output-viewer-container wout-viewer">
                <div className="wout-layout">
                    <div className="wout-viewport">
                        <ViewerExportMenuExtraActionsContext.Provider value={figureExportActions}>
                            {super.renderContent()}
                        </ViewerExportMenuExtraActionsContext.Provider>
                        <WoutAngleControls
                            periodDeg={snapshot.periodDeg}
                            anglesPerPeriod={snapshot.anglesPerPeriod}
                            selectedStep={this.selectedStep}
                            onChangeStep={(step) => this.handleWoutManualStep(step)}
                            onManualInteraction={() => this.pauseWoutPlayback('manual')}
                            playback={{
                                playing: playbackState.playing,
                                speed: playbackState.speed,
                                loop: playbackState.loop,
                                reducedMotion: playbackState.reducedMotion,
                                announcement: this.playbackAnnouncement,
                                onPlay: () => this.handleWoutPlay(),
                                onPause: () => this.handleWoutPause(),
                                onSpeedChange: (speed) => this.handleWoutSpeedChange(speed),
                                onLoopChange: (loop) => this.handleWoutLoopChange(loop)
                            }}
                        />
                    </div>
                    <aside className="wout-side-panel" aria-label="Equilibrium sections and profiles">
                        <WoutSidePanel
                            sourceName={this.sourceUri?.path.base ?? ''}
                            snapshot={snapshot}
                            layout={this.chartLayout}
                            selectedStep={this.selectedStep}
                            selectedLevel={this.selectedLevel}
                            onLevelChange={(level) => this.setWoutLevel(level)}
                            fieldState={this.fieldState}
                            fieldLegend={this.currentWoutFieldLegend()}
                            fieldRenderError={this.fieldRenderError}
                            onFieldSurfaceChange={(value) => this.handleWoutFieldSelection(value)}
                        />
                        <p className="wout-screenshot-note">Screenshots capture only the 3D viewport.</p>
                        {this.figureExportMessage && (
                            <p
                                className={`wout-figure-status${this.figureExportMessage.kind === 'error' ? ' wout-figure-error' : ''}`}
                                role={this.figureExportMessage.kind === 'error' ? 'alert' : 'status'}
                                aria-live={this.figureExportMessage.kind === 'error' ? 'assertive' : 'polite'}
                                aria-busy={this.figureExportBusy ? 'true' : undefined}
                            >
                                {this.figureExportMessage.text}
                            </p>
                        )}
                    </aside>
                </div>
            </div>
        );
    }
}
