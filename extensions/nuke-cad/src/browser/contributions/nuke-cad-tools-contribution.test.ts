// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { Emitter } from '@theia/core/lib/common/event';
import { NUKE_FESTIM_MESH_HANDOFF_COMMAND } from 'nuke-core/lib/common';
import type { NukeToolsItem } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeCadToolsContribution } from './nuke-cad-tools-contribution';

function collectItems(hasFestim: boolean): NukeToolsItem[] {
    const items: NukeToolsItem[] = [];
    const modelChange = new Emitter<unknown>();
    const contribution = new NukeCadToolsContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        stateManager: { scriptPath: '/work/model.py', onModelChange: modelChange.event },
        commandRegistry: {
            getCommand: (id: string) => (hasFestim && id === NUKE_FESTIM_MESH_HANDOFF_COMMAND ? {} : undefined)
        }
    });
    contribution.registerTools({ registerItem: (item) => items.push(item) });
    modelChange.dispose();
    return items;
}

describe('NukeCadToolsContribution FESTIM handoff', () => {
    it('offers Mesh for FESTIM only when FESTIM Studio is installed', () => {
        const withFestim = collectItems(true);
        expect(withFestim.some((item) => item.id === 'nuke.cad.meshForFestim')).toBe(true);
        expect(withFestim.find((item) => item.id === 'nuke.cad.meshForFestim')?.category).toEqual(['CAD', 'FESTIM']);

        const withoutFestim = collectItems(false);
        expect(withoutFestim.some((item) => item.id === 'nuke.cad.meshForFestim')).toBe(false);
    });

    it('offers the microstructure generator in the CAD geometry section', () => {
        const items = collectItems(false);
        const item = items.find((entry) => entry.id === 'nuke.cad.generateMicrostructure');

        expect(item).toBeDefined();
        expect(item?.commandId).toBe('nuke.cad.generateMicrostructure');
        expect(item?.category).toEqual(['CAD', 'Geometry']);
    });
});
