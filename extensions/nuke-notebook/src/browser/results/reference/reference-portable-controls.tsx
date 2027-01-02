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
 * Explicit local transfer for portable `.nuke-comparison.json` snapshots.
 *
 * Saving explains and lists every included source (including hidden
 * calculations) before a single local download. Opening requires an explicit
 * local file selection, validates and previews the decoded snapshot, and only
 * publishes a detached restored copy after explicit confirmation. Nothing is
 * stored in settings, notebook metadata, recent files, local storage, assistant
 * context or a server, and no file is reopened automatically on close.
 */

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { AppliedGroup, PlotView } from './reference-types';
import { REFERENCE_TEXT_LIMITS } from './reference-types';
import type { ReferenceSessionController, ReferenceSessionView } from './reference-session';
import { NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION, NUKE_COMPARISON_MAX_BYTES, encodeComparisonSession } from './reference-session-codec';
import { evidenceLabel, sanitizeReferenceDisplayText } from './reference-export';
import './reference-figure.css';

export interface PortableSourceSummary {
    readonly role: 'reference' | 'calculation';
    readonly ordinal: number;
    readonly label: string;
    readonly evidence: string;
    readonly digest?: string;
    readonly run?: string;
    readonly hidden: boolean;
}

/** List every source contained in a portable snapshot, including hidden calculations. */
export function describePortableSaveSources(group: AppliedGroup, view: PlotView): PortableSourceSummary[] {
    const summaries: PortableSourceSummary[] = [
        {
            role: 'reference',
            ordinal: 0,
            label: group.reference.source.label,
            evidence: group.reference.source.evidence,
            digest: group.reference.source.digest,
            hidden: false
        }
    ];
    group.members.forEach((member, index) => {
        summaries.push({
            role: 'calculation',
            ordinal: index + 1,
            label: member.calculation.source.label,
            evidence: member.calculation.source.evidence,
            ...(member.calculation.source.kind === 'csv'
                ? { digest: member.calculation.source.digest }
                : { run: member.calculation.source.run }),
            hidden: !view.visibleIds.includes(member.slotId)
        });
    });
    return summaries;
}

function clipText(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
}

function boundedMessage(message: string): string {
    return clipText(message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim(), 360);
}

function portableBytesText(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return 'unknown size';
    }
    if (bytes < 1024) {
        return `${Math.round(bytes)} bytes`;
    }
    return `${(bytes / 1024).toFixed(1)} KiB (${Math.round(bytes)} bytes)`;
}

function triggerPortableDownload(text: string, filename: string): boolean {
    if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !document.body) {
        return false;
    }
    let url: string | undefined;
    try {
        const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
        url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        try {
            anchor.click();
        } finally {
            anchor.remove();
        }
        return true;
    } catch {
        return false;
    } finally {
        if (url) {
            const target = url;
            if (typeof setTimeout === 'function') {
                setTimeout(() => {
                    try {
                        URL.revokeObjectURL(target);
                    } catch {
                        // Best effort cleanup after download.
                    }
                }, 1_000);
            } else {
                try {
                    URL.revokeObjectURL(target);
                } catch {
                    // Best effort cleanup.
                }
            }
        }
    }
}

interface SaveDialogState {
    readonly kind: 'save';
    readonly epoch: number;
    readonly group: AppliedGroup;
    readonly view: PlotView;
    readonly text: string;
    readonly bytes: number;
    readonly filename: string;
    readonly sources: readonly PortableSourceSummary[];
    readonly stillCurrent: () => boolean;
}

interface OpenDialogState {
    readonly kind: 'open';
    readonly epoch: number;
    readonly ticket: number;
    readonly commitToken: number;
    readonly preview: {
        readonly referenceLabel: string;
        readonly calculationLabels: readonly string[];
        readonly rowCount: number;
        readonly evidence: readonly string[];
        readonly bytes: number;
        readonly applicationVersion: string;
    };
}

type PortableDialogState = SaveDialogState | OpenDialogState;

