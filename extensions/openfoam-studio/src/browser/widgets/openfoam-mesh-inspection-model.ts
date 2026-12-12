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
 * Pure state and display model for the docked mesh inspector.
 *
 * The widget owns transport, viewer lifetime, and focus. This module owns
 * region/metric defaults, selection transitions, exact counts from bounded
 * evidence, stale-identity checks, and the viewer projection.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    OpenFOAMMeshHistogramBin,
    OpenFOAMMeshInspection,
    OpenFOAMMeshMetric,
    OpenFOAMMeshMetricId,
    OpenFOAMMeshRegion,
    OpenFOAMMeshSelection,
    OpenFOAMMeshSelectionView
} from '../../common/openfoam-mesh-inspection';
import {
    formatMeshCount,
    formatMeshMetricValue,
    meshBucketSelection,
    meshInspectionKey,
    meshInspectionMetric,
    meshInspectionRegion,
    meshInspectionRegionArtifact,
    meshInspectionSet,
    meshInspectionSetSourceLabel,
    meshPredicateSelection,
    meshSelectionCount,
    meshSelectionKey,
    meshSelectionView
} from '../../common/openfoam-mesh-inspection';

/** One select option rendered by the panel's shared select. */
export interface MeshInspectionOption {
    value: string;
    label: string;
    disabled?: boolean;
}

/** Docked inspector state for one project and one inspection identity. */
export interface OpenFOAMMeshInspectionView {
    projectKey: string;
    evidenceKey: string;
    regionId: string;
    metricId?: OpenFOAMMeshMetricId;
    selection?: OpenFOAMMeshSelection;
    selectedCount?: number;
    showSelected: boolean;
}

/** Viewer props the widget applies to the native VTK viewer. */
export interface MeshInspectionViewerProps {
    colorBy: string;
    thresholdEnabled: boolean;
    thresholdRange: [number, number];
}

/** One unavailable region, metric, or checker membership row shown beside the controls. */
export interface MeshInspectionUnavailableReason {
    scope: 'region' | 'metric' | 'set';
    regionId: string;
    label: string;
    message: string;
    /** Owned log that stays reachable for an unavailable region. */
    logFile?: string;
}

/** Regions that can be inspected, with unavailable entries kept visible. */
export function meshInspectionRegionOptions(evidence: OpenFOAMMeshInspection): MeshInspectionOption[] {
    return evidence.regions.map((region) => ({
        value: region.id,
        label: region.available ? region.label : `${region.label} (unavailable)`,
        disabled: !region.available
    }));
}

/** Metrics that can be selected in one region. */
export function meshInspectionMetricOptions(region: OpenFOAMMeshRegion): MeshInspectionOption[] {
    return region.metrics.map((metric) => ({
        value: metric.id,
        label: metric.available ? metric.label : `${metric.label} (unavailable)`,
        disabled: !metric.available
    }));
}

function preferredMetric(region: OpenFOAMMeshRegion): OpenFOAMMeshMetric | undefined {
    const preferred = (['nonOrthoAngle', 'skewness', 'cellVolume', 'cellVolumeRatio'] as const)
        .map((id) => meshInspectionMetric(region, id))
        .find((metric): metric is OpenFOAMMeshMetric => metric?.available === true);
    return preferred ?? region.metrics.find((metric) => metric.available);
}

/** Create the first useful region/metric state for one inspection payload. */
export function createMeshInspectionView(evidence: OpenFOAMMeshInspection, projectKey: string): OpenFOAMMeshInspectionView {
    const region = evidence.regions.find((entry) => entry.available) ?? evidence.regions[0];
    const metric = preferredMetric(region);
    return {
        projectKey,
        evidenceKey: meshInspectionKey(evidence),
        regionId: region.id,
        metricId: metric?.id,
        showSelected: false
    };
}

/** True when a view still belongs to the same project and inspection payload. */
export function meshInspectionViewApplies(view: OpenFOAMMeshInspectionView, evidence: OpenFOAMMeshInspection, projectKey: string): boolean {
    return view.projectKey === projectKey && view.evidenceKey === meshInspectionKey(evidence);
}

