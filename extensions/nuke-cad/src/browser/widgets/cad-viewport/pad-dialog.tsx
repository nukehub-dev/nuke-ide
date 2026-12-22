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

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeDialog, NukeFormRow, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import type { ExtrudeParams, FeatureDef } from '../../../common/cad-document';
import type { FeatureCreationDialogProps } from './cad-sketch-overlay';
import {
    padDraftWithHandleText,
    resolvePadAnchor,
    type DimensionAnchorResolution,
    type DimensionHandleViewAvailability,
    type ResolvedSketchPlane
} from './dimension-anchors';
import type { DimensionHandleDescriptor, DimensionHandleScaling } from './dimension-handle';
import { headerRegionTarget, useDraggablePanel } from './draggable-panel';
import {
    createDimensionHandleUpdateHandler,
    DimensionAdjustButton,
    DimensionAdjustmentStatus,
    dimensionAdjustmentDialogStyle,
    useCadDocumentSnapshot,
    useDimensionAdjustment,
    useDimensionAdjustmentFocus,
    useEditorEscape
} from './feature-editor-dialogs';
import { padDraft, type PadDraft, validatePad } from './pad-draft';
import { featurePreviewFailureText, subscribeFeaturePreviewResults } from './sweep-pipe';
import type { ParsedTessData } from './tess-reuse';

const header = headerRegionTarget('.nuke-dialog-header');

/** Narrow optional create-mode seed; edit mode always derives from the stored params. */
export interface PadDialogProps extends FeatureCreationDialogProps {
    readonly initialDraft?: Partial<PadDraft>;
    /** Current viewport tessellation generation (descriptor geometry provenance). */
    readonly meshGeneration?: number;
    /** Current viewport tessellation (accepted for coordinator parity; Pad anchors only need document datums). */
    readonly tessData?: ParsedTessData;
    /** Reject unsupported transformed assembly instance poses. */
    readonly transformedInstance?: boolean;
    /** Optional resolved sketch frame; otherwise resolved from document datums. */
    readonly resolvedSketchPlane?: ResolvedSketchPlane;
    /** Display-state restrictions supplied by the viewport coordinator. */
    readonly dimensionHandleView?: DimensionHandleViewAvailability;
    /** Display/draft decimal precision preference for handle updates. */
    readonly lengthDecimals?: number;
    /** Latest active handle descriptor; undefined on leave/cancel/close/unmount. */
    readonly onDimensionHandleChange?: (descriptor: DimensionHandleDescriptor | undefined) => void;
    /** Optional pointer-drag lifecycle notification for the coordinator. */
    readonly onDimensionHandleDraggingChange?: (dragging: boolean) => void;
}

/** Resolve the initial Pad draft: stored edit params win, then initialDraft, then defaults. */
export function padDialogInitialDraft(editFeature: FeatureDef | undefined, initialDraft: Partial<PadDraft> | undefined): PadDraft {
    const base = padDraft(editFeature?.params as ExtrudeParams | undefined);
    if (editFeature !== undefined || initialDraft === undefined) {
        return base;
    }
    const next: PadDraft = { ...base };
    if (initialDraft.length !== undefined) next.length = initialDraft.length;
    if (initialDraft.axis !== undefined) next.axis = initialDraft.axis;
    if (initialDraft.end !== undefined) next.end = initialDraft.end;
    if (initialDraft.symmetric !== undefined) next.symmetric = initialDraft.symmetric;
    if (initialDraft.twoSided !== undefined) next.twoSided = initialDraft.twoSided;
    if (initialDraft.angle !== undefined) next.angle = initialDraft.angle;
    if (initialDraft.upToBody !== undefined) next.upToBody = initialDraft.upToBody;
    if (initialDraft.upToFace !== undefined) {
        next.upToFace = JSON.parse(JSON.stringify(initialDraft.upToFace)) as PadDraft['upToFace'];
    }
    return next;
}

