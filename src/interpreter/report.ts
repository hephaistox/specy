/**
 * The executability report (docs/OPERATION_SEMANTICS.md §10): each operation, reaction, event, projection, invariant and
 * machine of the model classified from the model alone, without running anything: executable, executable with a
 * stub, not executable; with the codes of what stops it (OPS-N…), what stands in (OPS-S…), the advisories (OPS-W…)
 * and the defects (OPS-D…), each with its message.
 *
 * Elements are named as the conformance suite names them: `Owner."Label"` for an operation that handles a command,
 * `Owner.name` for one called by name, `reaction R`, `event E` (an external one), `error event E`, `projection E`
 * (a read-only entity), `invariant Owner.name`, `machine Owner.Machine`.
 */
import { compile, Unreadable, type StaticType } from '../core/expr.js';
import { parseExpr, pathsOf, type Node } from '../domain/expr.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import type { ConstructModel, OperationModel, StateMachineModel, TransitionModel } from '../domain/model.js';
import { childNamedBy } from '../edits/slots.js';
import { sourceOf } from './agenda.js';
import { clausesOf, commandOf, createsOwner, designates, fieldsOf, handlersOf, machinesOf, names, namesStart, reactionsTo, scopeOf, type Clause } from './model.js';

export type ReportClass = 'executable' | 'with a stub' | 'not executable';

export interface ReportEntry {
    element: string;
    class?: ReportClass;
    codes: string[];
    messages: { code: string; message: string }[];
    /** For each of its codes that has one, what is missing for a plausible default (§10.1, R11.6). */
    missing?: { code: string; what: string }[];
    /**
     * The stubs that answer it, by stub name (R11.9): a written one with its author and file, a default one with
     * `author: "default"`; what a default lacks is in `missing`.
     */
    stubs?: { path: string; kind: 'service' | 'function' | 'operation' | 'projection'; author: string; file?: string }[];
    /** For an operation a stub stands in for (OPS-S01): the operations that call it, `[]` when none does. */
    callers?: string[];
}

/** What is missing for a plausible default, by code (§10.3; R11.6), from the code's message. */
const MISSING: Record<string, (message: string) => string> = {
    'OPS-N01': () => 'which artefact owns the operation, and what it changes',
    'OPS-N03': () => 'the value the path was meant to read',
    'OPS-N04': m => `the result type of ${/calls (\S+?\(\))/.exec(m)?.[1] ?? 'the function'}, when its use does not tell, and the rule`,
    'OPS-N05': () => 'which instance is meant',
    'OPS-N09': m => `the return type of ${/the result of (\S+?),/.exec(m)?.[1] ?? 'the operation'}`,
    'OPS-N10': () => 'where the value comes from',
};

/** The functions a model calls and does not declare (OPS-N04): what a function stub may stand for (R11.9). */
const undeclared = new WeakMap<DomainIndex, Set<string>>();
export function undeclaredFunctions(index: DomainIndex): Set<string> {
    let hit = undeclared.get(index);
    if (hit) return hit;
    hit = new Set<string>();
    for (const e of executabilityReport(index))
        for (const m of e.messages) {
            const f = m.code === 'OPS-N04' ? /calls (\S+?)\(\)/.exec(m.message)?.[1] : undefined;
            if (f) hit.add(f);
        }
    undeclared.set(index, hit);
    return hit;
}

const OWNER_KINDS = new Set(['entity', 'aggregate', 'read-only-entity', 'value', 'domain-service', 'application-service', 'infrastructure-service']);

/**
 * A name as an element of the report names it (§10.1): an owner, a reaction, an event, a projection, prefixed by its
 * context when two contexts declare it (`Planning.Board`, `projection Core.Device`), as instance keys and stub
 * names are.
 */
export function ownerName(index: DomainIndex, owner: ConstructModel): string {
    const twice = index.declared.filter(d => d.construct.name === owner.name).length > 1;
    const context = twice ? index.contextOf(owner) : undefined;
    return context !== undefined ? `${context}.${owner.name}` : owner.name;
}

/** An operation as the report names it (§10.1): `Owner."Label"` on a command, `Owner.name` called by name. */
export function operationElement(index: DomainIndex, owner: ConstructModel, op: OperationModel): string {
    return commandOf(op) ? `${ownerName(index, owner)}."${op.name}"` : `${ownerName(index, owner)}.${op.name}`;
}

/** A repository operation the repository derives (R3.9): `getById`, `findBy‹Field›`, `search`, `store`, `remove`. */
export function derivedByRepository(name: string): boolean {
    return ['getById', 'search', 'store', 'remove'].includes(name) || /^findBy[A-Z]/.test(name);
}

/**
 * An operation a stub stands in for (R3.9, R11.1): without a body, of an infrastructure service or an SPI interface,
 * or a repository operation the repository does not derive.
 */
export function standsForStub(owner: ConstructModel | undefined, op: OperationModel | undefined): boolean {
    if (!owner || !op || clausesOf(op).length) return false;
    if (owner.kind === 'repository') return !derivedByRepository(op.name);
    return owner.kind === 'infrastructure-service' || (owner.kind === 'interface' && (owner as { role?: string }).role === 'spi');
}

/**
 * @param options.written the written stubs by stub name (R11.9), with their author (§11): what they stand in for and
 * its callers carry OPS-S05 besides the code of the gap; a written stub's decision is no longer drawn (no OPS-W10);
 * an operation whose effects, or whose undeclared functions, a written stub stands in for runs (`with a stub`).
 * @param options.unused the stub files that are not used, each an element `stub file ‹path›` with OPS-W15 (R11.9).
 */
export function executabilityReport(index: DomainIndex, options: { written?: ReadonlyMap<string, string>; files?: ReadonlyMap<string, string>; unused?: readonly { file: string; reason: string }[] } = {}): ReportEntry[] {
    const out = new Report(index, options.written ?? new Map(), options.files ?? new Map()).run();
    for (const u of options.unused ?? []) out.push({ element: `stub file ${u.file}`, codes: ['OPS-W15'], messages: [{ code: 'OPS-W15', message: `stub file ${u.file} is not used: ${u.reason}` }] });
    return out;
}

interface Scope {
    vars: Map<string, StaticType>;
    self?: ConstructModel;
    context?: string;
    /** The clause being read decides the step (a precondition, a guard): a default stub there is OPS-W10. */
    deciding?: string;
}

class Report {
    private readonly out: ReportEntry[] = [];

