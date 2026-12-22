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
 * Feature tree panel for `.nuke-cad` documents.
 *
 * Lists datums, sketches, and features in document order. Each row exposes
 * selection, suppression toggle, and build-status markers from the last
 * document rebuild. Sketches can be edited and features can be deleted (with
 * dependent rejection surfaced inline).
 *
 * @module nuke-cad/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Disposable } from '@theia/core/lib/common/disposable';
import { MessageService } from '@theia/core/lib/common/message-service';
import { CommandService } from '@theia/core/lib/common/command';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { NukeCadCommands } from '../../commands';
import { CadDocumentStore, getAssemblySection, type AssemblySection } from '../../document/cad-document-store';
import {
    cadFeatureDisplayName,
    isFeatureDeleteConfirmationStale,
    type FeatureDeleteConfirmationSnapshot,
    type FeatureDeletePlan,
    type FeatureDeletePlanRow
} from '../../document/feature-delete-plan';
import { validateAssemblyDocument } from '../../../common/assembly-document';
import { NukeCadStateManager } from '../../state/nuke-cad-state-manager';
import {
    type NukeCadDocument,
    type BodyDef,
    type FeatureDef,
    type SketchDef,
    type DatumPlane,
    type CurveDef,
    normalizeBodyMaterialInput
} from '../../../common/cad-document';
import { type FeatureResult, type ReferenceResolutionCandidate, type ReferenceResolutionResult } from '../../../common/nuke-cad-protocol';
import { type DocumentSelection } from '../../document/cad-document-store';
import { type EdgeFingerprint, type FaceFingerprint, type TopologyRef } from '../../../common/topology-refs';
import { NukeDialog, NukeEmptyState, NukeSearchInput, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import { Tooltip, useTooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import { CurveDialog } from './curve-dialog';
import { featureTreeCommand, featureTreeIcon } from './feature-tree-model';
import { FeatureActionsMenu } from './feature-actions-menu';
import { filterFeatureTree, type FeatureTreeRows, type FeatureTreeStatusFilter } from './feature-tree-filter';
import {
    assessRepairCandidate,
    createRepairPreviewRequest,
    resolveTopologyRefAtPath,
    RepairPreviewRequestState,
    type CadFeatureTreeRepairPreviewHost,
    type RepairApplyOutcome,
    type RepairApplyRequest,
    type RepairCandidateAssessment,
    type RepairPreviewRequest,
    type RepairPreviewRequestTemplate,
    type RepairReferenceObservation
} from './repair-preview-model';
import {
    repairPreviewProvenanceKey,
    type RepairPreviewProvenance,
    type RepairPreviewTarget,
    type RepairPreviewTessellation
} from '../../geometry/repair-preview';
import './feature-tree.css';

/** Message shown when a delete confirmation no longer matches the live document. */
export const FEATURE_DELETE_STALE_MESSAGE = 'The model changed. Review the features again.';

/** Snapshot captured when a cascade-delete confirmation opens. */
interface FeatureDeleteDialogState {
    readonly plan: FeatureDeletePlan;
    readonly snapshot: FeatureDeleteConfirmationSnapshot;
    readonly busy: boolean;
}

/** One-shot focus request applied after a dialog closes. */
interface FeatureTreeFocusRequest {
    readonly id: string;
    readonly token: number;
}

/**
 * Nearest feature to `rootId` that survives a cascade removal, in document
 * order: the next surviving feature after the root, else the previous one.
 */
function nearestSurvivingFeatureId(doc: NukeCadDocument, removedIds: ReadonlySet<string>, rootId: string): string | undefined {
    const features = doc.features;
    const rootIndex = features.findIndex((feature) => feature.id === rootId);
    if (rootIndex < 0) {
        return undefined;
    }
    for (let index = rootIndex + 1; index < features.length; index++) {
        if (!removedIds.has(features[index].id)) {
            return features[index].id;
        }
    }
    for (let index = rootIndex - 1; index >= 0; index--) {
        if (!removedIds.has(features[index].id)) {
            return features[index].id;
        }
    }
    return undefined;
}

/** Compact display form of a feature id; the full id stays in the tooltip. */
function shortFeatureId(id: string): string {
    return id.length <= 16 ? id : `${id.slice(0, 10)}…${id.slice(-4)}`;
}

@injectable()
export class CadFeatureTreeWidget extends ReactWidget {
    static readonly ID = 'nuke-cad-feature-tree-widget';
    static readonly LABEL = 'Feature Tree';

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(CommandService)
    protected readonly commandService: CommandService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(CadDocumentStore)
    protected readonly documentStore: CadDocumentStore;

    @inject(NukeCadStateManager)
    protected readonly stateManager: NukeCadStateManager;

    constructor(options?: any) {
        super(options);
        // Sidebar panels scroll natively (see the panel CSS) — no PerfectScrollbar thumb overlay.
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = CadFeatureTreeWidget.ID;
        this.title.label = CadFeatureTreeWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-nuke-cad-feature-tree';

        this.observedReferenceResults = this.documentStore.getReferenceResults();
        this.referenceObservationStamp = {
            documentEpoch: this.documentStore.documentEpoch,
            revision: this.documentStore.revision
        };
        this.toDispose.push(Disposable.create(() => this.clearRepairPreview()));
        this.toDispose.push(
            Disposable.create(
                this.documentStore.onChange(() => {
                    this.refreshReferenceObservation(true);
                    this.update();
                })
            )
        );
        this.toDispose.push(this.stateManager.onHiddenSolidsChange(() => this.invalidateRepairPreview()));
        this.toDispose.push(this.stateManager.onModelChange(() => this.invalidateRepairPreview()));
        this.toDispose.push(this.stateManager.onSolidSummariesChange(() => this.update()));
        this.update();
    }

    /**
     * Highlight a body's solids in the viewport (shared state manager), so
     * clicking a body or feature row shows which geometry it owns. A no-op
     * while the body has no tessellated solids (nothing built yet).
     */
    protected highlightBodyInViewport(bodyId: string | undefined): void {
        if (bodyId === undefined) {
            return;
        }
        const solidIds = this.stateManager.solidSummaries.filter((s) => s.bodyId === bodyId).map((s) => s.solidId);
        if (solidIds.length === 0) {
            return;
        }
        this.stateManager.setSelection({ solidId: solidIds[0], solidIds });
    }

    private revealRequest?: { kind: 'feature' | 'sketch' | 'curve'; id: string; epoch: number };
    private deleteDialog?: FeatureDeleteDialogState;
    private focusFeatureRequest?: FeatureTreeFocusRequest;
    private focusFeatureToken = 0;
    private repairPreviewHost?: CadFeatureTreeRepairPreviewHost;
    private activeRepairPreview?: RepairPreviewRequest;
    private repairPreviewGeneration = 0;
    private observedReferenceResults?: readonly ReferenceResolutionResult[];
    private referenceObservationStamp: RepairReferenceObservation = { documentEpoch: 0, revision: 0 };

    /** Optional direct callback for transient repair-preview requests. */
    onRepairPreviewChange?: (request: RepairPreviewRequest | undefined) => void;

    /**
     * Install the coordinator's repair-preview hooks (current provenance,
     * tessellation rows, visibility hooks and transient highlight callback).
     */
    setRepairPreviewHost(host?: CadFeatureTreeRepairPreviewHost): void {
        this.clearRepairPreview();
        this.repairPreviewHost = host;
        this.repairPreviewGeneration += 1;
        this.update();
    }

    /** Re-render and clear the active preview after section/hide/build context changes. */
    invalidateRepairPreview(): void {
        this.clearRepairPreview();
        this.repairPreviewGeneration += 1;
        this.update();
    }

    private emitRepairPreview(request: RepairPreviewRequest | undefined): void {
        if (request === undefined && this.activeRepairPreview === undefined) {
            return;
        }
        this.activeRepairPreview = request;
        this.repairPreviewHost?.onRepairPreviewChange?.(request);
        this.onRepairPreviewChange?.(request);
    }

    private clearRepairPreview(): void {
        if (this.activeRepairPreview === undefined) {
            return;
        }
        this.activeRepairPreview = undefined;
        this.repairPreviewHost?.onRepairPreviewChange?.(undefined);
        this.onRepairPreviewChange?.(undefined);
    }

    private refreshReferenceObservation(clearPreview: boolean): void {
        const results = this.documentStore.getReferenceResults();
        if (results === this.observedReferenceResults) {
            return;
        }
        this.observedReferenceResults = results;
        this.referenceObservationStamp = {
            documentEpoch: this.documentStore.documentEpoch,
            revision: this.documentStore.revision
        };
        if (clearPreview) {
            this.clearRepairPreview();
            this.repairPreviewGeneration += 1;
        }
    }

    private isRepairTargetHidden(target: RepairPreviewTarget): boolean {
        return (this.repairPreviewHost?.isHidden?.(target) ?? false) || this.stateManager.isSolidHidden(target.solidId);
    }

    private isRepairTargetSectionClipped(target: RepairPreviewTarget): boolean {
        return this.repairPreviewHost?.isSectionClipped?.(target) ?? false;
    }

    /**
     * Revalidate the result stamp, original reference and candidate membership
     * against live store state immediately before replacing the reference.
     */
    private applyRepair(input: RepairApplyRequest): RepairApplyOutcome {
        const document = this.documentStore.document;
        if (document === undefined) {
            const error = 'No CAD document is active.';
            this.messageService.error(error);
            return { success: false, error };
        }
        const results = this.documentStore.getReferenceResults();
        const result = results.find(
            (entry) => entry.featureId === input.featureId && entry.path === input.path && entry.kind === input.kind
        );
        if (result === undefined) {
            const error = 'This reference result is no longer current. Reopen repair.';
            this.messageService.error(error);
            return { success: false, error };
        }
        const assessment = assessRepairCandidate({
            document,
            result,
            candidate: {
                candidateId: input.candidateId,
                score: 0,
                fingerprint: input.fingerprint
            },
            documentEpoch: this.documentStore.documentEpoch,
            revision: this.documentStore.revision,
            observedResults: this.referenceObservationStamp,
            originalReference: input.originalReference,
            currentProvenance: this.repairPreviewHost?.getCurrentProvenance?.(),
            tessellation: this.repairPreviewHost?.getTessellation?.(),
            isHidden: (target) => this.isRepairTargetHidden(target),
            isSectionClipped: (target) => this.isRepairTargetSectionClipped(target)
        });
        if (!assessment.canApply) {
            const error = assessment.applyDisabledReason ?? 'This repair candidate is no longer current. Reopen repair.';
            this.messageService.error(error);
            return { success: false, error };
        }
        const fingerprint = assessment.applyFingerprint ?? input.fingerprint;
        const applied = this.documentStore.replaceTopologyRef(input.path, fingerprint);
        if (!applied.success) {
            const error = applied.error || 'Failed to repair reference.';
            this.messageService.error(error);
            return { success: false, error };
        }
        this.clearRepairPreview();
        void this.commandService.executeCommand(NukeCadCommands.REBUILD_GEOMETRY.id);
        return { success: true };
    }

    /** An explicit viewport reveal may target the already selected feature. */
    revealFeature(id: string): void {
        this.revealTarget({ kind: 'feature', id });
    }

    /**
     * Typed reveal by object kind and stable id (never display name or row
     * index). Missing targets explain and refresh the list instead of
     * selecting another row. Selecting the target rides the normal store/tree
     * handlers; a sketch without rendered geometry still reveals its row.
     */
    revealTarget(target: { readonly kind: 'feature' | 'sketch' | 'curve'; readonly id: string }): void {
        const doc = this.documentStore.document;
        if (doc === undefined) {
            return;
        }
        const exists =
            target.kind === 'feature'
                ? doc.features.some((feature) => feature.id === target.id)
                : target.kind === 'sketch'
                  ? doc.sketches.some((sketch) => sketch.id === target.id)
                  : doc.curves.some((curve) => curve.id === target.id);
        if (!exists) {
            this.revealRequest = undefined;
            this.messageService.warn('That item is no longer in the document.');
            this.update();
            return;
        }
        this.revealRequest = { kind: target.kind, id: target.id, epoch: this.documentStore.documentEpoch };
        if (target.kind === 'sketch') {
            this.documentStore.selectSketch(target.id);
        } else if (target.kind === 'curve') {
            this.documentStore.selectCurve(target.id);
        } else {
            this.documentStore.selectFeature(target.id);
            this.highlightBodyInViewport(doc.features.find((feature) => feature.id === target.id)?.body);
        }
        this.update();
    }

    protected render(): React.ReactNode {
        return (
            <CadFeatureTreeComponent
                key={this.documentStore.documentEpoch}
                reveal={this.revealRequest?.epoch === this.documentStore.documentEpoch ? this.revealRequest : undefined}
                deleteDialog={this.deleteDialog}
                focusFeature={this.focusFeatureRequest}
                onCancelDelete={() => this.cancelDeleteFeature()}
                onConfirmDelete={() => void this.confirmDeleteFeature()}
                document={this.documentStore.document}
                selection={this.documentStore.selection}
                featureResults={this.documentStore.featureResults}
                referenceResults={this.documentStore.getReferenceResults()}
                documentEpoch={this.documentStore.documentEpoch}
                revision={this.documentStore.revision}
                referenceObservation={this.referenceObservationStamp}
                repairPreviewGeneration={this.repairPreviewGeneration}
                currentProvenance={this.repairPreviewHost?.getCurrentProvenance?.()}
                tessellation={this.repairPreviewHost?.getTessellation?.()}
                isRepairTargetHidden={(target) => this.isRepairTargetHidden(target)}
                isRepairTargetSectionClipped={(target) => this.isRepairTargetSectionClipped(target)}
                onRepairPreviewChange={(request) => this.emitRepairPreview(request)}
                onApplyRepair={(input) => this.applyRepair(input)}
                onSelectSketch={(id) => this.documentStore.selectSketch(id)}
                onSelectFeature={(id) => {
                    this.documentStore.selectFeature(id);
                    this.highlightBodyInViewport(this.documentStore.document?.features.find((f) => f.id === id)?.body);
                }}
                onSelectBody={(id) => {
                    this.documentStore.selectBody(id);
                    this.highlightBodyInViewport(id);
                }}
                onToggleSuppressed={(id, value) => this.handleToggleSuppressed(id, value)}
                onDeleteFeature={(id) => void this.handleDeleteFeature(id)}
                onRenameFeature={(id, name) => this.handleRenameFeature(id, name)}
                onRenameBody={(id, name) => this.handleRenameBody(id, name)}
                onSetBodyMaterial={(id, material) => this.handleSetBodyMaterial(id, material)}
                onReorderFeatures={(orderedIds) => this.handleReorderFeatures(orderedIds)}
                onEditSketch={(id) => this.commandService.executeCommand(NukeCadCommands.EDIT_SKETCH.id, id)}
                onNewSketch={() => this.commandService.executeCommand(NukeCadCommands.NEW_SKETCH.id)}
                onNewDocument={() => void this.commandService.executeCommand(NukeCadCommands.NEW_DOCUMENT.id)}
                onOpenViewport={() => void this.commandService.executeCommand(NukeCadCommands.OPEN_CAD_VIEWPORT.id)}
                onEditFeature={(id) => this.commandService.executeCommand(NukeCadCommands.EDIT_FEATURE.id, id)}
                onExportPython={() => void this.commandService.executeCommand(NukeCadCommands.EXPORT_PYTHON.id)}
                fileDialogService={this.fileDialogService}
                fileService={this.fileService}
                onAddCurve={(def) => this.handleAddCurve(def)}
                onUpdateCurve={(id, def) => this.handleUpdateCurve(id, def)}
                onRenameCurve={(id, name) => this.handleRenameCurve(id, name)}
                onDeleteCurve={(id) => this.handleDeleteCurve(id)}
                onSelectCurve={(id) => this.handleSelectCurve(id)}
                onStartFeatureCreation={(type) => {
                    const command = featureTreeCommand(type);
                    if (command !== undefined) {
                        void this.commandService.executeCommand(command.id);
                    }
                }}
                onRenameInstance={(id, newId) => this.handleRenameInstance(id, newId)}
                onDeleteInstance={(id) => this.handleDeleteInstance(id)}
                onGroundInstance={(id) => this.handleGroundInstance(id)}
                onDeleteMate={(id) => this.handleDeleteMate(id)}
            />
        );
    }

    private handleRenameInstance(id: string, newId: string): void {
        const result = this.documentStore.renameInstance(id, newId);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to rename instance.');
        }
    }

    private handleDeleteInstance(id: string): void {
        const result = this.documentStore.deleteInstance(id);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete instance.');
        }
    }

    private handleGroundInstance(id: string): void {
        const result = this.documentStore.setGrounded(id);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to ground instance.');
        }
    }

    private handleDeleteMate(id: string): void {
        const result = this.documentStore.deleteMate(id);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete mate.');
        }
    }

    private handleToggleSuppressed(id: string, value: boolean): void {
        const result = this.documentStore.setFeatureSuppressed(id, value);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to toggle suppression.');
        }
    }

    private handleDeleteFeature(id: string): void {
        if (this.deleteDialog !== undefined) {
            return;
        }
        const planned = this.documentStore.planFeatureDelete(id);
        if (!planned.ok) {
            this.messageService.error(planned.error || 'Failed to delete feature.');
            return;
        }
        if (planned.plan.dependentCount === 0) {
            const result = this.documentStore.deleteFeature(id, 'error');
            if (!result.success) {
                this.messageService.error(result.error || 'Failed to delete feature.');
            }
            return;
        }
        this.deleteDialog = {
            plan: planned.plan,
            snapshot: {
                rootId: planned.plan.rootId,
                documentEpoch: this.documentStore.documentEpoch,
                revision: this.documentStore.revision
            },
            busy: false
        };
        this.update();
    }

    private cancelDeleteFeature(): void {
        const dialog = this.deleteDialog;
        if (dialog === undefined || dialog.busy) {
            return;
        }
        this.deleteDialog = undefined;
        this.focusFeatureRequest = { id: dialog.plan.rootId, token: ++this.focusFeatureToken };
        this.update();
    }

    private async confirmDeleteFeature(): Promise<void> {
        const dialog = this.deleteDialog;
        if (dialog === undefined || dialog.busy) {
            return;
        }
        // Mark busy before the first await so a second click cannot submit twice.
        this.deleteDialog = { ...dialog, busy: true };
        this.update();
        await Promise.resolve();
        if (this.deleteDialog === undefined) {
            return;
        }
        const current: FeatureDeleteConfirmationSnapshot = {
            rootId: dialog.plan.rootId,
            documentEpoch: this.documentStore.documentEpoch,
            revision: this.documentStore.revision
        };
        if (isFeatureDeleteConfirmationStale(dialog.snapshot, current)) {
            this.deleteDialog = undefined;
            this.focusFeatureRequest = { id: dialog.plan.rootId, token: ++this.focusFeatureToken };
            this.messageService.warn(FEATURE_DELETE_STALE_MESSAGE);
            this.update();
            return;
        }
        const documentBefore = this.documentStore.document;
        const removalIds = new Set(dialog.plan.removalIds);
        const survivingId =
            documentBefore === undefined ? undefined : nearestSurvivingFeatureId(documentBefore, removalIds, dialog.plan.rootId);
        this.deleteDialog = undefined;
        this.focusFeatureRequest = { id: survivingId ?? dialog.plan.rootId, token: ++this.focusFeatureToken };
        const result = this.documentStore.deleteFeature(dialog.plan.rootId, 'cascade');
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete feature.');
            this.update();
        }
    }

    private handleRenameFeature(id: string, name: string): void {
        const result = this.documentStore.renameFeature(id, name);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to rename feature.');
        }
    }

    private handleRenameBody(id: string, name: string): void {
        const result = this.documentStore.renameBody(id, name);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to rename body.');
        }
    }

    private handleSetBodyMaterial(id: string, material?: string): void {
        const result = this.documentStore.setBodyMaterial(id, material);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to set body material.');
        }
    }

    private handleAddCurve(def: CurveDef): void {
        const result = this.documentStore.addCurve(def);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to add curve.');
        }
    }

    private handleUpdateCurve(id: string, def: CurveDef): void {
        const result = this.documentStore.updateCurve(id, def);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to update curve.');
        }
    }

    private handleRenameCurve(id: string, name: string): void {
        const result = this.documentStore.renameCurve(id, name);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to rename curve.');
        }
    }

    private handleDeleteCurve(id: string): void {
        const result = this.documentStore.deleteCurve(id);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to delete curve.');
        }
    }

    private handleSelectCurve(id: string | undefined): void {
        this.documentStore.selectCurve(id);
    }

    private handleReorderFeatures(orderedIds: string[]): void {
        const result = this.documentStore.reorderFeatures(orderedIds);
        if (!result.success) {
            this.messageService.error(result.error || 'Failed to reorder features.');
        }
    }
}

