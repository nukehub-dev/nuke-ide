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
 * Bounded OpenFOAM Studio UI context.
 *
 * The dashboard publishes the active tab, project identity, environment
 * readiness, validation counts, and the latest run summary here. The context
 * contribution and the read-only capabilities read one bounded snapshot and
 * never reach into the widget. File contents, full project states, nuclear-data
 * vectors, and unbounded logs never enter this service; strings are trimmed and
 * every list is capped.
 *
 * Captured review, study, and saved-view entries live in the bounded
 * {@link OpenFOAMEvidenceContext}; only their opaque ids enter the snapshot.
 * A capability that creates or edits a project calls {@link requestSessionReset}
 * so an open dashboard can drop a build, run, or captured evidence that no
 * longer matches the state.
 *
 * @module openfoam-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type {
    NukeContextActiveTab,
    NukeContextRunState,
    NukeContextValidationSummary
} from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    OpenFOAMEvidenceContext,
    type OpenFOAMMeshEngineeringEvidenceInput,
    type OpenFOAMReviewEvidenceInput,
    type OpenFOAMStudyEvidenceInput,
    type OpenFOAMThermalEngineeringEvidenceInput,
    type OpenFOAMViewRecipeInput
} from './openfoam-evidence-context';

/** Maximum length of a published project path or user-facing label. */
export const OPENFOAM_UI_CONTEXT_MAX_PATH = 512;

/** Maximum length of one tab id, template id, or run phase. */
export const OPENFOAM_UI_CONTEXT_MAX_KEY = 64;

/** Maximum number of missing environment labels published. */
export const OPENFOAM_UI_CONTEXT_MAX_MISSING = 8;

/** Maximum number of characters kept from a run log tail. */
export const OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL = 4000;

/** Maximum length of the published run start timestamp. */
export const OPENFOAM_UI_CONTEXT_MAX_TIMESTAMP = 64;

/** Maximum length of a captured evidence id or revision published in the snapshot. */
export const OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID = 128;

/** Accepted run states. */
const RUN_STATES: readonly NukeContextRunState[] = ['idle', 'running', 'succeeded', 'failed', 'cancelled'];

/** Bounded summary of the latest OpenFOAM run. */
export interface OpenFOAMRunSnapshot {
    /** Lifecycle reported by the dashboard. */
    readonly status?: NukeContextRunState;
    /** Solver phase from the stream, such as `building` or `running`. */
    readonly phase?: string;
    /** Effective multiplication factor, when the run reported one. */
    readonly keff?: number;
    /** Thermal power, when the run reported one. */
    readonly power?: number;
    /** Number of residual rows in the latest snapshot. */
    readonly residualCount?: number;
    /** Trailing solver log, capped at {@link OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL} characters. */
    readonly logTail?: string;
    /** ISO start timestamp of the current or latest run. */
    readonly startedAt?: string;
}

/** Snapshot published by {@link OpenFOAMUiContextService}. */
export interface OpenFOAMUiContextSnapshot {
    /** Whether the OpenFOAM Studio dashboard is currently shown. */
    readonly dashboardVisible: boolean;
    /** Active dashboard tab. */
    readonly activeTab?: NukeContextActiveTab;
    /** Lifecycle of the current or latest run. */
    readonly runState?: NukeContextRunState;
    /** Bounded validation counts for the active project. */
    readonly validationSummary?: NukeContextValidationSummary;
    /** Active template id. */
    readonly templateId?: string;
    /** Project file the dashboard targets, when it has one. */
    readonly projectFile?: string;
    /** Whether the active project has unsaved edits. */
    readonly dirty?: boolean;
    environmentChecked?: boolean;
    /** Whether the last environment probe reported a ready toolchain. */
    readonly environmentReady?: boolean;
    /** Missing toolchain labels from the last probe. */
    readonly environmentMissing?: readonly string[];
    /** Latest run summary. */
    readonly run?: OpenFOAMRunSnapshot;
    /** Captured review evidence id for the current review scope. */
    readonly reviewEvidenceId?: string;
    /** Revision the captured review evidence belongs to. */
    readonly reviewRevision?: string;
    /** Captured study evidence id for the current study surface. */
    readonly studyEvidenceId?: string;
    /** Captured saved-view recipe id for the current attempt. */
    readonly viewRecipeEvidenceId?: string;
}

