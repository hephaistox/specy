/**
 * Every SYN code, explained once: what it means, what usually causes it, what
 * to change, and a before/after in `.synth`. `synthesis explain`, the MCP
 * server's `explain_conflict` and the skills read this table; a test keeps it
 * equal to the codes the planner raises and to the metamodel's Conflicts table.
 */
import type { Conflict } from './conflicts.js';

export interface CodeInfo {
    code: string;
    severity: 'error' | 'warning';
    title: string;
    /** What the code says about the scenario. */
    means: string;
    causes: string[];
    remedies: string[];
    /** A `.synth` fragment against examples/orders/orders.domain that raises the code, and one that does not (test/codes.test.ts runs both). */
    example?: { wrong: string; right: string };
    /** The heading of SYNTH-METAMODEL.md that defines the rule. */
    section: string;
}

const e = (code: string, info: Omit<CodeInfo, 'code' | 'severity'>): CodeInfo => ({ code, severity: 'error', ...info });
const w = (code: string, info: Omit<CodeInfo, 'code' | 'severity'>): CodeInfo => ({ code, severity: 'warning', ...info });

const ENTRIES: CodeInfo[] = [
    e('SYN-E001', {
        title: 'unknown entity',
        means: 'A population, outcome or given names something that is not an entity, aggregate or value type of the domain model.',
        causes: ['a typo or a plural ("Orders" for Order)', 'a name from another model than the one domain-source points at', 'an event or command name where an entity is expected'],
        remedies: ['Use the exact PascalCase name declared in the .domain.', 'Check that domain-source names the model you mean.'],
        example: { wrong: 'Orders count 200', right: 'Order count 200' },
        section: 'Population',
    }),
    e('SYN-E002', {
        title: 'two populations for one entity',
        means: 'An entity is sized twice in populations; each row source has exactly one population.',
        causes: ['a count and a per for the same entity', 'the same line pasted twice'],
        remedies: ['Keep one: `count n` for a free-standing entity, `per Parent a..b` for a child.'],
        example: { wrong: 'OrderLine count 600\nOrderLine per Order 1..5', right: 'OrderLine per Order 1..5' },
        section: 'Population',
    }),
    e('SYN-E003', {
        title: 'nothing to point at, or a range the model forbids',
        means: 'A row source needs rows of another one that has no population or given, or a `per` range does not fit the cardinality the domain declares.',
        causes: ['a `per` parent left out of populations', 'a mandatory reference to an entity that is not generated', 'a range wider or narrower than the reference cardinality (the domain says exactly 1, the scenario 0..2)', 'a path whose head is a value type, which has no table of its own'],
        remedies: ['Add a population (or a given) for the parent or the referenced entity.', 'Narrow or widen the `per` range to the cardinality the arithmetic shows.'],
        example: { wrong: 'OrderLine per Order 0..5      // Order.lines is 1..N', right: 'OrderLine per Order 1..5' },
        section: 'Per population',
    }),
    e('SYN-E005', {
        title: 'path does not resolve',
        means: 'A dot-path names a field, value-type member or reference that does not exist along the way.',
        causes: ['a field name that is not on the entity', 'stopping at a value type instead of its member (`totalAmount` for `totalAmount.amount`)'],
        remedies: ['Follow the model: Entity.field, then member names of its value type, down to a primitive or enum.'],
        example: { wrong: 'total Order.total.amount = 50000', right: 'total Order.totalAmount.amount = 50000' },
        section: 'Dot-path',
    }),
    e('SYN-E006', {
        title: 'path of the wrong kind',
        means: "A path crosses a reference where the outcome must pin a column of its own table, or its leaf has the wrong type for its role (a curve on a string, a clock that is not a date), or a second time axis is a field the state machine's walk sets.",
        causes: ['pinning a field of a referenced entity (`Order.customer.status`) instead of declaring the outcome on that entity', 'a curve or total on a non-numeric field', 'a `by` field that is not a date or datetime', 'a second time axis that the walk already sets'],
        remedies: ['Declare the outcome on the entity that owns the column.', 'Use a numeric leaf for curves and totals, a date or datetime for `by` and clocks.', 'Choose a time axis the walk does not set, or the clock itself.'],
        example: { wrong: 'share Order.customer.status { active: 100% }', right: 'share Customer.status { active: 90%  suspended: 6%  closed: 4% }' },
        section: 'Dot-path',
    }),
    e('SYN-E007', {
        title: 'share does not add up',
        means: 'A share names a value its column cannot take, a fraction outside [0, 1], or fractions that do not sum to 1; with `given`, every entry must itself be a split.',
        causes: ['a member that is not in the enum', 'percentages that sum to 99% or 101%', 'mixing split entries and plain entries under `given`'],
        remedies: ['Use the members the remedy lists.', 'Make the fractions sum to exactly 100%; a member left out has share 0.'],
        example: { wrong: 'share Payment.method { creditCard: 60%  paypal: 30% }', right: 'share Payment.method { creditCard: 60%  paypal: 30%  bankTransfer: 10% }' },
        section: 'Share',
    }),
    e('SYN-E008', {
        title: 'mix does not fit the machine',
        means: 'A mix names an entity with no state machine (or not the one named), a state the machine does not declare or cannot reach from [*], a fraction outside [0, 1], or fractions that do not sum to 1.',
        causes: ['a state spelled differently from the machine', 'a state no transition reaches', 'percentages that do not sum to 100%'],
        remedies: ['Use the states the remedy lists; drop unreachable ones.', 'Make the fractions sum to exactly 100%.'],
        example: { wrong: 'mix Order.OrderLifecycle { delivered: 70%  canceled: 30% }', right: 'mix Order.OrderLifecycle { delivered: 70%  cancelled: 30% }' },
        section: 'Mix',
    }),
    e('SYN-E009', {
        title: 'rate or share synthy cannot pin',
        means: "A rate's predicate is unreadable, reads two row sources, combines more than 4096 values, compares an enum without `= member`, or has a fraction outside [0, 1]; or a share or single-atom rate pins a column the state machine drives.",
        causes: ['a predicate over two entities (`Order.status = x and Payment.method = y`)', 'a share or rate on the state column (use a mix)', 'a value that is not a member of the enum'],
        remedies: ['Keep a predicate on one entity: Entity.field = member, Entity.booleanField, combined with and, or, not.', 'Declare a mix for a column the state machine drives.'],
        example: { wrong: 'rate Order.status = cancelled : 10%', right: 'mix Order.OrderLifecycle { cancelled: 10%  delivered: 90% }' },
        section: 'Rate',
    }),
    e('SYN-E010', {
        title: 'periods and timeline disagree',
        means: 'A period key is not written for its period, lies outside the horizon, or as-of precedes the horizon; or a population\'s `since` is not before the horizon\'s end, or applies to a clock an outcome places in periods.',
        causes: ['`2025-1` for `2025-01`, or a quarter key under `per month`', 'a month after the horizon ends (the horizon end is exclusive)', 'as-of before horizon start', '`since` on an entity whose clock a curve or a per-period rate keys'],
        remedies: ['Keys look like 2025-01 (month), 2025-Q1 (quarter), 2025-W03 (week), 2025-01-15 (day), 2025 (year).', 'Extend the horizon or drop the period.'],
        example: { wrong: 'horizon 2025-01-01 .. 2025-04-01\ncurve Order.totalAmount.amount by Order.placedAt per month { 2025-03: 60000  2025-04: 60000 }', right: 'horizon 2025-01-01 .. 2025-05-01\ncurve Order.totalAmount.amount by Order.placedAt per month { 2025-03: 60000  2025-04: 60000 }' },
        section: 'Curve',
    }),
    e('SYN-E011', {
        title: 'a figure out of reach',
        means: "A declared figure cannot be reached with the rows the scenario sizes and the bounds the domain declares, or the outcome sits on a population that cannot carry it (a total, or a curve or per-period rate by the row's own field, on a `per` population).",
        causes: ['n rows each at least min already exceed the total', 'n rows each at most max cannot reach it', 'a period with a value but no rows', 'counts that do not sum to the population count', 'a curve by a child field on a `per` population'],
        remedies: ['Change the figure, the count or the field bounds as the arithmetic shows.', 'Key a curve on a per population by the parent clock (`by Order.placedAt`), or use a rollup.'],
        example: { wrong: 'Product count 60\ntotal Product.rating = 400      // rating is range(1, 5): at most 60 x 5', right: 'Product count 60\ntotal Product.rating = 200' },
        section: 'Curve',
    }),
    e('SYN-E012', {
        title: 'two outcomes on one column or axis',
        means: 'Two outcomes set the same column (a rollup sets its parts too), outcomes on one time axis disagree on the period, an entity has two mixes, or a share is given a column nothing sets before it.',
        causes: ['a curve and a total on the same measure', 'a curve per month and a rate per quarter on the same `by` field', 'a share given a column that is generated later'],
        remedies: ['Keep one outcome per column.', 'Use one period per time axis.', 'Give a share a column that a share, a mix or the walk sets first.'],
        example: { wrong: 'curve Order.totalAmount.amount by Order.placedAt per month { 2025-01: 30000  2025-02: 30000  2025-03: 40000 }\ntotal Order.totalAmount.amount = 100000', right: 'curve Order.totalAmount.amount by Order.placedAt per month { 2025-01: 30000  2025-02: 30000  2025-03: 40000 }' },
        section: 'Outcome',
    }),
    e('SYN-E013', {
        title: 'rollup without per',
        means: "A rollup sums children into their parent, so the child must be generated `per` that parent.",
        causes: ['the child sized with `count`', 'the child declared per another parent'],
        remedies: ['Declare the child `per Parent a..b`.'],
        example: { wrong: 'OrderLine count 600\nrollup Order.totalAmount.amount from OrderLine.total.amount', right: 'OrderLine per Order 1..5\nrollup Order.totalAmount.amount from OrderLine.total.amount' },
        section: 'Rollup',
    }),
    e('SYN-E014', {
        title: 'givens disagree',
        means: 'A row source has two givens; a given supplies a different number of rows than its count population declares; a given entity is declared per a parent; or an outcome sets a column the given supplies (a share, a rate, a curve, a mix on its state).',
        causes: ['a csv and rows for the same entity', 'a count left over after supplying the rows', 'a `per` population kept for rows that are now given', 'an outcome written before the column was supplied by a file'],
        remedies: ['Keep one given per entity; drop the count or make it equal to the rows supplied.', 'Supply the parent key in the given rows instead of a per population.', 'Drop the outcome, or stop supplying the column and let synthy generate it.'],
        example: { wrong: 'Product count 20\nshare Product.available { true: 90% false: 10% }\ngivens {\n    Product rows [ { name: "Lamp", available: true } { name: "Kettle", available: false } ]\n}', right: 'share Product.available { true: 90% false: 10% }\ngivens {\n    Product rows [ { name: "Lamp" } { name: "Kettle" } ]\n}' },
        section: 'Given',
    }),
    e('SYN-E015', {
        title: 'option out of range',
        means: 'An option has a value outside its range or a duration synthy cannot read.',
        causes: ['alpha not positive', 'decimals outside 0..9', 'null-rate outside [0, 1]', 'reaction-latency under one second', 'rejections outside 0..1000', 'a dwell like `4 hours` instead of `4h`'],
        remedies: ['Durations are written 30s, 15m, 4h, 2d, 1w.', 'Keep each option in its documented range.'],
        example: { wrong: 'decimals 12', right: 'decimals 2' },
        section: 'Options',
    }),
    e('SYN-E016', {
        title: 'mandatory reference cycle',
        means: 'Row sources reference each other through mandatory references only, so no table can be generated first.',
        causes: ['A requires B and B requires A in the domain'],
        remedies: ['Make one side optional in the domain model, or give one of them as a given.'],
        section: 'Population',
    }),
    e('SYN-E017', {
        title: "the domain's behaviour and the figures cannot meet",
        means: "Once preconditions, reactions and deadlines are read, a declared figure is impossible: a mix names a state no walk reaches, a child's mix asks for more than its parents' histories allow, or an outcome pins a field of the same row that a walked transition's precondition requires. A precondition that reads another row (Customer.status = active when an order is placed) is not a conflict: synthy only references rows that satisfy it.",
        causes: ['a Payment mix with more refunds than there are cancelled orders', 'a state guarded by a precondition no generated row can meet', 'a share that pins a field a transition requires to hold a specific value'],
        remedies: ["Lower the child's share of that state to what the arithmetic allows, or raise the parent's.", "Drop the outcome on the column the precondition requires; the walk sets it."],
        example: { wrong: 'mix Order.OrderLifecycle { cancelled: 10%  delivered: 90% }\nmix Payment.PaymentLifecycle { refunded: 15%  captured: 85% }', right: 'mix Order.OrderLifecycle { cancelled: 10%  delivered: 90% }\nmix Payment.PaymentLifecycle { refunded: 5%  captured: 95% }' },
        section: "The domain's behaviour in the data",
    }),
    e('SYN-E020', {
        title: 'too big for the browser',
        means: 'The in-browser build stops at 50 000 rows; the scenario would produce more.',
        causes: ['large counts or wide per ranges in the Specy app'],
        remedies: ['Lower the counts, or run the same scenario with the CLI: synthesis generate <scenario> --out <dir>.'],
        section: 'Conflicts',
    }),
    e('SYN-E021', {
        title: 'domain model from an unsupported parser',
        means: 'The parsed model was written by a specy-domain older than 1.1.0, or by an unknown tool, so its invariants cannot be read reliably.',
        causes: ['an old `specy-domain parse` output kept next to the scenario'],
        remedies: ['Re-parse the .domain with specy-domain 1.1.0 or newer, or pass the .domain itself.'],
        section: 'Conflicts',
    }),
    e('SYN-E022', {
        title: 'malformed scenario document',
        means: 'A JSON or YAML scenario has an unknown key, a wrong type, a form .synth cannot write, or YAML outside the core schema.',
        causes: ['a misspelled key (the message suggests the right one)', 'a percentage written as 60 instead of 0.6 or "60%"', 'a YAML anchor or tag'],
        remedies: ['Fix each problem listed; the JSON Schema (synth-scenario.schema.json) describes the document.'],
        section: 'Storage formats',
    }),
    e('SYN-E023', {
        title: 'a given does not fit the model',
        means: 'A row of a given breaks the model: a cell that is not of its column\'s type, a value outside a bound, a length or a pattern, a member the enum does not have, an empty required field or identity, a repeated unique value, a broken invariant, a state the machine does not have, a value that is not a valid instance of its column\'s kind (an IBAN failing mod-97, a SIRET failing Luhn); or the given maps a column that does not exist, or names a file column the file does not have.',
        causes: ['a CSV exported with another decimal separator or date format', 'a header renamed in the file but not in `columns`', 'master data that predates a constraint of the model', 'an entity with a state machine whose state column is not supplied', 'a column whose name calls for a kind (`siret`, `iban`) holding something else'],
        remedies: ['Fix the row the message names (line numbers count the CSV header as line 1).', 'Map the file column with `<path> from "<header>"` in the given\'s block.', 'Supply the state column of an entity that walks a machine, or generate those rows instead.', 'A column that is not the kind its name says: `<Type or path> as text` in the vocabulary turns the kind off.'],
        example: { wrong: 'givens {\n    Product rows [ { name: "Lamp", price: { amount: -3 } } ]\n}', right: 'givens {\n    Product rows [ { name: "Lamp", price: { amount: 12.5 } } ]\n}' },
        section: 'Given',
    }),
    e('SYN-E024', {
        title: 'vocabulary does not fit',
        means: 'The vocabulary names an unknown locale or an unreadable pack; gives a word list to a field that is not text, with a value that breaks the field\'s length or pattern, or with fewer distinct words than a unique field has rows; gives a grammar to a field that is not text or already has a word list, a grammar that is not one (a symbol without rules, a `#symbol#` the grammar does not define, an unknown modifier), without an origin or a symbol for each value of its `by` field; or binds a kind that does not exist, to a target it cannot apply to (an entity alone, a field of another sort, a value type with several candidate fields, a path through a reference), or whose values cannot satisfy the field\'s lengths or pattern.',
        causes: ['a locale written as a country ("France") or with a region synthy has no pack for', 'a list on a number or an enum (enums take their members from the domain)', 'words longer than the field\'s maxLength', 'a grammar whose rule names `#adjective#` while the symbol is `adj`', 'a grammar `by Book.genre` with no symbol for one genre and no origin', 'a misspelled kind (`postal-code` for postcode)', '`Address as postcode` on a value type with several text fields', 'a kind that cannot fit the field: iban on a field of maxLength(10), phone on a field patterned like an IBAN'],
        remedies: ['Use a built-in locale (intl, en, fr, de, es, it, nl, "en-GB", …) or write a pack file and name it with `pack`.', 'Give lists and grammars only to string fields; shape numbers and enums with a distribution.', 'Shorten or filter the words the message lists.', 'Define every symbol a grammar names (built-ins: first, last, city, region, country, word, noun, line, company, number), an origin, or a symbol per value of `by`.', 'Name the field a kind applies to (`Address.zipCode as postcode`), and pick the kind whose values the field can hold; `synthesis explain` lists the kinds in the metamodel\'s Typed values section.'],
        example: { wrong: 'vocabulary {\n    locale klingon\n}', right: 'vocabulary {\n    locale fr\n}' },
        section: 'Vocabulary',
    }),
    e('SYN-E025', {
        title: 'distribution does not fit the field',
        means: 'A distribution rule has a shape the field cannot take (zipf on a decimal, lognormal on an enum or a date), a parameter out of range, a median outside the field\'s bounds, a text field without a word list, an `among` whose values are not the field\'s (a non-member, a number out of bounds, a text against the pattern, weights that do not sum to 1), a second rule for the same field and condition, a `when` that reads what a condition cannot (a field of another entity than the row\'s own, its per parent or the row one declared reference reaches; a reference itself; a path through two references or an inferred key; a derived column; a date or a decimal; a value the field cannot hold; a field inside the very value the rule decides), or a `from` whose source is not a copy: a path that stays on the row, crosses two references, an inferred key or a reference filled after both tables exist (SYN-W008), a collection, a field of another type than the one copied into, the identity, or a reference as the field.',
        causes: ['zipf on a money amount (amounts are decimals: use lognormal)', 'a shape on a date (periods are set with curves and rates)', 'zipf on text that has no word list to rank', '`when OrderLine.productId.category = …` (an inferred key is not a declared reference)', '`when Payment.order.customer.status = …` (two references)', '`Order.totalAmount from Order.customer.shippingAddress` (a Money from an Address)', '`among [ GBP ]` on an enum that has no such member'],
        remedies: ['Shapes: numbers take lognormal or uniform, bounded integers zipf; enums, word-listed text and references take zipf or uniform; dates uniform; enums, booleans, numbers and text take among; any field of the same type as its source takes from.', 'Keep sigma and exponents in (0, 5], and the median within the field\'s bounds.', 'A condition reads one enum, boolean, whole-number or text field of the row itself, of its per parent or of the row one declared reference reaches (`Order.customer.status`), compared with one value.', 'A copy reads through one declared reference of the entity (`Order.shippingAddress from Order.customer.shippingAddress`): the same primitive, value type or enum on both sides.'],
        example: { wrong: 'distributions {\n    Product.price.amount zipf 2\n}', right: 'distributions {\n    Product.price.amount lognormal median 40 sigma 0.6\n    Product.price.amount when Product.rating = 5 lognormal median 120 sigma 0.4\n}' },
        section: 'Distributions',
    }),
    e('SYN-E026', {
        title: 'rules read each other in a cycle',
        means: 'The conditional rules and grammars of one entity read each other in a cycle (a rule on A reads B while a rule on B reads A), so no order exists in which each field is drawn after the fields it reads.',
        causes: ['`A when B = x` together with `B when A = y`', 'a grammar `by B` on a field a rule on B reads'],
        remedies: ['Drop one of the conditions: decide which field comes first, and condition the other on it.'],
        example: { wrong: 'distributions {\n    Order.totalAmount.currency when Order.shippingAddress.country = "GB" among [ "GBP" ]\n    Order.shippingAddress.country when Order.totalAmount.currency = "GBP" among [ "GB" ]\n}', right: 'distributions {\n    Order.totalAmount.currency when Order.shippingAddress.country = "GB" among [ "GBP" ]\n}' },
        section: 'Distributions',
    }),
    e('SYN-E027', {
        title: 'a pin that does not fit the model',
        means: 'A pin names an unknown class, slot or member, gives a value of the wrong kind or not a member of its enum, an identity of the wrong type or one another pin of the class states, a link to an unknown pin or to a class the reference does not accept, a collection (in) that does not hold its class, a history whose consecutive states no transition joins, or instants out of order.',
        causes: ['a typo in a slot or a pin key', 'a history that skips a state', 'a link to a pin of another class'],
        remedies: ['Name a slot, a member or a pin the model and the scenario declare.', 'List every state the instance went through, from the first one its machine reaches from [*].'],
        section: 'Pin',
    }),
    e('SYN-E028', {
        title: 'a pin that contradicts a population or an outcome',
        means: 'A row source has more pins than its count; a pin of a row source generated per an owner is not placed in one (in), or an owner holds more pinned parts than the per range allows; a pin of a projection or of a given row source; or a pin fixes what an outcome sets, which this version of synthy does not plan around.',
        causes: ['Customer count 1 with two customer pins', 'an OrderLine pinned without in', 'a pinned status on an entity with a mix'],
        remedies: ['Count at least the pins.', 'Place the part in its owner: in <pin>.<collection>.', 'Leave the slot to the outcome, or drop the outcome.'],
        section: 'Pin',
    }),
    e('SYN-E029', {
        title: 'a copy that does not resolve or does not hold',
        means: 'A copy names an unknown target or source, a path that does not resolve on the source, a source outside the context the target is sourced from; or it is a projection on a writable entity, a re-entry on a read-only one, a schedule on a synchronous query; or the target also has a population or a given; or two copies would share an identity, or copy each other in a cycle; or a drift is on a field it cannot vary; or, against the model\'s read-only entity, a from other than the source entity it names, or none when it names none, a path other than the one it maps, a field written with its drift alone that it does not map, a schedule when it declares its refresh.',
        causes: ['a read-only entity copied from an entity of another context than its sourced-from', 'a projection also given a count', 'refreshed … on a read-only entity read by synchronous query', 'a copy that restates, differently, what the model\'s sourced-from Context.Entity { … } says'],
        remedies: ['Copy from an entity of the context the read-only entity is sourced from.', 'Drop the population of the projection: its rows are its source\'s.', 'Drop the schedule of a synchronous query: its references point at the source.'],
        section: 'Copy',
    }),
    e('SYN-E030', {
        title: 'a field a language model cannot write',
        means: 'A field declared `infer` is not a leaf: it is not a text field of the entity itself, it is the identity or unique, a rule or another declaration reads what it says, or its prompt reads a value the row does not reach. A language model writes text nothing depends on; it decides no fact.',
        causes: ['`infer` on a field an invariant, a precondition, a derivation or an operation reads', '`infer` on an enum, a number, a date, a reference or a member of a value type', 'a prompt that reads `{a.b.c}` through two references, a collection, or another inferred field', 'a condition, a grammar\'s `by`, a copy or an outcome of the scenario that names the field'],
        remedies: ['Infer a string field no rule reads. A rule may ask whether the field is defined, never what it says.', 'Give a field a rule reads a word list or a grammar: the generator draws it.', 'Read in a prompt a field of the row, of its per parent (`{Parent.field}`), or of the row one declared reference reaches (`{reference.field}`).'],
        section: 'Vocabulary',
    }),
    w('SYN-W001', {
        title: 'invariant or agreement not read',
        means: 'An invariant or agreement uses a form synthy cannot evaluate; it is neither enforced nor checked.',
        causes: ['a function synthy does not know', 'a field that is not on the constrained row'],
        remedies: ['Rewrite it over fields and references of the rows it constrains, if the domain allows.', 'Otherwise, accept that the certificate does not cover it.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W002', {
        title: 'synthetic _at column',
        means: 'An entity has a state machine but no datetime field; a synthetic `_at` column carries the start instant of its walk.',
        causes: ['the model has no creation timestamp on the entity'],
        remedies: ['Add a datetime field to the entity in the domain, or accept the synthetic column.'],
        section: 'Clock',
    }),
    w('SYN-W003', {
        title: 'curve may exceed an alert bound',
        means: 'The measure has an alert-level upper bound; the curve may put some rows above it.',
        causes: ['a curve figure high enough that some rows land above the soft maximum'],
        remedies: ['Lower the figure or raise the count if no row should cross the bound.'],
        section: 'Curve',
    }),
    w('SYN-W004', {
        title: 'default horizon',
        means: 'No horizon is declared; clocks default to the calendar year 2024.',
        causes: ['horizon left out'],
        remedies: ['Declare `horizon 2025-01-01 .. 2025-07-01` so timestamps land where you expect.'],
        section: 'Scenario',
    }),
    w('SYN-W005', {
        title: 'optional reference left empty',
        means: 'An optional reference points at an entity that is not generated; the column stays null.',
        causes: ['the referenced entity has no population'],
        remedies: ['Add a population for the referenced entity if the column should be filled.'],
        section: 'Population',
    }),
    w('SYN-W006', {
        title: 'synthetic _state column',
        means: 'No enum field covers the states of the machine; a synthetic `_state` column carries the final state.',
        causes: ['the model keeps the state implicit'],
        remedies: ['Add an enum field whose members are the states, or accept the synthetic column.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W007', {
        title: 'precondition not decided',
        means: "A transition precondition the walk cannot decide (now() arithmetic, an unknown function, a field generated after the walk, two joined rows at once): it is neither enforced nor checked.",
        causes: ['a precondition on a value synthy generates after the walk', 'a joint walk too large to enumerate'],
        remedies: ['Rewrite the precondition over state and fields the walk knows, if the domain allows; otherwise the certificate does not cover it.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W008', {
        title: 'reference cycle filled afterwards',
        means: 'Two entities reference each other; the optional side is filled once both tables exist, from the row that points back.',
        causes: ['a back-reference in the domain'],
        remedies: ['Nothing to change; this states how the cycle is closed.'],
        section: 'Population',
    }),
    w('SYN-W009', {
        title: 'no population',
        means: 'The scenario declares no population, so nothing is generated.',
        causes: ['a model of value types and enums only', 'populations left empty'],
        remedies: ['Add `populations { Entity count n }`.'],
        section: 'Population',
    }),
    w('SYN-W010', {
        title: 'foreign $schema version',
        means: '$schema names a scenario format version this synthy does not read; it reads the document as its own version.',
        causes: ['a document written by a newer tool'],
        remedies: ['Upgrade synthy, or convert the document with the tool that wrote it.'],
        section: 'Storage formats',
    }),
    w('SYN-W011', {
        title: 'reaction or deadline not carried out',
        means: "A reaction or temporal event synthy does not carry out: its target is not reachable through a `per` or a reference, or its guard or offset reads what the walk cannot decide.",
        causes: ['a reaction across a plain reference', 'an offset computed from a field (`ETA + 5 min`)', 'a recurring event that would drive transitions'],
        remedies: ['Generate the rows it reaches per the row that triggers it, if the scenario allows; otherwise the certificate does not cover it.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W013', {
        title: 'declaration never applies',
        means: 'A distribution rule, a copy (`from`), a word list or a grammar cannot change the data: an outcome sets the column exactly (a share, a rate, a mix, the walk\'s state), a given supplies it, an invariant computes it from other columns, or an outcome fixes its sum and the rule gives a median, fixed values or a copy (only the shape of the split applies). A copy of a value type is owned as soon as one of its columns is. Or `since` is set on an entity without a clock. A copy or a condition through a reference that is empty on a row (an optional reference) leaves that row to the default: no warning.',
        causes: ['a zipf hint on an enum that a share already splits', 'a word list or a grammar on a column the given file supplies', 'a hint on a line price that `total = price × quantity` solves from a summed total', 'an `among` on an amount a curve sums', '`Order.totalAmount from Order.customer.credit` while a curve sums `Order.totalAmount.amount`'],
        remedies: ['Drop the hint, or drop the outcome if the hint says what you mean.', 'For a summed measure, give sigma alone.', 'Shape the column the value is computed from (the order total a line price is split from).', 'Copy into a field no outcome owns.'],
        example: { wrong: 'share Payment.method { creditCard: 60% paypal: 30% bankTransfer: 10% }\ndistributions {\n    Payment.method zipf\n}', right: 'distributions {\n    Payment.method zipf\n}' },
        section: 'Distributions',
    }),
    w('SYN-W014', {
        title: 'given column ignored',
        means: 'A column of a given file matches no field of its entity, by `columns` mapping, path or column name; its values are not used.',
        causes: ['a column the model has no field for (an image URL, an internal code)', 'a header spelled differently from the field and not mapped'],
        remedies: ['Map it with `<path> from "<header>"` if it holds a field, or leave it: the warning only says it is unused.'],
        example: { wrong: 'givens {\n    Product rows [ { name: "Lamp", colour: "red" } ]\n}', right: 'givens {\n    Product rows [ { name: "Lamp" } ]\n}' },
        section: 'Given',
    }),
    w('SYN-W016', {
        title: 'a pattern synthy cannot generate from',
        means: 'A field\'s `pattern(...)` uses syntax outside what synthy generates from and DuckDB reads as JavaScript does (lookahead, lookbehind, backreferences, \\b, \\p{…}, POSIX classes), or is not a regular expression. Its values come from the field\'s kind, drawn again until the pattern matches, or from its name, and may not match; the certificate asks no SQL question about the pattern.',
        causes: ['a password-strength rule written with lookaheads', 'a pattern copied from another regex dialect'],
        remedies: ['Rewrite the pattern with literals, classes, quantifiers, groups and alternation.', 'Bind a kind whose values fit it (`Type as <kind>`), so the generated values are drawn until they match.'],
        section: 'Typed values',
    }),
    w('SYN-W017', {
        title: 'a pattern or a length rules out the kind a name calls for',
        means: 'A value type or a field is named like a kind (`Iban`, `email`, `siret`) but none of that kind\'s values fits its pattern or lengths, so its values follow the pattern, or the field-name heuristics, instead of the kind.',
        causes: ['a maxLength shorter than the kind\'s values (an email in 8 characters)', 'a pattern for another country or format than the kind writes', 'a name that only looks like a kind'],
        remedies: ['Widen the pattern or the lengths if the field does hold that kind.', 'Otherwise nothing to do; bind another kind (`Type as <kind>`) or `as text` to say so.'],
        section: 'Typed values',
    }),
    w('SYN-W015', {
        title: 'enum member without an instance',
        means: 'A given supplies the instances of an `enum X of ValueType` but not one per member; values of the type are drawn from the instances given.',
        causes: ['a reference file older than the enum', 'a member that the data should never use'],
        remedies: ['Add the missing instances, or accept that those members never appear.'],
        section: 'Given',
    }),
    w('SYN-W018', {
        title: 'a pin that breaks a rule',
        means: 'A pin states a value that breaks a constraint or an invariant of the model (a bound, a length, a pattern, a required slot left empty, uniqueness). The pin is kept as stated, and the generation\'s check of that rule shows it broken: a story may be about a broken rule.',
        causes: ['a story about an order above its cap', 'a deliberately wrong identifier'],
        remedies: ['Nothing, when the story is about that rule; otherwise state a value the model allows.'],
        section: 'Pin',
    }),
    w('SYN-W020', {
        title: "a pin's note and a rule on the same slot",
        means: "A note of a pin states the author's verdict on a slot a rule of the model also checks: the generation keeps both, the note as the author wrote it, the rule as evaluated. They may disagree.",
        causes: ['a note with a path on a pin whose class has a constraint or an invariant on that slot'],
        remedies: ['Drop the note when the evaluated rule says it all; keep it for what no tool can say about the slot.'],
        section: 'Pin',
    }),
    w('SYN-W022', {
        title: 'operations of a second machine not walked',
        means: "An entity declares several state machines. The generator walks the first and carries the others along: each step takes its transition in every machine its operation takes part in. An operation that takes part in another machine only is not walked, so that machine moves only by the operations it shares, and the states its own operations alone reach are never reached.",
        causes: ['a visibility or fulfilment machine moved by operations of its own (publish, hide, pack) beside the lifecycle'],
        remedies: ['Run those operations with the interpreter to see the machine move on its own; or have them take part in the first machine too, when they belong to the lifecycle.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W023', {
        title: 'a slot no operation sets',
        means: "The generation holds the history the generator planned, run through the interpreter: an instance a step creates holds what the model's operations give it. No operation of the model sets this slot, so an instance the history creates holds what its creation gives it: its default, a drawn value labelled a default when it is required, null when it is optional, unless the scenario names the slot, which then keeps its drawn value.",
        causes: ['an optional field no operation assigns (an estimated date, a failure reason)', 'a field the model expects another system to fill'],
        remedies: ['Assign it in the operation that creates or changes the instance, when the model should say where it comes from; or name it in the scenario to keep a drawn value.'],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W021', {
        title: 'a walk breaks a state invariant',
        means: "A transition's operation sets, for certain, a field the state it enters forbids by a rejection-level invariant: the model refuses that step, and the generator, whose walk takes it, writes rows that break the invariant. The generation says so rather than carry it silently.",
        causes: ['an operation that both creates its instance and sets a field its start state requires empty', 'an assignment the state invariant of the target state contradicts'],
        remedies: ["Drop the assignment from the operation on that transition, or the invariant from the state: the model is to agree with itself."],
        section: "The domain's behaviour in the data",
    }),
    w('SYN-W019', {
        title: 'a projection without a schedule',
        means: 'An asynchronous projection has no `refreshed …`: it is copied at each change of its source, with no lag, which its adapter does not do.',
        causes: ['a copy of a read-only entity synced via asynchronous projection, written without refreshed'],
        remedies: ['Give it the schedule its adapter runs on: refreshed daily at 02:00, every 6h.'],
        section: 'Copy',
    }),
    w('SYN-W012', {
        title: 'invariant only checked',
        means: 'A rejection-level invariant the certificate checks as an advisory question but the generator does not enforce (an exists, an aggregate over children, a form the repair does not solve); or an invariant of a value type the generator could not make hold on some values, counted, with the fields that hold them.',
        causes: ['an invariant over a set of rows', 'a value type whose members an outcome, a given or a step pins so that its invariant cannot hold', 'a value-type invariant of a form the generator does not solve'],
        remedies: ['Read its advisory question in the certificate; the data may break it.', 'For a value type: leave a member it may change unpinned, or rewrite the invariant as an equality, a bound or an order between two members.'],
        section: "The domain's behaviour in the data",
    }),
];

export const CODES: Readonly<Record<string, CodeInfo>> = Object.fromEntries(ENTRIES.map(c => [c.code, c]));

/** The catalogue entry for a code, accepting `E017`, `syn-e017` or `SYN-E017`. */
export function codeInfo(code: string): CodeInfo | undefined {
    const m = /^(?:SYN-)?([EW])(\d{1,3})$/i.exec(code.trim());
    if (!m) return undefined;
    return CODES[`SYN-${m[1].toUpperCase()}${m[2].padStart(3, '0')}`];
}

export interface Explanation extends CodeInfo {
    /** The conflict as raised, when one was given. */
    conflict?: Conflict;
}

/** A conflict (or a bare code) with its catalogue entry. */
export function explain(what: string | Conflict): Explanation | undefined {
    const conflict = typeof what === 'string' ? undefined : what;
    const info = codeInfo(typeof what === 'string' ? what : what.code);
    if (!info) return undefined;
    return conflict ? { ...info, conflict } : { ...info };
}

/** The explanation as text, for a terminal or a model. */
export function formatExplanation(x: Explanation): string {
    const lines = [`${x.code} (${x.severity}): ${x.title}`, '', x.means];
    if (x.conflict) {
        lines.push('', `Raised: ${x.conflict.message}`);
        for (const d of x.conflict.declarations) lines.push(`  declared: ${d}`);
        if (x.conflict.arithmetic) lines.push(`  arithmetic: ${x.conflict.arithmetic}`);
        if (x.conflict.remedy) lines.push(`  remedy: ${x.conflict.remedy}`);
    }
    lines.push('', 'Usual causes:', ...x.causes.map(c => `  - ${c}`), '', 'What to change:', ...x.remedies.map(r => `  - ${r}`));
    if (x.example) lines.push('', 'Raises it:', ...x.example.wrong.split('\n').map(l => `    ${l}`), 'Does not:', ...x.example.right.split('\n').map(l => `    ${l}`));
    lines.push('', `Rule: SYNTH-METAMODEL.md, "${x.section}".`);
    return lines.join('\n');
}
