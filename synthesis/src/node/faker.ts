/**
 * Vocabulary from Faker, offline: `synthesis vocab pack --faker` and
 * `synthesis vocab words --faker` compile @faker-js/faker's locale data into the
 * pack files and word lists a scenario names, once, into files that live next
 * to the scenario.
 *
 * Faker never runs while synthy generates: its locale data changes between
 * releases (fixtures in git would drift), it is seeded as a whole (per-value
 * anchoring would need a reseed per value), and it is heavy in a browser
 * bundle. It is an optional peer dependency, loaded only here.
 */
import { createRequire } from 'node:module';
import { BUILT_IN_PACKS, canonicalLocale, checkPack, type Place, type VocabularyPack } from '../vocab/index.js';

/** What the CLI needs of the faker module, typed loosely: synthy does not depend on its types. */
interface FakerModule {
    Faker: new (opts: { locale: unknown[]; seed?: number }) => Record<string, unknown> & { seed(n: number): void };
    allLocales: Record<string, Record<string, unknown> & { metadata?: { title?: string; country?: string; language?: string } }>;
    version?: string;
}

export class FakerUnavailable extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FakerUnavailable';
    }
}

async function loadFaker(): Promise<FakerModule> {
    try {
        const f = (await import('@faker-js/faker' as string)) as unknown as FakerModule;
        let version: string | undefined;
        try {
            version = (createRequire(import.meta.url)('@faker-js/faker/package.json') as { version?: string }).version;
        } catch {
            version = undefined;
        }
        return { ...f, version };
    } catch {
        throw new FakerUnavailable('--faker needs @faker-js/faker next to synthy: npm install --save-dev @faker-js/faker');
    }
}

/** Faker's name of a locale: `pt-BR` → pt_BR, `fr` → fr. */
function fakerLocale(f: FakerModule, locale: string): string {
    const id = locale.replace('-', '_');
    const hit = Object.keys(f.allLocales).find(k => k.toLowerCase() === id.toLowerCase());
    if (!hit || hit === 'base') {
        const near = Object.keys(f.allLocales).filter(k => k.toLowerCase().startsWith(id.slice(0, 2).toLowerCase()));
        throw new FakerUnavailable(`Faker has no locale "${locale}"${near.length ? `; it has ${near.join(', ')}` : ''}.`);
    }
    return hit;
}

function fakerFor(f: FakerModule, locale: string, seed: number) {
    const id = fakerLocale(f, locale);
    const chain = [f.allLocales[id], ...(id.includes('_') && f.allLocales[id.split('_')[0]] ? [f.allLocales[id.split('_')[0]]] : []), f.allLocales.en, f.allLocales.base].filter(Boolean);
    const faker = new f.Faker({ locale: chain });
    faker.seed(seed);
    return { faker, id, meta: f.allLocales[id].metadata ?? {}, defs: f.allLocales[id] };
}

/** `commerce.productName` → the function, or why not. */
function method(faker: Record<string, unknown>, name: string): () => unknown {
    const [ns, fn, ...rest] = name.split('.');
    const module = faker[ns] as Record<string, unknown> | undefined;
    const call = module?.[fn];
    if (rest.length || typeof call !== 'function') throw new FakerUnavailable(`"${name}" is not a Faker method; write it as module.method, e.g. commerce.productName, location.city, company.name, person.jobTitle.`);
    return () => (call as () => unknown).call(module);
}

/** Up to `n` distinct values of a Faker method, trimmed, in the order Faker gave them. */
function distinct(make: () => unknown, n: number): string[] {
    const out = new Set<string>();
    for (let i = 0; i < n * 25 && out.size < n; i++) {
        const v = make();
        if (typeof v !== 'string') throw new FakerUnavailable('The method returns no text: a word list holds text.');
        const t = v.trim();
        if (t) out.add(t);
    }
    return [...out];
}

