// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import { activeAnimationPlayerCount, pauseOtherAnimationPlayers, registerAnimationPlayer } from './notebook-animation-player-registry';

describe('notebook animation player registry', () => {
    it('unregisters from the captured container and keeps unmount cycles leak-free', () => {
        const container = {} as Element;
        const otherContainer = {} as Element;
        for (let cycle = 0; cycle < 3; cycle += 1) {
            const unregister = registerAnimationPlayer(container, () => undefined);
            expect(activeAnimationPlayerCount(container)).toBe(1);
            unregister();
            unregister();
            expect(activeAnimationPlayerCount(container)).toBe(0);
        }
        expect(registerAnimationPlayer(undefined, () => undefined)).toBeTypeOf('function');
        expect(activeAnimationPlayerCount(container)).toBe(0);
        expect(activeAnimationPlayerCount(otherContainer)).toBe(0);
    });

    it('pauses only sibling players in the same container', () => {
        const container = {} as Element;
        const otherContainer = {} as Element;
        const first = vi.fn();
        const second = vi.fn();
        const other = vi.fn();
        const removeFirst = registerAnimationPlayer(container, first);
        const removeSecond = registerAnimationPlayer(container, second);
        const removeOther = registerAnimationPlayer(otherContainer, other);
        pauseOtherAnimationPlayers(container, first);
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
        removeFirst();
        removeSecond();
        removeOther();
        expect(activeAnimationPlayerCount(container)).toBe(0);
        expect(activeAnimationPlayerCount(otherContainer)).toBe(0);
    });
});