export interface OpenFOAMMeasurementEvidence {
    label: string;
    region: string;
    field: string;
    unit: string;
    timeUnit: 's' | 'h';
    timeId?: string;
    artifact?: string;
    rows?: readonly object[];
    values?: object;
}

interface OpenFOAMResultsEvidence {
    project: string;
    runId: string;
    measurement?: OpenFOAMMeasurementEvidence;
}

/** Default snapshot before the dashboard publishes anything. */
export const OPENFOAM_UI_CONTEXT_DEFAULT_SNAPSHOT: OpenFOAMUiContextSnapshot = Object.freeze({ dashboardVisible: false });

/** Strip control characters, trim, and bound one value. */
function sanitizeText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const sanitized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (sanitized.length === 0) {
        return undefined;
    }
    return sanitized.length > maxLength ? sanitized.slice(0, maxLength) : sanitized;
}

/** Keep a finite number. */
function sanitizeNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Keep a finite, non-negative integer count. */
function sanitizeCount(value: unknown): number | undefined {
    const finite = sanitizeNumber(value);
    return finite === undefined ? undefined : Math.max(0, Math.floor(finite));
}

/** Bound one tab descriptor. */
function sanitizeActiveTab(value: NukeContextActiveTab | undefined): NukeContextActiveTab | undefined {
    const id = sanitizeText(value?.id, OPENFOAM_UI_CONTEXT_MAX_KEY);
    if (id === undefined) {
        return undefined;
    }
    const label = sanitizeText(value?.label, OPENFOAM_UI_CONTEXT_MAX_PATH);
    return { id, ...(label !== undefined ? { label } : {}) };
}

/** Bound the validation summary. */
function sanitizeValidationSummary(value: NukeContextValidationSummary | undefined): NukeContextValidationSummary | undefined {
    if (value === undefined) {
        return undefined;
    }
    const errors = sanitizeCount(value.errors);
    const warnings = sanitizeCount(value.warnings);
    const valid = typeof value.valid === 'boolean' ? value.valid : undefined;
    if (errors === undefined && warnings === undefined && valid === undefined) {
        return undefined;
    }
    return {
        errors: errors ?? 0,
        warnings: warnings ?? 0,
        ...(valid !== undefined ? { valid } : {})
    };
}

/** Bound the missing-environment list, dropping blanks and duplicates. */
function sanitizeMissing(value: readonly string[] | undefined): readonly string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const entry of value) {
        if (labels.length >= OPENFOAM_UI_CONTEXT_MAX_MISSING) {
            break;
        }
        const label = sanitizeText(entry, OPENFOAM_UI_CONTEXT_MAX_PATH);
        if (label === undefined || seen.has(label)) {
            continue;
        }
        seen.add(label);
        labels.push(label);
    }
    return Object.freeze(labels);
}

/** Bound the run summary. */
function sanitizeRun(value: OpenFOAMRunSnapshot | undefined): OpenFOAMRunSnapshot | undefined {
    if (value === undefined) {
        return undefined;
    }
    const status = RUN_STATES.includes(value.status as NukeContextRunState) ? value.status : undefined;
    const phase = sanitizeText(value.phase, OPENFOAM_UI_CONTEXT_MAX_KEY);
    const keff = sanitizeNumber(value.keff);
    const power = sanitizeNumber(value.power);
    const residualCount = sanitizeCount(value.residualCount);
    const logTail = sanitizeText(value.logTail, OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL);
    const startedAt = sanitizeText(value.startedAt, OPENFOAM_UI_CONTEXT_MAX_TIMESTAMP);
    if (
        status === undefined &&
        phase === undefined &&
        keff === undefined &&
        power === undefined &&
        residualCount === undefined &&
        logTail === undefined &&
        startedAt === undefined
    ) {
        return undefined;
    }
    return Object.freeze({
        ...(status !== undefined ? { status } : {}),
        ...(phase !== undefined ? { phase } : {}),
        ...(keff !== undefined ? { keff } : {}),
        ...(power !== undefined ? { power } : {}),
        ...(residualCount !== undefined ? { residualCount } : {}),
        ...(logTail !== undefined ? { logTail } : {}),
        ...(startedAt !== undefined ? { startedAt } : {})
    });
}

