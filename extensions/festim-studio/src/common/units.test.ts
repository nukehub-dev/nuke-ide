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

import { describe, it, expect } from 'vitest';
import {
    FESTIM_AVOGADRO_CONSTANT,
    FESTIM_BAR_IN_PA,
    FESTIM_ELEMENTARY_CHARGE_J,
    FESTIM_HOUR_IN_SECONDS,
    canonicalUnitLabel,
    formatQuantity,
    formatQuantityInput,
    formatSignificant,
    isCanonicalDisplayUnits,
    parseQuantityInput,
    quantityFromSI,
    quantityToSI,
    unitLabel
} from './units';

describe('FESTIM display units', () => {
    it('defaults every quantity to its canonical unit', () => {
        expect(unitLabel('length')).toBe('m');
        expect(unitLabel('concentration')).toBe('atoms/m^3');
        expect(unitLabel('energy')).toBe('eV');
        expect(unitLabel('pressure')).toBe('Pa');
        expect(unitLabel('time')).toBe('s');
        expect(unitLabel('diffusion')).toBe('m^2/s');
        expect(unitLabel('flux')).toBe('particles/m^2/s');
        expect(unitLabel('thermalConductivity')).toBe('W/m/K');
        expect(unitLabel('density')).toBe('kg/m^3');
        expect(unitLabel('heatCapacity')).toBe('J/kg/K');
        expect(canonicalUnitLabel('sourceDensity')).toBe('particles/m^3/s');
        expect(quantityFromSI('length', 0.001)).toBe(0.001);
        expect(quantityToSI('length', 0.001)).toBe(0.001);
    });

    it('round-trips length through millimetres and centimetres', () => {
        expect(quantityFromSI('length', 0.001, { length: 'mm' })).toBe(1);
        expect(quantityFromSI('length', 0.01, { length: 'cm' })).toBe(1);
        expect(quantityFromSI('length', -0.0025, { length: 'mm' })).toBe(-2.5);
        expect(quantityToSI('length', 1, { length: 'mm' })).toBe(0.001);
        expect(quantityToSI('length', -2.5, { length: 'mm' })).toBe(-0.0025);
        expect(quantityToSI('length', quantityFromSI('length', 0.1234, { length: 'cm' }), { length: 'cm' })).toBeCloseTo(0.1234, 12);
        expect(unitLabel('length', { length: 'mm' })).toBe('mm');
        expect(unitLabel('length', { length: 'cm' })).toBe('cm');
    });

    it('converts concentration with Avogadro', () => {
        expect(quantityFromSI('concentration', FESTIM_AVOGADRO_CONSTANT, { concentration: 'mol/m3' })).toBeCloseTo(1, 12);
        expect(quantityFromSI('concentration', 1e20, { concentration: 'mol/m3' })).toBeCloseTo(1e20 / FESTIM_AVOGADRO_CONSTANT, 6);
        expect(quantityToSI('concentration', 1, { concentration: 'mol/m3' }) / FESTIM_AVOGADRO_CONSTANT).toBeCloseTo(1, 12);
        expect(
            quantityToSI('concentration', quantityFromSI('concentration', 1.25e19, { concentration: 'mol/m3' }), {
                concentration: 'mol/m3'
            })
        ).toBeCloseTo(1.25e19, 4);
        expect(unitLabel('concentration', { concentration: 'mol/m3' })).toBe('mol/m^3');
        expect(unitLabel('concentration', { concentration: 'atoms/m3' })).toBe('atoms/m^3');
    });

    it('converts activation energy between eV and joules', () => {
        expect(quantityFromSI('energy', 1, { energy: 'J' })).toBe(FESTIM_ELEMENTARY_CHARGE_J);
        expect(quantityFromSI('energy', 0.5, { energy: 'J' })).toBeCloseTo(8.01088317e-20, 30);
        expect(quantityToSI('energy', FESTIM_ELEMENTARY_CHARGE_J, { energy: 'J' })).toBeCloseTo(1, 12);
        expect(quantityToSI('energy', quantityFromSI('energy', 0.37, { energy: 'J' }), { energy: 'J' })).toBeCloseTo(0.37, 12);
        expect(unitLabel('energy', { energy: 'J' })).toBe('J');
        expect(unitLabel('energy', { energy: 'eV' })).toBe('eV');
    });

    it('converts pressure through bar and standard atmosphere', () => {
        expect(quantityFromSI('pressure', FESTIM_BAR_IN_PA, { pressure: 'bar' })).toBeCloseTo(1, 12);
        expect(quantityFromSI('pressure', 1e5, { pressure: 'atm' })).toBeCloseTo(1e5 / 101325, 12);
        expect(quantityToSI('pressure', 2, { pressure: 'bar' })).toBeCloseTo(2 * FESTIM_BAR_IN_PA, 6);
        expect(quantityToSI('pressure', 1, { pressure: 'atm' })).toBeCloseTo(101325, 6);
        expect(unitLabel('pressure', { pressure: 'bar' })).toBe('bar');
        expect(unitLabel('pressure', { pressure: 'atm' })).toBe('atm');
    });

    it('converts time between seconds and hours', () => {
        expect(quantityFromSI('time', FESTIM_HOUR_IN_SECONDS, { time: 'h' })).toBe(1);
        expect(quantityToSI('time', 2.5, { time: 'h' })).toBe(9000);
        expect(quantityToSI('time', quantityFromSI('time', 1234, { time: 'h' }), { time: 'h' })).toBeCloseTo(1234, 9);
        expect(unitLabel('time', { time: 'h' })).toBe('h');
    });

    it('keeps derived quantities in their canonical unit', () => {
        const display = { length: 'mm' as const, concentration: 'mol/m3' as const, time: 'h' as const };
        expect(quantityFromSI('diffusion', 1e-7, display)).toBe(1e-7);
        expect(quantityFromSI('flux', 1e18, display)).toBe(1e18);
        expect(quantityFromSI('sourceDensity', 1e20, display)).toBe(1e20);
        expect(quantityFromSI('thermalConductivity', 173, display)).toBe(173);
        expect(quantityFromSI('density', 19300, display)).toBe(19300);
        expect(quantityFromSI('heatCapacity', 250, display)).toBe(250);
        expect(unitLabel('sourceDensity', display)).toBe('particles/m^3/s');
    });

    it('round-trips mesh, BC, and material values through the input boundary', () => {
        const display = {
            length: 'mm',
            concentration: 'mol/m3',
            energy: 'J',
            pressure: 'bar',
            time: 'h'
        } as const;
        // A stored 0.001 m mesh vertex displays as 1 mm and saves 0.001 m again.
        expect(formatQuantityInput('length', 0.001, display)).toBe('1');
        expect(parseQuantityInput('length', '1', display)).toBe(0.001);
        // A 1e5 Pa boundary condition displays as 1 bar and saves 1e5 Pa again.
        expect(formatQuantityInput('pressure', 1e5, display)).toBe('1');
        expect(parseQuantityInput('pressure', '1', display)).toBeCloseTo(1e5, 6);
        // A 0.5 eV material activation energy displays in joules and returns to eV.
        const displayedEnergy = formatQuantityInput('energy', 0.5, display);
        expect(displayedEnergy).toBe('8.01088e-20');
        expect(parseQuantityInput('energy', displayedEnergy, display)).toBeCloseTo(0.5, 5);
        // A 1e20 atoms/m^3 initial concentration displays in mol/m^3 and returns.
        const displayedConcentration = formatQuantityInput('concentration', 1e20, display);
        expect(displayedConcentration).toBe('0.000166054');
        const returnedConcentration = parseQuantityInput('concentration', displayedConcentration, display);
        expect(returnedConcentration).toBeDefined();
        expect((returnedConcentration ?? 0) / 1e20).toBeCloseTo(1, 5);
    });

    it('formats zero, negatives, significant digits, and scientific notation', () => {
        expect(formatQuantity('length', 0, { length: 'mm' })).toBe('0');
        expect(formatQuantity('length', -0, { length: 'mm' })).toBe('0');
        expect(formatQuantity('length', -0.0015, { length: 'mm' })).toBe('-1.5');
        expect(formatQuantity('length', 0.00123456789, { length: 'm' })).toBe('0.00123457');
        expect(formatQuantity('length', 0.00123456789, { length: 'mm' })).toBe('1.23457');
        expect(formatQuantity('length', 1e-9, { length: 'm' })).toBe('1e-9');
        expect(formatQuantity('time', 1e-9, { time: 's' })).toBe('1e-9');
        expect(formatQuantity('pressure', 1e5, { pressure: 'Pa' })).toBe('100000');
        expect(formatQuantity('pressure', 1e6, { pressure: 'Pa' })).toBe('1e+6');
        expect(formatQuantity('concentration', 1e20, { concentration: 'mol/m3' })).toBe('0.000166054');
        expect(formatQuantity('energy', 0.5, { energy: 'J' })).toBe('8.01088e-20');
        expect(formatSignificant(1.23456789, 3)).toBe('1.23');
    });

    it('never formats NaN or Infinity as a value', () => {
        expect(formatQuantity('length', Number.NaN, { length: 'mm' })).toBe('—');
        expect(formatQuantity('length', Number.POSITIVE_INFINITY, { length: 'mm' })).toBe('—');
        expect(formatQuantity('length', Number.NEGATIVE_INFINITY)).toBe('—');
        expect(formatSignificant(Number.NaN)).toBe('—');
        expect(quantityFromSI('length', Number.NaN, { length: 'mm' })).toBe(0);
        expect(quantityFromSI('length', Number.POSITIVE_INFINITY, { length: 'mm' })).toBe(0);
        expect(quantityToSI('time', Number.NEGATIVE_INFINITY, { time: 'h' })).toBe(0);
    });

    it('parses display-unit input and rejects empty or malformed text', () => {
        expect(parseQuantityInput('length', '1.5', { length: 'mm' })).toBe(0.0015);
        expect(parseQuantityInput('length', ' 2 ', { length: 'cm' })).toBe(0.02);
        expect(parseQuantityInput('pressure', '1', { pressure: 'bar' })).toBeCloseTo(1e5, 6);
        expect(parseQuantityInput('length', '', { length: 'mm' })).toBeUndefined();
        expect(parseQuantityInput('length', '   ', { length: 'mm' })).toBeUndefined();
        expect(parseQuantityInput('length', 'nan', { length: 'mm' })).toBeUndefined();
        expect(parseQuantityInput('length', 'Infinity', { length: 'mm' })).toBeUndefined();
        expect(parseQuantityInput('length', '1e999', { length: 'mm' })).toBeUndefined();
        expect(parseQuantityInput('length', 'abc', { length: 'mm' })).toBeUndefined();
    });

    it('formats input text without leaking placeholders', () => {
        expect(formatQuantityInput('length', 0.001, { length: 'mm' })).toBe('1');
        expect(formatQuantityInput('length', undefined, { length: 'mm' })).toBe('');
        expect(formatQuantityInput('length', Number.NaN, { length: 'mm' })).toBe('');
    });

    it('falls back to canonical units for unknown runtime display values', () => {
        const malformed = { length: 'furlong', energy: 'BTU', pressure: 'psi', time: 'day', concentration: 'ppm' } as never;
        expect(quantityFromSI('length', 0.001, malformed)).toBe(0.001);
        expect(quantityToSI('energy', 1, malformed)).toBe(1);
        expect(unitLabel('pressure', malformed)).toBe('Pa');
    });

    it('detects canonical display preferences', () => {
        expect(isCanonicalDisplayUnits(undefined)).toBe(true);
        expect(isCanonicalDisplayUnits({})).toBe(true);
        expect(isCanonicalDisplayUnits({ length: 'm', energy: 'eV', pressure: 'Pa', time: 's', concentration: 'atoms/m3' })).toBe(true);
        expect(isCanonicalDisplayUnits({ length: 'mm' })).toBe(false);
        expect(isCanonicalDisplayUnits({ energy: 'J' })).toBe(false);
        expect(isCanonicalDisplayUnits({ pressure: 'bar' })).toBe(false);
        expect(isCanonicalDisplayUnits({ time: 'h' })).toBe(false);
        expect(isCanonicalDisplayUnits({ concentration: 'mol/m3' })).toBe(false);
    });
});
