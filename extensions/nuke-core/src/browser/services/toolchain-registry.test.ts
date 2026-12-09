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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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

import { describe, expect, it, vi } from 'vitest';
import type { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import type { ILogger } from '@theia/core/lib/common/logger';
import { NukeToolchainRegistryImpl } from './toolchain-registry';
import type {
    NukeToolchainContribution,
    NukeToolchainDescriptor,
    NukeToolchainHealthResult,
    NukeToolchainProvider
} from '../../common/toolchain-protocol';

const platform = { os: 'linux' as const, arch: 'x64' };
const now = '2026-12-09T00:00:00.000Z';

function descriptor(id: string, health: NukeToolchainDescriptor['health'] = 'ready'): NukeToolchainDescriptor {
    return {
        version: 1,
        id,
        provider: 'test-provider',
        label: id,
        kind: 'native',
        backend: 'local',
        platform,
        versions: { tool: '1' },
        root: `/tools/${id}`,
        paths: { bashrc: `/tools/${id}/etc/bashrc` },
        env: {},
        license: { name: 'Test', notice: 'Test license' },
        installedAt: now,
        health
    };
}

function health(state: NukeToolchainHealthResult['state'] = 'ready'): NukeToolchainHealthResult {
    return { state, findings: [], checkedAt: now };
}

function provider(overrides: Partial<NukeToolchainProvider> = {}): NukeToolchainProvider {
    return {
        id: 'test-provider',
        discover: async () => [descriptor('tool-a'), descriptor('tool-b')],
        validate: async () => health(),
        ...overrides
    };
}

function registry(
    contributions: NukeToolchainContribution[] = [],
    logger: Pick<ILogger, 'error'> = { error: vi.fn() }
): NukeToolchainRegistryImpl {
    return new NukeToolchainRegistryImpl(
        { getContributions: () => contributions } as ContributionProvider<NukeToolchainContribution>,
        logger as ILogger
    );
}

describe('NukeToolchainRegistry', () => {
    it('is inert with no optional providers', async () => {
        const service = registry();
        await service.ready;
        expect(service.hasProviders).toBe(false);
        expect(service.listProviders()).toEqual([]);
        expect(await service.discover()).toEqual([]);
        expect(await service.resolve({ provider: 'missing', projectToolchainId: 'tool-a' })).toBeUndefined();
    });

    it('registers a provider through a contribution and isolates a broken contribution', async () => {
        const logger = { error: vi.fn() };
        const broken: NukeToolchainContribution = {
            registerToolchains() {
                throw new Error('broken');
            }
        };
        const working: NukeToolchainContribution = {
            registerToolchains(service) {
                service.register(provider());
            }
        };
        const service = registry([broken, working], logger);
        await service.ready;
        expect(service.hasProviders).toBe(true);
        expect(service.listProviders()).toEqual(['test-provider']);
        expect(logger.error).toHaveBeenCalledTimes(1);
        expect((await service.discover()).map(({ id }) => id)).toEqual(['tool-a', 'tool-b']);
    });

    it('resolves explicit, project, setting, then managed current', async () => {
        const service = registry([
            {
                registerToolchains(registry) {
                    registry.register(provider({ currentId: async () => 'tool-b' }));
                }
            }
        ]);
        await service.ready;
        expect(
            (await service.resolve({ provider: 'test-provider', explicitToolchainId: 'tool-a', projectToolchainId: 'tool-b' }))?.provenance
        ).toBe('request');
        expect(
            (await service.resolve({ provider: 'test-provider', projectToolchainId: 'tool-b', preferenceToolchainId: 'tool-a' }))
                ?.descriptor.id
        ).toBe('tool-b');
        expect((await service.resolve({ provider: 'test-provider', preferenceToolchainId: 'tool-a' }))?.provenance).toBe('setting');
        expect((await service.resolve({ provider: 'test-provider' }))?.provenance).toBe('managed');
    });

    it('treats a provider-owned unresolved pin as terminal', async () => {
        const service = registry([
            {
                registerToolchains(registry) {
                    registry.register(provider({ resolve: async () => undefined }));
                }
            }
        ]);
        await service.ready;
        expect(await service.resolve({ provider: 'test-provider', explicitToolchainId: 'tool-a' })).toBeUndefined();
    });

    it('does not fall through to the current pointer for an unmatched fallback pin', async () => {
        const service = registry([
            {
                registerToolchains(registry) {
                    registry.register(provider({ currentId: async () => 'tool-b' }));
                }
            }
        ]);
        await service.ready;
        expect(await service.resolve({ provider: 'test-provider', projectToolchainId: 'tool-missing' })).toBeUndefined();
        expect((await service.resolve({ provider: 'test-provider' }))?.descriptor.id).toBe('tool-b');
    });

    it('filters malformed and foreign descriptors', async () => {
        const service = registry([
            {
                registerToolchains(registry) {
                    registry.register(
                        provider({
                            discover: async () => [
                                descriptor('tool-a'),
                                { ...descriptor('tool-b'), provider: 'foreign' },
                                { ...descriptor('tool-c'), version: 2 as unknown as 1 }
                            ]
                        })
                    );
                }
            }
        ]);
        await service.ready;
        expect((await service.discover()).map(({ id }) => id)).toEqual(['tool-a']);
    });

    it('delegates validation and removal and reports unavailable providers', async () => {
        const validate = vi.fn(async () => health('incomplete'));
        const remove = vi.fn(async () => ({ success: true, findings: [] }));
        const service = registry([
            {
                registerToolchains(registry) {
                    registry.register(provider({ validate, remove }));
                }
            }
        ]);
        await service.ready;
        expect((await service.validate('test-provider', descriptor('tool-a'))).state).toBe('incomplete');
        expect((await service.validate('missing', descriptor('tool-a'))).findings[0].code).toBe('nuke.toolchain-provider-unavailable');
        expect((await service.remove('test-provider', 'tool-a')).success).toBe(true);
        expect(remove).toHaveBeenCalledWith('tool-a');
    });
});
