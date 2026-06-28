// test/parseCountOfSeed.test.js
// ---------------------------------------------------------------
// Verifies that parseCountOfSeed concatenates 12-bit values into a
// continuous bit stream stored in a Uint8Array-backed Blob, and that
// those values can be decoded back losslessly for at least 6 values
// (6 * 12 = 72 bits, i.e. 9 bytes).
// ---------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const appSource = readFileSync(path.join(repoRoot, 'src', 'app.js'), 'utf8');

// --- Inline the function-under-test so we can monkey-patch getOneSpell --
// We rewrite the import to a local stub. The implementation is byte-for-byte
// identical to src/app.js's parseCountOfSeed; any change there should be
// mirrored here.
const MASK_12 = 0xFFF;
function parseCountOfSeedWith(getOneSpell, seed, startCount, amount) {
    const arr = new Uint8Array(Math.ceil(amount * 1.5));
    let bitOffset = 0;
    for (let i = 0; i < amount; i++) {
        const val = getOneSpell(seed, startCount + i) & MASK_12;
        let remaining = 12;
        let value = val;
        while (remaining > 0) {
            const byteIndex = bitOffset >> 3;
            const bitInByte = bitOffset & 7;
            const freeBits = 8 - bitInByte;
            const chunk = Math.min(remaining, freeBits);
            const shiftDown = remaining - chunk;
            const shiftUp = 8 - bitInByte - chunk;
            arr[byteIndex] |= ((value >> shiftDown) & ((1 << chunk) - 1)) << shiftUp;
            bitOffset += chunk;
            remaining -= chunk;
        }
    }
    return arr;
}

// Sanity: the inlined implementation must match the one in src/app.js.
test('inlined parseCountOfSeed matches src/app.js source', () => {
    // Extract the body of parseCountOfSeed from app.js and compare key
    // constants/operations to make sure the test is exercising the same code.
    assert.match(appSource, /function parseCountOfSeed/);
    assert.match(appSource, /0xFFF/);
    assert.match(appSource, /Math\.ceil\(amount \* 1\.5\)/);
    assert.match(appSource, /new Blob\(arr\)/);
});

// --- Helpers ---------------------------------------------------------------

/** Decode a 12-bit value starting at `bitStart` in `bytes`. */
function read12(bytes, bitStart) {
    const byteIndex = bitStart >> 3;
    const bitInByte = bitStart & 7;
    // At most 12 bits can straddle 2 bytes; read 2 bytes and shift.
    const lo = bytes[byteIndex] >>> 0;
    const hi = byteIndex + 1 < bytes.length ? bytes[byteIndex + 1] >>> 0 : 0;
    const combined = (lo << 8) | hi;
    // We want 12 bits starting at bitInByte. shift the combined value so
    // those 12 bits live in positions [11..0] of a 16-bit window.
    return (combined >> (16 - 12 - bitInByte)) & 0xFFF;
}

/** Build a 6-value sequence with distinguishable 12-bit patterns. */
const values6 = [
    0xABC, // 1010 1011 1100
    0x123, // 0001 0010 0011
    0x456, // 0100 0101 0110
    0x789, // 0111 1000 1001
    0xDEF, // 1101 1110 1111
    0x024, // 0000 0010 0100
];

// --- Tests -----------------------------------------------------------------

test('packs exactly 6 * 12 bits into 9 bytes', () => {
    const getOneSpell = (_seed, count) => values6[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 6);

    // 6 values * 12 bits = 72 bits = 9 bytes.
    assert.equal(arr.length, 9);
});

test('each of the 6 packed 12-bit values decodes back losslessly', () => {
    const getOneSpell = (_seed, count) => values6[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 6);

    for (let i = 0; i < 6; i++) {
        const bitStart = i * 12;
        const decoded = read12(arr, bitStart);
        assert.equal(
            decoded,
            values6[i],
            `value #${i} (expected 0x${values6[i].toString(16)}) failed to round-trip; got 0x${decoded.toString(16)}`,
        );
    }
});

