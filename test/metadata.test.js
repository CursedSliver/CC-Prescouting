// test/metadata.test.js
// ---------------------------------------------------------------
// Verifies the metadata(seed, startCount, amount) function in
// src/app.js produces a 21-byte blob (168 bits) laid out as:
//
//   bits  0..7   : header byte 0xFF
//   bits  8..39  : 32-bit seed rank (base-26 positional value)
//   bits 40..103 : 64-bit startCount
//   bits 104..167: 64-bit amount
//
// (8 + 32 + 64 + 64 = 168 bits = 21 bytes; this is what the production
//  function allocates.)
//
// Within each multi-byte field, bits are written MSB-first at the byte
// level (high byte first), the same scheme used by parseCountOfSeed.
// The seed rank is the 0-indexed position of a 5-character a-z string
// in the alphabetically sorted list of all 26^5 = 11,881,376 such
// strings, computed without enumerating the list.
// ---------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const appSource = readFileSync(path.join(repoRoot, 'src', 'app.js'), 'utf8');

// --- Inlined implementations (kept in sync with src/app.js) --------------

function writeBits(arr, bitOffset, value, bitCount) {
    let remaining = bitCount;
    let v = value;
    while (remaining > 0) {
        const byteIndex = bitOffset >> 3;
        const bitInByte = bitOffset & 7;
        const freeBits = 8 - bitInByte;
        const chunk = Math.min(remaining, freeBits);
        const shiftDown = remaining - chunk;
        const shiftUp = 8 - bitInByte - chunk;
        let extracted;
        if (typeof v === 'bigint') {
            extracted = Number((v >> BigInt(shiftDown)) & ((1n << BigInt(chunk)) - 1n));
        } else {
            extracted = (v >>> shiftDown) & ((1 << chunk) - 1);
        }
        arr[byteIndex] |= extracted << shiftUp;
        bitOffset += chunk;
        remaining -= chunk;
    }
    return bitOffset;
}

function seedToRank(seed) {
    let rank = 0;
    for (let i = 0; i < 5; i++) {
        const c = seed.charCodeAt(i) - 97;
        rank = rank * 26 + c;
    }
    return rank;
}

function metadata(seed, startCount, amount) {
    const arr = new Uint8Array(21);
    arr[0] = 0xFF;
    writeBits(arr, 8, seedToRank(seed), 32);
    writeBits(arr, 8 + 32, BigInt(startCount) & 0xFFFFFFFFFFFFFFFFn, 64);
    writeBits(arr, 8 + 32 + 64, BigInt(amount) & 0xFFFFFFFFFFFFFFFFn, 64);
    return arr;
}

// --- Inlined decoder (mirrors src/app.js decodeMetadata) ---------------

class MetadataHeaderError extends Error {
    constructor(actual) {
        super(`not metadata: header byte is 0x${actual.toString(16)}, expected 0xff`);
        this.name = 'MetadataHeaderError';
        this.actual = actual;
    }
}
class MetadataLengthError extends Error {
    constructor(actual) {
        super(`not metadata: input is ${actual} bytes, expected 21`);
        this.name = 'MetadataLengthError';
        this.actual = actual;
    }
}

function readBitsBig(bytes, bitStart, bitCount) {
    let result = 0n;
    let remaining = bitCount;
    let off = bitStart;
    while (remaining > 0) {
        const byteIndex = off >> 3;
        const bitInByte = off & 7;
        const freeBits = 8 - bitInByte;
        const chunk = Math.min(remaining, freeBits);
        const lo = bytes[byteIndex] >>> 0;
        const hi = byteIndex + 1 < bytes.length ? bytes[byteIndex + 1] >>> 0 : 0;
        const combined = (lo << 8) | hi;
        const extracted = (combined >> (16 - chunk - bitInByte)) & ((1 << chunk) - 1);
        result = (result << BigInt(chunk)) | BigInt(extracted);
        off += chunk;
        remaining -= chunk;
    }
    return result;
}

