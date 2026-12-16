/**
 * Coupling, decided at plan time: which paths each machine may walk, and how
 * a row is walked against what it depends on.
 *
 * A path is walkable when every precondition the walk can decide holds at each
 * of its steps, and when what reactions and deadlines force on the row can be
 * met by its next steps (or is still in flight at as-of). A child entity is
 * coupled to its per parent when a precondition or a reaction joins their
 * walks; for every path the parent may walk, the child's paths and the ways
 * their steps may interleave with the parent's are enumerated here, from the
 * paths alone, so generation only has to place instants. A parent path no
 * child can follow is never walked; a declared state left without a path is a
 * conflict (SYN-E017), never a silently thinner mix.
 */
import type { TransitionModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import type { Conflicts } from '../check/conflicts.js';
import { pathsTo, reachableStates, threadOthers } from './walk.js';
import type { EntityPlan } from './plan.js';
import { entityRules, rulesFor, type Conjunct, type EntityRules, type Pin } from './conditions.js';
import { CREATING, enumerateOptions, holds, interleavingHolds, interleavings, needsChild, pathKey, pathSnaps, type Option, type PairRules, type Snap } from './joint.js';
import { planCausality, type Behavior, type Causality } from './causality.js';

export interface PathOption {
    path: TransitionModel[];
    final: string;
    key: string;
    snaps: Snap[];
}

export interface ChildSpec {
    pair: PairRules;
    /** Options per parent path key ('' when the parent has no machine). Option.path indexes WalkSpec.all. */
    options: Map<string, Option[]>;
    /** Conditions read the parent's own fields: options are rechecked against each parent row. */
    readsParentFields: boolean;
    parentBehavior?: Behavior;
}

export interface WalkSpec {
    entity: string;
    rules?: EntityRules;
    behavior?: Behavior;
    /** Every walkable path, all final states. */
    all: PathOption[];
    /** Walkable paths per final state. */
    paths: Map<string, PathOption[]>;
    /** Options of a row walked on its own when reactions or deadlines constrain it (Option.path indexes `all`). */
    options?: Option[];
    /** States a row may rest in at as-of without an effect in flight: the default mix. */
    restful?: Set<string>;
    /** Least seconds between two steps: room for the steps of coupled children. */
    gap: number;
    /** Seconds kept free after the last step. */
    tail: number;
    /** Coupled children by entity: the parent path keys that need at least one of them. */
    needs: Map<string, Set<string>>;
    /** Path keys whose reaction-driven steps no child walk can give a cause: walked only when nothing else reaches the state. */
    uncaused: Set<string>;
    asChild?: ChildSpec;
}

export interface Coupling {
    walks: Map<string, WalkSpec>;
    rules: Map<string, EntityRules>;
    causality: Causality;
}

const MAX_OPTIONS = 20_000;

export function planCoupling(index: DomainIndex, byName: Map<string, EntityPlan>, order: EntityPlan[], conflicts: Conflicts, latencySeconds?: number): Coupling {
    const rules = new Map<string, EntityRules>();
    for (const ep of order) {
        const er = entityRules(ep, { index, byName });
        if (er) rules.set(ep.name, er);
    }
    const causality = planCausality(index, byName, latencySeconds);
    const latency = causality.latencySeconds;
    const walks = new Map<string, WalkSpec>();
    const why = new Map<string, Map<string, string>>(); // entity → state → why no path
    const walkable = new Set<string>(); // machines with at least one path from [*], before any precondition

    const setPaths = (spec: WalkSpec, list: PathOption[]) => {
        spec.all = list;
        spec.paths = new Map();
        for (const s of reachableStates(byName.get(spec.entity)!.machine!)) spec.paths.set(s, []);
        for (const p of list) spec.paths.get(p.final)?.push(p);
    };

    for (const ep of order) {
        if (!ep.machine) continue;
        const er = rules.get(ep.name);
        const behavior = causality.behaviors.get(ep.name);
        const reasons = new Map<string, string>();
        const kept: PathOption[] = [];
        for (const s of reachableStates(ep.machine)) {
            let firstWhy: string | undefined;
            const all = pathsTo(ep.machine, s);
            if (all.length) walkable.add(ep.name);
            let any = false;
            for (const path of all) {
                // a step another machine of the entity has no candidate for is refused (R4.8): not a walk
                const refused = (ep.construct.stateMachines ?? []).length > 1 ? threadOthers(ep.construct, index, path, ep.machineModel).broken : undefined;
                if (refused) {
                    firstWhy ??= refused;
                    continue;
                }
                const snaps = pathSnaps(ep, index, path);
                const broken = brokenOnWalk(er, path, snaps);
                if (broken) {
                    firstWhy ??= broken;
                    continue;
                }
                kept.push({ path, final: s, key: pathKey(path), snaps });
                any = true;
            }
            if (!any && firstWhy) reasons.set(s, firstWhy);
        }
        why.set(ep.name, reasons);
        const spec: WalkSpec = { entity: ep.name, rules: er, behavior, all: [], paths: new Map(), gap: 1, tail: 0, needs: new Map(), uncaused: new Set() };
        setPaths(spec, kept);
        // reactions and deadlines on the row's own walk
        if (hasOwnObligations(behavior)) {
            const options: Option[] = [];
            const withOptions: PathOption[] = [];
            for (const p of spec.all) {
                const opts = enumerateOptions({ latency, own: { ep, behavior, path: p.path, snaps: p.snaps, index: withOptions.length, final: p.final }, interleavings: [[]] });
                if (!opts.length) {
                    if (!reasons.has(p.final)) reasons.set(p.final, `a reaction or a deadline forces a transition its paths do not take next`);
                    continue;
                }
                withOptions.push(p);
                options.push(...opts);
            }
            setPaths(spec, withOptions);
            spec.options = options;
            spec.restful = new Set(options.filter(o => o.inflight === 0).map(o => o.final));
        }
        walks.set(ep.name, spec);
    }

    // children before parents: a parent may only walk paths its coupled children can follow
    for (const ep of [...order].reverse()) {
        const child = walks.get(ep.name);
        if (!child || !ep.per) continue;
        const parent = byName.get(ep.per.parent);
        if (!parent) continue;
        const pair: PairRules = { parent, child: ep, childRules: rules.get(ep.name), parentRules: rules.get(parent.name) };
        const parentBehavior = causality.behaviors.get(parent.name);
        if (!isCoupled(pair, child.behavior)) continue;
        const readsParentFields = (pair.childRules?.rules ?? []).some(r => r.conjuncts.some(c => c.support === 'parent' && [...c.bindings.values()].some(b => b.role === 'parent' && b.entity === parent.name && b.column !== 'state' && b.column !== 'managed')));
        const spec: ChildSpec = { pair, options: new Map(), readsParentFields, parentBehavior };
        const parentSpec = walks.get(parent.name);
        const parentPaths: PathOption[] = parentSpec ? parentSpec.all : [{ path: [], final: '', key: '', snaps: [{ exists: true, row: {} }] }];
        let total = 0;
        for (const pp of parentPaths) {
            const opts: Option[] = [];
            const J = pp.path.length;
            for (let ci = 0; ci < child.all.length; ci++) {
                const cp = child.all[ci];
                const ils = interleavings(cp.path.length, J, J > 0 ? 1 : 0);
                if (!ils) {
                    conflicts.warning('SYN-W007', `${ep.name} per ${parent.name}: too many ways to interleave their walks to enumerate; what their transitions require of each other is not enforced.`, [`${parent.name}.states`, `${ep.name}.states`]);
                    return { walks, rules, causality };
                }
                const holding = ils.filter(il => interleavingHolds(pair, pp.path, pp.snaps, cp.path, cp.snaps, il));
                if (!holding.length) continue;
                opts.push(...enumerateOptions({ latency, own: { ep, behavior: child.behavior, path: cp.path, snaps: cp.snaps, index: ci, final: cp.final }, parent: { pair, behavior: parentBehavior, path: pp.path, snaps: pp.snaps }, interleavings: holding }));
            }
            total += opts.length;
            spec.options.set(pp.key, opts);
            if (total > MAX_OPTIONS) {
                conflicts.warning('SYN-W007', `${ep.name} per ${parent.name}: too many joint walks to enumerate; what their transitions require of each other is not enforced.`, [`${parent.name}.states`, `${ep.name}.states`]);
                return { walks, rules, causality };
            }
        }
        child.asChild = spec;
        if (!parentSpec) continue;

        // the parent keeps the paths a child can follow; a path that reads the child needs one
        const needs = new Set<string>();
        const childMayBeAbsent = (ep.per.min ?? 0) === 0;
        const keep = parentSpec.all.filter(pp => {
            const reads = needsChild(pair, pp.path);
            if (reads) needs.add(pp.key);
            const opts = spec.options.get(pp.key) ?? [];
            return opts.length > 0 || (childMayBeAbsent && !reads);
        });
        for (const [state, list] of parentSpec.paths) {
            if (list.length && !list.some(pp => keep.includes(pp))) {
                why.get(parent.name)!.set(state, `every path to ${state} needs ${article(ep.name)} ${ep.name} whose walk cannot follow it: ${childNeed(pair, list[0].path) ?? `no ${ep.name} path interleaves with ${list[0].path.map(t => t.to).join(' → ')}`}`);
            }
        }
        // keep the parent's own options pointing at the surviving paths
        if (parentSpec.options) {
            const survivors = new Set(keep);
            const remap = new Map<number, number>();
            parentSpec.all.forEach((pp, i) => {
                if (survivors.has(pp)) remap.set(i, remap.size);
            });
            parentSpec.options = parentSpec.options.filter(o => remap.has(o.path)).map(o => ({ ...o, path: remap.get(o.path)! }));
        }
        setPaths(parentSpec, keep);
        parentSpec.needs.set(ep.name, needs);
        // parent steps a reaction to this child's events issues: prefer paths where a child walk can be their cause
        const reactive = new Set([...(child.behavior?.toParent.values() ?? [])].flat().map(o => o.label));
        if (reactive.size) {
            for (const pp of keep) {
                const steps = pp.path.filter(t => reactive.has(t.on)).length;
                const best = Math.max(0, ...(spec.options.get(pp.key) ?? []).map(o => o.attributed));
                if (best < steps) parentSpec.uncaused.add(pp.key);
            }
        }
        const maxSteps = Math.max(0, ...child.all.map(p => p.path.length));
        parentSpec.gap = Math.max(parentSpec.gap, maxSteps + 2);
        parentSpec.tail = Math.max(parentSpec.tail, maxSteps + 1);
        if (ep.mix && parent.machine) mixConflict(ep, parent, parentSpec, child, spec, conflicts);
    }

    // declared states with no walkable path, and machines with none at all
    for (const ep of order) {
        const spec = walks.get(ep.name);
        if (!spec || !ep.machine) continue;
        const reasons = why.get(ep.name)!;
        const declared = ep.mix ? Object.entries(ep.mix.values).filter(([, v]) => v > 0).map(([s]) => s) : [];
        for (const s of declared) {
            if ((spec.paths.get(s) ?? []).length) continue;
            conflicts.error('SYN-E017', `${ep.name}.${ep.machine.name}: no walk reaches ${s}: ${reasons.get(s) ?? 'its transitions\' preconditions never hold together'}.`, [`outcomes: mix ${ep.name}.${ep.machine.name} { ${s}: ${pct(ep.mix!.values[s])} }`], {
                remedy: `Drop ${s} from the mix, or relax the precondition that blocks it.`,
            });
        }
        if (!ep.mix && walkable.has(ep.name) && !spec.all.length) {
            conflicts.error('SYN-E017', `${ep.name}.${ep.machine.name}: no walk satisfies the preconditions of its transitions.`, [`${ep.name}.states.${ep.machine.name}`], {
                remedy: 'Check the preconditions of the start transitions.',
            });
        }
    }
    // a walked precondition that pins a column an outcome also pins
    for (const ep of order) {
        const er = rules.get(ep.name);
        for (const r of er?.rules ?? []) {
            for (const c of r.conjuncts) {
                if (c.support !== 'pin') continue;
                for (const pin of c.pins ?? []) {
                    const column = pin.segments.join('_');
                    const by = ep.curves.find(x => x.column === column)?.outcome.kind ?? ep.totals.find(x => x.column === column)?.outcome.kind ?? (ep.rollupAsChild && ep.rollupAsChild.childPath.join('_') === column ? 'rollup' : undefined);
                    if (by) {
                        conflicts.error('SYN-E017', `${ep.name}.${pin.segments.join('.')} is set by a ${by} outcome, but "${r.label}" requires ${c.text} of the rows that take it.`, [`${ep.name} "${r.label}" precondition ${r.name}`, `outcomes: ${by} on ${ep.name}.${pin.segments.join('.')}`], {
                            remedy: 'Drop one of the two, or move the outcome to another column.',
                        });
                    }
                }
            }
        }
    }
    return { walks, rules, causality };
}

function hasOwnObligations(b: Behavior | undefined): boolean {
    if (!b) return false;
    return [...b.self.values()].some(l => l.length) || b.deadlines.some(d => d.obligations.length);
}

function isCoupled(pr: PairRules, childBehavior: Behavior | undefined): boolean {
    const childReads = (pr.childRules?.rules ?? []).some(r => r.conjuncts.some(c => c.support === 'parent' && c.parents?.includes(pr.parent.name)));
    const parentReads = (pr.parentRules?.rules ?? []).some(r => r.conjuncts.some(c => c.support === 'child' && c.child === pr.child.name));
    const reacts = !!childBehavior && ([...childBehavior.toParent.values()].some(l => l.length) || [...childBehavior.fromParent.values()].some(l => l.length));
    return childReads || parentReads || reacts;
}

/**
 * A child's declared mix against what its parents' walks allow: each parent end
 * state lets its children end only in some states. Shares that no flow from
 * parent states to child states can carry are refused now, whatever paths the
 * parents take (the check is relaxed to the union over a state's paths, so a
 * pass here can still fail at generation on an unlucky draw of parent paths).
 */
function mixConflict(child: EntityPlan, parent: EntityPlan, parentSpec: WalkSpec, childSpec: WalkSpec, spec: ChildSpec, conflicts: Conflicts): void {
    const parentStates = [...parent.machine!.states.keys()].filter(s => (parentSpec.paths.get(s) ?? []).length);
    const parentShare: Record<string, number> = parent.mix ? { ...parent.mix.values } : Object.fromEntries(parentStates.map(s => [s, 1 / parentStates.length]));
    const allowed = new Map<string, Set<string>>();
    for (const s of parentStates) {
        const set = new Set<string>();
        for (const pp of parentSpec.paths.get(s) ?? []) for (const o of spec.options.get(pp.key) ?? []) set.add(childSpec.all[o.path].final);
        allowed.set(s, set);
    }
    const demand = Object.entries(child.mix!.values).filter(([, v]) => v > 0);
    const short: string[] = [];
    for (const [cs, share] of demand) {
        const from = parentStates.filter(ps => allowed.get(ps)!.has(cs));
        const supply = from.reduce((sum, ps) => sum + (parentShare[ps] ?? 0), 0);
        if (share > supply + 1e-9) short.push(`${cs} (${pct(share)}) only under ${article(parent.name)} ${parent.name} ${from.length ? `that ends ${from.join(' or ')} (${pct(supply)})` : 'that no walk produces'}`);
    }
    // the union bound per state can pass while the shares still cannot be split together: a flow decides
    if (!short.length && !splittable(parentStates.map(ps => [parentShare[ps] ?? 0, allowed.get(ps)!] as const), demand)) {
        short.push(`the shares ${demand.map(([cs, v]) => `${cs} ${pct(v)}`).join(', ')} cannot be split over the ${parent.name} states that allow them`);
    }
    if (short.length) {
        conflicts.error('SYN-E017', `mix ${child.name}.${child.machine!.name}: each ${child.name} can only end where its ${parent.name}'s walk lets it: ${short.join('; ')}.`, [`outcomes: mix ${child.name}.${child.machine!.name}`, parent.mix ? `outcomes: mix ${parent.name}.${parent.machine!.name}` : `uniform mix over the states of ${parent.name}.${parent.machine!.name}`], {
            remedy: `Lower those shares, or raise the ${parent.name} states that allow them.`,
        });
    }
}

function article(word: string): string {
    return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

function pct(x: number): string {
    return `${Math.round(x * 1000) / 10}%`;
}

/** Fractional transportation: can supplies (share, allowed states) meet the demands? Max flow on scaled integers. */
function splittable(supplies: readonly (readonly [number, Set<string>])[], demand: [string, number][]): boolean {
    const S = 1_000_000;
    const states = demand.map(([s]) => s);
    const N = supplies.length + states.length + 2;
    const sink = N - 1;
    const cap = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    supplies.forEach(([share, allowed], i) => {
        cap[0][1 + i] = Math.round(share * S);
        states.forEach((s, j) => {
            if (allowed.has(s)) cap[1 + i][1 + supplies.length + j] = S;
        });
    });
    demand.forEach(([, v], j) => (cap[1 + supplies.length + j][sink] = Math.round(v * S)));
    const need = demand.reduce((sum, [, v]) => sum + Math.round(v * S), 0);
    let total = 0;
    for (;;) {
        const prev = new Array<number>(N).fill(-1);
        prev[0] = 0;
        const queue = [0];
        while (queue.length && prev[sink] < 0) {
            const u = queue.shift()!;
            for (let v = 0; v < N; v++)
                if (prev[v] < 0 && cap[u][v] > 0) {
                    prev[v] = u;
                    queue.push(v);
                }
        }
        if (prev[sink] < 0) break;
        let push = Number.POSITIVE_INFINITY;
        for (let v = sink; v !== 0; v = prev[v]) push = Math.min(push, cap[prev[v]][v]);
        for (let v = sink; v !== 0; v = prev[v]) {
            cap[prev[v]][v] -= push;
            cap[v][prev[v]] += push;
        }
        total += push;
    }
    return total >= need - demand.length;
}

/** The first condition that fails along a path when the walk alone decides it. */
function brokenOnWalk(er: EntityRules | undefined, path: TransitionModel[], snaps: Snap[]): string | undefined {
    if (!er) return undefined;
    const pins = new Map<string, Pin>();
    for (let k = 1; k <= path.length; k++) {
        for (const r of rulesFor(er, path[k - 1])) {
            for (const c of r.conjuncts) {
                if (c.support === 'walk' && !holds(c, { self: k === 1 ? CREATING : snaps[k - 1] })) return `${r.name} (${c.text}) fails on ${path[k - 1].from} → ${path[k - 1].to}`;
                if (c.support === 'pin') {
                    for (const p of c.pins ?? []) {
                        const key = p.segments.join('.');
                        const prev = pins.get(key);
                        if (prev && clash(prev, p)) return `${r.name} (${c.text}) contradicts an earlier step's condition on ${key}`;
                        pins.set(key, p);
                    }
                }
            }
        }
    }
    return undefined;
}

function clash(a: Pin, b: Pin): boolean {
    if (a.kind === 'equal' && b.kind === 'equal') return String(a.values![0]) !== String(b.values![0]);
    if ((a.kind === 'null' && b.kind === 'defined') || (a.kind === 'defined' && b.kind === 'null')) return true;
    return false;
}

function childNeed(pr: PairRules, parentPath: TransitionModel[]): string | undefined {
    for (const t of parentPath) {
        for (const r of rulesFor(pr.parentRules, t)) {
            const c = r.conjuncts.find((x: Conjunct) => x.support === 'child' && x.child === pr.child.name);
            if (c) return `${t.on} requires ${c.text}`;
        }
    }
    return undefined;
}