    /** The model as the element being read sees it: its own context's constructs first (R8.1). */
    private index: DomainIndex;
    /** An operation's element and the path calls name it by (`Checks.vet`), for its callers. */
    private readonly called = new Map<ReportEntry, string>();

    constructor(
        private readonly base: DomainIndex,
        private readonly written: ReadonlyMap<string, string>,
        private readonly files: ReadonlyMap<string, string> = new Map(),
    ) {
        this.index = base;
    }

    /** A stub that answers an entry: written (its author and file) or default. */
    private answers(e: ReportEntry, path: string, kind: NonNullable<ReportEntry['stubs']>[number]['kind']): void {
        const author = this.written.get(path);
        const list = (e.stubs ??= []);
        if (list.some(s => s.path === path)) return;
        const file = this.files.get(path);
        list.push({ path, kind, author: author ?? 'default', ...(author && file ? { file } : {}) });
    }

    /**
     * A stub stands in for a path: S01, and S05 when it is a written one; W10 when a default one decides; and when
     * its default is always null, an entity found by no argument of its identity's type, what is missing (R11.6).
     */
    private stubbed(e: ReportEntry, path: string, deciding?: string, sop?: OperationModel): void {
        this.add(e, 'OPS-S01', `${path} has no body; a stub stands in`);
        this.answers(e, path, 'service');
        const author = this.written.get(path);
        if (author) this.add(e, 'OPS-S05', `a stub written by ${author} stands in for ${path}`);
        else if (deciding) this.add(e, 'OPS-W10', `the default stub of ${path} decides ${deciding}: the outcome is drawn, not modelled`);
        const returns = (sop as { returns?: string } | undefined)?.returns;
        const t = returns ? this.index.typeOf(returns) : undefined;
        const entity = t?.kind === 'entity' ? this.index.rowSource(t.name) : undefined;
        if (!author && entity?.identity) {
            const idType = this.index.typeOf(entity.identity.type).name;
            const byIdentity = ((sop as { accepts?: string[] }).accepts ?? []).some(a => this.index.typeOf(String(a).split(':').slice(1).join(':').trim()).name === idType);
            if (!byIdentity) this.miss(e, 'OPS-S01', `an argument of ${entity.name}'s identity type for ${path}, or a written stub: its default is always null`);
        }
    }

    private miss(e: ReportEntry, code: string, what: string): void {
        const list = (e.missing ??= []);
        if (!list.some(m => m.code === code && m.what === what)) list.push({ code, what });
    }

    /** The N codes of an entry found outside the effect clauses: an operation stub, which replaces the effects only, leaves them (R11.1). */
    private readonly outsideEffects = new WeakMap<ReportEntry, Set<string>>();
    private inEffect = false;

    run(): ReportEntry[] {
        this.operations();
        this.reactions();
        this.events();
        this.projections();
        this.invariants();
        this.machines();
        // each operation a stub stands in for, with the operations that call it
        const callers = new Map<string, string[]>();
        for (const e of this.out) {
            for (const s of e.stubs ?? []) {
                if (s.kind !== 'service' || s.path === this.called.get(e)) continue;
                if (!callers.has(s.path)) callers.set(s.path, []);
                if (!callers.get(s.path)!.includes(e.element)) callers.get(s.path)!.push(e.element);
            }
        }
        for (const e of this.out) {
            const own = this.called.get(e);
            if (own && e.codes.includes('OPS-S01') && e.stubs?.some(s => s.path === own)) e.callers = callers.get(own) ?? [];
        }
        return this.out;
    }

    private add(e: ReportEntry, code: string, message: string): void {
        if (!e.codes.includes(code)) e.codes.push(code);
        if (!e.messages.some(m => m.code === code && m.message === message)) e.messages.push({ code, message });
        if (MISSING[code]) this.miss(e, code, MISSING[code](message));
        if (code.startsWith('OPS-N') && !this.inEffect) {
            if (!this.outsideEffects.has(e)) this.outsideEffects.set(e, new Set());
            this.outsideEffects.get(e)!.add(code);
        }
    }

    /**
     * Does an N code still stop the operation, with the written stubs in place? A function stub stands in for the
     * function it names (N04), a service stub for the result its operation declares no type for (N09), an operation
     * stub for the effect clauses where a gap was found (R11.1).
     */
    private stops(e: ReportEntry, code: string, operationStub: boolean): boolean {
        const said = e.messages.filter(m => m.code === code);
        if (code === 'OPS-N04' && said.every(m => this.written.has(/calls (\S+?)\(\)/.exec(m.message)?.[1] ?? ''))) return false;
        if (code === 'OPS-N09' && said.every(m => this.written.has(/the result of (\S+?),/.exec(m.message)?.[1] ?? ''))) return false;
        return !(operationStub && !this.outsideEffects.get(e)?.has(code));
    }

    // --- operations ---------------------------------------------------------------------------------------------

    private operations(): void {
        for (const { construct: owner, context } of this.base.declared) {
            if (!OWNER_KINDS.has(String(owner.kind))) continue;
            // an operation reads its own context: its owner, and the names it uses, as that context declares them
            this.index = this.base.view(context);
            for (const op of owner.operations ?? []) {
                const element = operationElement(this.base, owner, op);
                const e: ReportEntry = { element, codes: [], messages: [] };
                this.called.set(e, `${owner.name}.${op.name}`);
                const command = commandOf(op);
                if (command) {
                    const handlers = handlersOf(this.index, command);
                    if (handlers.length > 1) this.add(e, 'OPS-N02', `${command} is handled by ${handlers.map(h => `${h.owner.name}."${h.op.name}"`).join(', ')}; one only is allowed`);
                }
                if (standsForStub(owner, op)) this.stubbed(e, `${owner.name}.${op.name}`, undefined, op);
                this.analyse(owner, op, e, context);
                // an unsafe operation that changes nothing (W01), whatever its class (§10.1)
                if ((op as { safety?: string }).safety === 'unsafe' && !this.changesState(owner, op, context, new Set()))
                    this.add(e, 'OPS-W01', `"${op.name}" changes nothing: it declares no creates and no sets, takes part in no machine and calls inline no operation that changes state`);
                // the written stubs that stand in for its effects or for the functions it calls (R11.1, R11.9)
                const isEntity = owner.kind === 'entity' || owner.kind === 'aggregate' || owner.kind === 'read-only-entity';
                const twice = this.index.declared.filter(d => d.construct.name === owner.name).length > 1;
                const stubOf = isEntity ? `${twice && context !== undefined ? `${context}.` : ''}${owner.name}.${command ?? op.name}` : undefined;
                const opAuthor = stubOf ? this.written.get(stubOf) : undefined;
                if (opAuthor) {
                    this.add(e, 'OPS-S05', `a stub written by ${opAuthor} stands in for the effects of "${op.name}"`);
                    this.answers(e, stubOf!, 'operation');
                }
                for (const m of e.messages.filter(x => x.code === 'OPS-N04')) {
                    const f = /calls (\S+?)\(\)/.exec(m.message)?.[1];
                    const by = f ? this.written.get(f) : undefined;
                    if (by) {
                        this.add(e, 'OPS-S05', `a stub written by ${by} stands in for ${f}()`);
                        this.answers(e, f!, 'function');
                    }
                }
                const notExecutable = e.codes.some(c => c.startsWith('OPS-N') && this.stops(e, c, !!opAuthor));
                e.class = notExecutable ? 'not executable' : e.codes.some(c => c.startsWith('OPS-S')) ? 'with a stub' : 'executable';
                e.codes.sort();
                this.out.push(e);
            }
        }
        this.index = this.base;
    }