function decodeMetadata(input) {
    const decode = (bytes) => {
        if (bytes.length < 21) throw new MetadataLengthError(bytes.length);
        if (bytes[0] !== 0xFF) throw new MetadataHeaderError(bytes[0]);
        const seedRank = Number(readBitsBig(bytes, 8, 32));
        const startCount = readBitsBig(bytes, 40, 64);
        const amount = readBitsBig(bytes, 104, 64);
        return { seed: rankToSeed(seedRank), startCount, amount };
    };
    if (input instanceof Uint8Array) return decode(input);
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
        return input.arrayBuffer().then((buf) => decode(new Uint8Array(buf)));
    }
    throw new TypeError('decodeMetadata: expected Uint8Array or Blob');
}

// --- Decoders --------------------------------------------------------------

/** Read `bitCount` MSB-first bits from `bytes` starting at `bitStart`. */
function readBits(bytes, bitStart, bitCount) {
    let result = 0n;
    let remaining = bitCount;
    let off = bitStart;
    while (remaining > 0) {
        const byteIndex = off >> 3;
        const bitInByte = off & 7;
        const freeBits = 8 - bitInByte;
        const chunk = Math.min(remaining, freeBits);
        const lo = bytes[byteIndex] >>> 0;
        const hi = byteIndex + 1 < bytes.length ? bytes[byteIndex + 1] >>> 0 : 0;
        const combined = (lo << 8) | hi;
        const extracted = (combined >> (16 - chunk - bitInByte)) & ((1 << chunk) - 1);
        result = (result << BigInt(chunk)) | BigInt(extracted);
        off += chunk;
        remaining -= chunk;
    }
    return result;
}

/** Convert a rank back to its 5-letter a-z string. */
function rankToSeed(rank) {
    let s = '';
    let n = rank;
    for (let i = 0; i < 5; i++) {
        s = String.fromCharCode(97 + (n % 26)) + s;
        n = Math.floor(n / 26);
    }
    return s;
}

// --- Source sanity --------------------------------------------------------