interface CadFeatureTreeComponentProps {
    readonly reveal?: { readonly kind: 'feature' | 'sketch' | 'curve'; readonly id: string };
    readonly deleteDialog?: FeatureDeleteDialogState;
    readonly focusFeature?: FeatureTreeFocusRequest;
    readonly onCancelDelete: () => void;
    readonly onConfirmDelete: () => void;
    readonly document?: NukeCadDocument;
    readonly selection: DocumentSelection;
    readonly featureResults: ReadonlyMap<string, FeatureResult>;
    readonly referenceResults: readonly ReferenceResolutionResult[];
    readonly documentEpoch: number;
    readonly revision: number;
    readonly referenceObservation: RepairReferenceObservation;
    readonly repairPreviewGeneration: number;
    readonly currentProvenance?: RepairPreviewProvenance;
    readonly tessellation?: RepairPreviewTessellation;
    readonly isRepairTargetHidden: (target: RepairPreviewTarget) => boolean;
    readonly isRepairTargetSectionClipped: (target: RepairPreviewTarget) => boolean;
    readonly onRepairPreviewChange: (request: RepairPreviewRequest | undefined) => void;
    readonly onApplyRepair: (input: RepairApplyRequest) => RepairApplyOutcome;
    readonly onSelectSketch: (id: string | undefined) => void;
    readonly onSelectFeature: (id: string | undefined) => void;
    readonly onSelectBody: (id: string | undefined) => void;
    readonly onToggleSuppressed: (id: string, value: boolean) => void;
    readonly onDeleteFeature: (id: string) => void;
    readonly onRenameFeature: (id: string, name: string) => void;
    readonly onRenameBody: (id: string, name: string) => void;
    readonly onSetBodyMaterial: (id: string, material?: string) => void;
    readonly onReorderFeatures: (orderedIds: string[]) => void;
    readonly onEditSketch: (id: string) => void;
    readonly onEditFeature: (id: string) => void;
    readonly onNewSketch: () => void;
    readonly onNewDocument: () => void;
    readonly onOpenViewport: () => void;
    readonly onExportPython?: () => void;
    readonly fileDialogService: FileDialogService;
    readonly fileService: FileService;
    readonly onAddCurve: (def: CurveDef) => void;
    readonly onUpdateCurve: (id: string, def: CurveDef) => void;
    readonly onRenameCurve: (id: string, name: string) => void;
    readonly onDeleteCurve: (id: string) => void;
    readonly onSelectCurve: (id: string | undefined) => void;
    readonly onStartFeatureCreation: (type: FeatureDef['type']) => void;
    readonly onRenameInstance: (id: string, newId: string) => void;
    readonly onDeleteInstance: (id: string) => void;
    readonly onGroundInstance: (id: string) => void;
    readonly onDeleteMate: (id: string) => void;
}

