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

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { acquireCaseEditLock, processStartMarker, releaseCaseEditLock } from './openfoam-case-edit';

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function projectDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-case-edit-lock-'));
    temporaryDirectories.push(directory);
    return directory;
}

function lockFile(directory: string): string {
    return path.join(directory, '.editable-copy', 'apply.lock');
}

function seedLock(directory: string, payload: string, ageMs = 0): void {
    fs.mkdirSync(path.dirname(lockFile(directory)), { recursive: true });
    fs.writeFileSync(lockFile(directory), payload, { mode: 0o600 });
    if (ageMs > 0) {
        const when = new Date(Date.now() - ageMs);
        fs.utimesSync(lockFile(directory), when, when);
    }
}

describe('case-edit lock payload and release', () => {
    it('records pid, token, and start marker, and a token-matched release deletes it', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => '4242');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8'))).toEqual({
            pid: process.pid,
            token: lock.token,
            ownerStartedAt: '4242'
        });
        lock.release();
        expect(fs.existsSync(lockFile(directory))).toBe(false);
    });

    it('refuses to release a lock whose token no longer matches', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => '4242');
        fs.writeFileSync(lockFile(directory), JSON.stringify({ pid: process.pid, token: 'other-token', ownerStartedAt: '4242' }));
        lock.release();
        expect(fs.existsSync(lockFile(directory))).toBe(true);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe('other-token');
        expect(releaseCaseEditLock(lockFile(directory), lock.token)).toBe(false);
        expect(releaseCaseEditLock(lockFile(directory), 'other-token')).toBe(true);
        expect(fs.existsSync(lockFile(directory))).toBe(false);
    });

    it('omits the marker when the reader has none', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8'))).toEqual({ pid: process.pid, token: lock.token });
        lock.release();
    });
});

describe('case-edit lock stealing', () => {
    it('steals a lock whose owner pid was reused', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'old-token', ownerStartedAt: '111' }));
        const lock = acquireCaseEditLock(directory, () => '222');
        expect(lock.token).not.toBe('old-token');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe(lock.token);
        lock.release();
    });

    it('steals a legacy bare-pid lock whose owner is dead', () => {
        const directory = projectDirectory();
        seedLock(directory, '-1\n');
        const lock = acquireCaseEditLock(directory, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).pid).toBe(process.pid);
        lock.release();
    });

    it('does not steal a fresh lock from a live verified owner', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }));
        expect(() => acquireCaseEditLock(directory, () => '999')).toThrow('Another edit is in progress');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe('live-token');
    });

    it('does not steal an old lock from a live verified owner', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }), 11 * 60 * 1000);
        expect(() => acquireCaseEditLock(directory, () => '999')).toThrow('Another edit is in progress');
    });

    it('keeps the ten-minute steal only when no marker is verifiable', () => {
        const fresh = projectDirectory();
        seedLock(fresh, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }));
        expect(() => acquireCaseEditLock(fresh, () => undefined)).toThrow('Another edit is in progress');

        const stale = projectDirectory();
        seedLock(stale, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }), 11 * 60 * 1000);
        const lock = acquireCaseEditLock(stale, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(stale), 'utf8')).token).toBe(lock.token);
        lock.release();
    });

    it('reads a stable Linux start marker for this process', () => {
        if (process.platform === 'linux') {
            expect(processStartMarker(process.pid)).toMatch(/^\d+$/);
        } else {
            expect(processStartMarker(process.pid)).toBeUndefined();
        }
        expect(processStartMarker(-1)).toBeUndefined();
    });
});