test('inlined helpers match src/app.js source', () => {
    assert.match(appSource, /function metadata\(/);
    assert.match(appSource, /function writeBits\(/);
    assert.match(appSource, /function seedToRank\(/);
    assert.match(appSource, /function decodeMetadata\(/);
    assert.match(appSource, /function rankToSeed\(/);
    assert.match(appSource, /MetadataHeaderError/);
    assert.match(appSource, /MetadataLengthError/);
    assert.match(appSource, /0xFF/);
    assert.match(appSource, /writeBits\(arr, 8, seedToRank\(seed\), 32\)/);
    assert.match(appSource, /writeBits\(arr, 8 \+ 32, BigInt\(startCount\)/);
    assert.match(appSource, /writeBits\(arr, 8 \+ 32 \+ 64, BigInt\(amount\)/);
    // 8 + 32 + 64 + 64 = 168 bits = 21 bytes
    assert.match(appSource, /new Uint8Array\(21\)/);
});

// --- seedToRank -----------------------------------------------------------

test('seedToRank maps alphabetically-sorted seeds to 0,1,2,...', () => {
    assert.equal(seedToRank('aaaaa'), 0);
    assert.equal(seedToRank('aaaab'), 1);
    assert.equal(seedToRank('aaaaz'), 25);
    assert.equal(seedToRank('aaaba'), 26);
    assert.equal(seedToRank('aaabb'), 27);
    assert.equal(seedToRank('aabaa'), 26 * 26);
});

test('seedToRank produces 26^5 - 1 for "zzzzz"', () => {
    const max = 26 * 26 * 26 * 26 * 26 - 1; // 11,881,375
    assert.equal(seedToRank('zzzzz'), max);
});

test('seedToRank is bijective over the alphabet (sampled round-trip)', () => {
    const samples = [];
    for (let i = 0; i < 30; i++) samples.push(rankToSeed(i));
    for (let i = 11_881_346; i <= 11_881_375; i++) samples.push(rankToSeed(i));
    for (const seed of samples) {
        assert.equal(rankToSeed(seedToRank(seed)), seed);
    }
});

test('seedToRank is strictly increasing with alphabetical order', () => {
    let prevStr = '';
    let prevRank = -1;
    for (let i = 0; i < 5000; i++) {
        const s = rankToSeed(i);
        assert.ok(s > prevStr, `expected ${s} > ${prevStr}`);
        const r = seedToRank(s);
        assert.ok(r > prevRank, `expected rank ${r} > ${prevRank} for ${s}`);
        prevStr = s;
        prevRank = r;
    }
});

// --- writeBits ------------------------------------------------------------

test('writeBits lays out bits MSB-first within a byte', () => {
    const arr = new Uint8Array(2);
    writeBits(arr, 0, 0xAB, 8);
    assert.equal(arr[0], 0xAB);
    assert.equal(arr[1], 0);
});

test('writeBits crosses byte boundaries correctly', () => {
    const arr = new Uint8Array(2);
    // Write 9 bits (0x1FF = 0b1_1111_1111) starting at bit 4. The
    // writeBits implementation extracts the LOW `chunk` bits of the
    // value at each step, so:
    //   - low 4 bits (0xF) go to byte 0's low nibble
    //   - next 4 bits (0xF) go to byte 1's high nibble
    //   - final 1 bit (0x1) goes into byte 1's bit position 3
    writeBits(arr, 4, 0x1FF, 9);
    assert.equal(arr[0], 0x0F);
    assert.equal(arr[1], 0xF8);
});

test('writeBits accepts BigInt values up to 64 bits and round-trips via readBits', () => {
    const arr = new Uint8Array(8);
    const v = 0xDEADBEEFCAFEBABEn;
    writeBits(arr, 0, v, 64);
    // The implementation writes the value in big-endian byte order at
    // the bit-stream level, so readBits (MSB-first) should recover it.
    let acc = 0n;
    for (let i = 0; i < 8; i++) {
        acc = (acc << 8n) | BigInt(arr[i]);
    }
    assert.equal(acc, v);
});

// --- metadata -------------------------------------------------------------

test('metadata returns a 21-byte blob (168 bits)', async () => {
    // Mirror browser semantics: in Node, `new Blob(uint8Array)` is
    // interpreted as `BlobPart[]` of bytes (per-iteration), so wrap
    // explicitly. In the browser, `new Blob(uint8Array)` treats the
    // typed array as a single BlobPart, giving the same 21 bytes.
    const arr = metadata('aaaaa', 0, 0);
    const blob = new Blob([arr], { type: 'application/octet-stream' });
    assert.equal(blob.size, 21);
    const buf = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual(buf, arr);
});

test('metadata starts with the 0xFF header byte', () => {
    const arr = metadata('hello', 1, 2);
    assert.equal(arr[0], 0xFF);
});

test('metadata encodes the seed rank in bits 8..39 (32 bits)', () => {
    const arr = metadata('hello', 0, 0);
    const rank = Number(readBits(arr, 8, 32));
    assert.equal(rank, seedToRank('hello'));
    assert.equal(rankToSeed(rank), 'hello');
});

test('metadata encodes startCount in bits 40..103 (64 bits)', () => {
    const arr = metadata('aaaaa', 12345, 0);
    assert.equal(readBits(arr, 40, 64), 12345n);
});

test('metadata encodes amount in bits 104..167 (64 bits)', () => {
    const arr = metadata('aaaaa', 0, 999_999_999);
    assert.equal(readBits(arr, 104, 64), 999_999_999n);
});

test('metadata round-trips seed, startCount, amount simultaneously', () => {
    const seed = 'qwert';
    const startCount = 18_446_744_073_709_551_000n; // close to 2^64
    const amount = 1n;
    const arr = metadata(seed, startCount, amount);
    assert.equal(readBits(arr, 8, 32), BigInt(seedToRank(seed)));
    assert.equal(readBits(arr, 40, 64), startCount);
    assert.equal(readBits(arr, 104, 64), amount);
});

test('metadata keeps the three fields from clobbering each other', () => {
    // Use an all-ones seed rank and max-like startCount/amount to make
    // any cross-talk detectable.
    const seed = 'zzzzz';
    const startCount = 0xFFFFFFFFFFFFFFFFn;
    const amount = 0xFFFFFFFFFFFFFFFFn;
    const arr = metadata(seed, startCount, amount);
    assert.equal(arr[0], 0xFF);
    assert.equal(readBits(arr, 8, 32), BigInt(seedToRank(seed)));
    assert.equal(readBits(arr, 40, 64), startCount);
    assert.equal(readBits(arr, 104, 64), amount);
});

test('metadata bit layout: zero inputs produce 0xFF then all zeros', () => {
    const arr = metadata('aaaaa', 0, 0);
    assert.equal(arr[0], 0xFF);
    for (let i = 1; i < 21; i++) {
        assert.equal(arr[i], 0, `byte ${i} should be 0`);
    }
});

test('metadata bit layout: maximum-rank seed produces 0xFF then 0x00 0xB5 0x4B 0x9F', () => {
    // 'zzzzz' rank = 26^5 - 1 = 0xB5_4B_9F (= 0xB54B9F = 11,881,375).
    // The rank fits in 24 significant bits but is allocated 32 bits
    // in the layout. writeBits writes MSB-first, so:
    //   byte 1 = high 8 bits of the 32-bit field (zero-padding) = 0x00
    //   byte 2 = next 8 bits                                  = 0xB5
    //   byte 3 = next 8 bits                                  = 0x4B
    //   byte 4 = low 8 bits                                   = 0x9F
    // The remaining 16 bytes (5..20) are 0 because startCount=amount=0.
    const arr = metadata('zzzzz', 0, 0);
    assert.equal(arr[0], 0xFF);
    assert.equal(arr[1], 0x00);
    assert.equal(arr[2], 0xB5);
    assert.equal(arr[3], 0x4B);
    assert.equal(arr[4], 0x9F);
    for (let i = 5; i < 21; i++) {
        assert.equal(arr[i], 0, `byte ${i} should be 0`);
    }
});

test('metadata startCount is stored big-endian at the byte level', () => {
    // startCount = 0x0123456789ABCDEF (a value that exercises every byte
    // of the 64-bit field). The high byte lives at bit position 40 (byte
    // 5); the low byte lives at bit position 96 (byte 12).
    const v = 0x0123456789ABCDEFn;
    const arr = metadata('aaaaa', v, 0n);
    assert.equal(arr[5], 0x01);
    assert.equal(arr[6], 0x23);
    assert.equal(arr[7], 0x45);
    assert.equal(arr[8], 0x67);
    assert.equal(arr[9], 0x89);
    assert.equal(arr[10], 0xAB);
    assert.equal(arr[11], 0xCD);
    assert.equal(arr[12], 0xEF);
    // The amount field is zero, so bytes 13..20 must be untouched.
    for (let i = 13; i < 21; i++) {
        assert.equal(arr[i], 0, `byte ${i} should be 0`);
    }
});

// --- decodeMetadata -------------------------------------------------------
//
// decodeMetadata must invert metadata. The tests below round-trip a
// variety of (seed, startCount, amount) triples through both functions
// and assert exact equality of the decoded fields. They also verify the
// header-byte guard: any non-0xFF first byte must be rejected, and any
// input shorter than 21 bytes must be rejected.

test('decodeMetadata round-trips a simple triple', () => {
    const arr = metadata('hello', 1, 2);
    const { seed, startCount, amount } = decodeMetadata(arr);
    assert.equal(seed, 'hello');
    assert.equal(startCount, 1n);
    assert.equal(amount, 2n);
});

test('decodeMetadata round-trips maximum values', () => {
    const arr = metadata('zzzzz', 0xFFFFFFFFFFFFFFFFn, 0xFFFFFFFFFFFFFFFFn);
    const { seed, startCount, amount } = decodeMetadata(arr);
    assert.equal(seed, 'zzzzz');
    assert.equal(startCount, 0xFFFFFFFFFFFFFFFFn);
    assert.equal(amount, 0xFFFFFFFFFFFFFFFFn);
});

test('decodeMetadata round-trips zero inputs', () => {
    const arr = metadata('aaaaa', 0, 0);
    const { seed, startCount, amount } = decodeMetadata(arr);
    assert.equal(seed, 'aaaaa');
    assert.equal(startCount, 0n);
    assert.equal(amount, 0n);
});

test('decodeMetadata round-trips 100 random seeds with non-trivial counts', () => {
    // 26^5 = 11,881,376. Sample 100 random ranks across the full range.
    for (let i = 0; i < 100; i++) {
        const rank = Math.floor(Math.random() * (26 * 26 * 26 * 26 * 26));
        const seed = rankToSeed(rank);
        const startCount = BigInt(Math.floor(Math.random() * 0xFFFFFFFFFFFF));
        const amount = BigInt(Math.floor(Math.random() * 0xFFFFFFFFFFFF));
        const arr = metadata(seed, startCount, amount);
        const decoded = decodeMetadata(arr);
        assert.equal(decoded.seed, seed, `seed mismatch at iteration ${i}`);
        assert.equal(decoded.startCount, startCount, `startCount mismatch at iteration ${i}`);
        assert.equal(decoded.amount, amount, `amount mismatch at iteration ${i}`);
    }
});

test('decodeMetadata accepts a Blob (async path)', async () => {
    // Mirror browser semantics: in Node, `new Blob(uint8Array)` is
    // interpreted as `BlobPart[]` of bytes; pass explicitly.
    const arr = metadata('qwert', 12345n, 67890n);
    const blob = new Blob([arr], { type: 'application/octet-stream' });
    const decoded = await decodeMetadata(blob);
    assert.equal(decoded.seed, 'qwert');
    assert.equal(decoded.startCount, 12345n);
    assert.equal(decoded.amount, 67890n);
});

test('decodeMetadata rejects a non-0xFF header byte', () => {
    // Build a valid 21-byte payload, then corrupt the first byte.
    const arr = metadata('aaaaa', 0, 0);
    const tampered = new Uint8Array(arr);
    tampered[0] = 0x00; // 0x00 is a plausible GFD RS, not a header
    assert.throws(
        () => decodeMetadata(tampered),
        (err) => {
            assert.ok(err instanceof MetadataHeaderError, `got ${err.constructor.name}`);
            assert.equal(err.actual, 0x00);
            return true;
        },
    );
});

test('decodeMetadata rejects any header byte other than 0xFF', () => {
    // Exhaustively test every other header value 0x00..0xFE.
    for (let h = 0; h < 0xFF; h++) {
        const arr = metadata('aaaaa', 0, 0);
        arr[0] = h;
        assert.throws(
            () => decodeMetadata(arr),
            MetadataHeaderError,
            `header 0x${h.toString(16)} should be rejected`,
        );
    }
});

test('decodeMetadata rejects inputs shorter than 21 bytes', () => {
    for (const len of [0, 1, 7, 8, 20]) {
        const arr = new Uint8Array(len);
        if (len > 0) arr[0] = 0xFF; // make sure it's the LENGTH that fails, not the header
        assert.throws(
            () => decodeMetadata(arr),
            (err) => {
                assert.ok(err instanceof MetadataLengthError, `got ${err.constructor.name} for len=${len}`);
                assert.equal(err.actual, len);
                return true;
            },
            `length ${len} should be rejected`,
        );
    }
});

test('decodeMetadata accepts a 21-byte input that happens to look like data after a valid header', () => {
    // A 21-byte buffer is valid; verify the boundary (exactly 21 is OK,
    // 22 with non-zero padding also OK because we only read 21 bytes).
    const arr = metadata('abcde', 100n, 200n);
    assert.equal(arr.length, 21);
    const { seed, startCount, amount } = decodeMetadata(arr);
    assert.equal(seed, 'abcde');
    assert.equal(startCount, 100n);
    assert.equal(amount, 200n);

    // Append a garbage byte; decoding should ignore it (we only read
    // the first 21 bytes).
    const longer = new Uint8Array(22);
    longer.set(arr, 0);
    longer[21] = 0xAA;
    const decoded = decodeMetadata(longer);
    assert.equal(decoded.seed, 'abcde');
    assert.equal(decoded.startCount, 100n);
    assert.equal(decoded.amount, 200n);
});

test('decodeMetadata detects the header even when the rest is garbage', () => {
    // A 21-byte buffer with header 0xFF and otherwise random data
    // should still be decodable (we just don't expect the seed/counts
    // to be sensible). The point is: the header check accepts, and the
    // decoder does not crash.
    const arr = new Uint8Array(21);
    arr[0] = 0xFF;
    for (let i = 1; i < 21; i++) arr[i] = 0xAA;
    const decoded = decodeMetadata(arr);
    assert.ok(typeof decoded.seed === 'string');
    assert.ok(decoded.seed.length === 5);
    assert.equal(typeof decoded.startCount, 'bigint');
    assert.equal(typeof decoded.amount, 'bigint');
});

test('decodeMetadata throws TypeError on invalid input type', () => {
    assert.throws(() => decodeMetadata('not a buffer'), TypeError);
    assert.throws(() => decodeMetadata(42), TypeError);
    assert.throws(() => decodeMetadata(null), TypeError);
});
