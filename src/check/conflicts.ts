/**
 * A declarative engine owes the user a compiler error, not a warning followed by
 * a specification it substituted on their behalf. A Conflict names the
 * declarations that cannot all hold, shows the arithmetic, and says what to change.
 */
export interface Conflict {
    code: string;
    severity: 'error' | 'warning';
    message: string;
    declarations: string[];
    arithmetic?: string;
    remedy?: string;
}

export class InfeasibleScenario extends Error {
    constructor(readonly conflicts: Conflict[]) {
        super(`Scenario cannot be satisfied:\n${conflicts.filter(c => c.severity === 'error').map(formatConflict).join('\n')}`);
        this.name = 'InfeasibleScenario';
    }
}

export function formatConflict(c: Conflict): string {
    const lines = [`[${c.severity}] ${c.code}: ${c.message}`];
    for (const d of c.declarations) lines.push(`    declared: ${d}`);
    if (c.arithmetic) lines.push(`    arithmetic: ${c.arithmetic}`);
    if (c.remedy) lines.push(`    remedy: ${c.remedy}`);
    return lines.join('\n');
}

export class Conflicts {
    readonly items: Conflict[] = [];

    error(code: string, message: string, declarations: string[], extra: Partial<Pick<Conflict, 'arithmetic' | 'remedy'>> = {}): void {
        this.items.push({ code, severity: 'error', message, declarations, ...extra });
    }

    warning(code: string, message: string, declarations: string[], extra: Partial<Pick<Conflict, 'arithmetic' | 'remedy'>> = {}): void {
        this.items.push({ code, severity: 'warning', message, declarations, ...extra });
    }

    get errors(): Conflict[] {
        return this.items.filter(c => c.severity === 'error');
    }

    get warnings(): Conflict[] {
        return this.items.filter(c => c.severity === 'warning');
    }

    get ok(): boolean {
        return this.errors.length === 0;
    }
}