    /** One operation's clauses, read as the interpreter reads them (R3.1), without running anything. */
    private analyse(owner: ConstructModel, op: OperationModel, e: ReportEntry, context: string | undefined): void {
        const index = this.index;
        const isEntity = index.entities.has(owner.name) || owner.kind === 'read-only-entity';
        const command = commandOf(op);
        const cmd = command ? index.commands.get(command) : undefined;
        const vars = new Map<string, StaticType>();
        if (command) {
            vars.set('command', { k: 'record', name: command });
            vars.set(lowerFirst(command), { k: 'record', name: command });
        }
        for (const a of (op as { accepts?: string[] }).accepts ?? []) {
            const [name, type] = String(a).split(':').map(s => s.trim());
            vars.set(name, staticOf(index, type));
        }
        if (isEntity) {
            vars.set(owner.name, { k: 'entity', name: owner.name });
            vars.set(lowerFirst(owner.name), { k: 'entity', name: owner.name });
        }
        const scope: Scope = { vars, self: isEntity || index.values.has(owner.name) ? owner : undefined, context };
        const clauses = clausesOf(op);
        const creating = isEntity && createsOwner(op, owner);

        // a precondition reading a name only a later clause binds (D09)
        clauses.forEach((c, i) => {
            if (c.kind !== 'resolves' && c.kind !== 'creates') return;
            const reads = clauses.slice(0, i).some(p => p.kind === 'precondition' && exprsOf(p).some(x => pathsOf(parseExpr(x)).some(path => path.split('.')[0] === c.type)));
            if (reads) this.add(e, 'OPS-D09', `a precondition of "${op.name}" reads ${String(c.type)}, which only a later clause binds`);
        });
        // a resolves clause reading a name only a later clause binds (the owner aside: a card or a command field may give it):
        // evaluated in place, it finds nothing there (R2.7); that is all that is said of it
        const readsLater = new Set<Clause>();
        clauses.forEach((c, i) => {
            if (c.kind !== 'resolves') return;
            const binds = (x: Clause) => (x.kind === 'resolves' || x.kind === 'creates') && x.type !== undefined;
            const before = new Set(clauses.slice(0, i).filter(binds).map(x => String(x.type)));
            const later = new Set(clauses.slice(i + 1).filter(binds).map(x => String(x.type)));
            for (const head of new Set(pathsOf(parseExpr(c.source)).map(p => p.split('.')[0]))) {
                if (head !== owner.name && later.has(head) && !before.has(head)) {
                    this.add(e, 'OPS-D09', `a resolves clause of "${op.name}" reads ${head}, which only a later clause binds`);
                    readsLater.add(c);
                }
            }
        });

        // an aggregate's child collection named under its derived name, in the body as in a rule (R3.1 item 7, OPS-W13)
        const declared = new Set([...(owner.fields ?? []).map(f => f.name), ...(owner.references ?? []).map(r => r.name)]);
        const read = (expr: unknown, what: string, into?: { c?: ConstructModel; field: string }) => {
            const node = parseExpr(expr);
            for (const p of pathsOf(node)) {
                const head = p.split('.')[0];
                const child = !declared.has(head) && !scope.vars.has(head) ? childNamedBy(index, owner, head) : undefined;
                if (child) this.add(e, 'OPS-W13', `${what} of "${op.name}" names the child collection of ${child} by its derived name ${head}: a reference to the child names it`);
            }
            const f = into?.c?.fields?.find(x => x.name === into.field);
            const ft = f ? index.typeOf(f.type) : undefined;
            try {
                compile(node, { index, self: scope.self, vars: new Map(scope.vars), ...(ft?.kind === 'enum' ? { expectEnum: ft.name } : {}), resolveCall: (fn, args, arg) => this.callIn(scope, fn, args, arg, e, op) });
            } catch (err) {
                if (!(err instanceof Unreadable)) throw err;
                const m = /calls (\S+?)\(\), a function synthy does not know/.exec(err.reason) ?? /calls (\S+), an operation a rule does not run/.exec(err.reason);
                if (m) this.add(e, 'OPS-N04', `"${op.name}" calls ${m[1]}(), neither built-in nor declared`);
                else this.add(e, 'OPS-N03', `${what} of "${op.name}" reads what ${err.reason}`);
            }
        };
        const walk = (cs: Clause[]) => {
            for (const c of cs) {
                const outer = this.inEffect;
                if (['creates', 'sets', 'emits', 'foreach', 'serviceCall'].includes(String(c.kind))) this.inEffect = true;
                switch (c.kind) {
                    case 'resolves': {
                        const x = String(c.type);
                        if (!readsLater.has(c)) {
                            read(c.source, `resolves ${x}`);
                            this.resolvesKind(scope, c, x, e);
                        }
                        scope.vars.set(x, { k: 'entity', name: x });
                        scope.vars.set(lowerFirst(x), { k: 'entity', name: x });
                        break;
                    }
                    case 'precondition':
                        scope.deciding = `precondition ${String(c.name ?? '')}`;
                        for (const x of exprsOf(c)) read(x, scope.deciding);
                        scope.deciding = undefined;
                        break;
                    case 'postcondition':
                        for (const x of exprsOf(c)) read(x, `postcondition ${String(c.name ?? '')}`);
                        break;
                    case 'creates': {
                        const t = index.inContext(context, String(c.type));
                        for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) read(a.value, `creates ${String(c.type)}`, { c: t, field: a.field });
                        if (t && (t.kind === 'entity' || t.kind === 'aggregate' || t.kind === 'read-only-entity')) this.creates(op, t, c, e, context);
                        scope.vars.set(String(c.type), { k: 'entity', name: String(c.type) });
                        scope.vars.set(lowerFirst(String(c.type)), { k: 'entity', name: String(c.type) });
                        break;
                    }
                    case 'sets': {
                        const t = index.inContext(context, String(c.type));
                        if (t) this.writes(op, t, e, context);
                        for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) read(a.value, `sets ${String(c.type)}`, { c: t, field: a.field });
                        break;
                    }
                    case 'emits':
                        for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) read(a.value, `emits ${String(c.event)}`, { c: index.events.get(String(c.event)), field: a.field });
                        this.emits(op, cmd, c, e);
                        break;
                    case 'returns':
                        read(c.value, 'returns');
                        break;
                    case 'foreach': {
                        read(c.collection, 'foreach');
                        let t: StaticType = { k: 'any' };
                        try {
                            t = compile(parseExpr(c.collection), { index, self: scope.self, vars: new Map(scope.vars) }).type;
                        } catch {
                            t = { k: 'any' };
                        }
                        scope.vars.set(String(c.variable), t.k === 'list' ? t.of : { k: 'any' });
                        walk((c.body as Clause[]) ?? []);
                        scope.vars.delete(String(c.variable));
                        break;
                    }
                    case 'serviceCall':
                        this.clauseCall(scope, c, e, op, read);
                        break;
                    default:
                        break;
                }
                this.inEffect = outer;
            }
        };
        walk(clauses);
        // the conditions of the transitions the operation takes decide it too
        if (isEntity) {
            for (const sm of machinesOf(owner, op)) {
                for (const t of sm.transitions ?? []) {
                    if (!names(t, op)) continue;
                    for (const cond of (t.conditions ?? []) as Clause[]) {
                        scope.deciding = `transition precondition ${String(cond.name ?? '')}`;
                        for (const x of exprsOf(cond)) read(x, scope.deciding);
                        scope.deciding = undefined;
                    }
                }
            }
        }

        // a command that designates no owner and no resolves: from an instance card only (W03)
        if (isEntity && command && !creating && !namesStart(owner, op) && !clauses.some(c => c.kind === 'resolves' && c.type === owner.name) && !fieldsOf(cmd).some(f => designates(index, f, owner, scopeOf(index, cmd, op))))
            this.add(e, 'OPS-W03', `${command} designates no ${owner.name}: "${op.name}" runs only from an instance card`);
        // safe with effects (D04)
        if ((op as { safety?: string }).safety === 'safe' && clauses.some(c => c.kind === 'creates' || c.kind === 'sets' || c.kind === 'emits')) this.add(e, 'OPS-D04', `"${op.name}" is declared safe but creates, sets or emits`);
        if (isEntity) this.machineDefects(owner, op, clauses, creating, e);
    }

    /** The machines an operation takes part in: a transition names its label, or its command when one operation only handles it (W11). */
    private machinesOf(owner: ConstructModel, op: OperationModel): StateMachineModel[] {
        const command = commandOf(op);
        const single = command !== undefined && handlersOf(this.index, command).length === 1;
        return (owner.stateMachines ?? []).filter(sm => (sm.transitions ?? []).some(t => t.on === op.name || (single && t.on === command)));
    }

    /** Does an operation change state: creates or sets, takes part in a machine, or calls inline one that does (W01)? */
    private changesState(owner: ConstructModel, op: OperationModel, context: string | undefined, seen: Set<string>): boolean {
        const key = `${owner.name}.${op.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (this.index.entities.has(owner.name) && this.machinesOf(owner, op).length) return true;
        const visit = (cs: Clause[]): boolean =>
            cs.some(c => {
                if (c.kind === 'creates' || c.kind === 'sets') return true;
                if (c.kind === 'foreach') return visit((c.body as Clause[]) ?? []);
                if (c.kind !== 'serviceCall') return false;
                const path = String(c.path);
                const dot = path.lastIndexOf('.');
                if (dot < 0) return false;
                const head = path.slice(0, dot);
                const name = path.slice(dot + 1);
                const s = this.serviceIn(context, head) ?? this.index.inContext(context, head);
                const callee = s?.operations?.find(o => o.name === name);
                if (s && callee) return clausesOf(callee).length > 0 && this.changesState(s, callee, this.index.contextOf(s) ?? context, seen);
                if (s || this.index.commands.has(name)) return false;
                // a call on a variable bound to an instance: the operation of its class
                return [...this.index.entities.values()].some(x => {
                    const o = x.operations?.find(y => y.name === name);
                    return !!o && clausesOf(o).length > 0 && this.changesState(x, o, context, seen);
                });
            });
        return visit(clausesOf(op));
    }

    /** D01, D02, D03, D05, D07: what the operation's clauses and its transitions say against each other. */
    private machineDefects(owner: ConstructModel, op: OperationModel, clauses: Clause[], creating: boolean, e: ReportEntry): void {
        const index = this.index;
        const assigned = (kind: 'creates' | 'sets', field: string): string | null | undefined => {
            for (const c of clauses) {
                if (c.kind !== kind || c.type !== owner.name) continue;
                const a = ((c.assignments as { field: string; value: unknown }[]) ?? []).find(x => x.field === field);
                if (a) return literalOf(a.value) ?? null;
            }
            return undefined;
        };
        for (const sm of owner.stateMachines ?? []) {
            const mine = (sm.transitions ?? []).filter(t => names(t, op));
            if (creating) {
                if (mine.some(t => t.from !== '[*]')) this.add(e, 'OPS-D03', `"${op.name}" creates ${owner.name} and names a transition of ${sm.name} that would act on an existing one`);
                if (!mine.some(t => t.from === '[*]')) this.add(e, 'OPS-D05', `"${op.name}" creates ${owner.name} but names no start transition of ${sm.name}`);
            }
            const b = index.stateBinding(owner, sm);
            if (!b) continue;
            const v = assigned(creating ? 'creates' : 'sets', b.field.name);
            if (v === undefined) continue;
            const taken = creating ? mine.filter(t => t.from === '[*]') : mine.filter(t => t.from !== '[*]');
            if (!taken.length) {
                if (!creating) this.add(e, 'OPS-D02', `"${op.name}" assigns ${b.field.name}, the state field of ${sm.name}, without taking a transition of ${sm.name}`);
                continue;
            }
            if (v === null) continue;
            const state = Object.entries(b.literalOf).find(([, l]) => l === v)?.[0] ?? v;
            for (const t of taken) if (state !== t.to) this.add(e, 'OPS-D01', `"${op.name}" assigns ${b.field.name} = ${v}, but its transition takes ${owner.name} from ${t.from} to ${t.to}`);
        }
        // several transitions from one state whose conditions can hold together (D07)
        for (const sm of this.machinesOf(owner, op)) {
            const mine = (sm.transitions ?? []).filter(t => names(t, op) && t.from !== '[*]');
            for (let i = 0; i < mine.length; i++)
                for (let j = i + 1; j < mine.length; j++)
                    if (mine[i].from === mine[j].from && canHoldTogether(mine[i], mine[j]))
                        this.add(e, 'OPS-D07', `from ${mine[i].from}, "${op.name}" has several transitions of ${sm.name} whose conditions can hold together: the first declared is taken`);
        }
    }

    /** `resolves X from e`: e's type must carry X's identity or a single reference to or from X (N05); several possible: W04. */
    private resolvesKind(scope: Scope, c: Clause, x: string, e: ReportEntry): void {
        const index = this.index;
        let t: StaticType;
        try {
            t = compile(parseExpr(c.source), { index, self: scope.self, vars: new Map(scope.vars) }).type;
        } catch {
            return;
        }
        const el = t.k === 'list' ? t.of : t;
        if (el.k !== 'entity' || el.name === x) return;
        const ec = index.rowSource(el.name);
        const xc = index.rowSource(x);
        if (ec && (ec.references ?? []).filter(r => r.target === x && parseCardinality(r.cardinality).single).length === 1) return;
        if (xc && (xc.references ?? []).filter(r => r.target === el.name && parseCardinality(r.cardinality).single).length === 1) {
            this.add(e, 'OPS-W04', `resolves ${x} from ${el.name} may find several ${x}; the one created last is taken`);
            return;
        }
        this.add(e, 'OPS-N05', `resolves ${x} from ${el.name}: ${el.name} carries no identity of ${x} and has no single reference to or from ${x}`);
    }

    private creates(op: OperationModel, t: ConstructModel, c: Clause, e: ReportEntry, context: string | undefined): void {
        const index = this.index;
        const assigned = new Set(((c.assignments as { field: string }[]) ?? []).map(a => a.field));
        // a state field the start transition the operation names sets (R4.3)
        const started = new Set<string>();
        for (const sm of t.stateMachines ?? []) {
            const b = index.stateBinding(t, sm);
            if (b && (sm.transitions ?? []).some(x => x.from === '[*]' && names(x, op))) started.add(b.field.name);
        }
        for (const f of t.fields ?? []) {
            if (f.name === t.identity?.name || assigned.has(f.name) || started.has(f.name)) continue;
            const cons = index.constraintsOf(f);
            if (cons.optional || index.defaultOf(f) !== undefined) continue;
            if (index.typeOf(f.type).kind === 'collection') continue;
            this.add(e, 'OPS-S03', `"${op.name}" creates ${t.name} without its required field ${f.name}`);
        }
        const id = t.identity ? index.typeOf(t.identity.type) : undefined;
        const fromCommand = t.identity && fieldsOf(index.commands.get(commandOf(op) ?? '')).some(f => f.name === t.identity!.name);
        if (id && !(id.kind === 'primitive' && ['uuid', 'int', 'long', 'integer'].includes(id.name)) && !assigned.has(t.identity!.name) && !fromCommand) this.add(e, 'OPS-S04', `"${op.name}" creates ${t.name} without an identity it can generate`);
        // a child entity of an aggregate with several references to it (N06)
        const aggregate = [...index.entities.values()].find(a => (a.entities ?? []).includes(t.name));
        if (aggregate && (aggregate.references ?? []).filter(r => r.target === t.name && !parseCardinality(r.cardinality).single).length > 1) this.add(e, 'OPS-N06', `${aggregate.name} has several references to ${t.name}; creates ${t.name} does not say which`);
        this.writes(op, t, e, context);
    }

    /** Writing a read-only entity, or another context's entity (N07). */
    private writes(op: OperationModel, t: ConstructModel, e: ReportEntry, context: string | undefined): void {
        if (t.kind === 'read-only-entity') this.add(e, 'OPS-N07', `"${op.name}" writes ${t.name}, owned by ${String((t as { sourcedFrom?: string }).sourcedFrom ?? 'its source')}`);
        else {
            const other = this.index.contextOf(t);
            if (context !== undefined && other !== undefined && other !== context && (t.kind === 'entity' || t.kind === 'aggregate')) this.add(e, 'OPS-N07', `"${op.name}" writes ${t.name}, owned by ${other}`);
        }
    }

    private emits(op: OperationModel, cmd: ConstructModel | undefined, c: Clause, e: ReportEntry): void {
        const index = this.index;
        const ev = index.events.get(String(c.event));
        if (!ev) return;
        const assigned = new Set(((c.assignments as { field: string }[]) ?? []).map(a => a.field));
        const about = (ev as { about?: string }).about;
        const aboutClass = about ? index.rowSource(about) : undefined;
        const cmdFields = new Set(fieldsOf(cmd).map(f => f.name));
        for (const f of fieldsOf(ev)) {
            if (f.optional || assigned.has(f.name) || cmdFields.has(f.name)) continue;
            if (aboutClass && (designates(index, f, aboutClass) || f.name === aboutClass.identity?.name)) continue;
            if (aboutClass && ((aboutClass.fields ?? []).some(x => x.name === f.name) || (aboutClass.references ?? []).some(x => x.name === f.name))) continue;
            this.add(e, 'OPS-W02', `${ev.name}.${f.name} is required; "${op.name}" neither assigns it nor can fill it`);
        }
    }

    /** A call written as a clause (R3.9): inline, a repository's, a stub, a command, another context's, or undeclared. */
    private clauseCall(scope: Scope, c: Clause, e: ReportEntry, op: OperationModel, read: (expr: unknown, what: string) => void): void {
        const index = this.index;
        const path = String(c.path);
        const dot = path.lastIndexOf('.');
        const head = dot >= 0 ? path.slice(0, dot) : undefined;
        const name = dot >= 0 ? path.slice(dot + 1) : path;
        for (const a of ((c.args as { args?: unknown[] } | undefined)?.args ?? []) as unknown[]) {
            const n = parseExpr(a);
            read(n.k === 'named' ? n.value : a, `the call ${path}`);
        }
        if (!head) return;
        const bound = scope.vars.get(head);
        if (bound && bound.k === 'entity') {
            const t = index.rowSource(bound.name);
            const callee = t?.operations?.find(o => o.name === name);
            if (!callee) this.add(e, 'OPS-N03', `"${op.name}" calls ${path}, which ${bound.name} does not declare`);
            else for (const s of this.stubsReached(t!, callee)) this.stubbed(e, s);
            return;
        }
        const service = this.serviceIn(scope.context, head);
        if (service) {
            if (service.kind === 'repository' && !standsForStub(service, service.operations?.find(o => o.name === name))) return;
            const sop = service.operations?.find(o => o.name === name);
            if (!sop) {
                this.add(e, 'OPS-N03', `"${op.name}" calls ${path}, which ${head} does not declare`);
                return;
            }
            this.reaches(scope, service, sop, path, e, op);
            return;
        }
        if (index.commands.has(name)) return;
        const entity = index.inContext(scope.context, head);
        if (entity && (entity.kind === 'entity' || entity.kind === 'aggregate' || entity.kind === 'read-only-entity')) {
            if (!entity.operations?.some(o => o.name === name)) this.add(e, 'OPS-N03', `"${op.name}" calls ${path}, which ${head} does not declare`);
            return;
        }
        this.add(e, 'OPS-S02', `${path} names ${head}, which the loaded model does not declare`);
    }

    private serviceIn(context: string | undefined, name: string): ConstructModel | undefined {
        const c = this.index.inContext(context, name);
        if (c && (c.kind === 'domain-service' || c.kind === 'application-service' || c.kind === 'infrastructure-service' || c.kind === 'repository' || c.kind === 'interface')) return c;
        return this.index.services.get(name);
    }

    /** What calling a service operation brings: another context's (N08), a stub (S01, W10 when it decides), or its body's stubs. */
    private reaches(scope: Scope, service: ConstructModel, sop: OperationModel, path: string, e: ReportEntry, op: OperationModel): void {
        const other = this.index.contextOf(service);
        if (scope.context !== undefined && other !== undefined && other !== scope.context && !commandOf(sop) && (service.kind === 'domain-service' || service.kind === 'application-service')) {
            this.add(e, 'OPS-N08', `"${op.name}" calls ${path}, an operation of context ${other} that handles no command`);
            return;
        }
        if (standsForStub(service, sop)) {
            this.stubbed(e, path, scope.deciding, sop);
            return;
        }
        for (const s of this.stubsReached(service, sop)) this.stubbed(e, s);
    }

    /** The stubs an operation reaches through its calls. */
    private stubsReached(owner: ConstructModel, op: OperationModel, seen = new Set<string>()): string[] {
        const key = `${owner.name}.${op.name}`;
        if (seen.has(key)) return [];
        seen.add(key);
        const out: string[] = [];
        const context = this.index.contextOf(owner);
        const visit = (cs: Clause[]) => {
            for (const c of cs) {
                if (c.kind === 'foreach') visit((c.body as Clause[]) ?? []);
                if (c.kind !== 'serviceCall') continue;
                const path = String(c.path);
                const dot = path.lastIndexOf('.');
                const head = path.slice(0, dot);
                const name = path.slice(dot + 1);
                const s = this.serviceIn(context, head) ?? this.index.rowSource(head);
                const callee = s?.operations?.find(o => o.name === name);
                if (!s || !callee) {
                    // a call on a variable bound to an instance: the operation of its class
                    for (const x of this.index.entities.values()) {
                        const o = x.operations?.find(y => y.name === name);
                        if (o && clausesOf(o).length) out.push(...this.stubsReached(x, o, seen));
                    }
                    continue;
                }
                if (standsForStub(s, callee)) out.push(path);
                else if (clausesOf(callee).length) out.push(...this.stubsReached(s, callee, seen));
            }
        };
        visit(clausesOf(op));
        return out;
    }

    /** A call inside an expression: a service operation, a repository's finder, a value operation. */
    private callIn(scope: Scope, fn: string, args: Node[], arg: (n: Node) => { type: StaticType; run: (env: never) => unknown }, e: ReportEntry, op: OperationModel): { type: StaticType; run: () => unknown } | undefined {
        const index = this.index;
        const dot = fn.lastIndexOf('.');
        if (dot < 0) return undefined;
        const head = fn.slice(0, dot);
        const name = fn.slice(dot + 1);
        for (const a of args) arg(a.k === 'named' ? a.value : a);
        const service = this.serviceIn(scope.context, head);
        // a derived repository operation; one it does not derive is a stub's (R3.9)
        if (service?.kind === 'repository' && !standsForStub(service, service.operations?.find(o => o.name === name))) {
            const entity = String((service as { for?: string }).for ?? '');
            return { type: name === 'getById' ? { k: 'entity', name: entity } : { k: 'list', of: { k: 'entity', name: entity } }, run: () => null };
        }
        const sop = service?.operations?.find(o => o.name === name);
        if (service && sop) {
            const returns = (sop as { returns?: string }).returns;
            this.reaches(scope, service, sop, fn, e, op);
            if (standsForStub(service, sop) && !returns) this.add(e, 'OPS-N09', `"${op.name}" uses the result of ${fn}, which declares no return type`);
            return { type: returns ? staticOf(index, returns) : { k: 'any' }, run: () => null };
        }
        let target: { type: StaticType } | undefined;
        try {
            target = arg({ k: 'path', path: head });
        } catch {
            target = undefined;
        }
        if (target?.type.k === 'value') {
            const vt = index.values.get(target.type.name);
            const vop = vt?.operations?.find(o => o.name === name);
            if (vop) return { type: staticOf(index, (vop as { returns?: string }).returns), run: () => null };
        }
        return undefined;
    }

    // --- reactions ----------------------------------------------------------------------------------------------

    private reactions(): void {
        const index = this.index;
        const cycles = this.reactionCycles();
        for (const r of index.reactions) {
            const e: ReportEntry = { element: `reaction ${ownerName(index, r)}`, codes: [], messages: [] };
            const command = String((r as { effects?: unknown }).effects ?? '');
            if (!command || !handlersOf(index, command).length) this.add(e, 'OPS-N01', `No operation handles ${command}`);
            const cmd = index.commands.get(command);
            const mapped = new Set(((r as { arguments?: { field: string }[] }).arguments ?? []).map(a => a.field));
            for (const t of triggersOf(r)) {
                const ev = index.events.get(t);
                if (!ev) continue;
                const evFields = new Set(fieldsOf(ev).map(f => f.name));
                const about = (ev as { about?: string }).about;
                const aboutClass = about ? index.rowSource(about) : undefined;
                for (const f of fieldsOf(cmd)) {
                    if (f.optional || mapped.has(f.name) || evFields.has(f.name)) continue;
                    if (f.name === cmd?.identity?.name) continue;
                    if (aboutClass && designates(index, f, aboutClass)) continue;
                    if (aboutClass && ((aboutClass.fields ?? []).some(x => x.name === f.name) || (aboutClass.references ?? []).some(x => x.name === f.name))) continue;
                    this.add(e, 'OPS-N10', `${r.name} issues ${command} but cannot fill ${f.name} from ${t}`);
                }
            }
            const cycle = cycles.get(r.name);
            if (cycle) this.add(e, 'OPS-W06', `reactions ${cycle.join(' → ')} can issue each other's commands without end`);
            e.class = e.codes.some(c => c.startsWith('OPS-N')) ? 'not executable' : 'executable';
            e.codes.sort();
            this.out.push(e);
        }
    }

    /** The reactions on a cycle: reaction → its command's operation → the events it raises → the reactions they trigger. */
    private reactionCycles(): Map<string, string[]> {
        const index = this.index;
        const next = new Map<string, string[]>();
        for (const r of index.reactions) {
            const command = String((r as { effects?: unknown }).effects ?? '');
            const events = new Set<string>();
            for (const h of handlersOf(index, command)) {
                const visit = (cs: Clause[]) => {
                    for (const c of cs) {
                        if (c.kind === 'emits') events.add(String(c.event));
                        if (c.kind === 'foreach') visit((c.body as Clause[]) ?? []);
                    }
                };
                visit(clausesOf(h.op));
            }
            next.set(r.name, [...events].flatMap(ev => reactionsTo(index, ev).map(x => x.name)));
        }
        const out = new Map<string, string[]>();
        for (const start of next.keys()) {
            // the shortest way back to the start
            const queue: string[][] = [[start]];
            const seen = new Set<string>();
            search: while (queue.length) {
                const p = queue.shift()!;
                for (const n of next.get(p[p.length - 1]) ?? []) {
                    if (n === start) {
                        out.set(start, [...p, start]);
                        break search;
                    }
                    if (seen.has(n)) continue;
                    seen.add(n);
                    queue.push([...p, n]);
                }
            }
        }
        return out;
    }

    // --- events -------------------------------------------------------------------------------------------------

    private events(): void {
        const index = this.index;
        for (const { construct: ev, context } of index.declared) {
            if (ev.kind === 'external-event') {
                // raised by another loaded context's event of the same name
                const raised = index.declared.some(d => d.construct.name === ev.name && d.context !== context && (d.construct.kind === 'event' || d.construct.kind === 'error-event'));
                const e: ReportEntry = { element: `event ${ownerName(index, ev)}`, codes: [], messages: [] };
                if (!raised) this.add(e, 'OPS-W09', `external event ${ev.name} is raised by nothing loaded: it arrives only when injected`);
                this.out.push(e);
            } else if (ev.kind === 'error-event') {
                const e: ReportEntry = { element: `error event ${ownerName(index, ev)}`, codes: [], messages: [] };
                const about = (ev as { about?: string }).about;
                const causedBy = (ev as { causedBy?: string }).causedBy;
                if (about && causedBy && handlersOf(index, causedBy).some(h => clausesOf(h.op).some(c => c.kind === 'creates' && c.type === about)))
                    this.add(e, 'OPS-D08', `error event ${ev.name} is about ${about} and raised by a refusal of ${causedBy}, whose operation creates ${about}: when ${causedBy} is refused no ${about} exists`);
                this.out.push(e);
            }
        }
    }

    // --- projections --------------------------------------------------------------------------------------------

    private projections(): void {
        const index = this.index;
        for (const { construct: ro } of index.declared) {
            if (ro.kind !== 'read-only-entity') continue;
            const e: ReportEntry = { element: `projection ${ownerName(index, ro)}`, codes: [], messages: [] };
            const from = String((ro as { sourcedFrom?: string }).sourcedFrom ?? '');
            const src = sourceOf(index, ro);
            if (!src) this.add(e, 'OPS-W07', `read-only ${ro.name} is sourced from ${from}, where no source entity is found: its instances are held data`);
            else for (const f of ro.fields ?? []) if (f.name !== ro.identity?.name && !src.fieldOf(f.name)) this.add(e, 'OPS-W08', `${ro.name}.${f.name} has no counterpart in ${src.context}.${src.entity.name}; a refresh leaves it as it is`);
            // a written projection stub makes the copies (R11.1)
            const twice = index.declared.filter(d => d.construct.name === ro.name).length > 1;
            const ctx = index.contextOf(ro);
            const name = `${twice && ctx !== undefined ? `${ctx}.` : ''}${ro.name}.projection`;
            const by = this.written.get(name);
            if (by && (ro as { syncedVia?: string }).syncedVia === 'asynchronous-projection') {
                this.add(e, 'OPS-S05', `a stub written by ${by} stands in for the copy of ${ro.name}`);
                this.answers(e, name, 'projection');
            }
            e.class = e.codes.includes('OPS-S05') ? 'with a stub' : 'executable';
            this.out.push(e);
        }
    }

    // --- invariants ---------------------------------------------------------------------------------------------

    private invariants(): void {
        // every context's entities and values, each read in its own context
        for (const { construct: c, context } of this.base.declared) {
            if (!['entity', 'aggregate', 'read-only-entity', 'value'].includes(String(c.kind))) continue;
            const index = this.base.view(context);
            for (const { inv } of index.invariantsOf(c)) {
                const e: ReportEntry = { element: `invariant ${ownerName(this.base, c)}.${inv.name}`, codes: [], messages: [] };
                const node = parseExpr(inv.expression);
                try {
                    compile(node, { index, self: c, aliases: aliasesOf(inv.params ?? [], c) });
                } catch (err) {
                    if (!(err instanceof Unreadable)) throw err;
                    this.add(e, 'OPS-W05', `${c.name}.${inv.name} reads what ${err.reason}: neither enforced nor checked`);
                }
                if (comparesWithNull(node)) this.add(e, 'OPS-W14', `${c.name}.${inv.name} compares with the literal null, read as is null`);
                // a child collection named by its derived name (R5.10)
                const declared = new Set([...(c.fields ?? []).map(f => f.name), ...(c.references ?? []).map(r => r.name)]);
                for (const p of pathsOf(node)) {
                    const head = p.split('.')[0];
                    const child = declared.has(head) ? undefined : childNamedBy(index, c, head);
                    if (child) this.add(e, 'OPS-W13', `${c.name}.${inv.name} names the child collection of ${child} by its derived name ${head}: a reference to the child names it`);
                }
                this.out.push(e);
            }
        }
    }

    // --- machines -----------------------------------------------------------------------------------------------

    private machines(): void {
        for (const { construct: c, context } of this.base.declared) {
            if (!['entity', 'aggregate', 'read-only-entity'].includes(String(c.kind))) continue;
            const index = this.base.view(context);
            for (const sm of c.stateMachines ?? []) {
                const e: ReportEntry = { element: `machine ${ownerName(this.base, c)}.${sm.name}`, codes: [], messages: [] };
                for (const s of finalsOf(sm)) if ((sm.transitions ?? []).some(t => t.from === s)) this.add(e, 'OPS-D06', `final state ${s} of ${sm.name} has transitions leaving it`);
                for (const t of sm.transitions ?? []) {
                    if ((c.operations ?? []).some(o => o.name === t.on)) continue;
                    if (!index.commands.has(t.on)) continue;
                    const h = handlersOf(index, t.on);
                    if (h.length !== 1) this.add(e, 'OPS-W11', `a transition names ${t.on}, which ${h.length ? 'several operations handle' : 'no operation handles'}: it names no one operation and is never taken`);
                }
                this.out.push(e);
            }
        }
    }
}

