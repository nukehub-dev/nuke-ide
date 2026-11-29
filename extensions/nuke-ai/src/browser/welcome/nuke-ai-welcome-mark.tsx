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
import type { Event } from '@theia/core/lib/common/event';
import { nls } from '@theia/core/lib/common/nls';
import './nuke-ai-welcome-mark.css';

interface NukeAiWelcomeMarkProps {
    onColorsChanged: Event<void>;
    onWindowChanged: Event<void>;
}

/** Torus mascot for the NukeAI welcome screens. */
export function NukeAiWelcomeMark({ onColorsChanged, onWindowChanged }: NukeAiWelcomeMarkProps): React.ReactElement {
    const buttonRef = React.useRef<HTMLButtonElement>(null);
    const stageRef = React.useRef<HTMLSpanElement>(null);
    const [ready, setReady] = React.useState(false);

    React.useEffect(() => {
        const button = buttonRef.current;
        const stage = stageRef.current;
        if (!button || !stage) {
            return;
        }

        let active = true;
        let dispose: (() => void) | undefined;
        let mountedDocument: Document | undefined;
        let movedTimer: ReturnType<typeof setTimeout> | undefined;
        const preview = import('./nuke-ai-torus-preview.js');
        const attach = (): void => {
            void preview
                .then(({ mountTorusPreview }) => {
                    if (active && mountedDocument !== button.ownerDocument) {
                        mountedDocument = button.ownerDocument;
                        dispose?.();
                        setReady(false);
                        dispose = mountTorusPreview(button, stage, onColorsChanged, setReady);
                    }
                })
                .catch(() => {
                    if (active) {
                        setReady(false);
                    }
                });
        };
        const windowChanges = onWindowChanged(() => {
            clearTimeout(movedTimer);
            // Let the workbench attach the moved chat widget before checking its document.
            movedTimer = setTimeout(attach, 0);
        });
        attach();
        return () => {
            active = false;
            clearTimeout(movedTimer);
            windowChanges.dispose();
            dispose?.();
        };
    }, [onColorsChanged, onWindowChanged]);

    return (
        <div className="nuke-welcome-logo-frame">
            <button
                ref={buttonRef}
                className="nuke-ai-welcome-mark"
                type="button"
                disabled={!ready}
                aria-label={
                    ready
                        ? nls.localize('nuke-ai/welcome/torus-action', 'Change Torus expression')
                        : nls.localize('nuke-ai/welcome/torus-name', 'Torus, the NukeAI mascot')
                }
            >
                <span ref={stageRef} className="nuke-ai-torus-stage" hidden={!ready} aria-hidden="true" />
                {!ready && (
                    <svg className="nuke-ai-torus-fallback" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
                        <path
                            fill="currentColor"
                            d="M32 5c14.9 0 24 10.5 24 20.8l4.5 3.2v7.4L56 39.3C54.4 50.9 45.2 58 32 58S9.6 50.9 8 39.3l-4.5-2.9V29L8 25.8C8 15.5 17.1 5 32 5Z"
                        />
                        <ellipse className="nuke-ai-torus-rim" cx="32" cy="32" rx="22" ry="19" />
                        <ellipse className="nuke-ai-torus-visor" cx="32" cy="32" rx="19.5" ry="16.6" />
                        <g className="nuke-ai-torus-visor-ink">
                            <rect x="20.8" y="27.5" width="4.5" height="7.4" rx="2.25" />
                            <rect x="38.7" y="27.5" width="4.5" height="7.4" rx="2.25" />
                            <path d="M29 37.2q3 3.1 6 0" fill="none" strokeWidth="1.8" strokeLinecap="round" />
                        </g>
                    </svg>
                )}
            </button>
        </div>
    );
}
