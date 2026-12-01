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

/** Elements that participate in the dialog's tab sequence. */
const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    'summary',
    'audio[controls]',
    'video[controls]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])'
].join(',');

/** Whether an element currently renders and can receive focus. */
export function isFocusableElement(element: HTMLElement): boolean {
    if (element.hasAttribute('disabled') || element.getAttribute('aria-hidden') === 'true') {
        return false;
    }
    return element.getClientRects().length > 0;
}

/** Focusable descendants in document order, excluding hidden and disabled controls. */
export function focusableElements(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusableElement);
}

/**
 * Target index for a wrapped Tab press.
 *
 * Returns `undefined` when the browser's native Tab order can move inside the
 * dialog. The first/last positions wrap, and focus that sits outside the
 * dialog re-enters at the matching edge.
 */
export function focusWrapIndex(activeIndex: number, count: number, shiftKey: boolean): number | undefined {
    if (count <= 0) {
        return undefined;
    }
    if (shiftKey) {
        return activeIndex <= 0 ? count - 1 : undefined;
    }
    return activeIndex < 0 || activeIndex === count - 1 ? 0 : undefined;
}

/** Options for {@link useDialogFocusTrap}. */
export interface DialogFocusTrapOptions {
    /** Trap and restore focus only while true (modal dialogs). Default true. */
    enabled?: boolean;
    /** Called for Escape while this dialog is the topmost trap. */
    onEscape?: () => void;
    /** Restore the element that was focused before the dialog opened. Default true. */
    restoreFocus?: boolean;
}

/** One active modal trap; the last entry owns Escape and the Tab wrap. */
const activeTraps: object[] = [];

/**
 * Modal dialog focus management: initial focus, a Tab trap, Escape handling,
 * and focus return to the trigger. Effects are stack-aware so only the topmost
 * dialog consumes Escape or wraps Tab.
 */
export function useDialogFocusTrap<T extends HTMLElement>(options: DialogFocusTrapOptions = {}): React.RefObject<T | null> {
    const { enabled = true, onEscape, restoreFocus = true } = options;
    const containerRef = React.useRef<T>(null);
    const callbacks = React.useRef({ onEscape });
    callbacks.current.onEscape = onEscape;

    React.useEffect(() => {
        if (!enabled || typeof document === 'undefined') {
            return undefined;
        }
        const container = containerRef.current;
        if (container === null) {
            return undefined;
        }
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        const token = {};
        activeTraps.push(token);

        const focusInitial = (): void => {
            const current = containerRef.current;
            if (current === null) {
                return;
            }
            const active = document.activeElement;
            if (active instanceof HTMLElement && current.contains(active)) {
                return;
            }
            const explicit = current.querySelector<HTMLElement>('[data-nuke-dialog-initial-focus]') ?? focusableElements(current)[0];
            (explicit ?? current).focus({ preventScroll: true });
        };

        const onKeyDown = (event: KeyboardEvent): void => {
            if (activeTraps[activeTraps.length - 1] !== token) {
                return;
            }
            const current = containerRef.current;
            if (current === null) {
                return;
            }
            if (event.key === 'Escape' && callbacks.current.onEscape !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                callbacks.current.onEscape();
                return;
            }
            if (event.key !== 'Tab') {
                return;
            }
            const candidates = focusableElements(current);
            if (candidates.length === 0) {
                event.preventDefault();
                current.focus({ preventScroll: true });
                return;
            }
            const activeIndex = candidates.indexOf(document.activeElement as HTMLElement);
            const targetIndex = focusWrapIndex(activeIndex, candidates.length, event.shiftKey);
            if (targetIndex !== undefined) {
                event.preventDefault();
                candidates[targetIndex]?.focus({ preventScroll: true });
            }
        };

        document.addEventListener('keydown', onKeyDown, true);
        // A frame lets an explicit child autoFocus win before the default lands.
        const initialFrame = window.requestAnimationFrame(focusInitial);

        return () => {
            window.cancelAnimationFrame(initialFrame);
            document.removeEventListener('keydown', onKeyDown, true);
            const index = activeTraps.indexOf(token);
            if (index >= 0) {
                activeTraps.splice(index, 1);
            }
            if (!restoreFocus || previous === undefined) {
                return;
            }
            window.requestAnimationFrame(() => {
                // Another action (finding navigation, a new dialog) may have
                // claimed focus while this dialog was closing; never steal it.
                const active = document.activeElement;
                if (active !== null && active !== document.body && active !== document.documentElement) {
                    return;
                }
                if (previous.isConnected) {
                    previous.focus({ preventScroll: true });
                }
            });
        };
    }, [enabled, restoreFocus]);

    return containerRef;
}