/** Select an available region and reset the metric-specific selection. */
export function selectMeshInspectionRegion(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView,
    regionId: string
): OpenFOAMMeshInspectionView {
    const region = meshInspectionRegion(evidence, regionId);
    if (region?.available !== true || view.regionId === regionId) {
        return view;
    }
    const metric = preferredMetric(region);
    return {
        ...view,
        regionId,
        metricId: metric?.id,
        selection: undefined,
        selectedCount: undefined,
        showSelected: false
    };
}

/** Select an available metric and reset its selection. */
export function selectMeshInspectionMetric(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView,
    metricId: OpenFOAMMeshMetricId
): OpenFOAMMeshInspectionView {
    const region = meshInspectionRegion(evidence, view.regionId);
    if (region === undefined || view.metricId === metricId || meshInspectionMetric(region, metricId)?.available !== true) {
        return view;
    }
    return {
        ...view,
        metricId,
        selection: undefined,
        selectedCount: undefined,
        showSelected: false
    };
}

/** Apply a complete bucket range and its exact count. */
export function selectMeshInspectionBuckets(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView,
    from: number,
    to: number
): OpenFOAMMeshInspectionView {
    const region = meshInspectionRegion(evidence, view.regionId);
    if (region === undefined || view.metricId === undefined) {
        return view;
    }
    const selection = meshBucketSelection(region.id, view.metricId, from, to);
    if (selection === undefined) {
        return view;
    }
    const count = meshSelectionCount(region, selection);
    if (count === undefined) {
        return view;
    }
    return { ...view, selection, selectedCount: count.count };
}

/** Apply an explicit metric predicate, keeping a backend count when it differs. */
export function selectMeshInspectionPredicate(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView,
    lower: number,
    upper: number,
    lowerInclusive = true,
    upperInclusive = true
): OpenFOAMMeshInspectionView {
    const region = meshInspectionRegion(evidence, view.regionId);
    if (region === undefined || view.metricId === undefined) {
        return view;
    }
    const selection = meshPredicateSelection(region.id, view.metricId, lower, upper, lowerInclusive, upperInclusive);
    if (selection === undefined) {
        return view;
    }
    const count = meshSelectionCount(region, selection);
    return {
        ...view,
        selection,
        selectedCount: count?.exact === true ? count.count : undefined
    };
}

/** Select one named Gmsh zone or verified checker cell set. */
export function selectMeshInspectionSet(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView,
    setId: string
): OpenFOAMMeshInspectionView {
    const region = meshInspectionRegion(evidence, view.regionId);
    const set = region === undefined ? undefined : meshInspectionSet(region, setId);
    if (region === undefined || set === undefined) {
        return view;
    }
    return {
        ...view,
        selection: { kind: 'set', region: region.id, setId: set.id },
        selectedCount: set.count
    };
}

/** Replace a stale or predicate count with the backend's exact result. */
export function withMeshInspectionSelectedCount(
    view: OpenFOAMMeshInspectionView,
    selection: OpenFOAMMeshSelection,
    count: number
): OpenFOAMMeshInspectionView {
    if (meshSelectionKey(view.selection) !== meshSelectionKey(selection) || !Number.isInteger(count) || count < 0) {
        return view;
    }
    return { ...view, selectedCount: count };
}

/** Drop the selected cells and the viewer threshold state. */
export function clearMeshInspectionSelection(view: OpenFOAMMeshInspectionView): OpenFOAMMeshInspectionView {
    return { ...view, selection: undefined, selectedCount: undefined, showSelected: false };
}

/** Record whether the thresholded selection is displayed. */
export function setMeshInspectionShown(view: OpenFOAMMeshInspectionView, showSelected: boolean): OpenFOAMMeshInspectionView {
    return view.selection === undefined ? view : { ...view, showSelected };
}

