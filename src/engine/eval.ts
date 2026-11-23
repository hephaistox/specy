/**
 * Paths into the generator's rows, and the nominal length of a duration the walk planner places deadlines with.
 * The model's expressions are evaluated by the semantic core alone (src/core/expr.ts, read on rows through
 * src/engine/world.ts): the generator's own evaluator is gone.
 */

export function getPath(obj: unknown, segments: readonly string[]): unknown {
    let cur: unknown = obj;
    for (const s of segments) {
        if (cur === null || cur === undefined) return undefined;
        if (Array.isArray(cur)) {
            cur = cur.map(item => getPath(item, [s]));
            continue;
        }
        if (typeof cur !== 'object') return undefined;
        cur = (cur as Record<string, unknown>)[s];
    }
    return cur;
}

export function setPath(obj: Record<string, unknown>, segments: readonly string[], value: unknown): void {
    let cur = obj;
    for (let i = 0; i < segments.length - 1; i++) {
        const s = segments[i];
        const next = cur[s];
        if (next === null || next === undefined || typeof next !== 'object') {
            cur[s] = {};
        }
        cur = cur[s] as Record<string, unknown>;
    }
    cur[segments[segments.length - 1]] = value;
}

/**
 * A duration's nominal length in milliseconds, for the walk planner's deadline offsets, which are fixed: a month
 * 30 days, a year 365, a business day a day. Every expression the core evaluates reads them on the calendar.
 */
export function durationMs(amount: number, unit: string): number {
    switch (unit) {
        case 'ms':
            return amount;
        case 's':
        case 'seconds':
            return amount * 1000;
        case 'min':
        case 'minutes':
            return amount * 60_000;
        case 'h':
        case 'hours':
            return amount * 3_600_000;
        case 'd':
        case 'days':
        case 'businessDay':
        case 'businessDays':
            return amount * 86_400_000;
        case 'w':
        case 'weeks':
            return amount * 7 * 86_400_000;
        case 'months':
            return amount * 30 * 86_400_000;
        case 'y':
        case 'years':
            return amount * 365 * 86_400_000;
        default:
            return amount;
    }
}
