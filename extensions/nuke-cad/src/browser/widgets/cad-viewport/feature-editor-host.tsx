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
 * Host for the standalone Pocket, Revolve/Groove, Fillet and Chamfer editors.
 *
 * The host owns the draft state, target body/label, viewport picking, the
 * debounced preview lifecycle, and the accepted/refused commit result. The
 * dialogs themselves stay props-only. Only the four migrated types render
 * here; Groove shares Revolve logic and Draft/Shell keep the legacy dialog.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import type { ExtrudeParams, FeatureDef, FeatureParams, FeatureType, FilletParams, RevolveParams } from '../../../common/cad-document';
import type { TopologyRef } from '../../../common/topology-refs';
import type { CadDocumentStore } from '../../document/cad-document-store';
import type { DimensionHandleDescriptor } from './dimension-handle';
import type { DimensionHandleViewAvailability, FilletPrePreviewSource, ResolvedSketchPlane } from './dimension-anchors';
import type { DressUpPickMode } from './dress-up-pick';
import {
    ChamferDialog,
    FilletDialog,
    PocketDialog,
    RevolveDialog,
    prefilledEditorDraft,
    resolveFeatureEditorPrefill,
    useCadDocumentSnapshot
} from './feature-editor-dialogs';
import type { ParsedTessData } from './tess-reuse';
import {
    applyDraftUpdate,
    chamferDraft,
    chamferPreviewForDraft,
    filletDraft,
    filletPreviewForDraft,
    pocketDraft,
    pocketPreviewForDraft,
    revolveDraft,
    revolvePreviewForDraft,
    type ChamferDraft,
    type FilletDraft,
    type PocketDraft,
    type RevolveDraft
} from './feature-editor-drafts';
import type { FeatureEditorPrefill } from './selection-action-context';
import { featurePreviewFailureText, subscribeFeaturePreviewResults, type FeaturePreviewRequest } from './sweep-pipe';

const NEW_BODY_VALUE = '__new_body__';

export type MigratedFeatureEditorType = 'pocket' | 'revolve' | 'groove' | 'fillet' | 'chamfer';

/** Whether one feature type renders through the standalone four editors. */
export function isMigratedFeatureEditorType(type: FeatureType | undefined): type is MigratedFeatureEditorType {
    return type === 'pocket' || type === 'revolve' || type === 'groove' || type === 'fillet' || type === 'chamfer';
}