function CadFeatureTreeComponent(props: CadFeatureTreeComponentProps): React.ReactElement {
    const doc = props.document;
    const assembly = doc && getAssemblySection(doc);
    const [query, setQuery] = React.useState('');
    const [status, setStatus] = React.useState<FeatureTreeStatusFilter>('all');
    const [paused, setPaused] = React.useState(false);
    // Filtering expands matching sections without overwriting the normal section layout.
    const [collapsed, setCollapsed] = React.useState<string[]>([]);
    const [filteredCollapsed, setFilteredCollapsed] = React.useState<string[]>([]);
    const [pendingReveal, setPendingReveal] = React.useState<string>();
    const panel = React.useRef<HTMLDivElement>(null);
    const filtered = !!query.trim() || status !== 'all';
    const rows = React.useMemo(
        () => doc && filterFeatureTree(doc, props.featureResults, query, status),
        [doc, props.featureResults, query, status]
    );
    const visible = paused && doc ? filterFeatureTree(doc, props.featureResults, '', 'all') : rows;
    const hasContent =
        doc &&
        !!(
            doc.datums.length ||
            doc.sketches.length ||
            doc.curves.length ||
            doc.bodies.length ||
            doc.features.length ||
            assembly?.instances.length ||
            assembly?.mates.length
        );
    const section = (title: string, count: number) => {
        const collapsedSections = filtered ? filteredCollapsed : collapsed;
        const update = filtered ? setFilteredCollapsed : setCollapsed;
        return {
            title,
            count,
            hidden: filtered && !paused && !count,
            collapsed: collapsedSections.includes(title),
            onCollapse: (close: boolean) =>
                update((current) => (close ? [...new Set([...current, title])] : current.filter((name) => name !== title)))
        };
    };
    const changeFilters = (text: string, filter: FeatureTreeStatusFilter): void => {
        setQuery(text);
        setStatus(filter);
        setPaused(false);
        setFilteredCollapsed([]);
    };

    // Selection alone never changes the results. Only a new explicit reveal may
    // pause a filtering view (without clearing the stored filters) and expand
    // the target's section.
    React.useLayoutEffect(() => {
        if (!props.reveal) {
            return;
        }
        const { kind, id } = props.reveal;
        const inFilteredRows =
            kind === 'feature'
                ? rows?.features.some((feature) => feature.id === id)
                : kind === 'sketch'
                  ? rows?.sketches.some((sketch) => sketch.id === id)
                  : rows?.curves.some((curve) => curve.id === id);
        setPaused(filtered && inFilteredRows !== true);
        const sectionTitle = kind === 'feature' ? 'Features' : kind === 'sketch' ? 'Sketches' : 'Curves';
        const expand = filtered ? setFilteredCollapsed : setCollapsed;
        expand((current) => current.filter((name) => name !== sectionTitle));
        setPendingReveal(`${kind}:${id}`);
    }, [props.reveal]);

    React.useLayoutEffect(() => {
        if (pendingReveal !== undefined) {
            const [kind, ...idParts] = pendingReveal.split(':');
            const id = idParts.join(':');
            const selector =
                kind === 'sketch'
                    ? '.feature-tree-row.sketch[data-sketch-id]'
                    : kind === 'curve'
                      ? '.feature-tree-row.curve[data-curve-id]'
                      : '.feature-tree-row.feature[data-feature-id]';
            const elements = panel.current?.querySelectorAll<HTMLElement>(selector);
            const target = Array.from(elements ?? []).find((element) =>
                kind === 'sketch'
                    ? element.dataset.sketchId === id
                    : kind === 'curve'
                      ? element.dataset.curveId === id
                      : element.dataset.featureId === id
            );
            target?.scrollIntoView({ block: 'nearest' });
            target?.focus({ preventScroll: true });
            setPendingReveal(undefined);
        }
    }, [pendingReveal]);

    // Return focus after a delete confirmation closes, without disturbing an
    // active tree filter: prefer the requested row, then the nearest visible
    // feature row in document order, then any tree focus target.
    React.useLayoutEffect(() => {
        const focusRequest = props.focusFeature;
        if (focusRequest === undefined) {
            return;
        }
        const container = panel.current;
        if (container === null) {
            return;
        }
        const rows = Array.from(container.querySelectorAll<HTMLElement>('.feature-tree-row[data-feature-id]'));
        let target = rows.find((element) => element.dataset.featureId === focusRequest.id);
        if (target === undefined && doc !== undefined) {
            const order = new Map(doc.features.map((feature, index) => [feature.id, index]));
            const requestedIndex = order.get(focusRequest.id) ?? order.size;
            let best: { element: HTMLElement; distance: number; after: boolean } | undefined;
            for (const row of rows) {
                const index = order.get(row.dataset.featureId ?? '');
                if (index === undefined) {
                    continue;
                }
                const distance = Math.abs(index - requestedIndex);
                const after = index >= requestedIndex;
                if (best === undefined || distance < best.distance || (distance === best.distance && after && !best.after)) {
                    best = { element: row, distance, after };
                }
            }
            target = best?.element;
        }
        if (target === undefined) {
            target =
                container.querySelector<HTMLElement>('.feature-tree-row[tabindex], .category-header-main, input[type=search]') ?? undefined;
        }
        if (target !== undefined) {
            target.scrollIntoView({ block: 'nearest' });
            target.focus({ preventScroll: true });
        }
    }, [props.focusFeature?.token]);

    const [renamingId, setRenamingId] = React.useState<string | undefined>();
    const [curveDialog, setCurveDialog] = React.useState<
        { readonly mode: 'create' } | { readonly mode: 'edit'; readonly curve: CurveDef } | undefined
    >();
    const [renameValue, setRenameValue] = React.useState('');
    const [repairPopover, setRepairPopover] = React.useState<
        | {
              featureId: string;
              anchor: HTMLElement;
              originalReferences: ReadonlyMap<string, TopologyRef>;
          }
        | undefined
    >();
    const closeRepairPopover = (): void => {
        const anchor = repairPopover?.anchor;
        props.onRepairPreviewChange(undefined);
        setRepairPopover(undefined);
        anchor?.focus({ preventScroll: true });
    };
    const bodyNameMap = React.useMemo(() => {
        const map = new Map<string, string>();
        if (doc !== undefined) {
            for (const body of doc.bodies) {
                map.set(body.id, body.name);
            }
        }
        return map;
    }, [doc?.bodies]);

    const featureIds = React.useMemo(() => doc?.features.map((f) => f.id) ?? [], [doc?.features]);

    const moveFeature = (id: string, direction: -1 | 1): void => {
        const idx = featureIds.indexOf(id);
        const newIdx = idx + direction;
        if (filtered || idx < 0 || newIdx < 0 || newIdx >= featureIds.length) {
            return;
        }
        const newIds = [...featureIds];
        [newIds[idx], newIds[newIdx]] = [newIds[newIdx], newIds[idx]];
        props.onReorderFeatures(newIds);
    };

    const startRenameBody = (body: BodyDef): void => {
        setRenamingId(body.id);
        setRenameValue(body.name);
    };

    const commitRenameBody = (): void => {
        if (renamingId !== undefined) {
            props.onRenameBody(renamingId, renameValue);
        }
        setRenamingId(undefined);
    };

    const cancelRenameBody = (): void => {
        setRenamingId(undefined);
    };

    return (
        <div className="cad-feature-tree-panel" ref={panel}>
            {doc && (
                <div className="cad-feature-tree-header">
                    <div className="header-info">
                        <h2>
                            <i className="codicon codicon-nuke-cad-feature-tree" />
                            Feature Tree
                        </h2>
                        <p className="header-description">{doc?.name ?? 'No CAD document open'}</p>
                    </div>
                    {doc !== undefined && props.onExportPython !== undefined && (
                        <Tooltip content="Export as Python" position="left">
                            <button className="theia-button secondary" aria-label="Export as Python" onClick={props.onExportPython}>
                                <span className="codicon codicon-code" />
                            </button>
                        </Tooltip>
                    )}
                </div>
            )}

            {!doc && (
                <NukeEmptyState
                    variant="illustration"
                    icon="nuke-cad-feature-tree"
                    title="No CAD document is open."
                    message="Create or open a .nuke-cad document to edit its feature tree."
                >
                    <button className="theia-button" onClick={props.onNewDocument}>
                        <span className="codicon codicon-add" /> New CAD Document
                    </button>
                    <button className="theia-button secondary" onClick={props.onOpenViewport}>
                        <span className="codicon codicon-window" /> Open CAD Viewport
                    </button>
                </NukeEmptyState>
            )}

            {doc && !hasContent && (
                <NukeEmptyState
                    variant="illustration"
                    icon="nuke-cad-sketch"
                    title="This document is empty."
                    message="Create the first sketch to start the feature tree."
                >
                    <button className="theia-button" onClick={props.onNewSketch}>
                        <span className="codicon codicon-add" /> New Sketch
                    </button>
                </NukeEmptyState>
            )}

            {doc && visible && hasContent && (
                <>
                    <div className="feature-tree-filters">
                        <NukeSearchInput
                            value={query}
                            ariaLabel="Search Feature Tree"
                            placeholder="Search tree…"
                            onChange={(text) => changeFilters(text, status)}
                        />
                        <div className="feature-tree-filter-options">
                            <NukeSelect
                                ariaLabel="Feature status"
                                value={status}
                                options={[
                                    { value: 'all', label: 'All' },
                                    { value: 'failed', label: 'Failed' },
                                    { value: 'stale', label: 'Stale' },
                                    { value: 'suppressed', label: 'Suppressed' }
                                ]}
                                onChange={(value) => changeFilters(query, value as FeatureTreeStatusFilter)}
                            />
                            <span role="status">
                                {paused
                                    ? 'Filters paused'
                                    : filtered
                                      ? `${visible.count} match${visible.count === 1 ? '' : 'es'}`
                                      : `${visible.count} item${visible.count === 1 ? '' : 's'}`}
                            </span>
                        </div>
                        {filtered && (
                            <button
                                type="button"
                                className="feature-tree-reset"
                                onClick={() => {
                                    if (paused) setPaused(false);
                                    else changeFilters('', 'all');
                                    panel.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
                                }}
                            >
                                {paused ? 'Return to results' : 'Reset filters'}
                            </button>
                        )}
                    </div>
                    <div className="cad-feature-tree-content" onKeyDown={navigateTree}>
                        {visible.count === 0 && <div className="feature-tree-empty">No matching items</div>}
                        <TreeSection {...section('Datums', visible.datums.length)}>
                            {visible.datums.map((datum) => (
                                <DatumRow key={datum.id} datum={datum} />
                            ))}
                        </TreeSection>

                        <TreeSection {...section('Sketches', visible.sketches.length)}>
                            {visible.sketches.map((sketch) => (
                                <SketchRow
                                    key={sketch.id}
                                    sketch={sketch}
                                    selected={props.selection.selectedSketchId === sketch.id}
                                    onSelect={() => props.onSelectSketch(sketch.id)}
                                    onEdit={() => props.onEditSketch(sketch.id)}
                                />
                            ))}
                        </TreeSection>

                        <TreeSection
                            {...section('Curves', visible.curves.length)}
                            action={
                                <Tooltip content="New Curve" position="left">
                                    <button
                                        aria-label="New Curve"
                                        className="theia-button secondary feature-tree-section-action"
                                        onClick={() => setCurveDialog({ mode: 'create' })}
                                    >
                                        <span className="codicon codicon-add" />
                                    </button>
                                </Tooltip>
                            }
                        >
                            {visible.curves.map((curve) => (
                                <CurveRow
                                    key={curve.id}
                                    curve={curve}
                                    selected={props.selection.selectedCurveId === curve.id}
                                    onSelect={() => props.onSelectCurve(curve.id)}
                                    onEdit={() => setCurveDialog({ mode: 'edit', curve })}
                                    onRename={(name) => props.onRenameCurve(curve.id, name)}
                                    onDelete={() => props.onDeleteCurve(curve.id)}
                                />
                            ))}
                        </TreeSection>

                        <TreeSection {...section('Bodies', visible.bodies.length)}>
                            {visible.bodies.map((body) => (
                                <BodyRow
                                    key={body.id}
                                    body={body}
                                    selected={props.selection.selectedBodyId === body.id}
                                    renaming={renamingId === body.id}
                                    renameValue={renameValue}
                                    onSelect={() => props.onSelectBody(body.id)}
                                    onRenameValueChange={setRenameValue}
                                    onRenameCommit={commitRenameBody}
                                    onRenameCancel={cancelRenameBody}
                                    onStartRename={() => startRenameBody(body)}
                                    onSetBodyMaterial={props.onSetBodyMaterial}
                                />
                            ))}
                        </TreeSection>

                        <TreeSection {...section('Features', visible.features.length)}>
                            {visible.features.map((feature, index) => (
                                <FeatureRow
                                    key={feature.id}
                                    feature={feature}
                                    filtered={filtered}
                                    isFirst={index === 0}
                                    isLast={index === doc.features.length - 1}
                                    result={props.featureResults.get(feature.id)}
                                    referenceResults={props.referenceResults.filter((r) => r.featureId === feature.id)}
                                    bodyNameMap={bodyNameMap}
                                    selected={props.selection.selectedFeatureId === feature.id}
                                    onSelect={() => props.onSelectFeature(feature.id)}
                                    onToggleSuppressed={props.onToggleSuppressed}
                                    onDelete={props.onDeleteFeature}
                                    onEditFeature={props.onEditFeature}
                                    onRenameFeature={props.onRenameFeature}
                                    onMoveUp={(id) => moveFeature(id, -1)}
                                    onMoveDown={(id) => moveFeature(id, 1)}
                                    onOpenRepairPopover={(featureId, anchor) => {
                                        if (doc === undefined) {
                                            return;
                                        }
                                        const originalReferences = new Map<string, TopologyRef>();
                                        for (const result of props.referenceResults.filter((item) => item.featureId === featureId)) {
                                            const current = resolveTopologyRefAtPath(doc, result.path);
                                            if (current !== undefined) {
                                                originalReferences.set(result.path, current);
                                            }
                                        }
                                        props.onRepairPreviewChange(undefined);
                                        setRepairPopover({ featureId, anchor, originalReferences });
                                    }}
                                />
                            ))}
                        </TreeSection>

                        {assembly !== undefined && assembly.instances.length > 0 && (
                            <AssemblySections
                                assembly={assembly}
                                visible={visible}
                                section={section}
                                documentName={doc.name}
                                onRenameInstance={props.onRenameInstance}
                                onDeleteInstance={props.onDeleteInstance}
                                onGroundInstance={props.onGroundInstance}
                                onDeleteMate={props.onDeleteMate}
                            />
                        )}
                    </div>
                </>
            )}
            {repairPopover !== undefined && doc !== undefined && (
                <RepairPopover
                    key={repairPopover.featureId}
                    document={doc}
                    featureId={repairPopover.featureId}
                    results={props.referenceResults}
                    anchor={repairPopover.anchor}
                    originalReferences={repairPopover.originalReferences}
                    documentEpoch={props.documentEpoch}
                    revision={props.revision}
                    referenceObservation={props.referenceObservation}
                    repairPreviewGeneration={props.repairPreviewGeneration}
                    currentProvenance={props.currentProvenance}
                    tessellation={props.tessellation}
                    isHidden={props.isRepairTargetHidden}
                    isSectionClipped={props.isRepairTargetSectionClipped}
                    onPreviewChange={props.onRepairPreviewChange}
                    onApplyRepair={props.onApplyRepair}
                    onClose={closeRepairPopover}
                />
            )}
            {curveDialog !== undefined && doc !== undefined && (
                <CurveDialog
                    document={doc}
                    curve={curveDialog.mode === 'edit' ? curveDialog.curve : undefined}
                    fileDialogService={props.fileDialogService}
                    fileService={props.fileService}
                    onClose={() => setCurveDialog(undefined)}
                    onSubmit={(def) => {
                        if (curveDialog.mode === 'edit') {
                            props.onUpdateCurve(curveDialog.curve.id, def);
                        } else {
                            props.onAddCurve(def);
                        }
                        setCurveDialog(undefined);
                    }}
                />
            )}
            {props.deleteDialog !== undefined && (
                <FeatureDeleteDialog
                    plan={props.deleteDialog.plan}
                    busy={props.deleteDialog.busy}
                    onCancel={props.onCancelDelete}
                    onConfirm={props.onConfirmDelete}
                />
            )}
        </div>
    );
}