function triggersOf(r: ConstructModel): string[] {
    const t = (r as { triggeredBy?: unknown }).triggeredBy ?? (r as { triggers?: unknown }).triggers ?? (r as { trigger?: unknown }).trigger;
    const list = Array.isArray(t) ? t : t === undefined ? [] : [t];
    return list.map(x => (x && typeof x === 'object' ? String((x as { event?: string; name?: string }).event ?? (x as { name?: string }).name) : String(x)));
}

function finalsOf(sm: StateMachineModel): string[] {
    return (sm.states ?? []).filter(s => (s as { final?: boolean }).final || (s as { kind?: string }).kind === 'final').map(s => s.name);
}

function exprsOf(c: Clause): unknown[] {
    return ((c.exprs as unknown[] | undefined) ?? []).length ? (c.exprs as unknown[]) : c.expression !== undefined ? [c.expression] : [];
}

/** A literal assigned (an enum literal as a bare name, a text, a number), else undefined. */
function literalOf(raw: unknown): string | undefined {
    const n = parseExpr(raw);
    if (n.k === 'path' && !n.path.includes('.')) return n.path;
    if (n.k === 'lit' && (typeof n.value === 'string' || typeof n.value === 'number')) return String(n.value);
    return undefined;
}

/**
 * Can two transitions' conditions hold together (D07)? Yes when one has none; when each is one comparison of the
 * same path with a number, when their ranges meet; otherwise not said (no defect reported on a guess).
 */