export function PadDialog(props: PadDialogProps): React.ReactElement {
    const { editFeature, documentStore, sketchId, onPreviewChange } = props;
    const snapshot = useCadDocumentSnapshot(documentStore);
    const doc = snapshot.document;
    const bodies = doc?.bodies ?? [];
    const bodyOptions = bodies.map(({ id, name }) => ({ value: id, label: name }));
    const initialBodyId = editFeature?.body ?? props.initialBodyId ?? bodies[0]?.id ?? '';
    const [bodyId, setBodyId] = React.useState(initialBodyId);
    const body = bodies.find((candidate) => candidate.id === bodyId);
    // Keep manual labels per target so switching bodies cannot silently rename another body.
    const [labels, setLabels] = React.useState<ReadonlyMap<string, string>>(new Map());
    const label = labels.get(bodyId) ?? (body ? (body.label ?? '') : 'pad_1');
    const [draft, setDraft] = React.useState<PadDraft>(() => padDialogInitialDraft(editFeature, props.initialDraft));
    const change = (fields: Partial<PadDraft>): void => setDraft((previous) => ({ ...previous, ...fields }));
    const blind = draft.end === 'blind';
    const [showOptions, setShowOptions] = React.useState(draft.symmetric || draft.twoSided || Number(draft.angle) !== 0);
    const [preview, setPreview] = React.useState(false);
    const [previewState, setPreviewState] = React.useState('Building…');
    const sessionKey = `${editFeature?.id ?? ''}|${props.initialBodyId ?? ''}|${JSON.stringify(props.initialDraft ?? null)}`;
    const sessionKeyRef = React.useRef(sessionKey);
    React.useEffect(() => {
        if (sessionKeyRef.current === sessionKey) {
            return;
        }
        sessionKeyRef.current = sessionKey;
        const nextDraft = padDialogInitialDraft(editFeature, props.initialDraft);
        setDraft(nextDraft);
        setBodyId(initialBodyId);
        setLabels(new Map());
        setShowOptions(nextDraft.symmetric || nextDraft.twoSided || Number(nextDraft.angle) !== 0);
        setPreview(false);
        setPreviewState('Building…');
    }, [sessionKey]);
    const drag = useDraggablePanel({ canDrag: header, canResetFrom: header });
    const picking = props.dressUpPickMode?.type === 'pad' && props.dressUpPickMode.selecting === 'face';
    const fields = React.useRef<HTMLDivElement>(null);
    const { adjustButtonRef, dimensionInputRef, focusAdjustTarget } = useDimensionAdjustmentFocus();
    const id = React.useId();
    const result = React.useMemo(() => validatePad(draft), [draft]);
    const invalid = result.ok ? undefined : result.field;
    const messageId = id + '-error';
    const error = !result.ok && (
        <div id={messageId} role="alert" className="cad-feature-dialog-error">
            {result.message}
        </div>
    );
    const optionsOpen = showOptions || invalid === 'angle';
    const canPreview = blind && result.ok && sketchId !== undefined;
    const units = doc?.units ?? 'model units';
    const resolution = React.useMemo<DimensionAnchorResolution>(() => {
        const scaling: DimensionHandleScaling = draft.symmetric ? 'symmetric' : draft.twoSided ? 'two-sided' : 'total';
        if (doc === undefined) {
            return {
                ok: false,
                fieldKind: 'padLength',
                scaling,
                unavailableReason: 'Open a CAD document before adjusting Pad length in the viewport.'
            };
        }
        return resolvePadAnchor({
            document: doc,
            sketchId,
            draft,
            instance: props.transformedInstance === true ? { transformed: true } : undefined,
            resolvedPlane: props.resolvedSketchPlane
        });
    }, [doc, sketchId, draft, props.transformedInstance, props.resolvedSketchPlane]);
    const applyDimensionUpdate = createDimensionHandleUpdateHandler<PadDraft>({
        onDraftChange: setDraft,
        withHandleText: padDraftWithHandleText,
        onInvalidatePreview: onPreviewChange === undefined ? undefined : () => onPreviewChange(undefined)
    });
    const adjustment = useDimensionAdjustment({
        resolution,
        editorToken: `pad-editor:${id}`,
        documentEpoch: snapshot.documentEpoch,
        revision: snapshot.revision,
        geometryGeneration: props.meshGeneration ?? snapshot.revision,
        text: draft.length,
        unitLabel: units,
        decimals: props.lengthDecimals,
        view: props.dimensionHandleView,
        picking,
        connected: props.onDimensionHandleChange !== undefined,
        onUpdateDraft: applyDimensionUpdate,
        onDimensionHandleChange: props.onDimensionHandleChange,
        onDimensionHandleDraggingChange: props.onDimensionHandleDraggingChange
    });
    const leaveAdjustment = React.useCallback((): void => {
        adjustment.leave();
        focusAdjustTarget();
    }, [adjustment.leave, focusAdjustTarget]);
    const requestCancel = (): void => {
        adjustment.leave();
        props.onCancel();
    };
    useEditorEscape(picking, props.onDressUpPickCancel, requestCancel, {
        active: adjustment.active,
        dragging: adjustment.dragging,
        onLeave: leaveAdjustment
    });

    React.useEffect(() => {
        if (!preview || !canPreview || !result.ok || !onPreviewChange) {
            return;
        }
        setPreviewState('Building…');
        const timer = setTimeout(() => onPreviewChange({ type: 'pad', sketchId, params: result.params }), 300);
        const unsubscribe = subscribeFeaturePreviewResults((outcome) => {
            setPreviewState(
                outcome.ok ? 'Ready' : featurePreviewFailureText(outcome.kind ?? 'build', outcome.message ?? 'Check the pad dimensions.')
            );
        });
        return () => {
            clearTimeout(timer);
            unsubscribe();
            // Invalidate the viewport token immediately, before the next debounce starts.
            onPreviewChange(undefined);
        };
    }, [preview, canPreview, result, sketchId, onPreviewChange]);

    const focusError = (): void => fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    const submit = (): void => {
        if (!result.ok) {
            focusError();
            return;
        }
        if (editFeature) {
            props.onEditFeature?.(editFeature.id, result.params);
        } else {
            const params = { ...result.params, bodyId: bodyId || undefined, ...(bodyId === '' ? { label } : {}) };
            props.onConfirm('pad', params);
        }
    };
    const split = draft.symmetric || draft.twoSided;
    const extent = split ? Number(draft.length) / 2 : draft.length;
    const extentUnits = doc?.units ?? (Number(extent) === 1 ? 'model unit' : 'model units');
    return (
        <NukeDialog
            title={editFeature ? 'Edit Pad' : 'Pad'}
            onClose={requestCancel}
            modal={!picking && !adjustment.active}
            closeOnEscape={false}
            className={`cad-pad-dialog${drag.position !== undefined ? ' nuke-dialog-dragged' : ''}${
                adjustment.active ? ' cad-dimension-adjusting' : ''
            }`}
            style={dimensionAdjustmentDialogStyle(adjustment.active, drag.style)}
            rootProps={{ ref: drag.panelRef, ...drag.handleProps }}
            footer={
                <>
                    <button className="theia-button" disabled={sketchId === undefined || picking} onClick={submit}>
                        <span aria-hidden="true" className="codicon codicon-check" /> {editFeature ? 'Save' : 'Create'}
                    </button>
                    <button className="theia-button secondary" onClick={requestCancel}>
                        <span aria-hidden="true" className="codicon codicon-close" /> Cancel
                    </button>
                </>
            }
        >
            <div ref={fields} className="cad-pad-fields">
                {sketchId === undefined && (
                    <div role="alert" className="cad-feature-dialog-error">
                        Select a sketch before creating a pad.
                    </div>
                )}
                <NukeFormRow label="Body" className="cad-feature-dialog-row">
                    {editFeature ? (
                        <strong>{body?.name ?? bodyId}</strong>
                    ) : (
                        <NukeSelect
                            ariaLabel="Body"
                            value={bodyId}
                            options={[{ value: '', label: 'New body' }, ...bodyOptions]}
                            onChange={setBodyId}
                        />
                    )}
                </NukeFormRow>
                {!editFeature && bodyId === '' && (
                    <NukeFormRow label="Body label" className="cad-feature-dialog-row">
                        <input
                            type="text"
                            aria-label="Body label"
                            value={label}
                            onChange={(e) => setLabels(new Map(labels).set(bodyId, e.target.value))}
                        />
                    </NukeFormRow>
                )}
                <NukeFormRow label="Length" className="cad-feature-dialog-row">
                    <input
                        ref={dimensionInputRef}
                        type="text"
                        inputMode="decimal"
                        data-nuke-dialog-initial-focus={blind ? true : undefined}
                        aria-label="Length"
                        aria-describedby={invalid === 'length' ? messageId : id + '-units'}
                        aria-invalid={invalid === 'length'}
                        value={blind ? draft.length : ''}
                        disabled={!blind}
                        placeholder="Set by end condition"
                        onChange={(e) => change({ length: e.target.value })}
                    />
                    <span id={id + '-units'}>{units}</span>
                    <DimensionAdjustButton
                        adjustment={adjustment}
                        fieldLabel="Length"
                        idPrefix={id}
                        onToggle={adjustment.active ? leaveAdjustment : adjustment.enter}
                        buttonRef={adjustButtonRef}
                    />
                </NukeFormRow>
                {invalid === 'length' && error}
                <DimensionAdjustmentStatus
                    adjustment={adjustment}
                    idPrefix={id}
                    dragged={drag.position !== undefined}
                    onLeave={leaveAdjustment}
                    onResetPosition={drag.resetPosition}
                />
                <NukeFormRow label="Direction" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="Direction"
                        value={draft.axis}
                        options={[
                            { value: 'normal', label: 'Sketch normal' },
                            ...['x', 'y', 'z'].map((value) => ({ value, label: value.toUpperCase() }))
                        ]}
                        onChange={(axis) => change({ axis: axis as PadDraft['axis'] })}
                    />
                </NukeFormRow>
                <NukeFormRow label="End" className="cad-feature-dialog-row">
                    <NukeSelect
                        ariaLabel="End"
                        value={draft.end}
                        disabled={picking}
                        options={[
                            { value: 'blind', label: 'Blind' },
                            { value: 'upToFirst', label: 'Up to first' },
                            { value: 'upToLast', label: 'Up to last' },
                            { value: 'upToFace', label: 'Up to face' },
                            { value: 'throughAll', label: 'Through all' }
                        ]}
                        onChange={(end) => change({ end: end as PadDraft['end'] })}
                    />
                </NukeFormRow>
                {blind && result.ok && (
                    <div className="cad-pad-extent">
                        <svg width="76" height="22" viewBox="0 0 76 22" aria-hidden="true">
                            <rect x={split ? 6 : 38} y="5" width={split ? 64 : 32} height="12" fill="currentColor" opacity="0.18" />
                            <path d="M38 1V21" stroke="currentColor" strokeDasharray="2 1" />
                            <path
                                d={split ? 'M6 11H70 M11 6L6 11L11 16 M65 6L70 11L65 16' : 'M38 11H70 M65 6L70 11L65 16'}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.5"
                            />
                        </svg>
                        <span>
                            {split
                                ? `${extent} ${extentUnits} on each side of the sketch`
                                : `${extent} ${extentUnits} along ${draft.axis === 'normal' ? 'the sketch normal' : '+' + draft.axis.toUpperCase()}`}
                        </span>
                    </div>
                )}
                {(draft.end === 'upToFirst' || draft.end === 'upToLast') && (
                    <NukeFormRow label="Up-to body" className="cad-feature-dialog-row">
                        <NukeSelect
                            ariaLabel="Up-to body"
                            value={draft.upToBody}
                            options={[{ value: '', label: 'Target body' }, ...bodyOptions]}
                            onChange={(upToBody) => change({ upToBody })}
                        />
                    </NukeFormRow>
                )}
                {draft.end === 'upToFace' && (
                    <>
                        <div className="cad-pad-line">
                            <span>Limit face {draft.upToFace?.featureId}</span>
                            <button
                                className="theia-button secondary"
                                aria-invalid={invalid === 'face'}
                                aria-describedby={invalid === 'face' ? messageId : undefined}
                                onClick={() => {
                                    if (picking) {
                                        props.onDressUpPickCancel();
                                        return;
                                    }
                                    if (adjustment.active) {
                                        adjustment.leave();
                                    }
                                    props.onStartDressUpPick('pad', 'face', (upToFace) => change({ upToFace }));
                                }}
                            >
                                {picking ? 'Cancel pick' : 'Pick face'}
                            </button>
                            {draft.upToFace && (
                                <button className="theia-button secondary" onClick={() => change({ upToFace: undefined })}>
                                    Clear
                                </button>
                            )}
                        </div>
                        {invalid === 'face' && error}
                    </>
                )}
                <button
                    type="button"
                    className="cad-pad-disclosure"
                    aria-expanded={optionsOpen}
                    aria-controls={id + '-options'}
                    onClick={() => (invalid === 'angle' ? focusError() : setShowOptions(!optionsOpen))}
                >
                    <span aria-hidden="true" className={`codicon codicon-chevron-${optionsOpen ? 'down' : 'right'}`} />
                    {blind ? 'Extent and draft' : 'Draft angle'}
                </button>
                <div id={id + '-options'} hidden={!optionsOpen}>
                    {blind && (
                        <div className="cad-pad-line">
                            <NukeCheckbox checked={draft.symmetric} onChange={(symmetric) => change({ symmetric })}>
                                Symmetric
                            </NukeCheckbox>
                            <NukeCheckbox checked={draft.twoSided} onChange={(twoSided) => change({ twoSided })}>
                                Two-sided
                            </NukeCheckbox>
                        </div>
                    )}
                    <NukeFormRow label="Draft angle (°)" className="cad-feature-dialog-row">
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label="Draft angle (°)"
                            placeholder="0"
                            value={draft.angle}
                            onChange={(e) => change({ angle: e.target.value })}
                            aria-invalid={invalid === 'angle'}
                            aria-describedby={invalid === 'angle' ? messageId : id + '-taper'}
                        />
                    </NukeFormRow>
                    {invalid === 'angle' && error}
                    <span className="cad-pad-hint" id={id + '-taper'}>
                        Positive angles narrow the pad. Negative angles widen it.
                    </span>
                </div>
                {onPreviewChange && (
                    <div className="cad-pad-preview">
                        <NukeCheckbox checked={preview && canPreview} disabled={!canPreview} onChange={setPreview}>
                            Preview
                        </NukeCheckbox>
                        <span role="status">
                            {!blind
                                ? 'Only blind ends support preview.'
                                : !canPreview
                                  ? 'Correct the highlighted fields to preview.'
                                  : preview
                                    ? previewState
                                    : 'Show the pad in the viewport.'}
                        </span>
                    </div>
                )}
            </div>
        </NukeDialog>
    );
}
