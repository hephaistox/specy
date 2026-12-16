/**
 * SHA-256 (FIPS 180-4), dependency-free and synchronous, so the browser and
 * Node write the same digests into a certificate without WebCrypto's promises.
 * A string is hashed as its UTF-8 bytes, encoded a chunk at a time: a table of
 * hundreds of megabytes is never copied whole.
 */

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export class Sha256 {
    private readonly h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    private readonly w = new Uint32Array(64);
    private readonly block = new Uint8Array(64);
    private used = 0;
    private bytes = 0;
    private readonly scratch = new Uint8Array(1 << 16);
    private readonly encoder = new TextEncoder();

    update(data: Uint8Array | string): this {
        if (typeof data !== 'string') return this.bytesIn(data);
        // a quarter of the scratch in UTF-16 units always fits it as UTF-8; a chunk never ends
        // between the two halves of a surrogate pair, which would encode as U+FFFD
        const chunk = this.scratch.length >> 2;
        for (let i = 0; i < data.length; ) {
            let end = Math.min(data.length, i + chunk);
            if (end < data.length && (data.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
            const { written } = this.encoder.encodeInto(data.slice(i, end), this.scratch);
            this.bytesIn(this.scratch.subarray(0, written));
            i = end;
        }
        return this;
    }

    private bytesIn(data: Uint8Array): this {
        this.bytes += data.length;
        let i = 0;
        if (this.used) {
            const take = Math.min(64 - this.used, data.length);
            this.block.set(data.subarray(0, take), this.used);
            this.used += take;
            i = take;
            if (this.used < 64) return this;
            this.compress(this.block, 0);
            this.used = 0;
        }
        for (; i + 64 <= data.length; i += 64) this.compress(data, i);
        if (i < data.length) {
            this.block.set(data.subarray(i), 0);
            this.used = data.length - i;
        }
        return this;
    }

    /** The digest as lower-case hex. The hasher is spent afterwards. */
    hex(): string {
        const bits = this.bytes * 8;
        const pad = new Uint8Array((this.used < 56 ? 56 : 120) - this.used + 8);
        pad[0] = 0x80;
        // the length in bits, big-endian, in the last 8 bytes (exact below 2^53)
        const n = pad.length;
        const hi = Math.floor(bits / 0x100000000);
        const lo = bits >>> 0;
        for (let k = 0; k < 4; k++) {
            pad[n - 1 - k] = (lo >>> (8 * k)) & 0xff;
            pad[n - 5 - k] = (hi >>> (8 * k)) & 0xff;
        }
        this.bytesIn(pad);
        return Array.from(this.h, x => x.toString(16).padStart(8, '0')).join('');
    }

    private compress(b: Uint8Array, at: number): void {
        const w = this.w;
        for (let t = 0; t < 16; t++) {
            const j = at + 4 * t;
            w[t] = (b[j] << 24) | (b[j + 1] << 16) | (b[j + 2] << 8) | b[j + 3];
        }
        for (let t = 16; t < 64; t++) {
            const a = w[t - 15];
            const c = w[t - 2];
            const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
            const s1 = ((c >>> 17) | (c << 15)) ^ ((c >>> 19) | (c << 13)) ^ (c >>> 10);
            w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
        }
        const h = this.h;
        let a = h[0], b2 = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (let t = 0; t < 64; t++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const t2 = (S0 + ((a & b2) ^ (a & c) ^ (b2 & c))) | 0;
            hh = g;
            g = f;
            f = e;
            e = (d + t1) | 0;
            d = c;
            c = b2;
            b2 = a;
            a = (t1 + t2) | 0;
        }
        h[0] += a;
        h[1] += b2;
        h[2] += c;
        h[3] += d;
        h[4] += e;
        h[5] += f;
        h[6] += g;
        h[7] += hh;
    }
}

/** SHA-256 of a string's UTF-8 bytes (what a file written from it holds), or of bytes, as hex. */
export function sha256(data: string | Uint8Array): string {
    return new Sha256().update(data).hex();
}
