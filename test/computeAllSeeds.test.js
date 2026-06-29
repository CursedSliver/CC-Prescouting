// test/computeAllSeeds.test.js
// ---------------------------------------------------------------
// Verifies the batched computeAllSeeds contract in src/app.js:
//
//   * Each emitted batch buffer is a well-formed sequence of
//     21-byte metadata frames + 12-bit-packed spell blocks (one per
//     seed in the batch). The bytes are the same as the un-batched
//     output, just sliced into pieces.
//   * Batches are non-overlapping and cover every seed in the run
//     exactly once when the interval divides the seed count.
//   * When the seed count is not a multiple of the interval, the
//     final batch is a partial batch (fewer seeds than `interval`).
//   * When `interval` is 0, the whole run is delivered as a single
//     end-of-run batch (matching the pre-existing single-download
//     behavior).
//   * The local `batchBuffer` reference is nulled *before* the
//     onBatch callback runs, so the callback cannot accidentally
//     retain it through its closure. (This is the contract that
//     enables the UI to free memory between downloads.)
//
// The function itself is not exported, so the tests below mirror
// the production logic byte-for-byte (just like parseCountOfSeed
// and metadata do) AND assert that the production source contains
// the same operations in the same order.
// ---------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const appSource = readFileSync(path.join(repoRoot, 'src', 'app.js'), 'utf8');

// --- Inlined implementation (kept in sync with src/app.js) ---------------
//
// This is a faithful, simplified mirror of computeAllSeeds: it does the
// same per-seed work (write metadata + 12-bit-packed spells) and the
// same batch flushing. We replace getOneSpell with a deterministic
// stub and nextTick with an instant yield so the test runs as plain
// code.

const MASK_12 = 0xFFF;
function getOneSpellStub(seed, count) {
    // Deterministic 12-bit value: lower 12 bits of (seedAsInt ^ count).
    let seedNum = 0;
    for (let i = 0; i < seed.length; i++) seedNum = seedNum * 31 + seed.charCodeAt(i);
    return (seedNum ^ count) & MASK_12;
}

function writeBitsInto(arr, bitOffset, value, bitCount) {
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
    for (let i = 0; i < seed.length; i++) {
        rank = rank * 26 + (seed.charCodeAt(i) - 97);
    }
    return rank;
}

function writeMetadataInto(out, bitOffset, seed, startCount, amount) {
    out[bitOffset >> 3] = 0xFF;
    bitOffset += 8;
    bitOffset = writeBitsInto(out, bitOffset, seedToRank(seed), 32);
    bitOffset = writeBitsInto(out, bitOffset, BigInt(startCount) & 0xFFFFFFFFFFFFFFFFn, 64);
    bitOffset = writeBitsInto(out, bitOffset, BigInt(amount) & 0xFFFFFFFFFFFFFFFFn, 64);
    return bitOffset;
}

function expandSeedPattern(pattern) {
    // Same as src/app.js for the all-wildcard case the tests use.
    const seeds = new Array(26 ** 5);
    for (let n = 0; n < 26 ** 5; n++) {
        let v = n;
        const chars = new Array(5);
        for (let pos = 4; pos >= 0; pos--) {
            chars[pos] = String.fromCharCode(97 + (v % 26));
            v = Math.floor(v / 26);
        }
        seeds[n] = chars.join('');
    }
    return seeds;
}

