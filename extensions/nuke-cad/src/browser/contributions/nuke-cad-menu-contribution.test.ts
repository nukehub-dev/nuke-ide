// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-core/lib/browser/nuke-core-menus', () => ({ NukeMenus: { TOOLS: ['tools'] } }));

import { NukeCadCommands } from '../commands';
import { NukeCadMenuContribution } from './nuke-cad-menu-contribution';
import { NukeCadMenus } from './nuke-cad-menus';

describe('NukeCadMenuContribution', () => {
    it('registers the microstructure generator under CAD Geometry', () => {
        const actions: Array<{ path: string[]; commandId: string; label?: string }> = [];
        const menus = {
            registerSubmenu: (): void => undefined,
            registerMenuAction: (path: string[], action: { commandId: string; label?: string }): void => {
                actions.push({ path, ...action });
            }
        };

        new NukeCadMenuContribution().registerMenus(menus as never);

        const action = actions.find((entry) => entry.commandId === NukeCadCommands.GENERATE_MICROSTRUCTURE.id);
        expect(action).toBeDefined();
        expect(action?.path).toEqual(NukeCadMenus.CAD_GEOMETRY);
        expect(action?.label).toBe('Generate Microstructure…');
    });
});