interface FeatureDeleteDialogProps {
    readonly plan: FeatureDeletePlan;
    readonly busy: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}

/**
 * Cascade-delete confirmation: the requested root is listed separately, then
 * every dependent in document order with its direct cause. Cancel takes the
 * initial focus; the destructive action is visually distinct and disabled
 * while a confirmation is already submitting.
 */
function FeatureDeleteDialog(props: FeatureDeleteDialogProps): React.ReactElement {
    const { plan } = props;
    const root = plan.rows.find((row) => row.isRoot);
    const dependents = plan.rows.filter((row) => !row.isRoot);
    const count = plan.totalCount;
    const label = `Delete ${count} feature${count === 1 ? '' : 's'}`;
    return (
        <NukeDialog
            title={`${label}?`}
            onClose={props.busy ? undefined : props.onCancel}
            className="cad-feature-delete-dialog"
            maxWidth={460}
            footer={
                <>
                    <button
                        type="button"
                        className="theia-button secondary feature-delete-cancel-button"
                        data-nuke-dialog-initial-focus={true}
                        disabled={props.busy}
                        onClick={props.onCancel}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="theia-button feature-delete-confirm-button"
                        disabled={props.busy}
                        onClick={props.onConfirm}
                    >
                        {label}
                    </button>
                </>
            }
        >
            {root !== undefined && (
                <section className="feature-delete-section" aria-label="Selected feature">
                    <h3 className="feature-delete-section-title">Selected feature</h3>
                    <ul className="feature-delete-list">
                        <FeatureDeleteRow row={root} />
                    </ul>
                </section>
            )}
            {dependents.length > 0 && (
                <section className="feature-delete-section" aria-label="Dependent features">
                    <h3 className="feature-delete-section-title">{`Dependent feature${dependents.length === 1 ? '' : 's'}`}</h3>
                    <ul className="feature-delete-list feature-delete-dependent-list">
                        {dependents.map((row) => (
                            <FeatureDeleteRow key={row.id} row={row} />
                        ))}
                    </ul>
                </section>
            )}
            <p className="feature-delete-undo-note">Undo restores these features in this document.</p>
        </NukeDialog>
    );
}