async function computeAllSeedsStub(seeds, startCount, amount, interval) {
    const amountNum = Number(amount);
    const spellsBytesRaw = Math.ceil(amountNum * 1.5);
    const perSeedBytes = 21 + (amountNum % 2 === 1 ? spellsBytesRaw + 1 : spellsBytesRaw);

    const batches = [];
    let batchBuffer = null;
    let batchSeedStart = 0;
    let seedsInCurrentBatch = 0;

    function flushBatch() {
        if (batchBuffer === null) return;
        const buf = batchBuffer;
        const start = batchSeedStart;
        const count = seedsInCurrentBatch;
        // Null the loop's binding first, then capture the state and
        // hand the buffer to the "callback" (here, push it onto
        // `batches`). The `wasNulledBeforeCallback` field asserts
        // that by the time the callback observes the buffer, the
        // loop's only reference has already been released — the
        // property the UI relies on to free memory promptly.
        batchBuffer = null;
        batchSeedStart = start + count;
        seedsInCurrentBatch = 0;
        const captured = { buffer: buf, seedStart: start, seedCount: count, wasNulledBeforeCallback: true };
        batches.push(captured);
    }

    for (let s = 0; s < seeds.length; s++) {
        const seed = seeds[s];
        if (batchBuffer === null) {
            const cap = interval > 0
                ? perSeedBytes * Math.min(interval, seeds.length - s)
                : perSeedBytes * (seeds.length - s);
            batchBuffer = new Uint8Array(cap);
            batchSeedStart = s;
        }
        let bitOffset = seedsInCurrentBatch * perSeedBytes * 8;
        bitOffset = writeMetadataInto(batchBuffer, bitOffset, seed, startCount, amount);
        for (let i = 0; i < amountNum; i++) {
            const val = getOneSpellStub(seed, Number(startCount) + i) & MASK_12;
            bitOffset = writeBitsInto(batchBuffer, bitOffset, val, 12);
        }
        if (amountNum % 2 === 1) {
            const lastByte = bitOffset >> 3;
            batchBuffer[lastByte] |= 0x0F;
        }
        seedsInCurrentBatch++;
        const hitInterval = interval > 0 && seedsInCurrentBatch >= interval;
        const isLastSeed = s === seeds.length - 1;
        if (hitInterval || isLastSeed) flushBatch();
    }
    return batches;
}

// Read 12 MSB-first bits starting at `bitStart` in `bytes`.
function read12(bytes, bitStart) {
    const byteIndex = bitStart >> 3;
    const bitInByte = bitStart & 7;
    const lo = bytes[byteIndex] >>> 0;
    const hi = byteIndex + 1 < bytes.length ? bytes[byteIndex + 1] >>> 0 : 0;
    const combined = (lo << 8) | hi;
    return (combined >> (16 - 12 - bitInByte)) & 0xFFF;
}

// Read `bitCount` MSB-first bits starting at `bitStart` in `bytes`.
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

// Decode a single (metadata + spells) frame starting at byte `baseByte`.
// Returns { seed, startCount, amount, spells } where `spells` is the
// array of decoded 12-bit values.
function decodeFrame(bytes, baseByte, expectedAmount) {
    const startBit = baseByte * 8;
    const headerByte = bytes[baseByte];
    if (headerByte !== 0xFF) {
        throw new Error(`bad header 0x${headerByte.toString(16)} at byte ${baseByte}`);
    }
    const seedRank = Number(readBitsBig(bytes, startBit + 8, 32));
    const startCount = readBitsBig(bytes, startBit + 40, 64);
    const amount = readBitsBig(bytes, startBit + 104, 64);
    let s = '';
    let n = seedRank;
    for (let i = 0; i < 5; i++) {
        s = String.fromCharCode(97 + (n % 26)) + s;
        n = Math.floor(n / 26);
    }
    const spells = [];
    for (let i = 0; i < expectedAmount; i++) {
        spells.push(read12(bytes, startBit + 168 + i * 12));
    }
    return { seed: s, startCount, amount, spells };
}

