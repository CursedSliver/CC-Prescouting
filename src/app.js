import { OriginalRNG, ModuleRef, readyPromise } from './all_randoms.js';
import { getOneSpell, gfdRanges } from './get_one_spell.js';
console.log(gfdRanges)

async function start() {
    await readyPromise;
    initComputeUI();
}

// --------------------------------------------------------------------
// Compute spells UI
// --------------------------------------------------------------------

const SEED_RE = /^[a-z*]{5}$/;
const POSITIVE_INT_RE = /^[0-9]+$/;

function validateSeed(raw) {
    if (typeof raw !== 'string' || !SEED_RE.test(raw)) {
        return 'seed must be exactly 5 chars: a-z or *';
    }
    return null;
}

function validatePositiveInt(raw) {
    if (typeof raw !== 'string' || !POSITIVE_INT_RE.test(raw)) {
        return 'must be a non-negative integer';
    }
    return null;
}

/**
 * Expand a 5-character seed pattern containing `*` wildcards into the
 * alphabetically-ordered list of concrete 5-letter a-z seeds that
 * match it. The fixed (non-`*`) characters must be a-z; wildcards are
 * filled with every letter a..z in alphabetical order.
 *
 * Examples:
 *   "a*aaa" -> ["aaaaa", "abaaa", "acaaa", ..., "azaaa"]   (26 seeds)
 *   "aaaaa" -> ["aaaaa"]                                  (1 seed)
 *   "*****" -> 26^5 = 11,881,376 seeds
 */
function expandSeedPattern(pattern) {
    const fixed = [];
    for (let i = 0; i < 5; i++) {
        const c = pattern[i];
        if (c === '*') continue;
        fixed.push([i, c.charCodeAt(0) - 97]);
    }
    const wildcardCount = 5 - fixed.length;
    const total = Math.pow(26, wildcardCount);
    const seeds = new Array(total);
    for (let n = 0; n < total; n++) {
        const chars = new Array(5);
        for (const [idx, code] of fixed) chars[idx] = String.fromCharCode(97 + code);
        let v = n;
        for (let pos = 4; pos >= 0; pos--) {
            if (chars[pos] === undefined) {
                chars[pos] = String.fromCharCode(97 + (v % 26));
                v = Math.floor(v / 26);
                if (v === 0) break;
            }
        }
        // Fill any remaining wildcards (when n == 0 and we broke early).
        for (let pos = 0; pos < 5; pos++) {
            if (chars[pos] === undefined) chars[pos] = 'a';
        }
        seeds[n] = chars.join('');
    }
    return seeds;
}

/**
 * Yield control to the browser so DOM updates (progress text) can paint.
 * Uses MessageChannel when available — it's faster than setTimeout and
 * is not subject to the 4 ms clamp that delays setTimeout(0) in
 * nested-timer scenarios.
 */
function nextTick() {
    return new Promise((resolve) => {
        if (typeof MessageChannel !== 'undefined') {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => resolve();
            ch.port2.postMessage(0);
        } else {
            setTimeout(resolve, 0);
        }
    });
}

/**
 * Write the low `bitCount` bits of `value` into `out` starting at
 * `bitOffset` (MSB-first at the byte level, same scheme as writeBits).
 * Assumes the destination bytes are already zero-initialized. The
 * caller is responsible for allocating `out` large enough.
 */
function writeBitsInto(out, bitOffset, value, bitCount) {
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
        out[byteIndex] |= extracted << shiftUp;
        bitOffset += chunk;
        remaining -= chunk;
    }
    return bitOffset;
}

/**
 * Write a metadata header (21 bytes) for one (seed, startCount, amount)
 * triple into `out` starting at `bitOffset`. The bit offset must be
 * byte-aligned (a multiple of 8); the caller is responsible for that.
 */
