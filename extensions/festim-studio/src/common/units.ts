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
 * Display-unit conversion for the FESTIM dashboard.
 *
 * The `.nuke-festim` schema and the generated `model.py` stay in their
 * canonical units: metres, atoms/m^3, eV activation energies, pascals,
 * seconds, and the FESTIM thermal units. This module is a pure display layer:
 * tabs convert a stored value for reading and convert an entered value back
 * before writing state. Nothing here is persisted or emitted by codegen.
 *
 * Only length, concentration, energy, pressure, and time carry an optional
 * display preference ({@link FestimDisplayUnits}). Derived quantities such as
 * diffusion, flux, thermal conductivity, density, and heat capacity always
 * display in their canonical unit; per-species maps and callables stay in the
 * canonical unit because a single display unit cannot describe them.
 *
 * @module festim-studio/common
 */

/** Avogadro constant (exact, mol^-1). */
export const FESTIM_AVOGADRO_CONSTANT = 6.02214076e23;

/** Elementary charge in joules (exact, J per eV). */
export const FESTIM_ELEMENTARY_CHARGE_J = 1.602176634e-19;

/** One bar in pascals. */
export const FESTIM_BAR_IN_PA = 1e5;

/** One standard atmosphere in pascals. */
export const FESTIM_ATMOSPHERE_IN_PA = 101325;

/** One hour in seconds. */
export const FESTIM_HOUR_IN_SECONDS = 3600;

/** A physical quantity the dashboard can label and display. */
export type FestimQuantity =
    | 'length'
    | 'area'
    | 'volume'
    | 'diffusion'
    | 'concentration'
    | 'energy'
    | 'pressure'
    | 'time'
    | 'sourceDensity'
    | 'particleRate'
    | 'flux'
    | 'heatFlux'
    | 'heatSourceDensity'
    | 'thermalConductivity'
    | 'density'
    | 'heatCapacity'
    | 'temperature'
    | 'molarVolume'
    | 'velocity'
    | 'volumetricFlow'
    | 'rate'
    | 'voltage';

/** Supported length display units. */
export type FestimLengthUnit = 'm' | 'mm' | 'cm';

/** Supported concentration display units. */
export type FestimConcentrationUnit = 'atoms/m3' | 'mol/m3';

/** Supported energy display units (activation energies are stored in eV). */
export type FestimEnergyUnit = 'eV' | 'J';

/** Supported pressure display units. */
export type FestimPressureUnit = 'Pa' | 'bar' | 'atm';

/** Supported time display units. */
export type FestimTimeUnit = 's' | 'h';

/**
 * Optional per-project display preferences. Every field defaults to the
 * canonical/stored unit, so an absent or empty object means "show the
 * canonical values". The choice travels with the project but never changes a
 * stored number or the generated Python.
 */
export interface FestimDisplayUnits {
    length?: FestimLengthUnit;
    concentration?: FestimConcentrationUnit;
    energy?: FestimEnergyUnit;
    pressure?: FestimPressureUnit;
    time?: FestimTimeUnit;
}

/** Known display choices, shared by the Settings pickers and validation. */
export const FESTIM_DISPLAY_UNIT_CHOICES: {
    readonly length: readonly FestimLengthUnit[];
    readonly concentration: readonly FestimConcentrationUnit[];
    readonly energy: readonly FestimEnergyUnit[];
    readonly pressure: readonly FestimPressureUnit[];
    readonly time: readonly FestimTimeUnit[];
} = Object.freeze({
    length: Object.freeze(['m', 'mm', 'cm'] as const),
    concentration: Object.freeze(['atoms/m3', 'mol/m3'] as const),
    energy: Object.freeze(['eV', 'J'] as const),
    pressure: Object.freeze(['Pa', 'bar', 'atm'] as const),
    time: Object.freeze(['s', 'h'] as const)
});

/** Canonical unit label for every quantity kind. */
const CANONICAL_UNIT_LABELS: Readonly<Record<FestimQuantity, string>> = Object.freeze({
    length: 'm',
    area: 'm^2',
    volume: 'm^3',
    diffusion: 'm^2/s',
    concentration: 'atoms/m^3',
    energy: 'eV',
    pressure: 'Pa',
    time: 's',
    sourceDensity: 'particles/m^3/s',
    flux: 'particles/m^2/s',
    heatFlux: 'W/m^2',
    heatSourceDensity: 'W/m^3',
    thermalConductivity: 'W/m/K',
    density: 'kg/m^3',
    heatCapacity: 'J/kg/K',
    temperature: 'K',
    molarVolume: 'm^3/mol',
    velocity: 'm/s',
    volumetricFlow: 'm^3/s',
    particleRate: 'particles/s',
    rate: '1/s',
    voltage: 'V'
});

/** Display labels for the preference-backed units. */
const DISPLAY_UNIT_LABELS: Readonly<Record<string, string>> = Object.freeze({
    'atoms/m3': 'atoms/m^3',
    'mol/m3': 'mol/m^3'
});

/** Resolve one known display choice, falling back to the canonical unit. */
function resolveDisplayChoice<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
    return typeof value === 'string' && (choices as readonly string[]).includes(value) ? (value as T) : undefined;
}

/**
 * Number of display units in one canonical unit for a quantity. Values are
 * converted by multiplying for display and dividing on the way back, so a
 * non-finite input never reaches state.
 */