/** Freeze one bounded snapshot and drop absent keys. */
function finalizeSnapshot(snapshot: OpenFOAMUiContextSnapshot): OpenFOAMUiContextSnapshot {
    const activeTab = sanitizeActiveTab(snapshot.activeTab);
    const validationSummary = sanitizeValidationSummary(snapshot.validationSummary);
    const templateId = sanitizeText(snapshot.templateId, OPENFOAM_UI_CONTEXT_MAX_KEY);
    const projectFile = sanitizeText(snapshot.projectFile, OPENFOAM_UI_CONTEXT_MAX_PATH);
    const environmentMissing = sanitizeMissing(snapshot.environmentMissing);
    const run = sanitizeRun(snapshot.run);
    const reviewEvidenceId = snapshot.dashboardVisible
        ? sanitizeText(snapshot.reviewEvidenceId, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID)
        : undefined;
    const reviewRevision = snapshot.dashboardVisible
        ? sanitizeText(snapshot.reviewRevision, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID)
        : undefined;
    const studyEvidenceId = snapshot.dashboardVisible
        ? sanitizeText(snapshot.studyEvidenceId, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID)
        : undefined;
    const viewRecipeEvidenceId = snapshot.dashboardVisible
        ? sanitizeText(snapshot.viewRecipeEvidenceId, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID)
        : undefined;
    return Object.freeze({
        dashboardVisible: snapshot.dashboardVisible === true,
        ...(activeTab !== undefined ? { activeTab } : {}),
        ...(RUN_STATES.includes(snapshot.runState as NukeContextRunState) ? { runState: snapshot.runState } : {}),
        ...(validationSummary !== undefined ? { validationSummary } : {}),
        ...(templateId !== undefined ? { templateId } : {}),
        ...(projectFile !== undefined ? { projectFile } : {}),
        ...(typeof snapshot.dirty === 'boolean' ? { dirty: snapshot.dirty } : {}),
        ...(typeof snapshot.environmentChecked === 'boolean' ? { environmentChecked: snapshot.environmentChecked } : {}),
        ...(typeof snapshot.environmentReady === 'boolean' ? { environmentReady: snapshot.environmentReady } : {}),
        ...(environmentMissing !== undefined ? { environmentMissing } : {}),
        ...(run !== undefined ? { run } : {}),
        ...(reviewEvidenceId !== undefined ? { reviewEvidenceId } : {}),
        ...(reviewRevision !== undefined ? { reviewRevision } : {}),
        ...(studyEvidenceId !== undefined ? { studyEvidenceId } : {}),
        ...(viewRecipeEvidenceId !== undefined ? { viewRecipeEvidenceId } : {})
    });
}

/** Stable comparison key for a bounded snapshot. */
function snapshotKey(snapshot: OpenFOAMUiContextSnapshot): string {
    return JSON.stringify(snapshot);
}

/** Copy a snapshot without captured evidence ids. */
function withoutEvidenceIds(snapshot: OpenFOAMUiContextSnapshot): OpenFOAMUiContextSnapshot {
    const {
        reviewEvidenceId: _reviewEvidenceId,
        reviewRevision: _reviewRevision,
        studyEvidenceId: _studyEvidenceId,
        viewRecipeEvidenceId: _viewRecipeEvidenceId,
        ...rest
    } = snapshot;
    return rest;
}

/**
 * Singleton store for the bounded OpenFOAM dashboard context. The dashboard
 * publishes a whole snapshot; equal snapshots do not fire `onDidChange`.
 */