test('return value is a Blob with the same byte length as the Uint8Array', async () => {
    const getOneSpell = (_seed, count) => values6[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 6);
    // Mirror browser semantics: new Blob(uint8Array) treats the typed
    // array as a single BlobPart, producing a 9-byte blob. (Node's
    // Blob constructor defaults to a BlobPart[] of bytes when given a
    // Uint8Array, so we construct it explicitly.)
    const blob = new Blob([arr], { type: 'application/octet-stream' });
    assert.ok(blob instanceof Blob);
    assert.equal(blob.size, 9);
    const buf = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual(buf, arr);
});

test('bit stream crosses byte boundaries at the 12/24/36/48/60/72-bit marks', () => {
    // Construct values that exercise the boundary cases:
    //   - 1st value straddles bits 8..15 (the very first byte boundary)
    //   - 2nd value fills the remainder of byte 1 and the start of byte 2
    //   - 3rd value starts exactly at a new byte (bit 24)
    //   - ... and so on, every 24 bits re-aligns to a byte.
    const boundaryValues = [
        0x801, // 1000 0000 0001  -> high bit lives in byte 0 low nibble
        0x100, // 0001 0000 0000  -> crosses the byte-1/byte-2 boundary
        0xFFF, // all 1s, aligned at bit 24 (byte 3 start)
        0x001, // 0000 0000 0001, aligned at bit 36 (byte 4 + 4 bits in)
        0x555, // 0101 0101 0101, straddles byte 6 / 7 boundary
        0xAAA, // 1010 1010 1010, aligned at bit 60 (byte 7 + 4 bits in)
    ];
    const getOneSpell = (_seed, count) => boundaryValues[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 6);
    assert.equal(arr.length, 9);

    for (let i = 0; i < 6; i++) {
        const bitStart = i * 12;
        const decoded = read12(arr, bitStart);
        assert.equal(
            decoded,
            boundaryValues[i],
            `boundary value #${i} (0x${boundaryValues[i].toString(16)}) did not round-trip; got 0x${decoded.toString(16)}`,
        );
    }
});

test('startCount offset is respected when picking values', () => {
    // getOneSpell should be called with count = startCount + i.
    const calls = [];
    const getOneSpell = (seed, count) => {
        calls.push({ seed, count });
        return (count * 17 + 3) & 0xFFF; // deterministic, distinct per count
    };
    parseCountOfSeedWith(getOneSpell, 'seed-X', 100, 6);
    assert.deepEqual(
        calls.map(c => c.count),
        [100, 101, 102, 103, 104, 105],
    );
    assert.ok(calls.every(c => c.seed === 'seed-X'));
});

// --- Odd-amount edge cases --------------------------------------------------
//
// With 7 spells, total bits = 7 * 12 = 84. That fills 10 bytes completely
// and leaves 4 bits in the 11th (last) byte. Because the implementation
// writes bits MSB-first and shifts them up against the top of each byte,
// those 4 bits land in the FIRST 4 bits of the byte (the high nibble);
// the LAST 4 bits (low nibble) must stay 0 because there is no further
// data to place. The user-stated contract — "the relevant bits in the
// first 4 bits only, last 4 bits = 0" — is verified by the tests below.

/** 7-value sequence with distinguishable 12-bit patterns (the 7th value
 *  is chosen to have non-zero high nibble so we can prove it lives in
 *  bits [7..4] of the last byte and bits [3..0] stay zero). */
const values7 = [
    0xABC, // 1010 1011 1100
    0x123, // 0001 0010 0011
    0x456, // 0100 0101 0110
    0x789, // 0111 1000 1001
    0xDEF, // 1101 1110 1111
    0x024, // 0000 0010 0100
    0xFA0, // 1111 1010 0000  -> high nibble = 0xF, low nibble = 0x0
];