/** Viewer props for the current selection; undefined when no threshold applies. */
export function meshInspectionViewerProps(
    evidence: OpenFOAMMeshInspection,
    view: OpenFOAMMeshInspectionView
): MeshInspectionViewerProps | undefined {
    if (!view.showSelected || view.selection === undefined) {
        return undefined;
    }
    const region = meshInspectionRegion(evidence, view.regionId);
    if (region === undefined) {
        return undefined;
    }
    const projected: OpenFOAMMeshSelectionView | undefined = meshSelectionView(region, view.selection);
    if (projected === undefined) {
        return undefined;
    }
    return {
        colorBy: `Cell: ${projected.arrayName}`,
        thresholdEnabled: true,
        thresholdRange: [projected.range[0], projected.range[1]]
    };
}

/** Owned artifact for the region selected in the dock. */
export function meshInspectionSelectedArtifact(evidence: OpenFOAMMeshInspection, view: OpenFOAMMeshInspectionView): string | undefined {
    return meshInspectionRegionArtifact(evidence, view.regionId);
}

/** Total cell count for one inspected region. */
export function meshInspectionAnalyzedCells(region: OpenFOAMMeshRegion): number {
    return region.analyzedCells;
}

/** Count difference excluded because samples are non-finite. */
export function meshInspectionNonFiniteCount(metric: OpenFOAMMeshMetric): number {
    return Math.max(metric.analyzedCount - metric.finiteCount, 0);
}

/** Readable metric bounds, or the explicit unavailable reason. */
export function meshInspectionMetricRange(metric: OpenFOAMMeshMetric): string {
    if (!metric.available || metric.bounds === undefined) {
        return 'Unavailable';
    }
    return `${formatMeshMetricValue(metric.bounds.min, metric)} – ${formatMeshMetricValue(metric.bounds.max, metric)}`;
}

/** Human label for the bucket range or predicate. */
export function meshInspectionSelectionLabel(evidence: OpenFOAMMeshInspection, view: OpenFOAMMeshInspectionView): string {
    const region = meshInspectionRegion(evidence, view.regionId);
    const selection = view.selection;
    if (region === undefined || selection === undefined) {
        return 'No selection';
    }
    if (selection.kind === 'set') {
        const set = meshInspectionSet(region, selection.setId);
        return set === undefined ? 'Named set' : `${meshInspectionSetSourceLabel(set)} ${set.label}`;
    }
    const metric = meshInspectionMetric(region, selection.kind === 'buckets' ? selection.metric : selection.predicate.metric);
    if (metric === undefined) {
        return 'Metric range';
    }
    if (selection.kind === 'buckets') {
        const bins = metric.histogram?.bins;
        if (bins === undefined || bins[selection.from] === undefined || bins[selection.to] === undefined) {
            return metric.label;
        }
        return `${metric.label} ${formatMeshMetricValue(bins[selection.from].lower, metric)} – ${formatMeshMetricValue(
            bins[selection.to].upper,
            metric
        )}`;
    }
    return `${metric.label} ${formatMeshMetricValue(selection.predicate.lower, metric)} – ${formatMeshMetricValue(
        selection.predicate.upper,
        metric
    )}`;
}

/** Selected count text with an explicit pending backend state. */
export function meshInspectionSelectionCountText(view: OpenFOAMMeshInspectionView): string {
    if (view.selection === undefined) {
        return 'No cells selected';
    }
    return view.selectedCount === undefined ? 'Counting selected cells…' : `${formatMeshCount(view.selectedCount)} selected`;
}

/** Cell count text for one metric; keeps non-finite exclusions visible. */
export function meshInspectionMetricCountText(metric: OpenFOAMMeshMetric): string {
    const analyzed = formatMeshCount(metric.analyzedCount);
    if (!metric.available) {
        return `${analyzed} cells · unavailable`;
    }
    const excluded = meshInspectionNonFiniteCount(metric);
    return excluded === 0
        ? `${analyzed} cells · ${formatMeshCount(metric.finiteCount)} finite`
        : `${analyzed} cells · ${formatMeshCount(metric.finiteCount)} finite · ${formatMeshCount(excluded)} excluded`;
}

