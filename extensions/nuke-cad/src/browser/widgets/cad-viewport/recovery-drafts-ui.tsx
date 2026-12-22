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
 * Props-only recovery draft list and purge confirmation. The viewport host
 * owns the RecoveryService calls; these components only render descriptors
 * and invoke explicit user choices (Open copy / Discard copy / Clear copies).
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { NukeDialog } from 'nuke-essentials/lib/theme/browser/components';
import type { RecoveryServiceStatus } from '../../document/recovery-service';
import type { RecoveryDraftDescriptor } from '../../document/recovery-model';

export interface RecoveryDraftListProps {
    readonly drafts: readonly RecoveryDraftDescriptor[];
    readonly invalidCount?: number;
    readonly status?: RecoveryServiceStatus;
    readonly compact?: boolean;
    readonly busy?: boolean;
    readonly onOpen: (draft: RecoveryDraftDescriptor) => void;
    readonly onDiscard: (draft: RecoveryDraftDescriptor) => void;
    readonly onLater?: (draft: RecoveryDraftDescriptor) => void;
    readonly onClear: () => void;
    readonly onClose?: () => void;
}

function formatRecoveryTime(timestamp: number): string {
    try {
        return new Date(timestamp).toLocaleString();
    } catch {
        return new Date(timestamp).toISOString();
    }
}

export function RecoveryDraftList(props: RecoveryDraftListProps): React.ReactElement | null {
    const { drafts, invalidCount = 0, status, compact, busy } = props;
    if (drafts.length === 0 && invalidCount === 0 && status?.storage.available !== false) {
        return null;
    }
    const storageUnavailable = status?.storage.available === false;
    return (
        <div
            className={`cad-recovery-drafts${compact === true ? ' cad-recovery-drafts-compact' : ''}`}
            role="region"
            aria-label="Recover unsaved work"
        >
            <div className="cad-recovery-drafts-header">
                <span className="cad-recovery-drafts-title">Recover unsaved work</span>
                <div className="cad-recovery-drafts-header-actions">
                    <button
                        type="button"
                        className="theia-button secondary cad-recovery-clear"
                        disabled={busy === true || (drafts.length === 0 && invalidCount === 0)}
                        onClick={props.onClear}
                    >
                        Clear recovery copies
                    </button>
                    {props.onClose !== undefined && (
                        <button type="button" className="theia-button secondary cad-recovery-close" onClick={props.onClose}>
                            Close
                        </button>
                    )}
                </div>
            </div>
            {storageUnavailable && (
                <div className="cad-recovery-storage-status" role="status">
                    Local recovery storage is unavailable{status?.storage.reason !== undefined ? `: ${status.storage.reason}` : '.'} Use
                    Save As to keep work safely.
                </div>
            )}
            {status?.overCapacity === true && (
                <div className="cad-recovery-storage-status" role="status">
                    Recovery copies exceed the local size or count limit; existing copies were kept for review.
                </div>
            )}
            <div className="cad-recovery-drafts-list">
                {drafts.map((draft) => (
                    <div key={`${draft.draftId}:${draft.writerId}:${draft.sequence}`} className="cad-recovery-draft-row">
                        <div className="cad-recovery-draft-main">
                            <span className="cad-recovery-draft-name">{draft.draftName}</span>
                            <span className="cad-recovery-draft-meta">
                                {draft.originLabel} · {draft.sourceLabel} · {draft.statusLabel}
                            </span>
                            <span className="cad-recovery-draft-meta">
                                {formatRecoveryTime(draft.timestamp)} · {draft.scopeLabel}
                                {draft.hasUnfinishedSketch ? ' · unfinished sketch checked' : ''}
                            </span>
                            {draft.sourceWarning !== undefined && <span className="cad-recovery-draft-warning">{draft.sourceWarning}</span>}
                            {draft.warnings
                                .filter((warning) => warning !== draft.sourceWarning)
                                .map((warning, index) => (
                                    <span key={index} className="cad-recovery-draft-warning">
                                        {warning}
                                    </span>
                                ))}
                        </div>
                        <div className="cad-recovery-draft-actions">
                            <button
                                type="button"
                                className="theia-button cad-recovery-open"
                                disabled={busy === true || storageUnavailable}
                                onClick={() => props.onOpen(draft)}
                            >
                                Open copy
                            </button>
                            {props.onLater !== undefined && (
                                <button
                                    type="button"
                                    className="theia-button secondary cad-recovery-later"
                                    disabled={busy === true}
                                    onClick={() => props.onLater?.(draft)}
                                >
                                    Later
                                </button>
                            )}
                            <button
                                type="button"
                                className="theia-button secondary cad-recovery-discard"
                                disabled={busy === true}
                                onClick={() => props.onDiscard(draft)}
                            >
                                Discard copy
                            </button>
                        </div>
                    </div>
                ))}
                {invalidCount > 0 && (
                    <div className="cad-recovery-draft-warning">
                        {invalidCount} corrupted or unsupported recovery record{invalidCount === 1 ? '' : 's'} kept for explicit cleanup.
                    </div>
                )}
            </div>
            <div className="cad-recovery-scope-note">
                Copies stay on this device/browser profile for this workspace; source files are never changed automatically.
            </div>
        </div>
    );
}

export interface RecoveryPurgeDialogProps {
    readonly storedDraftCount: number;
    readonly busy?: boolean;
    readonly onDelete: () => void;
    readonly onKeep: () => void;
}

export function RecoveryPurgeDialog(props: RecoveryPurgeDialogProps): React.ReactElement {
    return (
        <NukeDialog
            title="Delete local recovery copies?"
            className="cad-recovery-purge-dialog"
            onClose={props.onKeep}
            footer={
                <>
                    <button type="button" className="theia-button secondary" disabled={props.busy === true} onClick={props.onDelete}>
                        Delete copies
                    </button>
                    <button
                        type="button"
                        className="theia-button"
                        data-nuke-dialog-initial-focus
                        disabled={props.busy === true}
                        onClick={props.onKeep}
                    >
                        Keep copies
                    </button>
                </>
            }
        >
            <p>
                Turning off local recovery leaves {props.storedDraftCount} existing recovery cop{props.storedDraftCount === 1 ? 'y' : 'ies'}{' '}
                in this workspace. Choose whether to delete them now; they are never deleted silently.
            </p>
        </NukeDialog>
    );
}