function FeatureDeleteRow(props: { readonly row: FeatureDeletePlanRow }): React.ReactElement {
    const { row } = props;
    return (
        <li className="feature-delete-row" data-feature-id={row.id}>
            <div className="feature-delete-row-main">
                <span className="feature-delete-row-name">{row.name}</span>
                <span className="feature-delete-row-type">{row.typeLabel}</span>
                <Tooltip content={`Feature ID: ${row.id}`} position="top">
                    <span className="feature-delete-row-id" aria-label={`Feature ID ${row.id}`}>
                        {shortFeatureId(row.id)}
                    </span>
                </Tooltip>
            </div>
            {row.causes.length > 0 && (
                <div className="feature-delete-row-causes">
                    {row.causes.map((cause) => (
                        <span key={cause.parentId} className="feature-delete-cause">
                            {`Uses ${cadFeatureDisplayName({ name: cause.parentName, type: cause.parentType })}`}
                        </span>
                    ))}
                </div>
            )}
            {row.suppressed && <span className="feature-delete-suppressed">Suppressed</span>}
        </li>
    );
}

function navigateTree(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const target = event.target as HTMLElement;
    if (!target.matches('.category-header-main, .feature-tree-row')) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.category-header-main, .feature-tree-row[tabindex]'));
    const index = items.indexOf(target);
    if (index >= 0) {
        event.preventDefault();
        event.stopPropagation();
        items[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
}

interface TreeSectionProps {
    readonly hidden: boolean;
    readonly collapsed: boolean;
    readonly onCollapse: (collapsed: boolean) => void;
    readonly title: string;
    readonly count: number;
    readonly children: React.ReactNode;
    readonly action?: React.ReactNode;
}

/**
 * BOM-style row activation: Enter/Space on a focused row runs the same action
 * as a click. Keydowns originating in a nested button or rename input keep
 * their native behavior (the button activates itself; the input edits).
 */
function activateOnRowKey(event: React.KeyboardEvent, activate: () => void): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
        return;
    }
    if ((event.target as HTMLElement).closest('button, input, select, textarea')) {
        return;
    }
    event.preventDefault();
    activate();
}

function TreeSection(props: TreeSectionProps): React.ReactElement | null {
    if (props.hidden) return null;
    const { collapsed, onCollapse } = props;
    return (
        <div className="feature-tree-section">
            <div className="category-header">
                <span
                    className="category-header-main"
                    role="button"
                    tabIndex={0}
                    aria-expanded={!collapsed}
                    onClick={() => onCollapse(!collapsed)}
                    onKeyDown={(event) => {
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                            event.preventDefault();
                            onCollapse(event.key === 'ArrowLeft');
                        } else activateOnRowKey(event, () => onCollapse(!collapsed));
                    }}
                >
                    <i className={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} />
                    <span>{props.title}</span>
                    <span className="count-badge">{props.count}</span>
                </span>
                {props.action}
            </div>
            {!collapsed && <div className="feature-tree-rows">{props.children}</div>}
        </div>
    );
}

interface InlineRenameProps {
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly onCommit: () => void;
    readonly onCancel: () => void;
}

function InlineRename(props: InlineRenameProps): React.ReactElement {
    return (
        <input
            className="feature-tree-rename-input"
            aria-label="New name"
            onClick={(event) => event.stopPropagation()}
            value={props.value}
            onChange={(e) => props.onChange(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.currentTarget.blur();
                    e.currentTarget.closest<HTMLElement>('.feature-tree-row')?.focus();
                } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    const row = e.currentTarget.closest<HTMLElement>('.feature-tree-row');
                    props.onCancel();
                    requestAnimationFrame(() => row?.focus());
                }
            }}
            onBlur={props.onCommit}
            autoFocus
        />
    );
}

interface DatumRowProps {
    readonly datum: DatumPlane;
}

function DatumRow(props: DatumRowProps): React.ReactElement {
    const tooltip = useTooltip(`${props.datum.kind}${props.datum.offset !== undefined ? ` offset ${props.datum.offset}` : ''}`, 'top');
    return (
        <>
            <div className="feature-tree-row datum" tabIndex={0}>
                <span className="codicon codicon-nuke-cad-datum feature-tree-icon" />
                <span className="feature-tree-label" onMouseEnter={tooltip.onMouseEnter} onMouseLeave={tooltip.onMouseLeave}>
                    {props.datum.name}
                </span>
            </div>
            {tooltip.tooltipElement}
        </>
    );
}

interface SketchRowProps {
    readonly sketch: SketchDef;
    readonly selected: boolean;
    readonly onSelect: () => void;
    readonly onEdit: () => void;
}

function SketchRow(props: SketchRowProps): React.ReactElement {
    const tooltip = useTooltip('Click to select, edit to enter sketch mode', 'top');
    return (
        <>
            <div
                className={`feature-tree-row sketch${props.selected ? ' selected' : ''}`}
                data-sketch-id={props.sketch.id}
                role="button"
                tabIndex={0}
                onClick={props.onSelect}
                onKeyDown={(event) => activateOnRowKey(event, props.onSelect)}
            >
                <span className="codicon codicon-nuke-cad-sketch feature-tree-icon" />
                <span className="feature-tree-label" onMouseEnter={tooltip.onMouseEnter} onMouseLeave={tooltip.onMouseLeave}>
                    {props.sketch.name}
                </span>
                <Tooltip content="Edit Sketch" position="left">
                    <button
                        aria-label="Edit Sketch"
                        className="theia-button secondary feature-tree-action"
                        onClick={(e) => {
                            e.stopPropagation();
                            props.onEdit();
                        }}
                    >
                        <span className="codicon codicon-edit" />
                    </button>
                </Tooltip>
            </div>
            {tooltip.tooltipElement}
        </>
    );
}

interface BodyRowProps {
    readonly body: BodyDef;
    readonly selected: boolean;
    readonly renaming: boolean;
    readonly renameValue: string;
    readonly onSelect: () => void;
    readonly onRenameValueChange: (value: string) => void;
    readonly onRenameCommit: () => void;
    readonly onRenameCancel: () => void;
    readonly onStartRename: () => void;
    readonly onSetBodyMaterial: (id: string, material?: string) => void;
}

