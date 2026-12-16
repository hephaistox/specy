/**
 * A store-only ZIP writer (no compression, no dependencies), small enough to
 * ship in the browser bundle. Browsers and every unzip tool read it. Entries
 * carry a fixed timestamp by default so the same files give the same bytes:
 * a dataset archive is as reproducible as the dataset.
 */

export interface ZipEntry {
    path: string;
    data: Uint8Array | string;
}

export interface ZipOptions {
    /** Timestamp written on every entry. Defaults to 1980-01-01, the ZIP epoch. */
    date?: Date;
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
    const year = Math.max(1980, d.getUTCFullYear());
    const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
    const date = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
    return { time, date };
}

const encoder = new TextEncoder();

export function zipStore(entries: ZipEntry[], opts: ZipOptions = {}): Uint8Array {
    const { time, date } = dosDateTime(opts.date ?? new Date(Date.UTC(1980, 0, 1)));
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const e of entries) {
        const name = encoder.encode(e.path);
        const data = typeof e.data === 'string' ? encoder.encode(e.data) : e.data;
        const crc = crc32(data);
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true); // version needed
        local.setUint16(6, 0x0800, true); // UTF-8 names
        local.setUint16(8, 0, true); // stored
        local.setUint16(10, time, true);
        local.setUint16(12, date, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, data.length, true);
        local.setUint32(22, data.length, true);
        local.setUint16(26, name.length, true);
        local.setUint16(28, 0, true);
        const central = new DataView(new ArrayBuffer(46));
        central.setUint32(0, 0x02014b50, true);
        central.setUint16(4, 20, true); // made by
        central.setUint16(6, 20, true); // needed
        central.setUint16(8, 0x0800, true);
        central.setUint16(10, 0, true);
        central.setUint16(12, time, true);
        central.setUint16(14, date, true);
        central.setUint32(16, crc, true);
        central.setUint32(20, data.length, true);
        central.setUint32(24, data.length, true);
        central.setUint16(28, name.length, true);
        central.setUint16(30, 0, true); // extra
        central.setUint16(32, 0, true); // comment
        central.setUint16(34, 0, true); // disk
        central.setUint16(36, 0, true); // internal attrs
        central.setUint32(38, 0, true); // external attrs
        central.setUint32(42, offset, true);
        locals.push(new Uint8Array(local.buffer), name, data);
        centrals.push(new Uint8Array(central.buffer), name);
        offset += 30 + name.length + data.length;
    }
    const centralSize = centrals.reduce((n, b) => n + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);
    const total = offset + centralSize + 22;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of [...locals, ...centrals, new Uint8Array(end.buffer)]) {
        out.set(part, pos);
        pos += part.length;
    }
    return out;
}
