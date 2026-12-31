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
import { Message } from '@theia/core/lib/browser';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import URI from '@theia/core/lib/common/uri';
import { ViewBadge } from 'nuke-essentials/lib/theme/browser/components';
import { NukeCoreService } from 'nuke-core/lib/common';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import type { ViewerActionCapabilities } from '../plugins/openmc/widgets/viewer-export-menu';
import { parseNativeVtk, readVtkText } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { decodeWoutSnapshot } from '../../common/wout-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';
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

interface WoutAngleControlsProps {
    readonly periodDeg: number;
    readonly anglesPerPeriod: number;
    readonly selectedStep: number;
    readonly onChangeStep: (step: number) => void;
}

function WoutAngleControls(props: WoutAngleControlsProps): React.ReactElement {
    const { periodDeg, anglesPerPeriod, selectedStep, onChangeStep } = props;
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
            <span className="wout-announcement" role="status" aria-atomic="true">
                {`Section ${formatWoutDegrees(angleDegrees)} degrees`}
            </span>
        </section>
    );
}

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
}

function WoutSidePanel(props: WoutSidePanelProps): React.ReactElement {
    const { sourceName, snapshot, layout, selectedStep, onLevelChange } = props;
    const selectedLevel = Math.min(Math.max(0, props.selectedLevel), Math.max(0, snapshot.levels.length - 1));
    const section = sampleWoutSection(snapshot, selectedStep);
    const rows = woutSectionTableRows(section);
    const level = section.levels[selectedLevel] ?? section.levels[0];
    const sample = level.points[0];
    const selectedFlux = formatWoutNumber(level.level.s);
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

            <section className="wout-contour-panel" aria-label="R–Z cross-section contours">
                <h2>
                    R–Z cross-section <span className="wout-section-label">Section {formatWoutDegrees(section.angleDegrees)}°</span>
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
                    {section.levels.map((levelSection, index) => (
                        <path
                            key={`contour-${levelSection.levelIndex}-${index}`}
                            className="wout-contour-curve"
                            data-level={levelSection.levelIndex}
                            d={woutContourPath(levelSection.points, layout)}
                            fill="none"
                            stroke={LEVEL_COLORS[index % LEVEL_COLORS.length]}
                            strokeWidth={index === selectedLevel ? 2.8 : 1.7}
                            onClick={() => onLevelChange(index)}
                            strokeDasharray={LEVEL_DASH_PATTERNS[index % LEVEL_DASH_PATTERNS.length] || undefined}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                        />
                    ))}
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

    protected readonly loadTracker = new WoutLoadTracker();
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
        this.toDispose.push(
            this.nukeCoreService.onEnvironmentChanged(() => {
                this.invalidateForEnvironmentChange();
            })
        );
    }

    /**
     * A Python target switch invalidates pending work, geometry, profiles and
     * overlays together; the tab stays on the original source with Retry.
     */
    protected invalidateForEnvironmentChange(): void {
        if (!this.sourceUri) {
            return;
        }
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
            void this.openSource(source);
        }
    }

    protected setWoutStep(step: number): void {
        const snapshot = this.snapshot;
        if (!snapshot || this.isLoading || this.error) {
            return;
        }
        const next = clampWoutStep(step, snapshot.anglesPerPeriod);
        if (next === this.selectedStep) {
            return;
        }
        this.selectedStep = next;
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
        this.update();
    }

    protected override onDataGroupRebuilt(): void {
        this.rebuildWoutMarker();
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

    protected override onBeforeDetach(msg: Message): void {
        this.clearWoutMarker();
        this.clearWoutDataGroup();
        super.onBeforeDetach(msg);
    }

    override dispose(): void {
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
        return 'VMEC plasma boundary.';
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
        return (
            <div className="openmc-output-viewer-container wout-viewer">
                <div className="wout-layout">
                    <div className="wout-viewport">
                        {super.renderContent()}
                        <WoutAngleControls
                            periodDeg={snapshot.periodDeg}
                            anglesPerPeriod={snapshot.anglesPerPeriod}
                            selectedStep={this.selectedStep}
                            onChangeStep={(step) => this.setWoutStep(step)}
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
                        />
                        <p className="wout-screenshot-note">Screenshots capture only the 3D viewport.</p>
                    </aside>
                </div>
            </div>
        );
    }
}