export interface FeatureEditorHostProps {
    readonly type: MigratedFeatureEditorType;
    readonly editFeature?: FeatureDef;
    readonly initialBodyId?: string;
    /** Optional create-mode prefill from a consumed selection-action creation context. */
    readonly prefill?: FeatureEditorPrefill;
    readonly sketchId?: string;
    readonly documentStore: CadDocumentStore;
    readonly dressUpPickMode?: DressUpPickMode;
    readonly onCancel: () => void;
    /** Returns false (or resolves false) when the document refused the change. */
    readonly onConfirm: (type: FeatureType, params: FeatureParams) => boolean | void | Promise<boolean | void>;
    readonly onEditFeature?: (id: string, params: FeatureParams) => boolean | void | Promise<boolean | void>;
    readonly onStartDressUpPick?: (
        type: FeatureType,
        selecting: 'edge' | 'face',
        callback: (ref: TopologyRef) => void,
        tangentChain?: boolean
    ) => void;
    readonly onDressUpPickCancel?: () => void;
    readonly onPreviewChange?: (request: FeaturePreviewRequest | undefined) => void;
    /** Current viewport tessellation generation (descriptor geometry provenance). */
    readonly meshGeneration?: number;
    /** Current viewport tessellation; pre-feature edge source for create-mode Fillet adjustment. */
    readonly tessData?: ParsedTessData;
    /** Verified fixed pre-feature edge source; required to adjust an existing Fillet edit. */
    readonly filletPreFeatureSource?: FilletPrePreviewSource;
    /** Reject unsupported transformed assembly instance poses. */
    readonly transformedInstance?: boolean;
    /** Assembly occurrence scope for Fillet edge resolution. */
    readonly occurrenceId?: string;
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

export type FeatureEditorDraft = PocketDraft | RevolveDraft | FilletDraft | ChamferDraft;

function initialDraft(type: MigratedFeatureEditorType, editFeature: FeatureDef | undefined): FeatureEditorDraft {
    const params = editFeature?.params as unknown;
    switch (type) {
        case 'pocket':
            return pocketDraft((params as ExtrudeParams | undefined) ?? {});
        case 'revolve':
        case 'groove':
            return revolveDraft((params as RevolveParams | undefined) ?? { axis: 'z', angle: 90 });
        case 'fillet':
            return filletDraft((params as FilletParams | undefined) ?? { edges: [] });
        case 'chamfer':
            return chamferDraft((params as FilletParams | undefined) ?? { edges: [] });
    }
}

/** Initial create/edit state resolved from an optional one-shot selection prefill. */
export interface FeatureEditorInitialState {
    readonly draft: FeatureEditorDraft;
    readonly bodyId: string;
    readonly prefillApplied: boolean;
}

export function featureEditorInitialState(input: {
    readonly type: MigratedFeatureEditorType;
    readonly editFeature?: FeatureDef;
    readonly initialBodyId?: string;
    readonly prefill?: FeatureEditorPrefill;
    readonly availableBodyIds: readonly string[];
}): FeatureEditorInitialState {
    const { type, editFeature, availableBodyIds } = input;
    const resolvedPrefill = editFeature === undefined ? resolveFeatureEditorPrefill(type, input.prefill, availableBodyIds) : undefined;
    let draft: FeatureEditorDraft;
    if (editFeature !== undefined) {
        draft = initialDraft(type, editFeature);
    } else if (resolvedPrefill !== undefined && (type === 'fillet' || type === 'chamfer')) {
        draft = prefilledEditorDraft(type, resolvedPrefill);
    } else {
        draft = initialDraft(type, editFeature);
    }
    let bodyId: string;
    if (editFeature !== undefined) {
        bodyId = editFeature.body;
    } else if (resolvedPrefill !== undefined) {
        bodyId = resolvedPrefill.bodyId;
    } else if (input.initialBodyId !== undefined && availableBodyIds.includes(input.initialBodyId)) {
        bodyId = input.initialBodyId;
    } else if (availableBodyIds.length > 0) {
        bodyId = availableBodyIds[0];
    } else {
        // Only additive Revolve may create a new body; the others require one.
        bodyId = type === 'revolve' ? NEW_BODY_VALUE : '';
    }
    return { draft, bodyId, prefillApplied: resolvedPrefill !== undefined };
}

export function featureEditorSessionKey(
    type: MigratedFeatureEditorType,
    editFeature: FeatureDef | undefined,
    prefill: FeatureEditorPrefill | undefined,
    availableBodyIds: readonly string[]
): string {
    const resolved = editFeature === undefined ? resolveFeatureEditorPrefill(type, prefill, availableBodyIds) : undefined;
    return [
        type,
        editFeature?.id ?? '',
        editFeature !== undefined ? JSON.stringify(editFeature.params) : '',
        resolved?.bodyId ?? '',
        resolved !== undefined ? JSON.stringify(resolved.edges) : ''
    ].join('|');
}

export function FeatureEditorHost(props: FeatureEditorHostProps): React.ReactElement {
    const { type, editFeature, documentStore } = props;
    const snapshot = useCadDocumentSnapshot(documentStore);
    const doc = snapshot.document;
    const bodies = doc?.bodies ?? [];
    const availableBodyIds = bodies.map((body) => body.id);
    const bodyOptions = bodies.map((body) => ({ value: body.id, label: body.name }));
    const sessionKey = featureEditorSessionKey(type, editFeature, props.prefill, availableBodyIds);
    const makeInitialState = (): FeatureEditorInitialState =>
        featureEditorInitialState({
            type,
            editFeature,
            initialBodyId: props.initialBodyId,
            prefill: props.prefill,
            availableBodyIds
        });
    const [draft, setDraft] = React.useState<FeatureEditorDraft>(() => makeInitialState().draft);
    const [bodyId, setBodyId] = React.useState<string>(() => makeInitialState().bodyId);
    const [label, setLabel] = React.useState(`${type}_1`);
    const [previewEnabled, setPreviewEnabled] = React.useState(false);
    const [previewStatus, setPreviewStatus] = React.useState('Building…');
    const [submitError, setSubmitError] = React.useState<string | undefined>(undefined);
    const submittingRef = React.useRef(false);
    const sessionKeyRef = React.useRef(sessionKey);
    React.useEffect(() => {
        if (sessionKeyRef.current === sessionKey) {
            return;
        }
        sessionKeyRef.current = sessionKey;
        const next = makeInitialState();
        setDraft(next.draft);
        setBodyId(next.bodyId);
        setLabel(`${type}_1`);
        setPreviewEnabled(false);
        setPreviewStatus('Building…');
        setSubmitError(undefined);
    }, [sessionKey]);

    const sketchId = editFeature?.sketchId ?? props.sketchId;
    const sketchDef = sketchId !== undefined ? doc?.sketches.find((sketch) => sketch.id === sketchId) : undefined;
    const realBodyId = bodyId !== NEW_BODY_VALUE && bodyId !== '' ? bodyId : undefined;
    const targetBody = bodies.find((body) => body.id === realBodyId);
    const unitLabel = doc?.units;
    const isEdit = editFeature !== undefined;

    const previewResult = React.useMemo(() => {
        switch (type) {
            case 'pocket':
                return pocketPreviewForDraft(draft as PocketDraft, sketchId, realBodyId);
            case 'revolve':
            case 'groove':
                return revolvePreviewForDraft(draft as RevolveDraft, type === 'groove' ? 'groove' : 'revolve', sketchId, realBodyId);
            case 'fillet':
                return filletPreviewForDraft(draft as FilletDraft, realBodyId);
            case 'chamfer':
                return chamferPreviewForDraft(draft as ChamferDraft, realBodyId);
        }
    }, [type, draft, sketchId, realBodyId]);

    const previewRequest = previewResult.kind === 'preview' ? previewResult.request : undefined;

    // Debounced preview: any invalid draft, disabled preview, body/mode change,
    // cancellation or document replacement clears the stale ghost immediately.
    React.useEffect(() => {
        if (!previewEnabled || previewRequest === undefined || props.onPreviewChange === undefined) {
            props.onPreviewChange?.(undefined);
            return undefined;
        }
        setPreviewStatus('Building…');
        const timer = setTimeout(() => {
            props.onPreviewChange?.(previewRequest);
        }, 300);
        return () => {
            clearTimeout(timer);
            props.onPreviewChange?.(undefined);
        };
    }, [previewEnabled, previewRequest, props.onPreviewChange]);

    React.useEffect(() => {
        if (!previewEnabled || previewRequest === undefined) {
            return undefined;
        }
        return subscribeFeaturePreviewResults((outcome) => {
            setPreviewStatus(
                outcome.ok
                    ? 'Ready'
                    : featurePreviewFailureText(outcome.kind ?? 'build', outcome.message ?? 'Check the feature dimensions.')
            );
        });
    }, [previewEnabled, previewRequest]);

    const selecting: 'edge' | 'face' = type === 'fillet' || type === 'chamfer' ? 'edge' : 'face';
    const isPicking =
        props.dressUpPickMode !== undefined && props.dressUpPickMode.type === type && props.dressUpPickMode.selecting === selecting;

    const handleConfirm = async (params: ExtrudeParams | RevolveParams | FilletParams): Promise<boolean> => {
        if (submittingRef.current) {
            return false;
        }
        submittingRef.current = true;
        try {
            if (editFeature !== undefined) {
                if (props.onEditFeature === undefined) {
                    setSubmitError('Editing is not available in this view.');
                    return false;
                }
                const result = await props.onEditFeature(editFeature.id, params as FeatureParams);
                const accepted = result !== false;
                if (accepted) {
                    setSubmitError(undefined);
                    props.onCancel();
                } else {
                    setSubmitError('The model refused this change. Adjust the draft and try again.');
                }
                return accepted;
            }
            const createParams = { ...params, bodyId: realBodyId, label };
            const result = await props.onConfirm(type, createParams as FeatureParams);
            const accepted = result !== false;
            if (accepted) {
                setSubmitError(undefined);
                props.onCancel();
            } else {
                setSubmitError('The model refused this feature. Adjust the draft and try again.');
            }
            return accepted;
        } catch (error) {
            setSubmitError(error instanceof Error ? error.message : String(error));
            return false;
        } finally {
            submittingRef.current = false;
        }
    };

    const startFacePick = (callback: (ref: TopologyRef) => void): void => {
        props.onStartDressUpPick?.(type, 'face', callback);
    };
    const startEdgePick = (callback: (ref: TopologyRef) => void, tangentChain: boolean): void => {
        props.onStartDressUpPick?.(type, 'edge', callback, tangentChain);
    };
    const invalidatePreview = React.useCallback((): void => {
        props.onPreviewChange?.(undefined);
    }, [props.onPreviewChange]);

    const common = {
        editFeatureId: editFeature?.id,
        bodyId,
        bodyOptions: type === 'revolve' ? [{ value: NEW_BODY_VALUE, label: 'New body' }, ...bodyOptions] : bodyOptions,
        limitBodyOptions: bodyOptions,
        targetBodyLabel: isEdit ? (targetBody?.label ?? targetBody?.name ?? bodyId) : undefined,
        onBodyIdChange: (nextBodyId: string): void => setBodyId(nextBodyId),
        // The label names a newly created body; existing bodies keep their
        // saved labels so downstream material mappings are never overwritten.
        label: !isEdit && type === 'revolve' && bodyId === NEW_BODY_VALUE ? label : undefined,
        onLabelChange: !isEdit && type === 'revolve' && bodyId === NEW_BODY_VALUE ? setLabel : undefined,
        unitLabel,
        sketchId,
        sketchLabel: sketchDef?.name ?? sketchId,
        isPicking,
        submitError,
        previewEnabled,
        onPreviewEnabledChange: props.onPreviewChange === undefined ? undefined : setPreviewEnabled,
        previewStatus: previewEnabled ? previewStatus : undefined,
        onCancel: props.onCancel,
        onCancelPick: props.onDressUpPickCancel,
        document: doc,
        documentEpoch: snapshot.documentEpoch,
        revision: snapshot.revision,
        meshGeneration: props.meshGeneration ?? snapshot.revision,
        tessData: props.tessData,
        filletPreFeatureSource: props.filletPreFeatureSource,
        transformedInstance: props.transformedInstance,
        occurrenceId: props.occurrenceId,
        resolvedSketchPlane: props.resolvedSketchPlane,
        dimensionHandleView: props.dimensionHandleView,
        lengthDecimals: props.lengthDecimals,
        onDimensionHandleChange: props.onDimensionHandleChange,
        onDimensionHandleDraggingChange: props.onDimensionHandleDraggingChange,
        onInvalidatePreview: invalidatePreview
    };

    if (type === 'pocket') {
        return (
            <PocketDialog
                key={sessionKey}
                {...common}
                draft={draft as PocketDraft}
                onDraftChange={(update) => setDraft((previous) => applyDraftUpdate(previous as PocketDraft, update))}
                onConfirm={handleConfirm}
                onStartFacePick={startFacePick}
            />
        );
    }
    if (type === 'revolve' || type === 'groove') {
        return (
            <RevolveDialog
                key={sessionKey}
                {...common}
                variant={type === 'groove' ? 'groove' : 'revolve'}
                draft={draft as RevolveDraft}
                onDraftChange={(update) => setDraft((previous) => applyDraftUpdate(previous as RevolveDraft, update))}
                onConfirm={handleConfirm}
                onStartFacePick={startFacePick}
            />
        );
    }
    if (type === 'fillet') {
        return (
            <FilletDialog
                key={sessionKey}
                {...common}
                draft={draft as FilletDraft}
                onDraftChange={(update) => setDraft((previous) => applyDraftUpdate(previous as FilletDraft, update))}
                onConfirm={handleConfirm}
                onStartEdgePick={startEdgePick}
            />
        );
    }
    return (
        <ChamferDialog
            key={sessionKey}
            {...common}
            draft={draft as ChamferDraft}
            onDraftChange={(update) => setDraft((previous) => applyDraftUpdate(previous as ChamferDraft, update))}
            onConfirm={handleConfirm}
            onStartEdgePick={startEdgePick}
        />
    );
}
