import { describe, it, expect } from 'vitest';
import { isPeriodKey, periodKey, periodRange, periodsBetween } from '../src/engine/periods.js';

describe('periods', () => {
    it('keys dates per period in UTC', () => {
        const d = new Date('2025-03-15T10:00:00Z');
        expect(periodKey(d, 'day')).toBe('2025-03-15');
        expect(periodKey(d, 'month')).toBe('2025-03');
        expect(periodKey(d, 'quarter')).toBe('2025-Q1');
        expect(periodKey(d, 'year')).toBe('2025');
        expect(periodKey(d, 'week')).toBe('2025-W11');
    });
    it('follows ISO week rules at year boundaries', () => {
        expect(periodKey(new Date('2024-12-30T00:00:00Z'), 'week')).toBe('2025-W01');
        expect(periodKey(new Date('2025-01-01T00:00:00Z'), 'week')).toBe('2025-W01');
        expect(periodKey(new Date('2021-01-03T00:00:00Z'), 'week')).toBe('2020-W53');
        const r = periodRange('2025-W01', 'week');
        expect(r.start.toISOString()).toBe('2024-12-30T00:00:00.000Z');
    });
    it('ranges and enumerations round-trip', () => {
        const r = periodRange('2025-Q2', 'quarter');
        expect(r.start.toISOString()).toBe('2025-04-01T00:00:00.000Z');
        expect(r.end.toISOString()).toBe('2025-07-01T00:00:00.000Z');
        expect(periodsBetween(new Date('2025-01-01T00:00:00Z'), new Date('2025-07-01T00:00:00Z'), 'month')).toEqual(['2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06']);
        expect(isPeriodKey('2025-13', 'month')).toBe(false);
        expect(isPeriodKey('2025-Q5', 'quarter')).toBe(false);
        expect(isPeriodKey('2025-02-30', 'day')).toBe(true); // calendar validity is not the key's job
    });
});
