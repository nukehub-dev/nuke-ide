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
 * FESTIM dashboard tab registry.
 *
 * Contribution point for FESTIM dashboard tabs, mirroring the OpenMC Studio
 * simulation dashboard: tab implementations bind against the exported symbol
 * and the registry collects them sorted by order. The dashboard widget also
 * carries a static fallback list so the 1D permeation tabs render before the
 * frontend module binds the contributions.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { injectable, inject, named } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';

import { FestimState } from '../../../../common/festim-state-schema';
import type { FestimDashboardWidget } from '../festim-dashboard-widget';

/**
 * Contribution point for FESTIM dashboard tabs.
 *
 * Bind implementations against this symbol in the frontend module to add a
 * tab to the dashboard; the {@link FestimDashboardTabRegistry} collects them.
 */
export const DashboardTabContribution = Symbol('DashboardTabContribution');
export interface DashboardTabContribution {
    /** Unique tab identifier, also used to activate the tab. */
    readonly id: string;
    /** Display label of the tab button. */
    readonly label: string;
    /** Codicon name without the `codicon-` prefix, e.g. 'settings-gear'. */
    readonly icon: string;
    /** Sort order among the dashboard tabs. */
    readonly order: number;
    /**
     * Optional visibility predicate; tabs without it are always visible.
     * @param state - Current FESTIM simulation state.
     * @returns Whether the tab should be shown.
     */
    isVisible?(state: FestimState): boolean;
    /**
     * Render the tab content.
     * @param host - FESTIM dashboard widget host.
     * @param state - Current FESTIM simulation state.
     * @returns Tab content React node.
     */
    render(host: FestimDashboardWidget, state: FestimState): React.ReactNode;
}

/** Alias for the tab-contribution interface (avoids Symbol/interface clash at use sites). */
export type FestimDashboardTabContribution = DashboardTabContribution;

/**
 * Registry that collects all {@link DashboardTabContribution}s and exposes
 * them sorted by `order` and filtered by `isVisible`.
 */
@injectable()
export class FestimDashboardTabRegistry {
    constructor(
        @inject(ContributionProvider)
        @named(DashboardTabContribution)
        protected readonly contributions: ContributionProvider<DashboardTabContribution>
    ) {}

    /**
     * Get the registered tabs applicable to the given state.
     * @param state - Current FESTIM simulation state.
     * @returns Visible tabs sorted by their `order`.
     */
    getTabs(state: FestimState): DashboardTabContribution[] {
        return this.contributions
            .getContributions()
            .filter((tab) => !tab.isVisible || tab.isVisible(state))
            .sort((a, b) => a.order - b.order);
    }
}

/** Static tab metadata for the dashboard (source of truth for order, labels, icons). */
export const FESTIM_DASHBOARD_TABS = [
    { id: 'mesh', label: 'Mesh', icon: 'festim-mesh', order: 0 },
    { id: 'materials', label: 'Materials', icon: 'festim-material', order: 1 },
    { id: 'species-reactions', label: 'Species & Reactions', icon: 'festim-species', order: 2 },
    { id: 'sources-ics', label: 'Sources & ICs', icon: 'festim-source', order: 3 },
    { id: 'boundary-conditions', label: 'Boundary Conditions', icon: 'festim-bc', order: 4 },
    { id: 'drift', label: 'Drift', icon: 'festim-drift', order: 5 },
    { id: 'temperature-heat', label: 'Temperature & Heat', icon: 'festim-temperature', order: 6 },
    { id: 'enclosures', label: 'Enclosures', icon: 'festim-enclosure', order: 7 },
    { id: 'interfaces', label: 'Interfaces', icon: 'festim-interface', order: 8 },
    { id: 'manifolds', label: 'Manifolds', icon: 'festim-manifold', order: 9 },
    { id: 'settings', label: 'Settings', icon: 'festim-settings', order: 10 },
    { id: 'exports', label: 'Exports', icon: 'festim-export', order: 11 },
    { id: 'results', label: 'Results', icon: 'festim-run', order: 12 }
] as const;

/** 1D permeation dashboard tab identifier. */
export type FestimDashboardTabId = (typeof FESTIM_DASHBOARD_TABS)[number]['id'];