/** `synthesis vocab words --faker <method>`: one text field's values. */
export async function fakerWords(name: string, locale: string, n: number, seed = 1): Promise<string[]> {
    const f = await loadFaker();
    const { faker } = fakerFor(f, locale, seed);
    return distinct(method(faker, name), n);
}

/** Whether a locale's lorem words are its own language rather than the Latin most locales share with English. */
function ownLorem(f: FakerModule, defs: Record<string, unknown>): boolean {
    const words = (defs.lorem as { word?: string[] } | undefined)?.word ?? [];
    const latin = new Set((f.allLocales.en?.lorem as { word?: string[] } | undefined)?.word ?? []);
    return words.length > 0 && words.filter(w => latin.has(w)).length < words.length / 2;
}

/** A Faker shape (`#` a digit, `!` a digit 2..9) in pack notation (`#` a digit). */
const shape = (s: string) => s.replace(/!/g, '#').replace(/\{\{[^}]+\}\}/g, '');

/**
 * `synthesis vocab pack --faker <locale>`: a pack file for a locale, its lists as
 * long as Faker's (up to `size` each). It extends the built-in pack of its
 * language when there is one, for the lists Faker has no data for.
 *
 * What Faker does not keep, the pack does not pretend to: a city is paired with
 * one of the locale's postcode shapes at random and has no region, and phone
 * shapes are Faker's, not ranges reserved for fiction.
 */
export async function fakerPack(locale: string, size = 400, seed = 1): Promise<VocabularyPack> {
    const f = await loadFaker();
    const { faker, id, meta, defs } = fakerFor(f, locale, seed);
    const person = faker.person as Record<string, () => string>;
    const location = faker.location as Record<string, () => string>;
    const company = faker.company as Record<string, () => string>;
    const lorem = faker.lorem as Record<string, () => string>;
    const country = (meta.country ?? id.split('_')[1] ?? '').toUpperCase();
    const lang = (meta.language ?? id.split('_')[0]).toLowerCase();
    const base = canonicalLocale(`${lang}-${country}`) ?? canonicalLocale(lang);
    const parent = base && !BUILT_IN_PACKS[base].mix ? base : 'en-GB';

    const locDefs = (defs.location ?? {}) as Record<string, unknown>;
    const postcodes = (Array.isArray(locDefs.postcode) ? locDefs.postcode : typeof locDefs.postcode === 'string' ? [locDefs.postcode] : []).map(String).map(shape).filter(s => /#/.test(s));
    const phoneDefs = ((defs.phone_number as { format?: { human?: string[] } } | undefined)?.format?.human ?? []).map(shape);
    const streetAddress = String((locDefs.street_address as { normal?: string } | undefined)?.normal ?? '');
    const numberFirst = streetAddress.indexOf('buildingNumber') >= 0 && streetAddress.indexOf('buildingNumber') < streetAddress.indexOf('street');

    const cities = distinct(() => location.city(), size);
    let k = 0;
    const places: Place[] = cities.map(city => ({ city, ...(postcodes.length ? { postalCode: postcodes[(k++ * 7919) % postcodes.length] } : {}) }));
    const pack: VocabularyPack = {
        locale: locale.replace('_', '-'),
        name: `${meta.title ?? locale} (compiled from Faker${f.version ? ` ${f.version}` : ''}; phone shapes are not fiction ranges)`,
        extends: parent,
        ...(country.length === 2 ? { country } : {}),
        people: { firstNames: distinct(() => person.firstName(), size), lastNames: distinct(() => person.lastName(), size) },
        ...(places.length ? { places } : {}),
        streets: { format: numberFirst || !streetAddress ? '{number} {street}' : '{street} {number}', names: distinct(() => location.street(), size) },
        ...(phoneDefs.length ? { phones: [...new Set(phoneDefs)] } : {}),
        companies: { format: '{name}', names: distinct(() => company.name(), size) },
        // most locales' lorem is Latin, like English's: the parent pack's words read better than that
        ...(ownLorem(f, defs) ? { words: distinct(() => lorem.word(), size) } : {}),
    };
    checkPack(pack);
    return pack;
}
