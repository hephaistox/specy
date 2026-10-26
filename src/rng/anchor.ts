import { hash128 } from './hash.js';
import { Stream } from './stream.js';

/**
 * Anchored randomness. Instead of one sequential stream, every generation site
 * derives its own stream from `seed ‖ labels`. Adding a column, an outcome or a
 * whole entity therefore leaves every other column byte-identical: schema edits
 * produce minimal data diffs, which is what lets generated fixtures live in git.
 */
export class Anchor {
    readonly seed: string;

    constructor(seed: string | number | undefined) {
        this.seed = seed === undefined ? '0' : String(seed);
    }

    stream(...labels: (string | number)[]): Stream {
        return new Stream(hash128([this.seed, ...labels.map(String)].join('\u001f')));
    }

    child(...labels: (string | number)[]): Anchor {
        return new Anchor([this.seed, ...labels.map(String)].join('\u001f'));
    }
}
