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

import * as React from '@theia/core/shared/react';
import type { CadDocumentStore } from '../../document/cad-document-store';
import type { SketchModeController } from '../../sketch/sketch-mode-controller';
import type { SketchSession } from '../../sketch/sketch-session';
import { sketchToolHint } from './sketch-tool-hint';

type GuidePrimitive = {
    type?: unknown;
    construction?: unknown;
    p1Id?: unknown;
    p2Id?: unknown;
    p1_id?: unknown;
    p2_id?: unknown;
    startId?: unknown;
    endId?: unknown;
    start_id?: unknown;
    end_id?: unknown;
};

/** Recognize the simple loops drawn by Rectangle in live and saved sketches. Pad still validates the geometry. */
export function hasGuideProfile(primitives: readonly GuidePrimitive[]): boolean {
    const degrees = new Map<string, number>();
    let closedCurve = false;
    for (const p of primitives) {
        if (p.construction || p.type === 'point') {
            continue;
        }
        if (p.type === 'circle' || p.type === 'ellipse') {
            closedCurve = true;
            continue;
        }
        const start = p.type === 'line' ? (p.p1Id ?? p.p1_id) : (p.startId ?? p.start_id);
        const end = p.type === 'line' ? (p.p2Id ?? p.p2_id) : (p.endId ?? p.end_id);
        if (typeof start !== 'string' || typeof end !== 'string' || start === end) {
            return false;
        }
        for (const id of [start, end]) {
            degrees.set(id, (degrees.get(id) ?? 0) + 1);
        }
    }
    return degrees.size === 0 ? closedCurve : degrees.size >= 3 && [...degrees.values()].every((count) => count === 2);
}

type GuideStep = 'offer' | 'edit' | 'save' | 'pad' | 'rebuild' | 'pending' | 'done';

/** Only the opt-in is transient state. Recompute progress after edits, undo, save and rebuild. */
export function firstSolidStep(
    store: Pick<CadDocumentStore, 'document' | 'documentEpoch' | 'uri' | 'featureResults' | 'dirty'>,
    guideEpoch: number | undefined,
    buildStale: boolean,
    hasSolid: boolean
): GuideStep | undefined {
    const doc = store.document;
    if (!doc || doc.curves.length || doc.assembly?.instances.length) {
        return undefined;
    }
    if (!doc.sketches.length && !doc.features.length && !doc.bodies.length) {
        return 'offer';
    }
    if (guideEpoch === undefined || guideEpoch !== store.documentEpoch || doc.sketches.length !== 1 || doc.features.length > 1) {
        return undefined;
    }
    const [sketch] = doc.sketches;
    const [pad] = doc.features;
    if (pad && (pad.type !== 'pad' || pad.sketchId !== sketch.id || pad.suppressed)) {
        return undefined;
    }
    if (!hasGuideProfile(sketch.primitives)) {
        return 'edit';
    }
    if (!store.uri) {
        return 'save';
    }
    if (!pad) {
        return 'pad';
    }
    if (buildStale) {
        return 'rebuild';
    }
    const status = store.featureResults.get(pad.id)?.status;
    return hasSolid && !store.dirty && (status === 'built' || status === 'cached') ? 'done' : 'pending';
}

interface FirstSolidGuideProps {
    step: 2 | 3 | 4 | 'done';
    heading: string;
    children: React.ReactNode;
    onDismiss: () => void;
    action?: { label: string; icon: string; run: () => void };
}

function FirstSolidGuide({ step, heading, children, onDismiss, action }: FirstSolidGuideProps): React.ReactElement {
    const done = step === 'done';
    return (
        <section className={`cad-first-solid-guide${done ? ' complete' : ''}`} aria-label="First solid guide">
            <div className="cad-first-solid-header">
                <span>{done ? 'First solid complete' : `First solid · ${step} of 4`}</span>
                <button type="button" className="cad-first-solid-dismiss" onClick={onDismiss}>
                    {done ? 'Done' : 'Skip guide'}
                </button>
            </div>
            <div role="status">
                <strong>{heading}</strong>
                <div>{children}</div>
            </div>
            {action && (
                <button type="button" className="theia-button" onClick={action.run}>
                    <span className={`codicon codicon-${action.icon}`} aria-hidden="true" />
                    {action.label}
                </button>
            )}
        </section>
    );
}

export function FirstSolidDrawing({
    session,
    controller,
    onDismiss
}: {
    session: SketchSession;
    controller: SketchModeController;
    onDismiss: () => void;
}): React.ReactElement {
    const ready = hasGuideProfile(session.getPrimitives());
    const drawing = session.getTool() === 'rectangle' && !controller.getConstruction();
    const start = (): void => {
        controller.setConstruction(false);
        controller.setTool('rectangle');
    };
    return (
        <FirstSolidGuide
            step={2}
            heading={ready ? 'Finish your sketch' : 'Draw a rectangle'}
            onDismiss={onDismiss}
            action={ready || drawing ? undefined : { label: 'Rectangle', icon: 'nuke-cad-rectangle', run: start }}
        >
            {ready
                ? 'Choose Finish Sketch above to keep this profile.'
                : drawing
                  ? sketchToolHint(session, 0)
                  : 'Choose Rectangle, then click two opposite corners on the grid.'}
        </FirstSolidGuide>
    );
}

export function FirstSolidDocument(props: {
    step: Exclude<GuideStep, 'offer'>;
    store: CadDocumentStore;
    onDismiss: () => void;
    onSave: () => void;
    onRebuild: () => void;
    onEditSketch: (id: string) => void;
    onPad: () => void;
}): React.ReactElement | null {
    const sketch = props.store.document?.sketches[0];
    if (!sketch || props.step === 'pending') {
        return null;
    }
    if (props.step === 'edit') {
        return (
            <FirstSolidGuide
                step={2}
                heading="Return to your sketch"
                onDismiss={props.onDismiss}
                action={{ label: 'Edit Sketch', icon: 'edit', run: () => props.onEditSketch(sketch.id) }}
            >
                Pad needs a closed profile. Reopen the sketch and draw a rectangle.
            </FirstSolidGuide>
        );
    }
    if (props.step === 'save') {
        return (
            <FirstSolidGuide
                step={3}
                heading="Save your sketch"
                onDismiss={props.onDismiss}
                action={{ label: 'Save document…', icon: 'save', run: props.onSave }}
            >
                Choose a name and location for the document before building your solid.
            </FirstSolidGuide>
        );
    }
    if (props.step === 'pad') {
        const openPad = (): void => {
            props.store.selectSketch(sketch.id);
            props.onPad();
        };
        return (
            <FirstSolidGuide
                step={4}
                heading="Give your sketch depth"
                onDismiss={props.onDismiss}
                action={{ label: 'Open Pad', icon: 'nuke-cad-pad', run: openPad }}
            >
                Open Pad for <strong>{sketch.name}</strong>. Set Length, keep Sketch normal and choose Create.
            </FirstSolidGuide>
        );
    }
    if (props.step === 'rebuild') {
        return (
            <FirstSolidGuide
                step={4}
                heading="Build your solid"
                onDismiss={props.onDismiss}
                action={{ label: 'Rebuild', icon: 'refresh', run: props.onRebuild }}
            >
                Manual rebuild is on. Rebuild to save the Pad and show the solid.
            </FirstSolidGuide>
        );
    }
    return (
        <FirstSolidGuide step="done" heading="Your solid is saved" onDismiss={props.onDismiss}>
            To change the depth, edit <strong>{props.store.document?.features[0]?.name}</strong> in the Feature Tree.
        </FirstSolidGuide>
    );
}