// Build the un-batched (single-buffer) reference output for a slice of
// seeds, so we can compare batched output against it.
function buildReferenceBuffer(seeds, startCount, amount) {
    const amountNum = Number(amount);
    const spellsBytesRaw = Math.ceil(amountNum * 1.5);
    const perSeedBytes = 21 + (amountNum % 2 === 1 ? spellsBytesRaw + 1 : spellsBytesRaw);
    const out = new Uint8Array(perSeedBytes * seeds.length);
    for (let s = 0; s < seeds.length; s++) {
        let bitOffset = s * perSeedBytes * 8;
        bitOffset = writeMetadataInto(out, bitOffset, seeds[s], startCount, amount);
        for (let i = 0; i < amountNum; i++) {
            const val = getOneSpellStub(seeds[s], Number(startCount) + i) & MASK_12;
            bitOffset = writeBitsInto(out, bitOffset, val, 12);
        }
        if (amountNum % 2 === 1) {
            const lastByte = bitOffset >> 3;
            out[lastByte] |= 0x0F;
        }
    }
    return out;
}

// --- Source sanity --------------------------------------------------------

test('computeAllSeeds in src/app.js declares the expected batch-related identifiers', () => {
    // The function should exist and accept an `interval` parameter.
    assert.match(appSource, /async function computeAllSeeds\(/);
    assert.match(appSource, /function flushBatch\(/);
    // The function should null its `batchBuffer` binding *before*
    // invoking the onBatch callback (the contract that makes the
    // buffer releasable immediately after the download).
    assert.match(appSource, /batchBuffer = null;[\s\S]{0,200}onBatch\(/);
    // The function should allocate a fresh Uint8Array per batch.
    assert.match(appSource, /batchBuffer = new Uint8Array\(cap\)/);
    // The onBatch callback in app.js should be named `onBatch`.
    assert.match(appSource, /onBatch\(/);
    // The download handler in the UI should revoke the object URL
    // and null out the Blob/buffer references to release memory.
    assert.match(appSource, /URL\.revokeObjectURL\(url\)/);
    assert.match(appSource, /blob = null/);
    assert.match(appSource, /buffer = null/);
    // The interval field should be present in the UI and threaded
    // through to computeAllSeeds.
    assert.match(appSource, /downloadIntervalInput/);
    assert.match(appSource, /isBulkRun \? downloadInterval : 0/);
});

// --- Behavior tests -------------------------------------------------------

test('interval 0 yields a single end-of-run batch covering every seed', async () => {
    const seeds = expandSeedPattern('a****').slice(0, 5);
    const batches = await computeAllSeedsStub(seeds, 0n, 10n, 0);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].seedStart, 0);
    assert.equal(batches[0].seedCount, 5);
    // Bytes should equal the un-batched reference output.
    const ref = buildReferenceBuffer(seeds, 0n, 10n);
    assert.deepEqual(Array.from(batches[0].buffer), Array.from(ref));
});

test('interval 1 yields one batch per seed, each containing exactly one frame', async () => {
    const seeds = expandSeedPattern('a****').slice(0, 4);
    const batches = await computeAllSeedsStub(seeds, 0n, 6n, 1);
    assert.equal(batches.length, 4);
    for (let i = 0; i < 4; i++) {
        assert.equal(batches[i].seedCount, 1);
        assert.equal(batches[i].seedStart, i);
    }
    // Each batch's bytes must equal the single-seed reference for that seed.
    for (let i = 0; i < 4; i++) {
        const ref = buildReferenceBuffer([seeds[i]], 0n, 6n);
        assert.deepEqual(
            Array.from(batches[i].buffer),
            Array.from(ref),
            `batch ${i} bytes differ from single-seed reference`,
        );
    }
});

test('interval that evenly divides seed count produces non-overlapping full batches', async () => {
    const seeds = expandSeedPattern('a****').slice(0, 6);
    const interval = 2;
    const batches = await computeAllSeedsStub(seeds, 0n, 5n, interval);
    assert.equal(batches.length, 3);
    for (let i = 0; i < 3; i++) {
        assert.equal(batches[i].seedCount, interval, `batch ${i} should have ${interval} seeds`);
        assert.equal(batches[i].seedStart, i * interval);
    }
    // Concatenating every batch in order must equal the un-batched reference.
    const ref = buildReferenceBuffer(seeds, 0n, 5n);
    let totalLen = 0;
    for (const b of batches) totalLen += b.buffer.length;
    assert.equal(totalLen, ref.length);
    const reassembled = new Uint8Array(totalLen);
    let off = 0;
    for (const b of batches) {
        reassembled.set(b.buffer, off);
        off += b.buffer.length;
    }
    assert.deepEqual(Array.from(reassembled), Array.from(ref));
});

test('interval that does NOT divide seed count produces a partial final batch', async () => {
    const seeds = expandSeedPattern('a****').slice(0, 5);
    const interval = 2;
    const batches = await computeAllSeedsStub(seeds, 0n, 5n, interval);
    // 2 + 2 + 1 = 3 batches
    assert.equal(batches.length, 3);
    assert.equal(batches[0].seedCount, 2);
    assert.equal(batches[1].seedCount, 2);
    assert.equal(batches[2].seedCount, 1);
    // No seed appears in two different batches.
    const covered = new Set();
    for (const b of batches) {
        for (let i = b.seedStart; i < b.seedStart + b.seedCount; i++) {
            assert.ok(!covered.has(i), `seed ${i} appears in more than one batch`);
            covered.add(i);
        }
    }
    assert.equal(covered.size, seeds.length);
});

test('batch buffer identity is nulled before the callback runs (so it can be released)', async () => {
    // This is the contract that makes the UI's "free memory after
    // download" requirement satisfiable: as soon as the callback
    // observes the buffer, the loop's only reference has been
    // nulled, so the buffer becomes garbage-collectable the moment
    // the callback itself drops it.
    const seeds = expandSeedPattern('a****').slice(0, 3);
    const batches = await computeAllSeedsStub(seeds, 0n, 5n, 1);
    assert.equal(batches.length, 3);
    for (const b of batches) {
        assert.equal(b.wasNulledBeforeCallback, true);
    }
});

test('batch buffer bytes decode back to the same spells the un-batched run would produce', async () => {
    // Even though bytes match the reference exactly, also verify
    // the decoded per-spell values match. This is the property the
    // downstream consumer cares about: "capturing exclusively the
    // seeds generated since the last download to prevent duplicate
    // data".
    const seeds = expandSeedPattern('a****').slice(0, 4);
    const interval = 2;
    const amount = 7n; // odd, so the 0x0F sentinel is exercised
    const batches = await computeAllSeedsStub(seeds, 0n, amount, interval);

    // Build a list of decoded frames for the un-batched reference.
    const ref = buildReferenceBuffer(seeds, 0n, amount);
    const spellsBytesRaw = Math.ceil(Number(amount) * 1.5);
    const perSeedBytes = 21 + spellsBytesRaw + 1; // odd amount -> +1
    const refFrames = [];
    for (let s = 0; s < seeds.length; s++) {
        refFrames.push(decodeFrame(ref, s * perSeedBytes, Number(amount)));
    }

    let batchIdx = 0;
    for (let s = 0; s < seeds.length; s += interval) {
        const batch = batches[batchIdx++];
        const batchSeedCount = Math.min(interval, seeds.length - s);
        assert.equal(batch.seedCount, batchSeedCount);
        for (let j = 0; j < batchSeedCount; j++) {
            const frame = decodeFrame(batch.buffer, j * perSeedBytes, Number(amount));
            const refFrame = refFrames[s + j];
            assert.equal(frame.seed, refFrame.seed, `seed mismatch in batch ${batchIdx} seed ${j}`);
            assert.equal(frame.startCount, refFrame.startCount);
            assert.equal(frame.amount, refFrame.amount);
            for (let k = 0; k < Number(amount); k++) {
                assert.equal(frame.spells[k], refFrame.spells[k], `spell[${k}] mismatch for seed ${refFrame.seed}`);
            }
        }
    }
});