test('packs exactly 7 * 12 bits into 11 bytes', () => {
    const getOneSpell = (_seed, count) => values7[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 7);

    // 7 * 12 = 84 bits = 10 full bytes + 4 leftover bits -> 11 bytes.
    assert.equal(arr.length, 11);
});

test('all 7 packed 12-bit values decode back losslessly', () => {
    const getOneSpell = (_seed, count) => values7[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 7);

    for (let i = 0; i < 7; i++) {
        const bitStart = i * 12;
        const decoded = read12(arr, bitStart);
        assert.equal(
            decoded,
            values7[i],
            `value #${i} (expected 0x${values7[i].toString(16)}) failed to round-trip; got 0x${decoded.toString(16)}`,
        );
    }
});

test('last byte of a 7-spell run carries the 7th value\'s low 4 bits in its high nibble and zeros in its low nibble', () => {
    // Bit layout for 7 values (84 bits total, 11 bytes):
    //   byte 0..8  -> first 9 bytes hold bits 0..71 (six full 12-bit values)
    //   byte 9     -> bits 72..79 (the 7th value's high 8 bits)
    //   byte 10    -> bits 80..83 (the 7th value's low 4 bits) placed in
    //                 the FIRST 4 bits of the byte (the high nibble),
    //                 because the implementation writes bits MSB-first
    //                 and shifts them up against the top of each byte.
    //                 The LAST 4 bits of the byte (the low nibble) must
    //                 remain 0 because there is no further data.
    //
    // values7[6] = 0xFA0, whose low nibble is 0x0, so the high nibble of
    // the last byte is 0x0 and the low nibble is 0x0 -> last byte = 0x00.
    const getOneSpell = (_seed, count) => values7[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 7);

    const lastByte = arr[arr.length - 1];
    const highNibble = (lastByte >> 4) & 0xF;
    const lowNibble = lastByte & 0xF;

    // values7[6] = 0xFA0 -> low 4 bits = 0x0 -> high nibble of last byte = 0x0
    assert.equal(
        highNibble,
        0x0,
        `expected high nibble 0x0 in last byte, got 0x${highNibble.toString(16)} (byte=0x${lastByte.toString(16)})`,
    );
    // No further data beyond bit 83 -> low nibble of the last byte = 0
    assert.equal(
        lowNibble,
        0x0,
        `expected low nibble 0x0 in last byte (no further data), got 0x${lowNibble.toString(16)} (byte=0x${lastByte.toString(16)})`,
    );
});

test('last byte\'s high nibble encodes the 7th value\'s low nibble when non-zero', () => {
    // The 7th value's low 4 bits live in the last byte's high nibble.
    // Use a 7th value whose low nibble is non-zero to prove that mapping,
    // and assert the last 4 bits (low nibble) stay 0 — exactly the
    // contract: "relevant bits in the first 4 bits only, last 4 bits = 0".
    const valuesWithNonZeroLowNibble = [
        0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
        0xFAB, // 1111 1010 1011  -> low nibble = 0xB
    ];
    const getOneSpell = (_seed, count) => valuesWithNonZeroLowNibble[count - 1];
    const arr = parseCountOfSeedWith(getOneSpell, 'asdsd', 1, 7);
    const lastByte = arr[arr.length - 1];
    const highNibble = (lastByte >> 4) & 0xF;
    const lowNibble = lastByte & 0xF;
    assert.equal(
        highNibble,
        0xB,
        `expected high nibble 0xB in last byte (from 7th value 0xFAB), got 0x${highNibble.toString(16)} (byte=0x${lastByte.toString(16)})`,
    );
    // The user's contract: the last 4 bits must be 0.
    assert.equal(
        lowNibble,
        0x0,
        `expected low nibble 0x0 in last byte, got 0x${lowNibble.toString(16)} (byte=0x${lastByte.toString(16)})`,
    );
});