function canHoldTogether(a: TransitionModel, b: TransitionModel): boolean {
    const ca = ((a.conditions ?? []) as Clause[]).flatMap(exprsOf);
    const cb = ((b.conditions ?? []) as Clause[]).flatMap(exprsOf);
    if (!ca.length || !cb.length) return true;
    if (ca.length !== 1 || cb.length !== 1) return false;
    const ra = rangeOf(parseExpr(ca[0]));
    const rb = rangeOf(parseExpr(cb[0]));
    if (!ra || !rb || ra.path !== rb.path) return false;
    const lo = Math.max(ra.lo, rb.lo);
    const hi = Math.min(ra.hi, rb.hi);
    if (lo < hi) return true;
    return lo === hi && ra.loIn && rb.loIn && ra.hiIn && rb.hiIn;
}

function rangeOf(n: Node): { path: string; lo: number; hi: number; loIn: boolean; hiIn: boolean } | undefined {
    if (n.k !== 'bin' || !['<', '<=', '>', '>=', '='].includes(n.op)) return undefined;
    const flip: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' };
    const [p, l, op] = n.left.k === 'path' ? [n.left, n.right, n.op] : [n.right, n.left, flip[n.op]];
    if (p.k !== 'path' || l.k !== 'lit' || typeof l.value !== 'number') return undefined;
    const v = l.value;
    switch (op) {
        case '<':
            return { path: p.path, lo: -Infinity, hi: v, loIn: false, hiIn: false };
        case '<=':
            return { path: p.path, lo: -Infinity, hi: v, loIn: false, hiIn: true };
        case '>':
            return { path: p.path, lo: v, hi: Infinity, loIn: false, hiIn: false };
        case '>=':
            return { path: p.path, lo: v, hi: Infinity, loIn: true, hiIn: false };
        default:
            return { path: p.path, lo: v, hi: v, loIn: true, hiIn: true };
    }
}

