/**
 * Vocabulary from Faker, compiled once into files: pack files and word lists a
 * scenario names. Faker is an optional peer dependency and never runs while
 * synthy generates.
 */
import { describe, it, expect } from 'vitest';
import { fakerPack, fakerWords, FakerUnavailable } from '../src/node/faker.js';
import { checkPack } from '../src/vocab/index.js';
import { generate } from '../src/engine/generate.js';
import { ordersDomain, ordersScenario } from './helpers.js';

describe('vocabulary from Faker', () => {
    it('compiles a pack for a locale synthy has none of, extending a built-in one', async () => {
        const pack = await fakerPack('pt-BR', 30);
        expect(() => checkPack(pack)).not.toThrow();
        expect(pack).toMatchObject({ locale: 'pt-BR', extends: 'en-GB', country: 'BR', streets: { format: '{number} {street}' } });
        expect(pack.name).toMatch(/compiled from Faker \d+\.\d+\.\d+; phone shapes are not fiction ranges/);
        expect(pack.people!.firstNames!.length).toBe(30);
        // Latin lorem is left to the parent pack
        expect(pack.words).toBeUndefined();
        // the same seed gives the same file
        expect(await fakerPack('pt-BR', 30)).toEqual(pack);
    });

    it('gives a scenario a pack it names, and only text changes', async () => {
        const pack = await fakerPack('de-AT', 40);
        expect(pack).toMatchObject({ extends: 'de-DE', streets: { format: '{street} {number}' } });
        const s = { ...ordersScenario(), vocabulary: { pack } };
        const ds = generate(ordersDomain(), s);
        const names = ds.tables.find(t => t.name === 'Customer')!.rows.map(r => String(r.name));
        expect(names.every(n => pack.people!.firstNames!.includes(n.split(' ')[0]))).toBe(true);
        const plain = generate(ordersDomain(), ordersScenario());
        const order = (d: typeof ds) => d.tables.find(t => t.name === 'Order')!.rows.map(r => [r.totalAmount_amount, r.placedAt, r.status]);
        expect(order(ds)).toEqual(order(plain));
    });

    it('writes word lists of a Faker method, distinct and seeded', async () => {
        const words = await fakerWords('commerce.productName', 'fr', 12);
        expect(new Set(words).size).toBe(12);
        expect(await fakerWords('commerce.productName', 'fr', 12)).toEqual(words);
        expect(await fakerWords('commerce.productName', 'fr', 12, 2)).not.toEqual(words);
    });

    it('says what it cannot do', async () => {
        await expect(fakerWords('nope.method', 'fr', 3)).rejects.toThrow(FakerUnavailable);
        await expect(fakerWords('number.int', 'fr', 3)).rejects.toThrow(/no text/);
        await expect(fakerPack('xx-YY')).rejects.toThrow(/no locale "xx-YY"/);
    });
});
