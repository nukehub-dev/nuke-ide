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
 * Dockable editable-copy panel for imported OpenFOAM cases.
 *
 * The panel follows the active project. It previews a managed copy of an
 * imported external case, opens the saved copy, previews changes to the
 * direct numeric entries in `system/controlDict`, applies them, and
 * restores the one recoverable previous revision. All paths and writes
 * stay in the Node backend; this widget only sends the opaque copy id
 * and expected hashes. Editing never launches a solver.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { URI } from '@theia/core/lib/common/uri';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { NukeEmptyState, NukeFormRow, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type {
    OpenFOAMCaseCopyPreviewResult,
    OpenFOAMCaseCopyRecord,
    OpenFOAMCaseCopyResult,
    OpenFOAMCaseEditApplyResult,
    OpenFOAMCaseEditPreviewResult
} from '../../common/openfoam-case-copy';
import { OPENFOAM_CASE_COPY_FEATURE, OPENFOAM_CASE_COPY_SUPPORTED_FILE } from '../../common/openfoam-case-copy';
import { isCustomProject } from '../../common/openfoam-custom-state';
import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import {
    buildCaseEditApplyEntries,
    buildCaseEditRestoreEntries,
    caseCopyCanCreate,
    caseCopyDestinationProblem,
    caseCopyFolderName,
    caseCopySkipLabel,
    caseEditCanApply,
    caseEditFindingText,
    caseEditLastEditEntries,
    caseEditNeedsRefresh,
    changedCaseEditProposedByKey,
    collectCaseEditChanges,
    defaultCaseCopyDestination,
    deriveCaseEditEntryRows,
    formatCaseCopyFootprint,
    hasRecoverablePrevious,
    joinFolder,
    mergeCaseEditEntryRows,
    shortCaseCopyRevision,
    type OpenFOAMCaseEditEntryRow
} from './openfoam-case-edit-model';
import './openfoam-case-edit.css';

export const OPENFOAM_CASE_EDIT_WIDGET_ID = 'openfoam-case-edit';

interface Notice {
    tone: 'info' | 'error';
    text: string;
}

type Busy = 'copy-preview' | 'copy-create' | 'edit-inspect' | 'edit-preview' | 'edit-apply' | 'restore-preview' | 'restore-apply';

function errorText(result: { findings: OpenFOAMFinding[]; error?: string }, fallback: string): string {
    return caseEditFindingText(result.findings) ?? result.error ?? fallback;
}

/** Time-valued entries shown with their unit in the panel. */
const TIME_ENTRY_KEYS = new Set(['endTime', 'startTime', 'deltaT']);

function entryUnit(key: string): string {
    return TIME_ENTRY_KEYS.has(key) ? ' s' : '';
}

function describeAppliedEntries(result: OpenFOAMCaseEditApplyResult): string {
    if (result.entries !== undefined && result.entries.length > 0) {
        return result.entries.map((entry) => `${entry.key} ${entry.value}${entryUnit(entry.key)}`).join(', ');
    }
    return `${result.entry ?? 'the entry'} ${result.value ?? '—'}`;
}

/** Dockable editable-copy widget. */
@injectable()
export class OpenFOAMCaseEditWidget extends ReactWidget {
    static readonly ID = OPENFOAM_CASE_EDIT_WIDGET_ID;
    static readonly LABEL = 'OpenFOAM Editable Copy';

    @inject(OpenFOAMFrontendService)
    protected readonly frontendService: OpenFOAMFrontendService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(OpenerService)
    protected readonly openerService: OpenerService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    protected copyId?: string;
    protected copyRecord?: OpenFOAMCaseCopyRecord;
    protected destination = '';
    protected copyPreview?: OpenFOAMCaseCopyPreviewResult;
    protected copyResult?: OpenFOAMCaseCopyResult;
    protected entryRows: OpenFOAMCaseEditEntryRow[] = [];
    protected editPreview?: OpenFOAMCaseEditPreviewResult;
    protected restorePreview?: OpenFOAMCaseEditPreviewResult;
    protected applied?: OpenFOAMCaseEditApplyResult;
    protected currentRevision?: string;
    protected notice?: Notice;
    protected busy?: Busy;
    protected conflict = false;
    protected loadedProject?: string;
    protected inspectedCopy?: string;

    constructor() {
        super();
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = OpenFOAMCaseEditWidget.ID;
        this.title.label = OpenFOAMCaseEditWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'nuke-domain-icon-openfoam';
        this.node.classList.add('openfoam-case-edit-widget');
        this.toDispose.push(
            this.stateManager.onProjectPathChange(() => {
                void this.syncFromProject();
            })
        );
        this.toDispose.push(
            this.stateManager.onStateChange(() => {
                void this.syncFromProject();
            })
        );
    }

    protected override onAfterShow(): void {
        void this.syncFromProject();
    }

    /** Reveal one opaque copy id, for example after creating or reopening it. */
    public showCopy(copyId: string): void {
        this.copyId = copyId;
        this.inspectedCopy = undefined;
        void this.loadCopyState();
        this.refresh();
    }

    /** Follow the active project again after the coordinator mounts the panel. */
    public showActiveProject(): void {
        this.loadedProject = undefined;
        void this.syncFromProject();
    }

    protected refresh(): void {
        if (!this.isDisposed) {
            this.update();
        }
    }

    protected sourceName(): string {
        const state = this.stateManager.state;
        if (isCustomProject(state) && state.kind === 'external') {
            return state.editableCopy?.sourceName ?? state.metadata.name;
        }
        return this.copyRecord?.sourceName ?? 'OpenFOAM case';
    }

    protected async syncFromProject(): Promise<void> {
        const project = this.stateManager.projectPath;
        const state = this.stateManager.state;
        if (project !== this.loadedProject) {
            this.loadedProject = project;
            this.copyId = undefined;
            this.copyRecord = undefined;
            this.copyPreview = undefined;
            this.copyResult = undefined;
            this.editPreview = undefined;
            this.restorePreview = undefined;
            this.applied = undefined;
            this.conflict = false;
            this.notice = undefined;
            this.busy = undefined;
            this.inspectedCopy = undefined;
            this.entryRows = [];
            this.currentRevision = undefined;
            this.destination = '';
        }
        if (project === undefined) {
            this.destination = '';
            this.refresh();
            return;
        }
        if (isCustomProject(state) && state.kind === 'external') {
            if (state.editableCopy !== undefined) {
                this.copyId = project;
                this.copyRecord = state.editableCopy;
            } else if (this.copyResult === undefined) {
                this.destination = this.destination || defaultCaseCopyDestination(project) || '';
            }
        }
        if (this.copyId !== undefined && this.inspectedCopy !== this.copyId) {
            this.inspectedCopy = this.copyId;
            await this.loadCopyState();
        }
        this.refresh();
    }

    protected async loadCopyState(preserveProposedByKey?: Readonly<Record<string, string>>): Promise<void> {
        const copyId = this.copyId;
        if (copyId === undefined) {
            return;
        }
        const previousBusy = this.busy;
        this.busy = 'edit-inspect';
        try {
            const result = await this.frontendService.previewCaseEdit({
                copyId,
                file: OPENFOAM_CASE_COPY_SUPPORTED_FILE
            });
            if (this.copyId !== copyId || this.isDisposed) {
                return;
            }
            if (!result.success) {
                this.notice = { tone: 'error', text: errorText(result, 'The copied controlDict could not be read.') };
                return;
            }
            this.copyRecord = result.record ?? this.copyRecord;
            const rows = deriveCaseEditEntryRows(result);
            this.entryRows = preserveProposedByKey === undefined ? rows : mergeCaseEditEntryRows(rows, preserveProposedByKey);
            this.currentRevision = result.copyRevision;
        } catch (error) {
            if (this.copyId === copyId) {
                this.notice = { tone: 'error', text: `Could not read the copied case: ${String(error)}` };
            }
        } finally {
            this.busy = previousBusy;
            this.refresh();
        }
    }

    protected async chooseParentFolder(): Promise<void> {
        try {
            const folder = await this.fileDialogService.showOpenDialog({
                title: 'Choose a parent folder for the editable copy',
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false
            });
            if (folder === undefined) {
                return;
            }
            this.destination = joinFolder(folder.path.toString(), caseCopyFolderName(this.sourceName()));
            this.copyPreview = undefined;
            this.notice = undefined;
            this.refresh();
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not choose a destination folder: ${String(error)}` };
            this.refresh();
        }
    }

    protected async previewCopy(): Promise<void> {
        const projectFile = this.stateManager.projectPath;
        if (projectFile === undefined) {
            this.notice = { tone: 'error', text: 'Save the imported case reference before making a copy.' };
            this.refresh();
            return;
        }
        const problem = caseCopyDestinationProblem(this.destination);
        if (problem !== undefined) {
            this.notice = { tone: 'error', text: problem };
            this.refresh();
            return;
        }
        this.busy = 'copy-preview';
        this.notice = undefined;
        this.copyResult = undefined;
        try {
            const result = await this.frontendService.previewCaseCopy({
                projectFile,
                destination: this.destination.trim()
            });
            this.copyPreview = result;
            if (!result.success) {
                this.notice = { tone: 'error', text: errorText(result, 'The source case cannot be copied.') };
            }
        } catch (error) {
            this.copyPreview = undefined;
            this.notice = { tone: 'error', text: `Could not preview the copy: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async createCopy(): Promise<void> {
        const projectFile = this.stateManager.projectPath;
        const preview = this.copyPreview;
        if (projectFile === undefined || !caseCopyCanCreate(preview)) {
            this.notice = { tone: 'error', text: 'Preview a valid source input set before creating the copy.' };
            this.refresh();
            return;
        }
        this.busy = 'copy-create';
        this.notice = undefined;
        try {
            const result = await this.frontendService.createCaseCopy({
                projectFile,
                destination: this.destination.trim(),
                expectedSourceDigest: preview.sourceDigest,
                expectedManifestDigest: preview.manifestDigest
            });
            if (!result.success || result.copyId === undefined) {
                this.copyResult = undefined;
                this.copyId = undefined;
                this.notice = {
                    tone: 'error',
                    text: errorText(result, 'The copy was not created. Choose a new destination and try again.')
                };
                return;
            }
            this.copyResult = result;
            this.copyId = result.copyId;
            this.copyRecord = result.record;
            this.copyPreview = undefined;
            this.inspectedCopy = result.copyId;
            this.notice = {
                tone: 'info',
                text: `Created the editable copy with ${result.inputs?.length ?? 0} inputs (${formatCaseCopyFootprint(result.copiedBytes)}). The source case was not changed.`
            };
            await this.loadCopyState();
        } catch (error) {
            this.copyResult = undefined;
            this.copyId = undefined;
            this.notice = { tone: 'error', text: `The copy was not created: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async openCopy(): Promise<void> {
        const copyId = this.copyId;
        if (copyId === undefined) {
            return;
        }
        try {
            const uri = new URI(copyId);
            const opener = await this.openerService.getOpener(uri);
            await opener.open(uri);
            this.notice = { tone: 'info', text: 'Opened the saved editable copy.' };
        } catch (error) {
            this.notice = { tone: 'error', text: `Could not open the saved copy: ${String(error)}` };
        }
        this.refresh();
    }

    protected async previewEdit(): Promise<void> {
        const copyId = this.copyId;
        if (copyId === undefined) {
            this.notice = { tone: 'error', text: 'Open or create an editable copy first.' };
            this.refresh();
            return;
        }
        const { edits, problem } = collectCaseEditChanges(this.entryRows);
        if (problem !== undefined) {
            this.notice = { tone: 'error', text: problem };
            this.refresh();
            return;
        }
        if (edits.length === 0) {
            this.notice = { tone: 'info', text: 'Enter a value different from the current value for at least one entry.' };
            this.refresh();
            return;
        }
        this.busy = 'edit-preview';
        this.notice = undefined;
        this.conflict = false;
        this.applied = undefined;
        this.restorePreview = undefined;
        try {
            const result = await this.frontendService.previewCaseEdit({
                copyId,
                file: OPENFOAM_CASE_COPY_SUPPORTED_FILE,
                edits
            });
            if (this.copyId !== copyId) {
                return;
            }
            this.editPreview = result;
            this.copyRecord = result.record ?? this.copyRecord;
            if (!result.success) {
                this.notice = { tone: 'error', text: errorText(result, 'The change is blocked.') };
            } else if (!caseEditCanApply(result)) {
                this.notice = { tone: 'info', text: 'Enter values different from the current values.' };
            }
        } catch (error) {
            this.editPreview = undefined;
            this.notice = { tone: 'error', text: `Could not preview the change: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async applyEdit(): Promise<void> {
        const copyId = this.copyId;
        const preview = this.editPreview;
        const entries = buildCaseEditApplyEntries(preview);
        if (copyId === undefined || preview === undefined || entries === undefined) {
            this.notice = { tone: 'error', text: 'Preview a complete change before applying it.' };
            this.refresh();
            return;
        }
        this.busy = 'edit-apply';
        this.notice = undefined;
        try {
            const result = await this.frontendService.applyCaseEdit({
                copyId,
                file: OPENFOAM_CASE_COPY_SUPPORTED_FILE,
                expectedRevision: preview.copyRevision as string,
                expectedContentHash: preview.contentHash as string,
                entries
            });
            if (!result.success) {
                this.conflict = caseEditNeedsRefresh(result);
                this.notice = {
                    tone: 'error',
                    text: `${errorText(result, 'The change was not applied.')}${this.conflict ? ' Refresh the diff before retrying.' : ''}`
                };
                return;
            }
            this.applied = result;
            this.editPreview = undefined;
            this.restorePreview = undefined;
            this.conflict = false;
            this.notice = {
                tone: 'info',
                text: `Saved ${describeAppliedEntries(result)} in the owned copy. The previous values remain recoverable.`
            };
            await this.loadCopyState();
        } catch (error) {
            this.notice = { tone: 'error', text: `The change was not applied: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async previewRestore(): Promise<void> {
        const copyId = this.copyId;
        const recorded = caseEditLastEditEntries(this.copyRecord);
        if (copyId === undefined || recorded.length === 0) {
            this.notice = { tone: 'error', text: 'There is no recoverable previous value for this copy.' };
            this.refresh();
            return;
        }
        const edits = recorded.map((entry) => ({ key: entry.key, value: Number(entry.previousValue) }));
        if (edits.some((edit) => !Number.isFinite(edit.value))) {
            this.notice = { tone: 'error', text: 'A recorded previous value cannot be validated.' };
            this.refresh();
            return;
        }
        this.busy = 'restore-preview';
        this.notice = undefined;
        this.conflict = false;
        this.applied = undefined;
        try {
            const result = await this.frontendService.previewCaseEdit({
                copyId,
                file: OPENFOAM_CASE_COPY_SUPPORTED_FILE,
                edits
            });
            if (this.copyId !== copyId) {
                return;
            }
            this.restorePreview = result;
            if (!result.success) {
                this.notice = { tone: 'error', text: errorText(result, 'The previous value cannot be restored.') };
            }
        } catch (error) {
            this.restorePreview = undefined;
            this.notice = { tone: 'error', text: `Could not preview the restore: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async confirmRestore(): Promise<void> {
        const copyId = this.copyId;
        const reverse = this.restorePreview;
        const lastEdit = this.copyRecord?.lastEdit;
        if (
            copyId === undefined ||
            reverse === undefined ||
            !reverse.success ||
            reverse.copyRevision === undefined ||
            reverse.contentHash === undefined ||
            lastEdit === undefined
        ) {
            this.notice = { tone: 'error', text: 'Preview the reverse edit before restoring the previous values.' };
            this.refresh();
            return;
        }
        const restoreEntries = buildCaseEditRestoreEntries(this.copyRecord);
        const confirmed = await new ConfirmDialog({
            title: 'Restore previous revision?',
            msg:
                `Restore ${restoreEntries.map((entry) => `${entry.key} ${entry.previousValue}`).join(', ')} ` +
                'in the owned copy? The current dictionary bytes are replaced with the backed-up previous revision.',
            ok: 'Restore',
            cancel: 'Cancel'
        }).open();
        if (confirmed !== true || this.copyId !== copyId || this.isDisposed) {
            return;
        }
        this.busy = 'restore-apply';
        this.notice = undefined;
        try {
            const result = await this.frontendService.restoreCaseEdit({
                copyId,
                file: OPENFOAM_CASE_COPY_SUPPORTED_FILE,
                expectedRevision: reverse.copyRevision,
                expectedContentHash: reverse.contentHash,
                expectedPreviousHash: lastEdit.previousHash,
                entries: restoreEntries
            });
            if (!result.success) {
                this.conflict = caseEditNeedsRefresh(result);
                this.notice = {
                    tone: 'error',
                    text: `${errorText(result, 'The previous value was not restored.')}${this.conflict ? ' Refresh the diff before retrying.' : ''}`
                };
                return;
            }
            this.applied = undefined;
            this.restorePreview = undefined;
            this.editPreview = undefined;
            this.conflict = false;
            this.notice = { tone: 'info', text: `Restored previous values (${describeAppliedEntries(result)}) in the owned copy.` };
            await this.loadCopyState();
        } catch (error) {
            this.notice = { tone: 'error', text: `The previous value was not restored: ${String(error)}` };
        } finally {
            this.busy = undefined;
            this.refresh();
        }
    }

    protected async refreshConflict(): Promise<void> {
        this.conflict = false;
        this.applied = undefined;
        this.restorePreview = undefined;
        this.notice = undefined;
        const preserved = changedCaseEditProposedByKey(this.entryRows);
        await this.loadCopyState(preserved);
        if (collectCaseEditChanges(this.entryRows).edits.length > 0) {
            await this.previewEdit();
        } else {
            this.refresh();
        }
    }

    protected renderFindings(findings: readonly OpenFOAMFinding[] | undefined, heading: string): React.ReactNode {
        const rows = (findings ?? []).slice(0, 12);
        if (rows.length === 0) {
            return undefined;
        }
        return (
            <div className="openfoam-case-edit-findings">
                <p className="openfoam-case-edit-label">{heading}</p>
                <ul>
                    {rows.map((finding, index) => (
                        <li key={`${finding.code}-${index}`} className={`is-${finding.severity}`}>
                            {finding.message}
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    protected renderSkipped(preview: OpenFOAMCaseCopyPreviewResult): React.ReactNode {
        if (preview.skipped.length === 0) {
            return <p className="openfoam-hint">Every supported input was copied.</p>;
        }
        return (
            <details className="openfoam-case-edit-details">
                <summary>Skipped source entries ({preview.skipped.length})</summary>
                <ul className="openfoam-case-edit-rows">
                    {preview.skipped.slice(0, 100).map((entry, index) => (
                        <li key={`${entry.path}-${entry.reason}-${index}`}>
                            <code>{entry.path}</code>
                            <span>{caseCopySkipLabel(entry.reason)}</span>
                        </li>
                    ))}
                </ul>
            </details>
        );
    }

    protected renderDiff(preview: OpenFOAMCaseEditPreviewResult, label: string): React.ReactNode {
        const diffs =
            preview.entries?.flatMap((entry) => (entry.diff === undefined ? [] : [{ key: entry.key, diff: entry.diff }])) ??
            (preview.diff === undefined ? [] : [{ key: preview.entry ?? 'entry', diff: preview.diff }]);
        if (diffs.length === 0) {
            return undefined;
        }
        return (
            <>
                {diffs.map(({ key, diff }) => (
                    <div key={key} className="openfoam-case-edit-diff" role="group" aria-label={`${label}: ${key}`}>
                        <div className="openfoam-case-edit-diff-line is-before">
                            <span className="openfoam-case-edit-line-number">{diff.line}</span>
                            <code>- {diff.beforeLine}</code>
                        </div>
                        <div className="openfoam-case-edit-diff-line is-after">
                            <span className="openfoam-case-edit-line-number">{diff.line}</span>
                            <code>+ {diff.afterLine}</code>
                        </div>
                    </div>
                ))}
            </>
        );
    }

    protected renderCopy(): React.ReactNode {
        const preview = this.copyPreview;
        const busy = this.busy !== undefined;
        return (
            <>
                <NukeSection title="Make editable copy" icon="copy" className="openfoam-section">
                    <p className="openfoam-hint">
                        Creates a separate project with a bounded copy of system, constant, and 0. The imported source stays read-only.
                    </p>
                    <label className="openfoam-case-edit-field">
                        <span>Destination folder</span>
                        <input
                            type="text"
                            value={this.destination}
                            disabled={busy}
                            onChange={(event) => {
                                this.destination = event.target.value;
                                this.copyPreview = undefined;
                                this.refresh();
                            }}
                            aria-label="Copy destination folder"
                        />
                    </label>
                    <div className="openfoam-action-row">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => void this.chooseParentFolder()}
                        >
                            Choose parent folder…
                        </button>
                        <button
                            type="button"
                            className="theia-button primary"
                            disabled={busy || caseCopyDestinationProblem(this.destination) !== undefined}
                            onClick={() => void this.previewCopy()}
                        >
                            {this.busy === 'copy-preview' ? 'Previewing copy…' : 'Preview copy'}
                        </button>
                    </div>
                </NukeSection>
                {preview !== undefined && preview.destination.length > 0 && (
                    <NukeSection title="Copy preview" icon="folder-opened" className="openfoam-section">
                        <dl className="openfoam-case-edit-summary">
                            <dt>Destination</dt>
                            <dd>{preview.destination}</dd>
                            <dt>Saved copy</dt>
                            <dd>{preview.projectFile}</dd>
                            <dt>Footprint</dt>
                            <dd>
                                {formatCaseCopyFootprint(preview.copiedBytes)} in {preview.inputs.length} input
                                {preview.inputs.length === 1 ? '' : 's'}
                            </dd>
                        </dl>
                        <p className="openfoam-hint">
                            Editable input: <code>system/controlDict</code>
                        </p>
                        <details className="openfoam-case-edit-details">
                            <summary>Copied inputs ({preview.inputs.length})</summary>
                            <ul className="openfoam-case-edit-rows">
                                {preview.inputs.slice(0, 100).map((input) => (
                                    <li key={input.path}>
                                        <code>{input.path}</code>
                                        <span>{formatCaseCopyFootprint(input.size)}</span>
                                    </li>
                                ))}
                            </ul>
                        </details>
                        {this.renderSkipped(preview)}
                        {this.renderFindings(preview.findings, 'Copy findings')}
                        <div className="openfoam-action-row">
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={busy || !caseCopyCanCreate(preview)}
                                onClick={() => void this.createCopy()}
                            >
                                {this.busy === 'copy-create' ? 'Creating copy…' : 'Create copy'}
                            </button>
                        </div>
                    </NukeSection>
                )}
            </>
        );
    }

    protected renderEdit(): React.ReactNode {
        const busy = this.busy !== undefined;
        const record = this.copyRecord;
        const lastEdit = record?.lastEdit;
        const recordedEntries = caseEditLastEditEntries(record);
        const changes = collectCaseEditChanges(this.entryRows);
        const endTimeRow = this.entryRows.find((row) => row.key === 'endTime');
        const startTimeRow = this.entryRows.find((row) => row.key === 'startTime');
        const openTarget = this.copyId !== undefined && this.copyId !== this.stateManager.projectPath;
        return (
            <>
                <NukeSection title="Editable copy" icon="edit" className="openfoam-section">
                    <dl className="openfoam-case-edit-summary">
                        <dt>Source</dt>
                        <dd>{record?.sourceName ?? this.sourceName()}</dd>
                        <dt>Case root</dt>
                        <dd>
                            <code>{record?.caseRoot ?? 'case'}</code>
                        </dd>
                        <dt>Revision</dt>
                        <dd>
                            <code>{shortCaseCopyRevision(this.currentRevision ?? record?.revision)}</code>
                        </dd>
                        <dt>Footprint</dt>
                        <dd>{formatCaseCopyFootprint(record?.copiedBytes)}</dd>
                    </dl>
                    {openTarget && (
                        <div className="openfoam-action-row">
                            <button type="button" className="theia-button secondary" disabled={busy} onClick={() => void this.openCopy()}>
                                Open saved copy
                            </button>
                        </div>
                    )}
                </NukeSection>
                <NukeSection title="Dictionary entries" icon="symbol-numeric" className="openfoam-section">
                    <Tooltip
                        content="Only direct top-level numeric entries in system/controlDict can be edited. Time entries are in seconds; editing never starts a solver."
                        position="bottom"
                    >
                        <p className="openfoam-hint">
                            <code>{OPENFOAM_CASE_COPY_SUPPORTED_FILE}</code> · direct top-level numeric entries · time in seconds
                        </p>
                    </Tooltip>
                    {endTimeRow !== undefined && (
                        <dl className="openfoam-case-edit-summary">
                            <dt>Current end time</dt>
                            <dd>
                                {endTimeRow.currentToken} s
                                {startTimeRow !== undefined && <span> (startTime {startTimeRow.currentToken} s)</span>}
                            </dd>
                        </dl>
                    )}
                    {this.entryRows.length === 0 && (
                        <p className="openfoam-hint">No direct numeric entries were found in the dictionary.</p>
                    )}
                    {this.entryRows.map((row) => (
                        <NukeFormRow key={row.key} label={row.key} hint={`current ${row.currentToken}${entryUnit(row.key)}`}>
                            <input
                                type="text"
                                inputMode="decimal"
                                className="theia-input openfoam-case-edit-entry-input"
                                value={row.proposedValue}
                                disabled={busy}
                                onChange={(event) => {
                                    this.entryRows = this.entryRows.map((candidate) =>
                                        candidate.key === row.key ? { ...candidate, proposedValue: event.target.value } : candidate
                                    );
                                    this.editPreview = undefined;
                                    this.conflict = false;
                                    this.refresh();
                                }}
                                aria-label={`New ${row.key} value`}
                            />
                        </NukeFormRow>
                    ))}
                    {changes.problem !== undefined && (
                        <p className="openfoam-hint" role="alert">
                            {changes.problem}
                        </p>
                    )}
                    <div className="openfoam-action-row">
                        <button
                            type="button"
                            className="theia-button primary"
                            disabled={busy || changes.problem !== undefined || changes.edits.length === 0}
                            onClick={() => void this.previewEdit()}
                        >
                            {this.busy === 'edit-preview' ? 'Previewing change…' : 'Preview change'}
                        </button>
                    </div>
                    {this.editPreview?.success === true && this.editPreview.entries?.some((entry) => entry.diff !== undefined) && (
                        <div className="openfoam-case-edit-preview">
                            {this.renderDiff(this.editPreview, 'Before and after the dictionary entries')}
                            <p className="openfoam-hint">
                                Content hash <code>{shortCaseCopyRevision(this.editPreview.contentHash)}</code> · revision{' '}
                                <code>{shortCaseCopyRevision(this.editPreview.copyRevision)}</code>
                            </p>
                            {this.renderFindings(this.editPreview.findings, 'Edit findings')}
                            <div className="openfoam-action-row">
                                <button
                                    type="button"
                                    className="theia-button primary"
                                    disabled={busy || this.conflict || !caseEditCanApply(this.editPreview)}
                                    onClick={() => void this.applyEdit()}
                                >
                                    {this.busy === 'edit-apply' ? 'Applying to copy…' : 'Apply to copy'}
                                </button>
                            </div>
                        </div>
                    )}
                    {this.editPreview?.success === false && this.renderFindings(this.editPreview.findings, 'Blocked edit')}
                    {this.applied !== undefined && this.applied.success && (
                        <div className="openfoam-case-edit-applied" role="status">
                            <p>
                                Saved <strong>{describeAppliedEntries(this.applied)}</strong>. Previous values remain recoverable.
                            </p>
                        </div>
                    )}
                </NukeSection>
                {hasRecoverablePrevious(record) && lastEdit !== undefined && (
                    <NukeSection title="Previous revision" icon="history" className="openfoam-section">
                        <p className="openfoam-hint">
                            One previous revision is kept privately with the copy. Restore re-reads and validates the current bytes first.
                        </p>
                        <dl className="openfoam-case-edit-summary">
                            {recordedEntries.map((entry) => (
                                <React.Fragment key={entry.key}>
                                    <dt>Previous {entry.key}</dt>
                                    <dd>
                                        {entry.previousValue}
                                        {entryUnit(entry.key)}
                                    </dd>
                                </React.Fragment>
                            ))}
                            <dt>Previous hash</dt>
                            <dd>
                                <code>{shortCaseCopyRevision(lastEdit.previousHash)}</code>
                            </dd>
                        </dl>
                        {this.restorePreview?.success === true && this.restorePreview.diff !== undefined ? (
                            <div className="openfoam-case-edit-preview">
                                {this.renderDiff(this.restorePreview, 'Before and after restoring the previous revision')}
                                <div className="openfoam-action-row">
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        disabled={busy}
                                        onClick={() => void this.confirmRestore()}
                                    >
                                        {this.busy === 'restore-apply' ? 'Restoring previous values…' : 'Confirm restore'}
                                    </button>
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        disabled={busy}
                                        onClick={() => {
                                            this.restorePreview = undefined;
                                            this.refresh();
                                        }}
                                    >
                                        Cancel
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="openfoam-action-row">
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    disabled={busy}
                                    onClick={() => void this.previewRestore()}
                                >
                                    {this.busy === 'restore-preview' ? 'Previewing restore…' : 'Restore previous values'}
                                </button>
                            </div>
                        )}
                        {this.renderFindings(this.restorePreview?.findings, 'Restore findings')}
                    </NukeSection>
                )}
                {this.conflict && (
                    <NukeSection title="Refresh required" icon="refresh" className="openfoam-section">
                        <p className="openfoam-hint">
                            The copied dictionary or project changed after this preview. The approved revision stays readable until a new
                            diff is prepared.
                        </p>
                        <div className="openfoam-action-row">
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={busy}
                                onClick={() => void this.refreshConflict()}
                            >
                                Refresh and prepare a new diff
                            </button>
                        </div>
                    </NukeSection>
                )}
            </>
        );
    }

    protected render(): React.ReactNode {
        const project = this.stateManager.projectPath;
        const state = this.stateManager.state;
        if (project === undefined) {
            return (
                <div className="openfoam-case-edit-widget-body">
                    <NukeEmptyState
                        icon="edit"
                        title="Open an imported OpenFOAM case"
                        message="The editable-copy panel follows the active project. Save a read-only external case reference first."
                    />
                </div>
            );
        }
        if (!isCustomProject(state) || state.kind !== 'external') {
            return (
                <div className="openfoam-case-edit-widget-body">
                    <NukeEmptyState
                        icon="edit"
                        title="Editable copies work with imported cases"
                        message="Open an existing OpenFOAM case folder or .foam marker, then make a managed editable copy."
                    />
                </div>
            );
        }
        const copyMode = this.copyId !== undefined;
        return (
            <div className="openfoam-case-edit-widget-body">
                {this.notice !== undefined && (
                    <p
                        className={`openfoam-status ${this.notice.tone === 'error' ? 'is-error' : 'is-info'}`}
                        role={this.notice.tone === 'error' ? 'alert' : 'status'}
                    >
                        {this.notice.text}
                    </p>
                )}
                {!OPENFOAM_CASE_COPY_FEATURE.editableCopy ? (
                    <p className="openfoam-status is-error" role="alert">
                        Editable copies are not enabled in this build.
                    </p>
                ) : copyMode ? (
                    this.renderEdit()
                ) : (
                    this.renderCopy()
                )}
            </div>
        );
    }
}

/** Open the editable-copy panel in the right dock, or reveal it. */
export async function openOpenFOAMCaseEditWidget(
    widgetManager: WidgetManager,
    shell: ApplicationShell,
    copyId?: string
): Promise<OpenFOAMCaseEditWidget> {
    const widget = await widgetManager.getOrCreateWidget<OpenFOAMCaseEditWidget>(OpenFOAMCaseEditWidget.ID);
    if (copyId !== undefined && widget instanceof OpenFOAMCaseEditWidget) {
        widget.showCopy(copyId);
    }
    if (!widget.isAttached) {
        await shell.addWidget(widget, { area: 'right' });
    }
    await shell.activateWidget(widget.id);
    return widget;
}
