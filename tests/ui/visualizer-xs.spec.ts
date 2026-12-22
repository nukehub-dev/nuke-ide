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

import { expect, test } from '@playwright/test';
import { collectErrors, runCommand, waitForWorkbench } from './helpers';

test('cross-section references load only on opening the plot and are reused on reactivation', async ({ page }) => {
    const errors = collectErrors(page);
    const requests: string[] = [];
    page.on('websocket', (socket) => {
        socket.on('framesent', ({ payload }) => {
            const matches = payload.toString().match(/getAvailableNuclides|getGroupStructures|getAvailableThermalMaterials/g);
            if (matches) {
                requests.push(...matches);
            }
        });
    });
    await page.goto('/');
    await waitForWorkbench(page);
    const plot = page.locator('#xs-plot-widget');
    await expect(plot).toHaveCount(0);
    expect(requests).toEqual([]);

    await runCommand(page, 'Plot Cross-Sections');
    await expect(plot).toBeVisible();
    const lookups = ['getAvailableNuclides', 'getAvailableThermalMaterials', 'getGroupStructures'];
    await expect.poll(() => [...requests].sort()).toEqual(lookups);
    const search = plot.getByPlaceholder('Search nuclides...');
    await search.fill('U238');
    await expect(plot.getByText('Loading cross-section options…')).toBeHidden({ timeout: 90000 });
    // Libraries may contain any subset of nuclides. Check the material list or its
    // documented fallback without assuming that U238 is actually installed.
    await plot.getByRole('button', { name: 'S(α,β)' }).click();
    await expect(plot.getByText(/thermal scattering material\(s\) available|Showing common materials/)).toBeVisible();
    await plot.getByRole('button', { name: 'Nuclides', exact: true }).click();
    await runCommand(page, 'Plot Cross-Sections');
    await expect(search).toHaveValue('U238');
    expect(requests.sort()).toEqual(lookups);
    expect(errors).toEqual([]);
});