export interface ReferencePortableControlsProps {
    readonly controller: ReferenceSessionController;
    readonly snapshot: ReferenceSessionView;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

export function ReferencePortableControls(props: ReferencePortableControlsProps): React.ReactElement {
    const { controller, snapshot, onNotice } = props;
    const [dialog, setDialog] = React.useState<PortableDialogState | undefined>(undefined);
    const [reading, setReading] = React.useState(false);
    const [error, setError] = React.useState<string | undefined>(undefined);
    const fileInputRef = React.useRef<HTMLInputElement | null>(null);
    const openButtonRef = React.useRef<HTMLButtonElement | null>(null);
    const mountedRef = React.useRef(true);
    const dialogRef = React.useRef<PortableDialogState | undefined>(undefined);
    dialogRef.current = dialog;

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        const input = fileInputRef.current;
        if (!input || typeof input.addEventListener !== 'function') {
            return undefined;
        }
        const handleCancel = (): void => {
            const target = openButtonRef.current;
            if (target && typeof target.focus === 'function') {
                target.focus();
            }
        };
        input.addEventListener('cancel', handleCancel);
        return () => input.removeEventListener('cancel', handleCancel);
    }, []);

    const closeDialog = React.useCallback(
        (cancelImport = true): void => {
            const current = dialogRef.current;
            if (cancelImport && current?.kind === 'open') {
                controller.cancelPortableImport(current.ticket);
            }
            dialogRef.current = undefined;
            setDialog(undefined);
            setError(undefined);
        },
        [controller]
    );

    const openSaveDialog = (): void => {
        if (!snapshot.trusted || snapshot.disposed) {
            onNotice('Workspace trust is required before saving a comparison snapshot.', 'warning');
            return;
        }
        const captured = controller.capturePortableSave();
        if (!captured.ok) {
            onNotice(boundedMessage(captured.issues[0]?.message ?? 'The displayed comparison cannot be saved.'), 'warning');
            return;
        }
        const encoded = encodeComparisonSession(captured.value.group, captured.value.view, {
            applicationVersion: NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION
        });
        if (!encoded.ok) {
            onNotice(boundedMessage(encoded.issues[0]?.message ?? 'The comparison snapshot could not be prepared.'), 'warning');
            return;
        }
        setError(undefined);
        setDialog({
            kind: 'save',
            epoch: snapshot.session.epoch,
            group: captured.value.group,
            view: captured.value.view,
            text: encoded.value.text,
            bytes: encoded.value.bytes,
            filename: encoded.value.filename,
            sources: describePortableSaveSources(captured.value.group, captured.value.view),
            stillCurrent: captured.value.stillCurrent
        });
    };

    const confirmSave = (): void => {
        if (dialog?.kind !== 'save') {
            return;
        }
        let current = false;
        try {
            current = dialog.stillCurrent();
        } catch {
            current = false;
        }
        if (!current) {
            closeDialog(false);
            onNotice('The displayed comparison changed before the download. Save again to capture the current result.', 'warning');
            return;
        }
        const downloaded = triggerPortableDownload(dialog.text, dialog.filename);
        const filename = dialog.filename;
        closeDialog(false);
        onNotice(
            downloaded ? `Saved portable comparison ${filename}.` : 'The comparison download could not be started in this host.',
            downloaded ? 'info' : 'warning'
        );
    };

    const handleFileChosen = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
        const input = event.currentTarget;
        const chosen = input.files && input.files.length > 0 ? input.files[0] : undefined;
        try {
            input.value = '';
        } catch {
            // Best effort reset so the same file can be selected again.
        }
        if (!chosen) {
            return;
        }
        if (chosen.size > NUKE_COMPARISON_MAX_BYTES) {
            onNotice(
                `The comparison file is larger than the ${NUKE_COMPARISON_MAX_BYTES / (1024 * 1024)} MiB import limit and was not read.`,
                'warning'
            );
            return;
        }
        const begun = controller.beginPortableImport();
        if (!begun.ok) {
            onNotice(boundedMessage(begun.issues[0]?.message ?? 'Open comparison requires a trusted workspace.'), 'warning');
            return;
        }
        const ticket = begun.value.ticket;
        setReading(true);
        let bytes: Uint8Array;
        try {
            bytes = new Uint8Array(await chosen.arrayBuffer());
        } catch {
            controller.cancelPortableImport(ticket);
            if (mountedRef.current) {
                setReading(false);
                onNotice('The comparison file could not be read. Choose the file again.', 'warning');
            }
            return;
        } finally {
            if (mountedRef.current) {
                setReading(false);
            }
        }
        if (!mountedRef.current) {
            controller.cancelPortableImport(ticket);
            return;
        }
        if (bytes.byteLength > NUKE_COMPARISON_MAX_BYTES) {
            controller.cancelPortableImport(ticket);
            onNotice(
                `The comparison file is larger than the ${NUKE_COMPARISON_MAX_BYTES / (1024 * 1024)} MiB import limit and was not read.`,
                'warning'
            );
            return;
        }
        const preview = controller.previewPortableImport(ticket, bytes);
        if (!mountedRef.current) {
            controller.cancelPortableImport(ticket);
            return;
        }
        if (!preview.ok) {
            controller.cancelPortableImport(ticket);
            onNotice(boundedMessage(preview.issues[0]?.message ?? 'The comparison file could not be opened.'), 'warning');
            return;
        }
        setError(undefined);
        setDialog({
            kind: 'open',
            epoch: snapshot.session.epoch,
            ticket,
            commitToken: preview.value.commitToken,
            preview: preview.value.preview
        });
    };

    const confirmOpen = (): void => {
        if (dialog?.kind !== 'open') {
            return;
        }
        const ticket = dialog.ticket;
        const commitToken = dialog.commitToken;
        const result = controller.commitPortableImport(ticket, commitToken);
        if (!result.ok) {
            const message = boundedMessage(result.issues[0]?.message ?? 'The comparison snapshot could not be opened.');
            controller.cancelPortableImport(ticket);
            closeDialog(false);
            onNotice(message, 'warning');
            return;
        }
        closeDialog(false);
        onNotice(`Opened restored comparison snapshot (revision ${result.value.revision}).`, 'info');
    };

    React.useEffect(() => {
        const currentDialog = dialogRef.current;
        if (currentDialog && (!snapshot.trusted || snapshot.disposed || currentDialog.epoch !== snapshot.session.epoch)) {
            closeDialog(true);
        }
    }, [snapshot.trusted, snapshot.disposed, snapshot.session.epoch, closeDialog]);

    const openDisabled = snapshot.disposed || !snapshot.trusted || reading;
    const saveDisabled = snapshot.disposed || !snapshot.trusted || !snapshot.appliedGroup || reading;
    const openDisabledReason = snapshot.disposed
        ? 'Reference comparison is closed.'
        : !snapshot.trusted
          ? 'Workspace trust is required to open a comparison file.'
          : 'Open a local .nuke-comparison.json snapshot';
    const saveDisabledReason = snapshot.disposed
        ? 'Reference comparison is closed.'
        : !snapshot.trusted
          ? 'Workspace trust is required to save a comparison snapshot.'
          : !snapshot.appliedGroup
            ? 'Apply a reference comparison before saving a snapshot.'
            : 'Save the displayed applied result as a portable comparison file';

    const modal = dialog ? (
        <>
            {dialog?.kind === 'save' && (
                <NukeDialog
                    title="Save comparison snapshot"
                    className="nuke-reference-portable-dialog nuke-reference-save-dialog"
                    maxWidth={560}
                    onClose={() => closeDialog(false)}
                    footer={
                        <div className="nuke-reference-portable-dialog-actions">
                            <button type="button" className="theia-button secondary" onClick={() => closeDialog(false)}>
                                Cancel
                            </button>
                            <button type="button" className="theia-button nuke-reference-download-comparison" onClick={() => confirmSave()}>
                                Download comparison file
                            </button>
                        </div>
                    }
                >
                    <p>
                        The portable <code>.nuke-comparison.json</code> file contains the selected numeric data, labels, citations and
                        SHA-256 digests so the displayed analysis can be reopened offline.
                    </p>
                    <p>
                        <strong>Private or restricted data:</strong> only download and share this file when you are allowed to share the
                        included data. Nothing is uploaded or stored automatically.
                    </p>
                    {snapshot.diverged && (
                        <p className="nuke-reference-warning" role="note">
                            Pending draft edits are not included. Only the frozen displayed result and current view are saved.
                        </p>
                    )}
                    <div className="nuke-reference-portable-sources">
                        <h4>Included sources</h4>
                        <ul>
                            {dialog.sources.map((source) => (
                                <li key={`${source.role}-${source.ordinal}`}>
                                    <strong>
                                        {source.role === 'reference' ? 'Reference' : `Calculation ${source.ordinal}`}
                                        {source.hidden ? ' (hidden in the current view)' : ''}:
                                    </strong>{' '}
                                    {sanitizeReferenceDisplayText(source.label)} · {evidenceLabel(source.evidence)}
                                    {source.digest ? (
                                        <>
                                            {' · '}SHA-256 <code className="nuke-reference-portable-digest">{source.digest}</code>
                                        </>
                                    ) : source.run ? (
                                        <>
                                            {' · '}Run {sanitizeReferenceDisplayText(source.run)}
                                        </>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    </div>
                    <p className="nuke-reference-help">
                        {portableBytesText(dialog.bytes)} · {clipText(dialog.filename, REFERENCE_TEXT_LIMITS.maxLabel + 80)} · No file is
                        written until you choose Download comparison file.
                    </p>
                </NukeDialog>
            )}
            {dialog.kind === 'open' && (
                <NukeDialog
                    title="Open comparison snapshot"
                    className="nuke-reference-portable-dialog nuke-reference-open-dialog"
                    maxWidth={560}
                    onClose={() => closeDialog(true)}
                    footer={
                        <div className="nuke-reference-portable-dialog-actions">
                            <button type="button" className="theia-button secondary" onClick={() => closeDialog(true)}>
                                Cancel
                            </button>
                            <button type="button" className="theia-button nuke-reference-open-frozen-copy" onClick={() => confirmOpen()}>
                                Open frozen copy
                            </button>
                        </div>
                    }
                >
                    <p>
                        Opening replaces the current comparison display with a detached <strong>Restored snapshot</strong> using fresh
                        identifiers. Any unsaved draft changes are replaced. Restored sources stay immutable and are never reattached to
                        files, runs or notebooks by name.
                    </p>
                    <div className="nuke-reference-portable-sources">
                        <h4>Included sources</h4>
                        <ul>
                            <li>
                                <strong>Reference:</strong> {sanitizeReferenceDisplayText(dialog.preview.referenceLabel)} ·{' '}
                                {evidenceLabel(dialog.preview.evidence[0] ?? '')}
                            </li>
                            {dialog.preview.calculationLabels.map((label, index) => (
                                <li key={`preview-calc-${index}`}>
                                    <strong>Calculation {index + 1}:</strong> {sanitizeReferenceDisplayText(label)} ·{' '}
                                    {evidenceLabel(dialog.preview.evidence[index + 1] ?? '')}
                                </li>
                            ))}
                        </ul>
                    </div>
                    <p className="nuke-reference-help">
                        {dialog.preview.rowCount} {dialog.preview.rowCount === 1 ? 'row' : 'rows'} per series ·{' '}
                        {portableBytesText(dialog.preview.bytes)} · saved by application version{' '}
                        {clipText(dialog.preview.applicationVersion, 32)}.
                    </p>
                    {error && (
                        <p className="nuke-reference-error" role="alert">
                            {error}
                        </p>
                    )}
                </NukeDialog>
            )}
        </>
    ) : undefined;

    return (
        <section className="nuke-reference-portable-toolbar" aria-label="Portable comparison sessions">
            <div className="nuke-reference-portable-actions">
                <Tooltip content={saveDisabledReason} position="top">
                    <span>
                        <button
                            type="button"
                            className="nuke-reference-button nuke-reference-save-comparison"
                            disabled={saveDisabled}
                            onClick={openSaveDialog}
                        >
                            Save comparison
                        </button>
                    </span>
                </Tooltip>
                <Tooltip content={openDisabledReason} position="top">
                    <span>
                        <button
                            ref={openButtonRef}
                            type="button"
                            className="nuke-reference-button nuke-reference-open-comparison"
                            disabled={openDisabled}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            Open comparison
                        </button>
                    </span>
                </Tooltip>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".nuke-comparison.json,application/json"
                    tabIndex={-1}
                    className="nuke-reference-file-input nuke-reference-open-comparison-input"
                    aria-label="Open comparison file"
                    onChange={(event) => void handleFileChosen(event)}
                />
            </div>
            {snapshot.restoredSnapshot && (
                <p className="nuke-reference-restored-note" role="status">
                    Showing a detached restored snapshot. Choose local files or outputs and confirm metadata to start a new comparison;
                    sources are not reattached automatically.
                </p>
            )}
            {modal && typeof document !== 'undefined' && document.body ? ReactDOM.createPortal(modal, document.body) : modal}
        </section>
    );
}