function BodyRow(props: BodyRowProps): React.ReactElement {
    const tooltip = useTooltip('Click to select body; double-click label to rename', 'top');
    const [editingMaterial, setEditingMaterial] = React.useState(false);
    const [materialValue, setMaterialValue] = React.useState('');
    const [materialError, setMaterialError] = React.useState<string | undefined>();

    const startEditMaterial = (): void => {
        setMaterialValue(props.body.material ?? '');
        setMaterialError(undefined);
        setEditingMaterial(true);
    };

    const cancelEditMaterial = (): void => {
        setEditingMaterial(false);
        setMaterialError(undefined);
    };

    const commitEditMaterial = (): void => {
        const result = normalizeBodyMaterialInput(materialValue);
        if ('error' in result) {
            setMaterialError(result.error);
            return;
        }
        props.onSetBodyMaterial(props.body.id, result.material);
        setEditingMaterial(false);
        setMaterialError(undefined);
    };

    return (
        <>
            <div
                className={`feature-tree-row body${props.selected ? ' selected' : ''}`}
                role="button"
                tabIndex={0}
                onClick={props.onSelect}
                onKeyDown={(event) => activateOnRowKey(event, props.onSelect)}
            >
                <span className="codicon codicon-nuke-cad-cube feature-tree-icon" />
                {props.renaming ? (
                    <InlineRename
                        value={props.renameValue}
                        onChange={props.onRenameValueChange}
                        onCommit={props.onRenameCommit}
                        onCancel={props.onRenameCancel}
                    />
                ) : (
                    <span
                        className="feature-tree-label"
                        onDoubleClick={props.onStartRename}
                        onMouseEnter={tooltip.onMouseEnter}
                        onMouseLeave={tooltip.onMouseLeave}
                    >
                        {bodyLabelText(props.body)}
                    </span>
                )}
                {!props.renaming && !editingMaterial && props.body.material !== undefined && (
                    <Tooltip content="In-CAD material tag" position="top">
                        <span className="feature-tree-kind-chip">{props.body.material}</span>
                    </Tooltip>
                )}
                {!props.renaming && editingMaterial && (
                    <input
                        className="feature-tree-rename-input"
                        value={materialValue}
                        placeholder="Material (e.g. UO2)"
                        onChange={(e) => {
                            setMaterialValue(e.target.value);
                            setMaterialError(undefined);
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                commitEditMaterial();
                            } else if (e.key === 'Escape') {
                                cancelEditMaterial();
                            }
                        }}
                        onBlur={commitEditMaterial}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                    />
                )}
                {!props.renaming && !editingMaterial && (
                    <Tooltip content={props.body.material !== undefined ? 'Edit material tag' : 'Set material tag'} position="left">
                        <button
                            aria-label={props.body.material !== undefined ? 'Edit material tag' : 'Set material tag'}
                            className="theia-button secondary feature-tree-action"
                            onClick={(e) => {
                                e.stopPropagation();
                                startEditMaterial();
                            }}
                        >
                            <span className="codicon codicon-tag" />
                        </button>
                    </Tooltip>
                )}
                {!props.renaming && !editingMaterial && (
                    <Tooltip content="Rename" position="left">
                        <button
                            aria-label="Rename"
                            className="theia-button secondary feature-tree-action"
                            onClick={(e) => {
                                e.stopPropagation();
                                props.onStartRename();
                            }}
                        >
                            <span className="codicon codicon-edit" />
                        </button>
                    </Tooltip>
                )}
            </div>
            {materialError !== undefined && (
                <div
                    className="feature-tree-row-body-material-error"
                    style={{ color: 'var(--theia-errorForeground)', fontSize: '11px', padding: '0 8px 4px 24px' }}
                >
                    {materialError}
                </div>
            )}
            {tooltip.tooltipElement}
        </>
    );
}

interface CurveRowProps {
    readonly curve: CurveDef;
    readonly selected: boolean;
    readonly onSelect: () => void;
    readonly onEdit: () => void;
    readonly onRename: (name: string) => void;
    readonly onDelete: () => void;
}

function CurveRow(props: CurveRowProps): React.ReactElement {
    const { curve } = props;
    const tooltip = useTooltip(`${curve.samples.length} samples · ${curve.source.kind}`, 'top');
    const [renaming, setRenaming] = React.useState(false);
    const [editName, setEditName] = React.useState(curve.name);

    const commitRename = (): void => {
        const name = editName.trim();
        if (name.length > 0 && name !== curve.name) {
            props.onRename(name);
        }
        setRenaming(false);
    };

    const cancelRename = (): void => {
        setEditName(curve.name);
        setRenaming(false);
    };

    return (
        <>
            <div
                className={`feature-tree-row curve${props.selected ? ' selected' : ''}`}
                data-curve-id={props.curve.id}
                role="button"
                tabIndex={0}
                onClick={props.onSelect}
                onKeyDown={(event) => activateOnRowKey(event, props.onSelect)}
            >
                <span className="codicon codicon-nuke-cad-curve feature-tree-icon" />
                {renaming ? (
                    <InlineRename value={editName} onChange={setEditName} onCommit={commitRename} onCancel={cancelRename} />
                ) : (
                    <span
                        className="feature-tree-label"
                        onDoubleClick={() => setRenaming(true)}
                        onMouseEnter={tooltip.onMouseEnter}
                        onMouseLeave={tooltip.onMouseLeave}
                    >
                        {curve.name}
                    </span>
                )}
                <span className="feature-tree-kind-chip">{curve.source.kind}</span>
                {!renaming && (
                    <Tooltip content="Edit Curve" position="left">
                        <button
                            aria-label="Edit Curve"
                            className="theia-button secondary feature-tree-action"
                            onClick={(e) => {
                                e.stopPropagation();
                                props.onEdit();
                            }}
                        >
                            <span className="codicon codicon-edit" />
                        </button>
                    </Tooltip>
                )}
                {!renaming && (
                    <Tooltip content="Delete" position="left">
                        <button
                            aria-label="Delete"
                            className="theia-button secondary feature-tree-action"
                            onClick={(e) => {
                                e.stopPropagation();
                                props.onDelete();
                            }}
                        >
                            <span className="codicon codicon-trash" />
                        </button>
                    </Tooltip>
                )}
            </div>
            {tooltip.tooltipElement}
        </>
    );
}

interface FeatureRowProps {
    readonly feature: FeatureDef;
    readonly filtered: boolean;
    readonly isFirst: boolean;
    readonly isLast: boolean;
    readonly result?: FeatureResult;
    readonly referenceResults: readonly import('../../../common/nuke-cad-protocol').ReferenceResolutionResult[];
    readonly bodyNameMap: ReadonlyMap<string, string>;
    readonly selected: boolean;
    readonly onSelect: () => void;
    readonly onToggleSuppressed: (id: string, value: boolean) => void;
    readonly onDelete: (id: string) => void;
    readonly onEditFeature: (id: string) => void;
    readonly onRenameFeature: (id: string, name: string) => void;
    readonly onMoveUp: (id: string) => void;
    readonly onMoveDown: (id: string) => void;
    readonly onOpenRepairPopover: (featureId: string, anchor: HTMLElement) => void;
}

function FeatureRow(props: FeatureRowProps): React.ReactElement {
    const { feature, result, referenceResults, bodyNameMap } = props;
    const status = result?.status === 'cached' ? 'built' : (result?.status ?? 'stale');
    const statusClass = `status-${status}`;
    const statusLabel = status === 'failed' ? 'Failed' : status === 'stale' ? 'Stale' : 'Built';
    const statusTooltip = [feature.name, feature.type.replace(/([a-z])([A-Z])/g, '$1 $2'), statusLabel, result?.error]
        .filter(Boolean)
        .join(' — ');
    const tooltip = useTooltip(statusTooltip, 'top');
    const ambiguous = referenceResults.filter((r) => r.status === 'ambiguous').length;
    const unmatched = referenceResults.filter((r) => r.status === 'unmatched').length;
    const isBoolean = feature.type === 'booleanFuse' || feature.type === 'booleanCut' || feature.type === 'booleanCommon';
    const params = feature.params as Record<string, unknown>;
    const targetBody = isBoolean && typeof params.targetBody === 'string' ? params.targetBody : undefined;
    const toolBodies = isBoolean && Array.isArray(params.toolBodies) ? (params.toolBodies as string[]) : [];
    const importSourcePath =
        feature.type === 'import' && typeof params.sourcePath === 'string' && params.sourcePath.length > 0 ? params.sourcePath : undefined;
    const importSourceName = importSourcePath !== undefined ? (importSourcePath.split(/[\\/]/).pop() ?? importSourcePath) : undefined;
    const [renaming, setRenaming] = React.useState(false);
    const [editName, setEditName] = React.useState(feature.name);
    const body = bodyNameMap.get(feature.body) ?? feature.body;
    const row = React.useRef<HTMLDivElement>(null);
    const startRename = (): void => {
        setEditName(feature.name);
        setRenaming(true);
    };

    React.useLayoutEffect(() => {
        const current = row.current;
        return () => {
            if (current?.contains(document.activeElement)) {
                const siblings = Array.from(current.parentElement?.querySelectorAll<HTMLElement>('.feature-tree-row') ?? []);
                const index = siblings.indexOf(current);
                const neighbor = siblings[index + 1] ?? siblings[index - 1];
                const fallback = current.closest('.feature-tree-section')?.querySelector('.category-header-main');
                if (neighbor) {
                    neighbor.focus();
                } else if (fallback instanceof HTMLElement) {
                    fallback.focus();
                }
            }
        };
    }, []);

    const commitRename = (): void => {
        const name = editName.trim();
        if (name.length > 0 && name !== feature.name) {
            props.onRenameFeature(feature.id, name);
        }
        setRenaming(false);
    };

    const cancelRename = (): void => {
        setEditName(feature.name);
        setRenaming(false);
    };

    return (
        <>
            <div
                ref={row}
                data-feature-id={feature.id}
                className={`feature-tree-row feature${props.selected ? ' selected' : ''} ${statusClass}`}
                role="button"
                aria-label={`${feature.name}, ${statusLabel}${feature.suppressed ? ', suppressed' : ''}`}
                aria-pressed={props.selected}
                tabIndex={0}
                onClick={props.onSelect}
                onKeyDown={(event) => activateOnRowKey(event, props.onSelect)}
            >
                <span className={`codicon ${featureTreeIcon(feature.type)} feature-tree-icon`} aria-hidden="true" />
                {renaming ? (
                    <InlineRename value={editName} onChange={setEditName} onCommit={commitRename} onCancel={cancelRename} />
                ) : (
                    <>
                        <span
                            className="feature-tree-label"
                            onDoubleClick={startRename}
                            onMouseEnter={tooltip.onMouseEnter}
                            onMouseLeave={tooltip.onMouseLeave}
                        >
                            {feature.name}
                        </span>
                        <Tooltip content={statusTooltip} position="left">
                            <span
                                className={`feature-tree-status codicon codicon-${status === 'built' ? 'check' : status === 'failed' ? 'error' : 'history'}`}
                                role="img"
                                aria-label={statusLabel}
                            />
                        </Tooltip>
                        {feature.type !== 'import' && (
                            <Tooltip content="Edit Parameters" position="left">
                                <button
                                    aria-label={`Edit parameters for ${feature.name}`}
                                    className="theia-button secondary feature-tree-action"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        props.onEditFeature(feature.id);
                                    }}
                                >
                                    <span className="codicon codicon-edit" />
                                </button>
                            </Tooltip>
                        )}
                        <FeatureActionsMenu
                            name={feature.name}
                            suppressed={feature.suppressed}
                            isFirst={props.isFirst}
                            isLast={props.isLast}
                            filtered={props.filtered}
                            onRename={startRename}
                            onToggleSuppressed={() => props.onToggleSuppressed(feature.id, !feature.suppressed)}
                            onMoveUp={() => props.onMoveUp(feature.id)}
                            onMoveDown={() => props.onMoveDown(feature.id)}
                            onDelete={() => props.onDelete(feature.id)}
                        />
                    </>
                )}
                <div className="feature-tree-details">
                    {feature.suppressed && <span className="feature-tree-kind-chip">Suppressed</span>}
                    {status === 'failed' && <span className="feature-tree-failure">{result?.error || 'Build failed'}</span>}
                    {(ambiguous > 0 || unmatched > 0) && (
                        <button
                            type="button"
                            data-feature-id={feature.id}
                            className={`feature-tree-ref-badge ${unmatched > 0 ? 'unmatched' : 'ambiguous'}`}
                            onClick={(e) => {
                                e.stopPropagation();
                                props.onOpenRepairPopover(feature.id, e.currentTarget);
                            }}
                        >
                            {unmatched > 0 ? `${unmatched} unmatched` : `${ambiguous} ambiguous`}
                        </button>
                    )}
                    {body !== feature.name && !targetBody && (
                        <Tooltip content={`Target body: ${body}`} position="top">
                            <span className="feature-tree-body-chip">{body}</span>
                        </Tooltip>
                    )}
                    {importSourceName !== undefined && (
                        <Tooltip content={`Source: ${importSourcePath}`} position="top">
                            <span className="feature-tree-import-source">{importSourceName}</span>
                        </Tooltip>
                    )}
                    {isBoolean && (
                        <span className="feature-tree-boolean-hint">
                            {targetBody !== undefined && `→ ${bodyNameMap.get(targetBody) ?? targetBody}`}
                            {toolBodies.length > 0 && ` · tools: ${toolBodies.map((id) => bodyNameMap.get(id) ?? id).join(', ')}`}
                        </span>
                    )}
                </div>
            </div>
            {tooltip.tooltipElement}
        </>
    );
}

