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

export const WELCOME_STARTUP_PREFERENCE = 'workbench.startupEditor';
export const DEFAULT_WELCOME_STARTUP_VALUE = 'welcomePage';

export interface WelcomePreferenceChange {
    readonly preferenceName?: string;
}

export interface WelcomePreferenceService {
    readonly ready: Promise<unknown>;
    get(preferenceName: string, defaultValue?: string): unknown;
    updateValue(preferenceName: string, value: string): Promise<unknown>;
    onPreferenceChanged(listener: (change: WelcomePreferenceChange) => void): { dispose(): void };
}

export interface WelcomeStartupPreferenceSnapshot {
    readonly value: string;
    readonly ready: boolean;
    readonly enabled: boolean;
}

/** Normalize missing or malformed preference values to the default. */
export function normalizeWelcomeStartupValue(value: unknown): string {
    return typeof value === 'string' && value ? value : DEFAULT_WELCOME_STARTUP_VALUE;
}

/** True for both startup modes that show the Welcome page. */
export function isWelcomeStartupEnabled(value: string): boolean {
    return value === 'welcomePage' || value === 'welcomePageInEmptyWorkbench';
}

/**
 * Owns the Welcome startup switch state and preference writes. Only one
 * persistence request is in flight at a time; rapid toggles coalesce to the
 * latest choice, ignore stale preference events while writing, and revert the
 * displayed value only when the latest choice fails to persist.
 */
export class WelcomeStartupPreferenceController {
    protected currentValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected confirmedValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected desiredValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected ready = false;
    protected pending = false;
    protected started = false;
    protected disposed = false;
    protected externalChangeSeen = false;
    protected listener: { dispose(): void } | undefined;

    constructor(
        protected readonly preferenceService: WelcomePreferenceService,
        protected readonly onChange: (snapshot: WelcomeStartupPreferenceSnapshot) => void,
        protected readonly logError: (message: string, error: unknown) => void = (message, error) => console.error(message, error)
    ) {}

    getSnapshot(): WelcomeStartupPreferenceSnapshot {
        return {
            value: this.currentValue,
            ready: this.ready,
            enabled: this.ready && isWelcomeStartupEnabled(this.currentValue)
        };
    }

    start(): void {
        if (this.started || this.disposed) {
            return;
        }
        this.started = true;
        try {
            this.listener = this.preferenceService.onPreferenceChanged((change) => this.handlePreferenceChanged(change));
        } catch (error) {
            this.logError('[WelcomePreferences] Failed to listen for preference changes:', error);
        }
        let ready: Promise<unknown>;
        try {
            ready = Promise.resolve(this.preferenceService.ready);
        } catch (error) {
            ready = Promise.reject(error);
        }
        ready.then(
            () => {
                if (this.disposed) {
                    return;
                }
                this.syncFromService();
                this.ready = true;
                this.emit();
            },
            () => {
                if (this.disposed) {
                    return;
                }
                this.ready = true;
                this.emit();
            }
        );
    }

    toggle(): void {
        if (!this.ready || this.disposed) {
            return;
        }
        const nextValue = isWelcomeStartupEnabled(this.currentValue) ? 'none' : 'welcomePage';
        this.desiredValue = nextValue;
        this.currentValue = nextValue;
        this.emit();
        void this.flush();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        try {
            this.listener?.dispose();
        } catch {
            // Disposal is best-effort.
        }
        this.listener = undefined;
    }

    protected handlePreferenceChanged(change: WelcomePreferenceChange): void {
        if (this.disposed || change?.preferenceName !== WELCOME_STARTUP_PREFERENCE || !this.ready) {
            return;
        }
        if (this.pending) {
            this.externalChangeSeen = true;
            return;
        }
        this.syncFromService();
        this.emit();
    }

    protected syncFromService(): void {
        const nextValue = normalizeWelcomeStartupValue(
            this.preferenceService.get(WELCOME_STARTUP_PREFERENCE, DEFAULT_WELCOME_STARTUP_VALUE)
        );
        this.confirmedValue = nextValue;
        this.desiredValue = nextValue;
        this.currentValue = nextValue;
    }

    protected async flush(): Promise<void> {
        if (this.pending || this.disposed) {
            return;
        }
        this.pending = true;
        this.externalChangeSeen = false;
        try {
            while (!this.disposed && this.desiredValue !== this.confirmedValue) {
                const targetValue = this.desiredValue;
                try {
                    await this.preferenceService.updateValue(WELCOME_STARTUP_PREFERENCE, targetValue);
                } catch (error) {
                    if (this.disposed) {
                        return;
                    }
                    this.logError('[WelcomePreferences] Failed to update preference:', error);
                    if (this.desiredValue === targetValue) {
                        this.desiredValue = this.confirmedValue;
                        this.currentValue = this.confirmedValue;
                        this.emit();
                    }
                    continue;
                }
                if (this.disposed) {
                    return;
                }
                this.confirmedValue = targetValue;
            }
        } finally {
            this.pending = false;
            if (!this.disposed && this.externalChangeSeen) {
                const previousValue = this.currentValue;
                this.syncFromService();
                if (this.currentValue !== previousValue) {
                    this.emit();
                }
            }
            this.externalChangeSeen = false;
        }
    }

    protected emit(): void {
        if (!this.disposed) {
            this.onChange(this.getSnapshot());
        }
    }
}