/** Status label shared by the panel and the Case build summary. */
export function meshInspectionStatusLabel(evidence: OpenFOAMMeshInspection): string {
    if (evidence.status === 'failed') {
        return 'Mesh check failed';
    }
    return evidence.status === 'partial' ? 'Inspection partial' : 'Mesh check passed';
}

/** One-line evidence summary for the Case build section. */
export function meshInspectionSummary(evidence: OpenFOAMMeshInspection): string {
    const available = evidence.regions.filter((region) => region.available);
    if (available.length === 0) {
        return `${meshInspectionStatusLabel(evidence)} · no readable region`;
    }
    const cells = available.reduce((total, region) => total + region.analyzedCells, 0);
    const regions = available.map((region) => region.label).join(' + ');
    return `${meshInspectionStatusLabel(evidence)} · ${formatMeshCount(cells)} cells · ${regions}`;
}

/** Explicit unavailable region and metric reasons for the inspector. */
export function meshInspectionUnavailableReasons(evidence: OpenFOAMMeshInspection): MeshInspectionUnavailableReason[] {
    const reasons: MeshInspectionUnavailableReason[] = [];
    for (const region of evidence.regions) {
        if (!region.available) {
            reasons.push({
                scope: 'region',
                regionId: region.id,
                label: region.label,
                message: region.unavailable?.message ?? 'The region is unavailable.',
                ...(region.logFile === undefined ? {} : { logFile: region.logFile })
            });
            continue;
        }
        if (region.checkerSetsUnavailable !== undefined) {
            reasons.push({
                scope: 'set',
                regionId: region.id,
                label: `${region.label} / checker cells`,
                message: region.checkerSetsUnavailable.message
            });
        }
        for (const metric of region.metrics) {
            if (!metric.available) {
                reasons.push({
                    scope: 'metric',
                    regionId: region.id,
                    label: `${region.label} / ${metric.label}`,
                    message: metric.unavailable?.message ?? 'The metric is unavailable.'
                });
            }
        }
    }
    return reasons;
}

/** True when the selected region has a verified checker cell set. */
export function meshInspectionHasCheckerSets(region: OpenFOAMMeshRegion | undefined): boolean {
    return region !== undefined && (region.checkerSets?.length ?? 0) > 0;
}

/** One-line region check status for the dock metadata. */
export function meshInspectionRegionCheckLabel(region: OpenFOAMMeshRegion): string {
    if (region.checkStatus === 'passed') {
        return 'checkMesh passed';
    }
    if (region.checkStatus === 'failed') {
        return 'checkMesh failed';
    }
    if (region.checkStatus === 'not-checked') {
        return 'checkMesh not run';
    }
    return 'checkMesh not recorded';
}

/** Fractional height of one histogram bucket for the compact bar chart. */
export function meshInspectionBucketFraction(metric: OpenFOAMMeshMetric, bin: OpenFOAMMeshHistogramBin): number {
    const maximum = metric.histogram?.bins.reduce((peak, entry) => Math.max(peak, entry.count), 0) ?? 0;
    return maximum === 0 ? 0 : bin.count / maximum;
}

/** Accessible label for one histogram bucket button. */
export function meshInspectionBucketLabel(metric: OpenFOAMMeshMetric, bin: OpenFOAMMeshHistogramBin, index: number): string {
    const range = `${formatMeshMetricValue(bin.lower, metric)} to ${formatMeshMetricValue(bin.upper, metric)}`;
    const count = `${formatMeshCount(bin.count)} ${bin.count === 1 ? 'cell' : 'cells'}`;
    return `${metric.label} bucket ${index + 1}: ${range}, ${count}`;
}

/** Indexes covered by the current bucket selection, for aria-pressed. */
export function meshInspectionSelectedBuckets(view: OpenFOAMMeshInspectionView): number[] {
    const selection = view.selection;
    if (selection?.kind !== 'buckets') {
        return [];
    }
    return Array.from({ length: selection.to - selection.from + 1 }, (_, index) => selection.from + index);
}
