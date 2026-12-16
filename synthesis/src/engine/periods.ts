/**
 * Calendar periods, computed in UTC so that keys are identical on every
 * machine, and the DuckDB expression that yields the same key for verification.
 */
import type { Period } from '../scenario/model.js';

const DAY = 86_400_000;

export function periodKey(d: Date, period: Period): string {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const pad = (n: number) => String(n).padStart(2, '0');
    switch (period) {
        case 'day':
            return `${y}-${pad(m)}-${pad(d.getUTCDate())}`;
        case 'month':
            return `${y}-${pad(m)}`;
        case 'quarter':
            return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
        case 'year':
            return String(y);
        case 'week': {
            const { isoYear, isoWeek } = isoWeekOf(d);
            return `${isoYear}-W${pad(isoWeek)}`;
        }
    }
}

export function isoWeekOf(d: Date): { isoYear: number; isoWeek: number } {
    const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = t.getUTCDay() || 7; // Monday=1 .. Sunday=7
    t.setUTCDate(t.getUTCDate() + 4 - dayNum); // Thursday of this week decides the year
    const isoYear = t.getUTCFullYear();
    const yearStart = Date.UTC(isoYear, 0, 1);
    const isoWeek = Math.ceil(((t.getTime() - yearStart) / DAY + 1) / 7);
    return { isoYear, isoWeek };
}

/** [start, end) of a period key. Throws on a key that does not match the period. */
export function periodRange(key: string, period: Period): { start: Date; end: Date } {
    let m: RegExpExecArray | null;
    switch (period) {
        case 'day':
            if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)) && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) {
                const start = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
                return { start, end: new Date(start.getTime() + DAY) };
            }
            break;
        case 'month':
            if ((m = /^(\d{4})-(\d{2})$/.exec(key)) && +m[2] >= 1 && +m[2] <= 12) {
                return { start: new Date(Date.UTC(+m[1], +m[2] - 1, 1)), end: new Date(Date.UTC(+m[1], +m[2], 1)) };
            }
            break;
        case 'quarter':
            if ((m = /^(\d{4})-Q([1-4])$/.exec(key))) {
                const q = +m[2] - 1;
                return { start: new Date(Date.UTC(+m[1], q * 3, 1)), end: new Date(Date.UTC(+m[1], q * 3 + 3, 1)) };
            }
            break;
        case 'year':
            if ((m = /^(\d{4})$/.exec(key))) {
                return { start: new Date(Date.UTC(+m[1], 0, 1)), end: new Date(Date.UTC(+m[1] + 1, 0, 1)) };
            }
            break;
        case 'week':
            if ((m = /^(\d{4})-W(\d{2})$/.exec(key)) && +m[2] >= 1 && +m[2] <= 53) {
                // ISO week 1 contains Jan 4th.
                const jan4 = new Date(Date.UTC(+m[1], 0, 4));
                const dayNum = jan4.getUTCDay() || 7;
                const week1Monday = new Date(jan4.getTime() - (dayNum - 1) * DAY);
                const start = new Date(week1Monday.getTime() + (+m[2] - 1) * 7 * DAY);
                return { start, end: new Date(start.getTime() + 7 * DAY) };
            }
            break;
    }
    throw new Error(`"${key}" is not a valid ${period} key`);
}

export function isPeriodKey(key: string, period: Period): boolean {
    try {
        periodRange(key, period);
        return true;
    } catch {
        return false;
    }
}

/** Every period key intersecting [from, to). */
export function periodsBetween(from: Date, to: Date, period: Period): string[] {
    const out: string[] = [];
    let cursor = periodRange(periodKey(from, period), period).start;
    while (cursor < to) {
        const key = periodKey(cursor, period);
        out.push(key);
        cursor = periodRange(key, period).end;
    }
    return out;
}

/** DuckDB expression producing the same key as `periodKey` for a TIMESTAMP/DATE column. */
export function sqlPeriodExpr(column: string, period: Period): string {
    const ts = `CAST(${column} AS TIMESTAMP)`;
    switch (period) {
        case 'day':
            return `strftime(${ts}, '%Y-%m-%d')`;
        case 'month':
            return `strftime(${ts}, '%Y-%m')`;
        case 'quarter':
            return `strftime(${ts}, '%Y') || '-Q' || CAST(quarter(${ts}) AS VARCHAR)`;
        case 'year':
            return `strftime(${ts}, '%Y')`;
        case 'week':
            return `strftime(${ts}, '%G-W%V')`;
    }
}

export function clampDate(d: Date, start: Date, endExclusive: Date): Date {
    if (d < start) return new Date(start.getTime());
    if (d >= endExclusive) return new Date(endExclusive.getTime() - 1000);
    return d;
}