function aliasesOf(params: string[], c: ConstructModel): Map<string, string[]> {
    const m = new Map<string, string[]>();
    for (const p of params) {
        const [name, type] = p.split(':').map(s => s.trim());
        if (type === c.name) m.set(name, []);
    }
    return m;
}

function comparesWithNull(n: Node): boolean {
    const isNull = (x: Node) => (x.k === 'lit' && x.value === null) || (x.k === 'path' && x.path === 'null');
    switch (n.k) {
        case 'bin':
            return ((n.op === '=' || n.op === '!=') && (isNull(n.left) || isNull(n.right))) || comparesWithNull(n.left) || comparesWithNull(n.right);
        case 'not':
            return comparesWithNull(n.operand);
        case 'if':
            return comparesWithNull(n.condition) || (!!n.body && comparesWithNull(n.body));
        case 'every':
            return comparesWithNull(n.body);
        case 'exists':
        case 'forall':
            return !!n.predicate && comparesWithNull(n.predicate);
        default:
            return false;
    }
}

function staticOf(index: DomainIndex, type: string | undefined): StaticType {
    if (!type) return { k: 'any' };
    const t = index.typeOf(type);
    const of = (x: typeof t): StaticType => {
        switch (x.kind) {
            case 'entity':
                return { k: 'entity', name: x.name };
            case 'value':
                return { k: 'value', name: x.name };
            case 'enum':
                return { k: 'enum', name: x.name };
            case 'collection':
                return { k: 'list', of: x.element ? of(x.element) : { k: 'any' } };
            case 'primitive':
                return { k: 'prim', name: ['int', 'long', 'decimal', 'double', 'float', 'number'].includes(x.name) ? 'number' : x.name === 'date' || x.name === 'datetime' || x.name === 'boolean' ? (x.name as 'date') : 'string' };
            default:
                return { k: 'undeclared', name: x.name };
        }
    };
    return of(t);
}
