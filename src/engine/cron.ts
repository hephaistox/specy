/**
 * Five-field cron (minute hour day-of-month month day-of-week, UTC): the
 * occurrences of a recurring temporal event inside a window. Supports `*`,
 * lists, ranges, steps (`*\/6`, `1-5/2`) and three-letter day and month names.
 * Day-of-month and day-of-week combine as in Vixie cron: when both are
 * restricted, either one matching is enough.
 */
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function field(text: string, lo: number, hi: number, names?: string[], nameBase = 0): Set<number> | undefined {
    const out = new Set<number>();
    const value = (s: string): number => {
        const i = names ? names.indexOf(s.toUpperCase()) : -1;
        return i >= 0 ? i + nameBase : Number(s);
    };
    for (const part of text.split(',')) {
        const [range, stepText] = part.split('/');
        const step = stepText === undefined ? 1 : Number(stepText);
        let a: number;
        let b: number;
        if (range === '*') [a, b] = [lo, hi];
        else if (range.includes('-')) [a, b] = range.split('-').map(value) as [number, number];
        else {
            a = value(range);
            b = stepText === undefined ? a : hi;
        }
        if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(step) || step < 1 || a < lo || b > hi) return undefined;
        for (let v = a; v <= b; v += step) out.add(v);
    }
    return out;
}

export interface Cron {
    minute: Set<number>;
    hour: Set<number>;
    dom: Set<number>;
    month: Set<number>;
    dow: Set<number>;
    domAny: boolean;
    dowAny: boolean;
}

export function parseCron(text: string): Cron | undefined {
    const parts = text.trim().split(/\s+/);
    if (parts.length !== 5) return undefined;
    const minute = field(parts[0], 0, 59);
    const hour = field(parts[1], 0, 23);
    const dom = field(parts[2], 1, 31);
    const month = field(parts[3], 1, 12, MONTHS, 1);
    const dowRaw = field(parts[4].replace(/\b7\b/g, '0'), 0, 6, DAYS, 0);
    if (!minute || !hour || !dom || !month || !dowRaw) return undefined;
    return { minute, hour, dom, month, dow: dowRaw, domAny: parts[2] === '*', dowAny: parts[4] === '*' };
}

/** Occurrences in [from, to), at most `limit`. */
export function occurrences(cron: Cron, from: Date, to: Date, limit = 100_000): Date[] {
    const out: Date[] = [];
    const day = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
    const minutes = [...cron.minute].sort((a, b) => a - b);
    const hours = [...cron.hour].sort((a, b) => a - b);
    for (; day < to && out.length < limit; day.setUTCDate(day.getUTCDate() + 1)) {
        if (!cron.month.has(day.getUTCMonth() + 1)) continue;
        const domHit = cron.dom.has(day.getUTCDate());
        const dowHit = cron.dow.has(day.getUTCDay());
        const dayOk = cron.domAny && cron.dowAny ? true : cron.domAny ? dowHit : cron.dowAny ? domHit : domHit || dowHit;
        if (!dayOk) continue;
        for (const h of hours) {
            for (const m of minutes) {
                const t = new Date(day.getTime() + h * 3_600_000 + m * 60_000);
                if (t >= from && t < to) out.push(t);
            }
        }
    }
    return out;
}
