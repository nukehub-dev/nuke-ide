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
 * Per-container registry of active notebook animation players. Registration
 * captures the container so cleanup removes the exact player that was added
 * even after React clears its DOM ref during unmount.
 *
 * @module nuke-notebook/browser/results
 */

const activePlayersByContainer = new WeakMap<Element, Set<() => void>>();

export function registerAnimationPlayer(container: Element | undefined, callback: () => void): () => void {
    if (!container) {
        return () => undefined;
    }
    let players = activePlayersByContainer.get(container);
    if (!players) {
        players = new Set();
        activePlayersByContainer.set(container, players);
    }
    players.add(callback);
    let registered = true;
    return () => {
        if (!registered) {
            return;
        }
        registered = false;
        const current = activePlayersByContainer.get(container);
        current?.delete(callback);
        if (current && current.size === 0) {
            activePlayersByContainer.delete(container);
        }
    };
}

export function pauseOtherAnimationPlayers(container: Element | undefined, current: () => void): void {
    const players = container ? activePlayersByContainer.get(container) : undefined;
    if (!players) {
        return;
    }
    for (const pause of [...players]) {
        if (pause !== current) {
            pause();
        }
    }
}

export function activeAnimationPlayerCount(container: Element): number {
    return activePlayersByContainer.get(container)?.size ?? 0;
}