function formatPoint3(point: readonly number[]): string {
    return `(${point.map((v) => Number(v).toFixed(3)).join(', ')})`;
}

function summarizeFingerprint(ref: TopologyRef | undefined): string {
    if (ref === undefined) {
        return 'none';
    }
    if (ref.kind === 'face') {
        const fp = ref.fingerprint as FaceFingerprint;
        return `${fp.surfaceType} area=${fp.area.toFixed(3)} center=${formatPoint3(fp.center)}`;
    }
    const fp = ref.fingerprint as EdgeFingerprint;
    return `${fp.curveType} length=${fp.length.toFixed(3)} ${formatPoint3(fp.start)} -> ${formatPoint3(fp.end)}`;
}

interface RepairPopoverProps {
    readonly document: NukeCadDocument;
    readonly featureId: string;
    readonly results: readonly ReferenceResolutionResult[];
    readonly anchor: HTMLElement;
    readonly originalReferences: ReadonlyMap<string, TopologyRef>;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly referenceObservation: RepairReferenceObservation;
    readonly repairPreviewGeneration: number;
    readonly currentProvenance?: RepairPreviewProvenance;
    readonly tessellation?: RepairPreviewTessellation;
    readonly isHidden: (target: RepairPreviewTarget) => boolean;
    readonly isSectionClipped: (target: RepairPreviewTarget) => boolean;
    readonly onPreviewChange: (request: RepairPreviewRequest | undefined) => void;
    readonly onApplyRepair: (input: RepairApplyRequest) => RepairApplyOutcome;
    readonly onClose: () => void;
}