@injectable()
export class OpenFOAMUiContextService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly onSessionResetEmitter = new Emitter<boolean>();
    protected snapshot: OpenFOAMUiContextSnapshot = OPENFOAM_UI_CONTEXT_DEFAULT_SNAPSHOT;

    /** Bounded review, study, and saved-view evidence captured by dashboard actions. */
    readonly evidence = new OpenFOAMEvidenceContext();

    private evidenceScope: {
        project?: string;
        reviewEvidenceId?: string;
        reviewRevision?: string;
        studyEvidenceId?: string;
        viewRecipeEvidenceId?: string;
    } = {};

    private readonly resultsEvidence = new Map<string, OpenFOAMResultsEvidence>();
    private nextEvidence = 0;

    private readonly fieldLinks = new Map<string, { created: string; project?: string; path: string }>();

    /** Capture review evidence and publish its opaque id, never the payload. */
    captureReviewEvidence(project: string, revision: string, input: OpenFOAMReviewEvidenceInput): string | undefined {
        const id = this.evidence.captureReview(project, revision, input);
        if (id !== undefined) {
            this.attachEvidence(project, { reviewEvidenceId: id, reviewRevision: revision });
            this.publish(withoutEvidenceIds(this.snapshot));
        }
        return id;
    }

    /** Capture study evidence and publish its opaque id, never the payload. */
    captureStudyEvidence(project: string, revision: string, input: OpenFOAMStudyEvidenceInput): string | undefined {
        const id = this.evidence.captureStudy(project, revision, input);
        if (id !== undefined) {
            this.attachEvidence(project, { studyEvidenceId: id });
            this.publish(withoutEvidenceIds(this.snapshot));
        }
        return id;
    }

    /** Capture a saved-view recipe and publish its opaque id, never the payload. */
    captureViewRecipeEvidence(project: string, revision: string, input: OpenFOAMViewRecipeInput): string | undefined {
        const id = this.evidence.captureViewRecipe(project, revision, input);
        if (id !== undefined) {
            this.attachEvidence(project, { viewRecipeEvidenceId: id });
            this.publish(withoutEvidenceIds(this.snapshot));
        }
        return id;
    }

    /**
     * Capture one mesh or thermal engineering evidence item.
     *
     * The opaque id stays with the selected row; it is not published as a
     * global menu precondition, because the action is contextual to that row.
     */
    captureEngineeringEvidence(
        project: string,
        revision: string,
        input: OpenFOAMMeshEngineeringEvidenceInput | OpenFOAMThermalEngineeringEvidenceInput
    ): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        return 'finding' in input
            ? this.evidence.captureMeshEngineering(project, revision, input)
            : this.evidence.captureThermalEngineering(project, revision, input);
    }

    /** Merge captured ids for one project, dropping ids from another project. */
    private attachEvidence(
        project: string,
        patch: {
            reviewEvidenceId?: string;
            reviewRevision?: string;
            studyEvidenceId?: string;
            viewRecipeEvidenceId?: string;
        }
    ): void {
        if (this.evidenceScope.project !== undefined && this.evidenceScope.project !== project) {
            this.evidenceScope = {};
        }
        this.evidenceScope = { ...this.evidenceScope, project, ...patch };
    }

    /** Publish an already-captured review id after a dashboard selection change. */
    publishReviewEvidence(id: string | undefined, revision?: string): void {
        const evidenceId = sanitizeText(id, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID);
        this.evidenceScope = {
            ...this.evidenceScope,
            ...(evidenceId !== undefined
                ? {
                      reviewEvidenceId: evidenceId,
                      ...(sanitizeText(revision, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID) !== undefined
                          ? { reviewRevision: sanitizeText(revision, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID)! }
                          : {})
                  }
                : { reviewEvidenceId: undefined, reviewRevision: undefined })
        };
        this.publish(withoutEvidenceIds(this.snapshot));
    }

    /** Publish an already-captured study id after a dashboard selection change. */
    publishStudyEvidence(id: string | undefined): void {
        this.evidenceScope = { ...this.evidenceScope, studyEvidenceId: sanitizeText(id, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID) };
        this.publish(withoutEvidenceIds(this.snapshot));
    }

    /** Publish an already-captured view recipe id after a dashboard selection change. */
    publishViewRecipeEvidence(id: string | undefined): void {
        this.evidenceScope = { ...this.evidenceScope, viewRecipeEvidenceId: sanitizeText(id, OPENFOAM_UI_CONTEXT_MAX_EVIDENCE_ID) };
        this.publish(withoutEvidenceIds(this.snapshot));
    }

    captureFieldLink(created: string, project: string | undefined, path: string): string {
        if (this.fieldLinks.size >= 40) {
            this.fieldLinks.delete(this.fieldLinks.keys().next().value!);
        }
        const token = globalThis.crypto.randomUUID();
        this.fieldLinks.set(token, { created, project, path });
        return 'nuke-openfoam-setup:/' + token;
    }

    readFieldLink(token: string, created: string, project?: string): string | undefined {
        const link = this.fieldLinks.get(token);
        return link?.created === created && link.project === project ? link.path : undefined;
    }

    captureEvidence(project: string, runId: string, measurement?: OpenFOAMMeasurementEvidence): string {
        const id = `openfoam-${++this.nextEvidence}`;
        if (this.resultsEvidence.size >= 20) {
            this.resultsEvidence.delete(this.resultsEvidence.keys().next().value!);
        }
        const rows = measurement?.rows;
        this.resultsEvidence.set(id, {
            project,
            runId,
            measurement:
                measurement &&
                structuredClone({
                    ...measurement,
                    rows: rows && (rows.length > 12 ? [...rows.slice(0, 6), ...rows.slice(-6)] : rows),
                    values: { ...measurement.values, ...(rows && { totalRows: rows.length }) }
                })
        });
        return id;
    }

    readEvidence(id: string, project?: string): OpenFOAMResultsEvidence | undefined {
        const evidence = this.resultsEvidence.get(id);
        return evidence?.project === project ? evidence : undefined;
    }

    /** Fires after the published snapshot actually changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Fires when a capability asks the dashboard to drop stale build/run state. */
    readonly onSessionReset: Event<boolean> = this.onSessionResetEmitter.event;

    /** Current immutable snapshot. */
    getSnapshot(): OpenFOAMUiContextSnapshot {
        return this.snapshot;
    }

    /** Publish a whole bounded snapshot; no-op when nothing changed. */
    publish(snapshot: OpenFOAMUiContextSnapshot): void {
        let clearEvidence = false;
        if (snapshot.dashboardVisible !== true) {
            this.evidenceScope = {};
            clearEvidence = true;
        } else if (
            snapshot.projectFile !== undefined &&
            this.evidenceScope.project !== undefined &&
            snapshot.projectFile !== this.evidenceScope.project
        ) {
            this.evidenceScope = {};
            this.evidence.clear();
            clearEvidence = true;
        }
        const payload = clearEvidence ? withoutEvidenceIds(snapshot) : snapshot;
        const finalized = finalizeSnapshot({
            ...(this.evidenceScope.reviewEvidenceId !== undefined ? { reviewEvidenceId: this.evidenceScope.reviewEvidenceId } : {}),
            ...(this.evidenceScope.reviewRevision !== undefined ? { reviewRevision: this.evidenceScope.reviewRevision } : {}),
            ...(this.evidenceScope.studyEvidenceId !== undefined ? { studyEvidenceId: this.evidenceScope.studyEvidenceId } : {}),
            ...(this.evidenceScope.viewRecipeEvidenceId !== undefined
                ? { viewRecipeEvidenceId: this.evidenceScope.viewRecipeEvidenceId }
                : {}),
            ...payload
        });
        if (snapshotKey(finalized) === snapshotKey(this.snapshot)) {
            return;
        }
        this.snapshot = finalized;
        this.onDidChangeEmitter.fire();
    }

    /** Ask the dashboard to clear build/run state that no longer matches the project. */
    requestSessionReset(openCase = false): void {
        this.evidenceScope = {};
        this.evidence.clear();
        this.publish(withoutEvidenceIds(this.snapshot));
        this.onSessionResetEmitter.fire(openCase);
    }

    /** Clear every published field while keeping the dashboard hidden. */
    reset(): void {
        this.evidenceScope = {};
        this.evidence.clear();
        this.publish(OPENFOAM_UI_CONTEXT_DEFAULT_SNAPSHOT);
    }

    dispose(): void {
        this.onDidChangeEmitter.dispose();
        this.onSessionResetEmitter.dispose();
    }
}
