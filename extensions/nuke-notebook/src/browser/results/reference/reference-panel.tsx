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
 * Coordinator composition of Reference setup and the frozen applied result.
 *
 * The setup owns draft editing and applied-pair status; the figure receives
 * only the frozen applied snapshot, active metric and review callback. Neither
 * ordinary Results comparison state nor the notebook model is touched here.
 *
 * @module nuke-notebook/browser/results/reference
 */

import * as React from '@theia/core/shared/react';
import type { ReferenceCalculationOption } from './reference-types';
import { mergeAppliedFigureView } from './reference-session';
import type { ReferenceSessionController, ReferenceSessionView } from './reference-session';
import { ReferenceSetup } from './reference-setup';
import { ReferenceFigure } from './reference-figure';
import { ReferencePortableControls } from './reference-portable-controls';
import type { AppliedGroup, PlotView } from './reference-types';

export interface ReferencePanelProps {
    readonly controller: ReferenceSessionController;
    readonly snapshot: ReferenceSessionView;
    readonly calculationOptions: readonly ReferenceCalculationOption[];
    readonly onExpand: () => void;
    readonly host?: 'browser' | 'electron';
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

function structuralViewForAppliedGroup(view: PlotView, group: AppliedGroup): PlotView {
    const memberIds = group.members.map((member) => member.slotId);
    if (memberIds.length === 0) {
        return view;
    }
    const visible = view.visibleIds.filter((id, index, values) => memberIds.includes(id) && values.indexOf(id) === index);
    const activeId = memberIds.includes(view.activeId) ? view.activeId : (visible[0] ?? memberIds[0]);
    const visibleIds = visible.includes(activeId) ? visible : [activeId, ...visible];
    const allowedUncertainty = new Set<string>();
    if (Array.isArray(group.reference.absoluteStandardUncertainty)) {
        allowedUncertainty.add('reference');
    }
    for (const member of group.members) {
        if (Array.isArray(member.calculation.absoluteStandardUncertainty)) {
            allowedUncertainty.add(member.slotId);
        }
    }
    const uncertaintyIds = view.uncertaintyIds.filter((id, index, values) => allowedUncertainty.has(id) && values.indexOf(id) === index);
    if (
        activeId === view.activeId &&
        visibleIds.length === view.visibleIds.length &&
        visibleIds.every((id, index) => id === view.visibleIds[index]) &&
        uncertaintyIds.length === view.uncertaintyIds.length &&
        uncertaintyIds.every((id, index) => id === view.uncertaintyIds[index])
    ) {
        return view;
    }
    return {
        metric: view.metric,
        x: view.x,
        overlay: view.overlay,
        derived: view.derived,
        activeId,
        visibleIds,
        uncertaintyIds
    };
}

export function ReferencePanel(props: ReferencePanelProps): React.ReactElement {
    const { controller, snapshot, calculationOptions, onNotice } = props;
    const revision = snapshot.session.appliedGroup?.revision ?? snapshot.session.applied?.revision;
    const panel = React.useRef<HTMLDivElement>(null);
    const previous = React.useRef(revision);
    React.useLayoutEffect(() => {
        const changed = previous.current !== revision;
        previous.current = revision;
        if (!changed || revision === undefined) {
            return;
        }
        // Wait for the setup to collapse and the chart to measure its dock.
        const frame = requestAnimationFrame(() => {
            const chart = panel.current?.querySelector<HTMLElement>('.nuke-reference-chart');
            chart?.focus({ preventScroll: true });
            panel.current
                ?.querySelector('.nuke-reference-summary')
                ?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
        });
        return () => cancelAnimationFrame(frame);
    }, [revision]);
    return (
        <div ref={panel} className="nuke-reference-panel-content">
            <ReferencePortableControls controller={controller} snapshot={snapshot} onNotice={onNotice} />
            <ReferenceSetup controller={controller} calculationOptions={calculationOptions} host={props.host ?? 'browser'} />
            <AppliedAnalysis controller={controller} snapshot={snapshot} onNotice={onNotice} onExpand={props.onExpand} />
        </div>
    );
}

export function AppliedAnalysis({
    controller,
    snapshot,
    onNotice,
    onExpand
}: Pick<ReferencePanelProps, 'controller' | 'snapshot' | 'onNotice'> & { onExpand?: () => void }): React.ReactElement | null {
    const applied = snapshot.session.applied;
    const appliedGroup = snapshot.session.appliedGroup;
    // The displayed figure always describes the frozen applied group; draft-only
    // slot IDs (for example after Add calculation) must not be normalized back
    // into the controller view and overwrite the draft's active card. Only the
    // structural IDs are clamped here; scales stay untouched so the figure can
    // announce and commit any scale reset for the displayed data itself.
    const displayView: PlotView = React.useMemo(() => {
        if (!applied || !appliedGroup) {
            return snapshot.view;
        }
        return structuralViewForAppliedGroup(snapshot.view, appliedGroup);
    }, [applied, appliedGroup, snapshot.view]);
    return applied ? (
        <ReferenceFigure
            onExpand={onExpand}
            applied={applied}
            metric={snapshot.session.activeMetric}
            onMetricChange={(metric) => {
                controller.setMetric(metric);
            }}
            pendingChanges={snapshot.diverged}
            exportGuard={() => {
                const current = controller.getSnapshot();
                return (
                    current.trusted &&
                    !current.disposed &&
                    current.session.applied === applied &&
                    current.session.appliedGroup === appliedGroup
                );
            }}
            group={appliedGroup}
            view={displayView}
            onViewChange={(next) => {
                const currentSnapshot = controller.getSnapshot();
                const currentView = controller.getPlotView();
                const currentDisplay = appliedGroup !== undefined ? structuralViewForAppliedGroup(currentView, appliedGroup) : currentView;
                controller.setPlotView(
                    appliedGroup !== undefined
                        ? mergeAppliedFigureView(
                              currentView,
                              next,
                              currentDisplay,
                              currentSnapshot.activeSlotId,
                              currentSnapshot.comparisonDraft.calculations.map((candidate) => candidate.slotId),
                              appliedGroup
                          )
                        : next
                );
            }}
            onNotice={onNotice}
        />
    ) : null;
}