function writeMetadataInto(out, bitOffset, seed, startCount, amount) {
    out[bitOffset >> 3] = 0xFF; // header byte
    bitOffset += 8;
    bitOffset = writeBitsInto(out, bitOffset, seedToRank(seed), 32);
    bitOffset = writeBitsInto(out, bitOffset, BigInt(startCount) & 0xFFFFFFFFFFFFFFFFn, 64);
    bitOffset = writeBitsInto(out, bitOffset, BigInt(amount) & 0xFFFFFFFFFFFFFFFFn, 64);
    return bitOffset;
}

/**
 * Compute spells for every seed matching `pattern`, chunked so the
 * progress display updates between batches. For each expanded seed,
 * prepends a metadata header (21 bytes) and then the 12-bit-packed
 * spell data; if `amount` is odd, the low 4 bits of the final spell
 * byte are zeroed so the next metadata header starts on a fresh byte.
 *
 * `onProgress(done, total)` is called at every batch boundary and once
 * more at completion.
 *
 * Returns a Promise<Uint8Array> containing the full concatenated output.
 */
async function computeAllSeeds(pattern, startCount, amount, onProgress) {
    const seeds = expandSeedPattern(pattern);
    const amountNum = Number(amount);
    const total = seeds.length * amountNum;

    // Per-seed size in bytes:
    //   21 (metadata) + ceil(amount * 1.5) for the packed spells,
    //   rounded up to the next whole byte when `amount` is odd.
    const spellsBytesRaw = Math.ceil(amountNum * 1.5);
    const perSeedBytes = 21 + (amountNum % 2 === 1 ? spellsBytesRaw + 1 : spellsBytesRaw);
    const out = new Uint8Array(perSeedBytes * seeds.length);

    const BATCH = 16;
    const MASK_12 = 0xFFF;

    let done = 0;
    onProgress(done, total);

    for (let s = 0; s < seeds.length; s++) {
        const seed = seeds[s];
        const baseByte = s * perSeedBytes;

        // 1) metadata header (21 bytes), always byte-aligned.
        let bitOffset = baseByte * 8;
        bitOffset = writeMetadataInto(out, bitOffset, seed, startCount, amount);

        // 2) 12-bit-packed spell values, MSB-first at the byte level.
        for (let i = 0; i < amountNum; i += BATCH) {
            const end = Math.min(i + BATCH, amountNum);
            for (let j = i; j < end; j++) {
                // getOneSpell expects a number; startCount is a BigInt so
                // we add on the BigInt side and convert explicitly.
                const val = getOneSpell(seed, Number(BigInt(startCount) + BigInt(j))) & MASK_12;
                bitOffset = writeBitsInto(out, bitOffset, val, 12);
            }
            done += (end - i);
        }
        onProgress(done, total);
        // Yield so the browser can paint the updated progress.
        // This is not technically the best for performance but it will do for now.
        await nextTick();

        // 3) If amount is odd, the last spell byte has only its high 4
        //    bits used. Set the low 4 bits to 1 so it becomes trivial
        //    to identify a metadata header when reading the output.
        //    (0000 1111 1111) is technically a valid spell value that 
        //    could occur in such a case, which this prevents.
        if (amountNum % 2 === 1) {
            const lastByte = bitOffset >> 3; // the next free byte
            out[lastByte] |= 0x0F;
        }
    }
    onProgress(total, total);
    return out;
}