function displayUnitsPerCanonical(quantity: FestimQuantity, display: FestimDisplayUnits | undefined): number {
    switch (quantity) {
        case 'length': {
            const unit = resolveDisplayChoice(display?.length, FESTIM_DISPLAY_UNIT_CHOICES.length);
            return unit === 'mm' ? 1e3 : unit === 'cm' ? 1e2 : 1;
        }
        case 'concentration': {
            const unit = resolveDisplayChoice(display?.concentration, FESTIM_DISPLAY_UNIT_CHOICES.concentration);
            return unit === 'mol/m3' ? 1 / FESTIM_AVOGADRO_CONSTANT : 1;
        }
        case 'energy': {
            const unit = resolveDisplayChoice(display?.energy, FESTIM_DISPLAY_UNIT_CHOICES.energy);
            return unit === 'J' ? FESTIM_ELEMENTARY_CHARGE_J : 1;
        }
        case 'pressure': {
            const unit = resolveDisplayChoice(display?.pressure, FESTIM_DISPLAY_UNIT_CHOICES.pressure);
            return unit === 'bar' ? 1 / FESTIM_BAR_IN_PA : unit === 'atm' ? 1 / FESTIM_ATMOSPHERE_IN_PA : 1;
        }
        case 'time': {
            const unit = resolveDisplayChoice(display?.time, FESTIM_DISPLAY_UNIT_CHOICES.time);
            return unit === 'h' ? 1 / FESTIM_HOUR_IN_SECONDS : 1;
        }
        default:
            return 1;
    }
}

/** Unit label for a quantity under the current display preference. */
export function unitLabel(quantity: FestimQuantity, display?: FestimDisplayUnits): string {
    switch (quantity) {
        case 'length':
            return resolveDisplayChoice(display?.length, FESTIM_DISPLAY_UNIT_CHOICES.length) ?? 'm';
        case 'concentration': {
            const unit = resolveDisplayChoice(display?.concentration, FESTIM_DISPLAY_UNIT_CHOICES.concentration) ?? 'atoms/m3';
            return DISPLAY_UNIT_LABELS[unit] ?? 'atoms/m^3';
        }
        case 'energy':
            return resolveDisplayChoice(display?.energy, FESTIM_DISPLAY_UNIT_CHOICES.energy) ?? 'eV';
        case 'pressure':
            return resolveDisplayChoice(display?.pressure, FESTIM_DISPLAY_UNIT_CHOICES.pressure) ?? 'Pa';
        case 'time':
            return resolveDisplayChoice(display?.time, FESTIM_DISPLAY_UNIT_CHOICES.time) ?? 's';
        default:
            return CANONICAL_UNIT_LABELS[quantity];
    }
}

/** Label of the stored/canonical unit for a quantity. */
export function canonicalUnitLabel(quantity: FestimQuantity): string {
    return CANONICAL_UNIT_LABELS[quantity];
}

/**
 * Convert a canonical/stored value to the display unit. Invalid display
 * choices fall back to the canonical unit; non-finite input returns 0 so a
 * conversion can never leak NaN or Infinity into state or formatting.
 */
export function quantityFromSI(quantity: FestimQuantity, value: number, display?: FestimDisplayUnits): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return value * displayUnitsPerCanonical(quantity, display);
}

/**
 * Convert a display-unit value back to the canonical/stored value. Invalid
 * display choices fall back to the canonical unit; non-finite input returns 0.
 */
export function quantityToSI(quantity: FestimQuantity, value: number, display?: FestimDisplayUnits): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return value / displayUnitsPerCanonical(quantity, display);
}

/**
 * Format a value with a fixed significant-digit budget. Plain decimals are
 * used between `1e-4` and `1e6`; smaller and larger magnitudes use scientific
 * notation with a trimmed mantissa. Zero (including `-0`) prints as `0`, and
 * all non-finite input prints as an em dash.
 */
export function formatSignificant(value: number, significantDigits = 6): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    const digits = Math.max(1, Math.min(15, Math.floor(significantDigits)));
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-4 && magnitude < 1e6) {
        return String(Number(value.toPrecision(digits)));
    }
    const match = /^([+-]?[\d.]+)e([+-]?\d+)$/.exec(value.toExponential(digits - 1));
    if (match === null) {
        return String(value);
    }
    const mantissa = match[1].replace(/0+$/, '').replace(/\.$/, '');
    return `${mantissa === '' || mantissa === '-' ? '0' : mantissa}e${match[2]}`;
}

/** Format a canonical/stored value for display under the current preference. */
export function formatQuantity(quantity: FestimQuantity, value: number, display?: FestimDisplayUnits, significantDigits = 6): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    return formatSignificant(quantityFromSI(quantity, value, display), significantDigits);
}

/** Format a stored value for a text input (`''` for an absent or non-finite value). */
export function formatQuantityInput(
    quantity: FestimQuantity,
    value: number | undefined,
    display?: FestimDisplayUnits,
    significantDigits = 6
): string {
    return value === undefined || !Number.isFinite(value) ? '' : formatQuantity(quantity, value, display, significantDigits);
}

/**
 * Parse a display-unit text input back to the canonical/stored value.
 * Returns `undefined` for empty, malformed, NaN, or infinite input so callers
 * can leave state untouched while the author is typing.
 */
export function parseQuantityInput(quantity: FestimQuantity, text: string, display?: FestimDisplayUnits): number | undefined {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
        return undefined;
    }
    return quantityToSI(quantity, parsed, display);
}

/** Whether a display-units object makes no change from the canonical units. */
export function isCanonicalDisplayUnits(display: FestimDisplayUnits | undefined): boolean {
    if (display === undefined) {
        return true;
    }
    return (
        (display.length === undefined || display.length === 'm') &&
        (display.concentration === undefined || display.concentration === 'atoms/m3') &&
        (display.energy === undefined || display.energy === 'eV') &&
        (display.pressure === undefined || display.pressure === 'Pa') &&
        (display.time === undefined || display.time === 's')
    );
}