function RepairPopover(props: RepairPopoverProps): React.ReactElement {
    const rect = props.anchor.getBoundingClientRect();
    const results = props.results.filter(
        (result) => result.featureId === props.featureId && (result.status === 'ambiguous' || result.status === 'unmatched')
    );
    const previewStateRef = React.useRef<RepairPreviewRequestState | undefined>(undefined);
    let previewState = previewStateRef.current;
    if (previewState === undefined) {
        previewState = new RepairPreviewRequestState();
        previewStateRef.current = previewState;
    }
    const onPreviewChangeRef = React.useRef(props.onPreviewChange);
    onPreviewChangeRef.current = props.onPreviewChange;
    const onCloseRef = React.useRef(props.onClose);
    onCloseRef.current = props.onClose;
    const rootRef = React.useRef<HTMLDivElement>(null);
    const clearActivePreview = React.useCallback((): void => {
        if (previewState.clear()) {
            onPreviewChangeRef.current(undefined);
        }
    }, [previewState]);

    // Context/provenance/revision/section/hidden changes invalidate the active
    // highlight immediately; candidates stay available only if still current.
    const provenanceKey = repairPreviewProvenanceKey(props.currentProvenance);
    React.useEffect(() => {
        clearActivePreview();
    }, [
        props.documentEpoch,
        props.revision,
        props.repairPreviewGeneration,
        provenanceKey,
        props.tessellation,
        props.results,
        props.featureId,
        props.originalReferences,
        clearActivePreview
    ]);

    React.useEffect(() => {
        rootRef.current?.focus({ preventScroll: true });
    }, []);

    React.useEffect(
        () => () => {
            if (previewState.clear()) {
                onPreviewChangeRef.current(undefined);
            }
        },
        [previewState]
    );

    // Capture Escape before Theia's keybinding registry (document capture) can
    // stop propagation for a matched binding; only events owned by the popover
    // are claimed so other widgets keep their Escape behavior.
    React.useEffect(() => {
        const handleEscape = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented) {
                return;
            }
            const root = rootRef.current;
            if (root === null) {
                return;
            }
            const target = event.target;
            const active = document.activeElement;
            const owned = (target instanceof Node && root.contains(target)) || (active instanceof Node && root.contains(active));
            if (!owned) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            clearActivePreview();
            onCloseRef.current();
        };
        window.addEventListener('keydown', handleEscape, true);
        return () => window.removeEventListener('keydown', handleEscape, true);
    }, [clearActivePreview]);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.key !== 'Escape') {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        clearActivePreview();
        props.onClose();
    };

    return (
        <div
            ref={rootRef}
            role="dialog"
            aria-label={`Repair references for ${props.featureId}`}
            tabIndex={-1}
            className="cad-feature-tree-repair-popover"
            style={{ position: 'fixed', top: rect.bottom + 4, left: rect.left }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
        >
            <div className="cad-feature-tree-repair-header">
                <span>Repair references for {props.featureId}</span>
                <button
                    type="button"
                    className="theia-button secondary"
                    aria-label="Close repair references"
                    onClick={() => {
                        clearActivePreview();
                        props.onClose();
                    }}
                >
                    <span className="codicon codicon-close" aria-hidden="true" />
                </button>
            </div>
            {results.length === 0 && <div className="cad-feature-tree-repair-empty">No repairable references.</div>}
            {results.map((result) => {
                const current = resolveTopologyRefAtPath(props.document, result.path);
                const candidates = result.candidates ?? [];
                const originalReference = props.originalReferences.get(result.path);
                return (
                    <div key={result.path} className="cad-feature-tree-repair-group">
                        <div className="cad-feature-tree-repair-path">{result.path}</div>
                        <div className="cad-feature-tree-repair-current">Current: {summarizeFingerprint(current)}</div>
                        {candidates.length === 0 && <div className="cad-feature-tree-repair-empty">No candidates available.</div>}
                        {candidates.length > 0 && (
                            <div className="cad-feature-tree-repair-candidates">
                                {candidates.map((candidate, index) => (
                                    <RepairCandidateRow
                                        key={`${candidate.candidateId}-${index}`}
                                        featureId={props.featureId}
                                        path={result.path}
                                        kind={result.kind}
                                        candidate={candidate}
                                        candidateIndex={index}
                                        assessment={assessRepairCandidate({
                                            document: props.document,
                                            result,
                                            candidate,
                                            documentEpoch: props.documentEpoch,
                                            revision: props.revision,
                                            observedResults: props.referenceObservation,
                                            originalReference,
                                            currentProvenance: props.currentProvenance,
                                            tessellation: props.tessellation,
                                            isHidden: props.isHidden,
                                            isSectionClipped: props.isSectionClipped
                                        })}
                                        originalReference={originalReference}
                                        previewState={previewState}
                                        onPreviewChange={(request) => onPreviewChangeRef.current(request)}
                                        onApplyRepair={props.onApplyRepair}
                                        onApplied={props.onClose}
                                    />
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

interface RepairCandidateRowProps {
    readonly featureId: string;
    readonly path: string;
    readonly kind: 'face' | 'edge';
    readonly candidate: ReferenceResolutionCandidate;
    readonly candidateIndex: number;
    readonly assessment: RepairCandidateAssessment;
    readonly originalReference?: TopologyRef;
    readonly previewState: RepairPreviewRequestState;
    readonly onPreviewChange: (request: RepairPreviewRequest | undefined) => void;
    readonly onApplyRepair: (input: RepairApplyRequest) => RepairApplyOutcome;
    readonly onApplied: () => void;
}

function RepairCandidateRow(props: RepairCandidateRowProps): React.ReactElement {
    const { assessment, candidate, featureId, path, kind, previewState } = props;
    const hoverRef = React.useRef(false);
    const focusRef = React.useRef(false);
    const engagedRef = React.useRef(false);
    const tokenRef = React.useRef<number | undefined>(undefined);
    const onPreviewChangeRef = React.useRef(props.onPreviewChange);
    onPreviewChangeRef.current = props.onPreviewChange;
    const onApplyRepairRef = React.useRef(props.onApplyRepair);
    onApplyRepairRef.current = props.onApplyRepair;
    const onAppliedRef = React.useRef(props.onApplied);
    onAppliedRef.current = props.onApplied;
    const ownerKey = `${featureId}|${path}|${props.candidateIndex}|${candidate.candidateId}`;
    const templateRef = React.useRef<RepairPreviewRequestTemplate | undefined>(assessment.requestTemplate);
    templateRef.current = assessment.requestTemplate;

    const issuePreview = (): void => {
        const template = templateRef.current;
        const request = previewState.issue(ownerKey, (ownerToken) =>
            template === undefined ? undefined : createRepairPreviewRequest(ownerToken, template)
        );
        tokenRef.current = request?.ownerToken;
        onPreviewChangeRef.current(request);
    };

    const releasePreview = (): void => {
        const released = previewState.release(ownerKey, tokenRef.current);
        tokenRef.current = undefined;
        if (released) {
            onPreviewChangeRef.current(undefined);
        }
    };

    const syncPreview = (): void => {
        const shouldEngage = hoverRef.current || focusRef.current;
        if (shouldEngage && !engagedRef.current) {
            engagedRef.current = true;
            issuePreview();
        } else if (!shouldEngage && engagedRef.current) {
            engagedRef.current = false;
            releasePreview();
        }
    };

    const handleApply = (): void => {
        if (!assessment.canApply) {
            return;
        }
        const fingerprint = candidate.fingerprint;
        if (fingerprint === undefined) {
            return;
        }
        const outcome = onApplyRepairRef.current({
            featureId,
            path,
            kind,
            candidateId: candidate.candidateId,
            fingerprint,
            ...(props.originalReference !== undefined ? { originalReference: props.originalReference } : {})
        });
        if (outcome.success) {
            hoverRef.current = false;
            focusRef.current = false;
            engagedRef.current = false;
            const cleared = previewState.clear();
            tokenRef.current = undefined;
            if (cleared) {
                onPreviewChangeRef.current(undefined);
            }
            onAppliedRef.current();
        }
    };

    const fingerprint = candidate.fingerprint;
    const summary =
        fingerprint === undefined
            ? undefined
            : summarizeFingerprint({
                  featureId,
                  kind,
                  fingerprint
              } as TopologyRef);
    const previewStatus =
        assessment.previewUnavailableText ??
        (assessment.canApply
            ? assessment.resolution.status === 'unique'
                ? 'Preview available in viewport.'
                : 'Preview unavailable for this build.'
            : undefined);
    const accessibleParts = [
        `Apply repair candidate ${candidate.candidateId}`,
        `score ${candidate.score.toFixed(3)}`,
        path,
        summary,
        assessment.canApply ? (previewStatus ?? 'Preview available in viewport.') : (assessment.applyDisabledReason ?? 'Apply unavailable.')
    ].filter((part): part is string => part !== undefined && part.length > 0);
    const accessibleLabel = accessibleParts.join('. ');

    return (
        <button
            type="button"
            className="theia-button secondary cad-feature-tree-repair-candidate"
            disabled={!assessment.canApply}
            aria-label={accessibleLabel}
            data-feature-id={featureId}
            data-reference-path={path}
            data-candidate-id={candidate.candidateId}
            onPointerEnter={() => {
                hoverRef.current = true;
                syncPreview();
            }}
            onPointerLeave={() => {
                hoverRef.current = false;
                syncPreview();
            }}
            onFocus={() => {
                focusRef.current = true;
                syncPreview();
            }}
            onBlur={() => {
                focusRef.current = false;
                syncPreview();
            }}
            onClick={handleApply}
        >
            <span className="cad-feature-tree-repair-candidate-id">{candidate.candidateId}</span>
            <span className="cad-feature-tree-repair-candidate-score">{candidate.score.toFixed(3)}</span>
            {summary !== undefined && <span className="cad-feature-tree-repair-candidate-summary">{summary}</span>}
            <span className="cad-feature-tree-repair-candidate-action">Apply</span>
            {assessment.previewUnavailableText !== undefined && (
                <span className="cad-feature-tree-repair-candidate-preview" role="status">
                    {assessment.previewUnavailableText}
                </span>
            )}
            {assessment.applyDisabledReason !== undefined && (
                <span className="cad-feature-tree-repair-candidate-reason">{assessment.applyDisabledReason}</span>
            )}
        </button>
    );
}

function bodyLabelText(body: BodyDef): string {
    return body.label !== undefined && body.label !== body.name ? `${body.name} · ${body.label}` : body.name;
}

interface AssemblySectionsProps {
    readonly visible: FeatureTreeRows;
    readonly section: (title: string, count: number) => Omit<TreeSectionProps, 'children' | 'action'>;
    readonly assembly: AssemblySection;
    readonly documentName: string;
    readonly onRenameInstance: (id: string, newId: string) => void;
    readonly onDeleteInstance: (id: string) => void;
    readonly onGroundInstance: (id: string) => void;
    readonly onDeleteMate: (id: string) => void;
}

/**
 * Assembly sections of the feature tree: instance rows (rename/delete plus a
 * Ground action) and mate rows (type chip, delete). Broken-reference badges
 * come from the frozen-spec validation on the synthesized root — the same
 * dangling-reference signal the backend reports for assembly references.
 */
function AssemblySections(props: AssemblySectionsProps): React.ReactElement {
    const [renamingId, setRenamingId] = React.useState<string | undefined>(undefined);
    const [renameValue, setRenameValue] = React.useState('');
    const brokenMateIds = React.useMemo(() => {
        const result = validateAssemblyDocument({
            version: 1,
            name: props.documentName,
            instances: props.assembly.instances,
            connectors: props.assembly.connectors,
            mates: props.assembly.mates,
            groundedInstanceId: props.assembly.groundedInstanceId
        });
        const broken = new Set<string>();
        if (result.valid) {
            return broken;
        }
        props.assembly.mates.forEach((mate, index) => {
            const prefix = `mates[${index}]`;
            if (
                result.issues.some(
                    (issue) => issue.path === prefix || issue.path.startsWith(`${prefix}.`) || issue.path.startsWith(`${prefix}[`)
                )
            ) {
                broken.add(mate.id);
            }
            // A dangling grounded id or connector also breaks every mate.
            if (result.issues.some((issue) => issue.path === 'groundedInstanceId' || issue.path.startsWith('connectors['))) {
                broken.add(mate.id);
            }
        });
        return broken;
    }, [props.assembly, props.documentName]);

    const commitRename = (id: string): void => {
        const next = renameValue.trim();
        if (next.length > 0 && next !== id) {
            props.onRenameInstance(id, next);
        }
        setRenamingId(undefined);
    };

    return (
        <>
            <TreeSection {...props.section('Instances', props.visible.instances.length)}>
                {props.visible.instances.map((instance) => {
                    const grounded = props.assembly.groundedInstanceId === instance.id;
                    return (
                        <div key={instance.id} tabIndex={0} className={`feature-tree-row body${grounded ? ' selected' : ''}`}>
                            <span className="codicon codicon-nuke-cad-assembly feature-tree-icon" />
                            {renamingId === instance.id ? (
                                <InlineRename
                                    value={renameValue}
                                    onChange={setRenameValue}
                                    onCommit={() => commitRename(instance.id)}
                                    onCancel={() => setRenamingId(undefined)}
                                />
                            ) : (
                                <Tooltip content={`${instance.part}${grounded ? ' (grounded)' : ''} — double-click to rename`}>
                                    <span
                                        className="feature-tree-label"
                                        onDoubleClick={() => {
                                            setRenamingId(instance.id);
                                            setRenameValue(instance.id);
                                        }}
                                    >
                                        {instance.id}
                                    </span>
                                </Tooltip>
                            )}
                            <Tooltip content={instance.part} position="top">
                                <span className="feature-tree-body-chip">{instance.part}</span>
                            </Tooltip>
                            {grounded && <span className="feature-tree-kind-chip">grounded</span>}
                            {!grounded && (
                                <Tooltip content="Ground here" position="left">
                                    <button
                                        aria-label="Ground here"
                                        className="theia-button secondary feature-tree-action"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            props.onGroundInstance(instance.id);
                                        }}
                                    >
                                        <span className="codicon codicon-nuke-cad-connector" />
                                    </button>
                                </Tooltip>
                            )}
                            <Tooltip content="Delete instance" position="left">
                                <button
                                    aria-label="Delete instance"
                                    className="theia-button secondary feature-tree-action"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        props.onDeleteInstance(instance.id);
                                    }}
                                >
                                    <span className="codicon codicon-trash" />
                                </button>
                            </Tooltip>
                        </div>
                    );
                })}
            </TreeSection>
            <TreeSection {...props.section('Mates', props.visible.mates.length)}>
                {props.visible.mates.map((mate) => (
                    <div key={mate.id} tabIndex={0} className="feature-tree-row feature">
                        <span className="codicon codicon-nuke-cad-mate feature-tree-icon" />
                        <Tooltip content={`${mate.instanceA}:${mate.connectorA} ↔ ${mate.instanceB}:${mate.connectorB}`}>
                            <span className="feature-tree-label">{mate.id}</span>
                        </Tooltip>
                        <span className="feature-tree-kind-chip">{mate.type}</span>
                        {brokenMateIds.has(mate.id) && <span className="feature-tree-ref-badge unmatched">broken ref</span>}
                        <Tooltip content="Delete mate" position="left">
                            <button
                                aria-label="Delete mate"
                                className="theia-button secondary feature-tree-action"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    props.onDeleteMate(mate.id);
                                }}
                            >
                                <span className="codicon codicon-trash" />
                            </button>
                        </Tooltip>
                    </div>
                ))}
            </TreeSection>
        </>
    );
}