function addCommas(int) {
    if (int.toString().includes('e')) return int;
    return int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function initComputeUI() {
    const $seed = document.getElementById('seedInput');
    const $start = document.getElementById('startCountInput');
    const $amount = document.getElementById('amountInput');
    const $error = document.getElementById('fieldError');
    const $button = document.getElementById('computeButton');
    const $progressRow = document.getElementById('progressRow');
    const $progressValue = document.getElementById('progressValue');
    const $downloadRow = document.getElementById('downloadRow');
    const $downloadLink = document.getElementById('downloadLink');
    const $downloadMeta = document.getElementById('downloadMeta');

    function setError(message) {
        $error.textContent = message ?? '';
        $seed.classList.toggle('invalid', !!validateSeed($seed.value));
        $start.classList.toggle('invalid', !!validatePositiveInt($start.value));
        $amount.classList.toggle('invalid', !!validatePositiveInt($amount.value));
    }

    function validateAll() {
        const seedErr = validateSeed($seed.value);
        if (seedErr) return seedErr;
        const startErr = validatePositiveInt($start.value);
        if (startErr) return `startCount ${startErr}`;
        const amountErr = validatePositiveInt($amount.value);
        if (amountErr) return `amount ${amountErr}`;
        return null;
    }

    function refresh() {
        const err = validateAll();
        setError(err);
        $button.disabled = !!err || $button.dataset.running === 'true';
    }

    [$seed, $start, $amount].forEach((el) => {
        el.addEventListener('input', refresh);
    });

    $button.addEventListener('click', async () => {
        const err = validateAll();
        if (err) {
            setError(err);
            return;
        }
        const seed = $seed.value;
        const startCount = BigInt($start.value);
        const amount = BigInt($amount.value);
        $button.dataset.running = 'true';
        $button.disabled = true;
        $downloadRow.hidden = true;
        if ($downloadLink.href) URL.revokeObjectURL($downloadLink.href);
        $progressRow.hidden = false;
        $progressValue.textContent = `0 / ${expandSeedPattern(seed).length * Number(amount)}`;
        try {
            const buffer = await computeAllSeeds(seed, startCount, amount, (done, total) => {
                $progressValue.textContent = `${addCommas(done)} / ${addCommas(total)} (${(done / total * 100).toFixed(2)}%)`;
            });
            const seedsCount = expandSeedPattern(seed).length;
            const blob = new Blob([buffer], { type: 'application/octet-stream' });
            const url = URL.createObjectURL(blob);
            $downloadLink.href = url;
            $downloadMeta.textContent = `${buffer.byteLength} bytes · ${seedsCount} seed${seedsCount === 1 ? '' : 's'}`;
            $downloadRow.hidden = false;
        } catch (e) {
            setError(`error: ${e?.message ?? e}`);
            console.error(e);
        } finally {
            $button.dataset.running = 'false';
            refresh();
        }
    });

    refresh();
}
function compute(seed, startCount, amount) {
    return new Blob([metadata(seed, startCount, amount), parseCountOfSeed(seed, startCount, amount)]);
}
/**
 * Returns a bit stream containing compressed data about the specified spell sequence.
 * @param {string} seed 
 * @param {number} startCount 
 * @param {number} amount 
 * @returns {Blob} - Compressed data should be read in groups of 12 bits.
 */
function parseCountOfSeed(seed, startCount, amount) {
    const arr = new Uint8Array(Math.ceil(amount * 1.5));
    // Each getOneSpell returns a number whose 12 end bits are used to store various information about the spell.
    let bitOffset = 0;
    const MASK_12 = 0xFFF;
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
    if (amount % 2 === 1) {
        // To make checking for header bytes easy, if the amount is odd, set the last byte to 0xF.
        // (Header bytes are 0xFF, while checks should happen in 12-bit chunks.)
        arr[Math.ceil(amount * 1.5) - 1] |= 0xF;
    }

    return new Blob(arr);
}

/**
 * Write `bitCount` low-order bits of `value` into `arr` starting at
 * `bitOffset` (MSB-first, same scheme as parseCountOfSeed).
 *
 * `value` may be a regular number (<= 32 bits) or a BigInt (arbitrary
 * width). The function always treats `bitCount` as a non-negative
 * integer.
 */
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
        // Extract `chunk` high bits of the remaining value.
        // For regular numbers, use `>>`; for BigInts, use `>>`.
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

/**
 * Compress a 5-character lowercase a-z seed into its 0-indexed rank in
 * the alphabetically sorted list of all such seeds, without enumerating
 * that list. Because every seed has the same fixed length 5 and uses
 * the same alphabet {a..z}, alphabetical order on the strings is
 * equivalent to lexicographic order on the tuple (c0, c1, c2, c3, c4)
 * of character codes, which equals the base-26 positional value:
 *
 *     rank = c0 * 26^4 + c1 * 26^3 + c2 * 26^2 + c3 * 26 + c4
 *
 * Maximum rank: 26^5 - 1 = 11,881,375, which fits in 32 bits.
 */
function seedToRank(seed) {
    let rank = 0;
    for (let i = 0; i < 5; i++) {
        const c = seed.charCodeAt(i) - 97; // 'a' = 97
        rank = rank * 26 + c;
    }
    return rank;
}

function metadata(seed, startCount, amount) {
    // Returns metadata bits about a sequence of spells. Placed before a blob of spells.
    // Metadata always spans 8 (header) + 32 (seed) + 64 (startCount) + 64 (amount) = 168 bits,
    // i.e. 21 bytes.
    const arr = new Uint8Array(21);
    arr[0] = 0xFF; // 1111 1111 will never be a valid GFD RS, so it will always be seen as a header indicator.

    // Seed: 32 bits, base-26 rank of the 5-letter a-z string.
    writeBits(arr, 8, seedToRank(seed), 32);

    // startCount and amount: 64 bits each, low 64 bits of the value
    // (assumed to be < 2^64), written big-endian at the byte level
    // (high byte first) — same MSB-first scheme used by parseCountOfSeed.
    writeBits(arr, 8 + 32, BigInt(startCount) & 0xFFFFFFFFFFFFFFFFn, 64);
    writeBits(arr, 8 + 32 + 64, BigInt(amount) & 0xFFFFFFFFFFFFFFFFn, 64);

    return new Blob(arr);
}

/**
 * Inverse of writeBits: read `bitCount` MSB-first bits from `bytes`
 * starting at `bitStart`, returning them as a BigInt.
 *
 * Returns a BigInt regardless of width so the caller can handle
 * 32-bit seed ranks and 64-bit startCount/amount uniformly.
 */
function readBitsFn(bytes, bitStart, bitCount) {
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

/**
 * Inverse of seedToRank: convert a 0-indexed rank back to a 5-letter
 * a-z string.
 */
function rankToSeed(rank) {
    let s = '';
    let n = rank;
    for (let i = 0; i < 5; i++) {
        s = String.fromCharCode(97 + (n % 26)) + s;
        n = Math.floor(n / 26);
    }
    return s;
}

/** Error thrown when the input does not start with the 0xFF header. */
class MetadataHeaderError extends Error {
    constructor(actual) {
        super(`not metadata: header byte is 0x${actual.toString(16)}, expected 0xff`);
        this.name = 'MetadataHeaderError';
        this.actual = actual;
    }
}

/** Error thrown when the input is shorter than 21 bytes. */
class MetadataLengthError extends Error {
    constructor(actual) {
        super(`not metadata: input is ${actual} bytes, expected 21`);
        this.name = 'MetadataLengthError';
        this.actual = actual;
    }
}

/**
 * Decode a metadata blob back into { seed, startCount, amount }.
 *
 * Accepts either a Uint8Array (synchronous) or a Blob (returns a
 * Promise). The header byte (0xFF) is verified first; if it does not
 * match, throws MetadataHeaderError. If the input is shorter than 21
 * bytes, throws MetadataLengthError.
 *
 * The decoded values are returned as their natural JS types:
 *   - seed: a 5-character a-z string
 *   - startCount, amount: BigInt (preserved up to 2^64 - 1)
 */
function decodeMetadata(input) {
    const decode = (bytes) => {
        if (bytes.length < 21) {
            throw new MetadataLengthError(bytes.length);
        }
        if (bytes[0] !== 0xFF) {
            throw new MetadataHeaderError(bytes[0]);
        }
        const seedRank = Number(readBitsFn(bytes, 8, 32));
        const startCount = readBitsFn(bytes, 40, 64);
        const amount = readBitsFn(bytes, 104, 64);
        return {
            seed: rankToSeed(seedRank),
            startCount,
            amount,
        };
    };

    if (input instanceof Uint8Array) {
        return decode(input);
    }
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
        return input.arrayBuffer().then((buf) => decode(new Uint8Array(buf)));
    }
    throw new TypeError('decodeMetadata: expected Uint8Array or Blob');
}
start();