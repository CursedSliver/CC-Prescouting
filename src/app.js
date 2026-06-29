import { OriginalRNG, ModuleRef, readyPromise } from './all_randoms.js';
import { getOneSpell, gfdRanges } from './get_one_spell.js';
console.log(gfdRanges.join('\n'));

async function start() {
    await readyPromise;
    initComputeUI();
}

// --------------------------------------------------------------------
// Compute spells UI
// --------------------------------------------------------------------

const SEED_RE = /^[a-z*]{5}$/;
const SEED_RE_NO_WILDCARD = /^[a-z]{5}$/;
const POSITIVE_INT_RE = /^[0-9]+$/;

const BULK_PERMISSION_KEY = 'cc-prescouting.bulkDownloadGranted';
const BULK_PROBE_COUNT = 3;

/**
 * Read the bulk-download permission flag from localStorage. Returns
 * `true` if the user has previously granted permission, `false`
 * otherwise. Any storage failure (private mode, disabled storage,
 * SecurityError) is treated as "not granted" so the page still loads.
 */
function readBulkPermission() {
    try {
        return localStorage.getItem(BULK_PERMISSION_KEY) === '1';
    } catch (e) {
        return false;
    }
}

function writeBulkPermission(granted) {
    try {
        if (granted) localStorage.setItem(BULK_PERMISSION_KEY, '1');
        else localStorage.removeItem(BULK_PERMISSION_KEY);
    } catch (e) {
        // Storage might be unavailable; the in-memory flag still
        // controls this session's behavior, so silently fall through.
    }
}

/**
 * Validate a seed input. The grammar is always "5 chars, a-z", but
 * the `*` wildcard is only accepted when the bulk-download permission
 * has been granted — wildcards imply a bulk run, which would emit
 * many files. Until the user has taught the browser to allow that,
 * wildcards are rejected so the compute path can't accidentally
 * trigger a download burst.
 *
 * Exposed as a factory so tests can exercise both states without
 * touching localStorage.
 */
function makeValidateSeed(wildcardsAllowed) {
    return function validateSeed(raw) {
        if (typeof raw !== 'string') {
            return 'seed must be exactly 5 chars: a-z' + (wildcardsAllowed ? ' or *' : '');
        }
        if (wildcardsAllowed) {
            if (!SEED_RE.test(raw)) {
                return 'seed must be exactly 5 chars: a-z or *';
            }
        } else {
            if (!SEED_RE_NO_WILDCARD.test(raw)) {
                if (raw.includes('*')) {
                    return 'seed wildcard * requires bulk download permission (see section below)';
                }
                return 'seed must be exactly 5 chars: a-z';
            }
        }
        return null;
    };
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
 * `onBatch(buffer, batchIndex, seedStart, seedCount)` is invoked at
 * each interval boundary and once at the end of the run. The callback
 * is responsible for *consuming* `buffer` (e.g. by triggering a
 * download) and then explicitly releasing any Blob / object URL it
 * created from it. To prevent the buffer from being retained by the
 * callback's closure, the local `buffer` variable is nulled before
 * the callback runs; the only way to keep a reference is for the
 * callback to copy the data or stash the reference in a long-lived
 * scope before the function returns. Callers that need the bytes to
 * survive past the callback invocation must either copy them out of
 * the typed array (e.g. `buffer.slice()`) or capture the array in a
 * closure held by the caller itself.
 *
 * If `interval` is 0, no automatic downloads are issued; the entire
 * run is delivered as a single final batch to `onBatch` (and any
 * associated Blob must be released by the caller after use).
 *
 * Returns a Promise<void>. The function does not retain any buffers
 * past the final `onBatch` invocation; once that resolves, the only
 * memory the caller is responsible for is whatever the callback chose
 * to keep.
 */
async function computeAllSeeds(pattern, startCount, amount, interval, onProgress, onBatch) {
    const seeds = expandSeedPattern(pattern);
    const amountNum = Number(amount);
    const total = seeds.length * amountNum;

    // Per-seed size in bytes:
    //   21 (metadata) + ceil(amount * 1.5) for the packed spells,
    //   rounded up to the next whole byte when `amount` is odd.
    const spellsBytesRaw = Math.ceil(amountNum * 1.5);
    const perSeedBytes = 21 + (amountNum % 2 === 1 ? spellsBytesRaw + 1 : spellsBytesRaw);

    const BATCH = 16;
    const MASK_12 = 0xFFF;

    let done = 0;
    onProgress(done, total);

    // Current batch: writes accumulate into a single buffer that is
    // handed off to the caller at the next interval boundary (or at
    // end-of-run). The buffer is freshly allocated for every batch so
    // its size is bounded by `perSeedBytes * max(interval, total)`,
    // and the old buffer is released as soon as the callback returns
    // (we drop our reference on the next line).
    //
    // Each seed's metadata + spells are written at a byte-aligned
    // position within the batch buffer (index `seedsInCurrentBatch *
    // perSeedBytes`), exactly matching the layout of the un-batched
    // output. This preserves the 0x0F odd-amount sentinel and keeps
    // every frame decodable by decodeMetadata() without modification.
    let batchBuffer = null;
    let batchSeedStart = 0;
    let batchIndex = 0;
    let seedsInCurrentBatch = 0;

    function flushBatch() {
        if (batchBuffer === null) return;
        // Hand off the buffer; capture the reference locally so we can
        // null our own binding before the callback runs, preventing
        // accidental retention through the callback's closure.
        const buf = batchBuffer;
        const start = batchSeedStart;
        const count = seedsInCurrentBatch;
        const idx = batchIndex;
        batchBuffer = null;
        batchSeedStart = start + count;
        seedsInCurrentBatch = 0;
        batchIndex = idx + 1;
        onBatch(buf, idx, start, count);
    }

    for (let s = 0; s < seeds.length; s++) {
        const seed = seeds[s];

        // Start a new batch buffer if needed.
        if (batchBuffer === null) {
            const cap = interval > 0
                ? perSeedBytes * Math.min(interval, seeds.length - s)
                : perSeedBytes * (seeds.length - s);
            batchBuffer = new Uint8Array(cap);
            batchSeedStart = s;
        }

        // 1) metadata header (21 bytes), byte-aligned at this seed's
        //    slot within the current batch. Using a byte-aligned offset
        //    (rather than appending to a running bit offset) is what
        //    keeps each frame identical to the un-batched output and
        //    preserves the 0x0F odd-amount sentinel.
        let bitOffset = seedsInCurrentBatch * perSeedBytes * 8;
        bitOffset = writeMetadataInto(batchBuffer, bitOffset, seed, startCount, amount);

        // 2) 12-bit-packed spell values, MSB-first at the byte level.
        for (let i = 0; i < amountNum; i += BATCH) {
            const end = Math.min(i + BATCH, amountNum);
            for (let j = i; j < end; j++) {
                // getOneSpell expects a number; startCount is a BigInt so
                // we add on the BigInt side and convert explicitly.
                const val = getOneSpell(seed, Number(BigInt(startCount) + BigInt(j))) & MASK_12;
                bitOffset = writeBitsInto(batchBuffer, bitOffset, val, 12);
            }
            done += (end - i);
        }

        // 3) If amount is odd, the last spell byte has only its high 4
        //    bits used. Set the low 4 bits to 1 so it becomes trivial
        //    to identify a metadata header when reading the output.
        //    (0000 1111 1111) is technically a valid spell value that
        //    could occur in such a case, which this prevents.
        if (amountNum % 2 === 1) {
            const lastByte = bitOffset >> 3; // the next free byte
            batchBuffer[lastByte] |= 0x0F;
        }
        seedsInCurrentBatch++;

        onProgress(done, total);

        // Flush the current batch if we've hit the interval, or if this
        // is the last seed in the run. `interval <= 0` means "flush
        // only at the end" (a single end-of-run download).
        const hitInterval = interval > 0 && seedsInCurrentBatch >= interval;
        const isLastSeed = s === seeds.length - 1;
        if (hitInterval || isLastSeed) {
            flushBatch();
        }

        // Yield so the browser can paint the updated progress.
        // This is not technically the best for performance but it will do for now.
        await nextTick();
    }
    onProgress(total, total);
}

function addCommas(int) {
    if (int.toString().includes('e')) return int;
    return int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function initComputeUI() {
    const $seed = document.getElementById('seedInput');
    const $start = document.getElementById('startCountInput');
    const $amount = document.getElementById('amountInput');
    const $downloadInterval = document.getElementById('downloadIntervalInput');
    const $error = document.getElementById('fieldError');
    const $button = document.getElementById('computeButton');
    const $progressRow = document.getElementById('progressRow');
    const $progressValue = document.getElementById('progressValue');
    const $downloadRow = document.getElementById('downloadRow');
    const $downloadLink = document.getElementById('downloadLink');
    const $downloadMeta = document.getElementById('downloadMeta');
    const $grantBulkButton = document.getElementById('grantBulkButton');
    const $permissionStatus = document.getElementById('permissionStatus');

    // The seed-validity rule depends on whether the user has taught
    // the browser to allow multi-file downloads. Read the flag from
    // localStorage up front and re-create the validator whenever the
    // permission state flips.
    let wildcardsAllowed = readBulkPermission();
    let validateSeed = makeValidateSeed(wildcardsAllowed);

    function syncPermissionUI() {
        $grantBulkButton.classList.toggle('granted', wildcardsAllowed);
        $grantBulkButton.textContent = wildcardsAllowed
            ? 'You can now bulk download'
            : 'Grant bulk download permission';
        $permissionStatus.classList.toggle('granted', wildcardsAllowed);
        $permissionStatus.textContent = wildcardsAllowed ? 'granted' : 'not granted';
    }
    syncPermissionUI();

    function setError(message) {
        $error.textContent = message ?? '';
        $seed.classList.toggle('invalid', !!validateSeed($seed.value));
        $start.classList.toggle('invalid', !!validatePositiveInt($start.value));
        $amount.classList.toggle('invalid', !!validatePositiveInt($amount.value));
        $downloadInterval.classList.toggle('invalid', !!validatePositiveInt($downloadInterval.value));
    }

    function validateAll() {
        const seedErr = validateSeed($seed.value);
        if (seedErr) return seedErr;
        const startErr = validatePositiveInt($start.value);
        if (startErr) return `startCount ${startErr}`;
        const amountErr = validatePositiveInt($amount.value);
        if (amountErr) return `amount ${amountErr}`;
        const intervalErr = validatePositiveInt($downloadInterval.value);
        if (intervalErr) return `download interval ${intervalErr}`;
        return null;
    }

    function refresh() {
        const err = validateAll();
        setError(err);
        $button.disabled = !!err || $button.dataset.running === 'true';
    }

    [$seed, $start, $amount, $downloadInterval].forEach((el) => {
        el.addEventListener('input', refresh);
    });

    /**
     * Trigger BULK_PROBE_COUNT blank file downloads in a tight
     * synchronous burst. The browser normally shows a confirm bar
     * ("Allow this site to download multiple files?") the *first*
     * time a page tries to do this; after the user accepts once, the
     * grant sticks for the session (and the page persists it across
     * sessions via localStorage so subsequent visits do not
     * re-prompt).
     *
     * Each probe is a 0-byte Blob wired to a transient <a download>,
     * the object URL is revoked immediately, and the Blob is nulled
     * so the underlying memory is released before we move on to the
     * next probe.
     *
     * The burst is split into discrete steps via setTimeout(..., 0)
     * so the browser has a chance to start each download before the
     * next one is queued; some engines coalesce synchronous clicks
     * issued in the same microtask.
     */
    function fireBlankDownload(index) {
        let blob = new Blob([new Uint8Array(0)], { type: 'application/octet-stream' });
        let url = URL.createObjectURL(blob);
        let a = document.createElement('a');
        a.href = url;
        a.download = `permission-${index + 1}.bin`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        url = null;
        blob = null;
        a = null;
    }

    function grantBulkPermission() {
        // Queue each probe on its own macrotask. Issuing three
        // <a>.click() calls in a single synchronous loop risks being
        // coalesced by some browsers' download managers, so we
        // hand each one to setTimeout(..., 0) instead. The delay is
        // a no-op in practice but the dispatch happens in a fresh
        // event-loop turn.
        for (let i = 0; i < BULK_PROBE_COUNT; i++) {
            setTimeout(() => fireBlankDownload(i), 0);
        }
        wildcardsAllowed = true;
        writeBulkPermission(true);
        validateSeed = makeValidateSeed(wildcardsAllowed);
        syncPermissionUI();
        refresh();
    }

    function revokeBulkPermission() {
        wildcardsAllowed = false;
        writeBulkPermission(false);
        validateSeed = makeValidateSeed(wildcardsAllowed);
        syncPermissionUI();
        refresh();
    }

    $grantBulkButton.addEventListener('click', () => {
        if (wildcardsAllowed) {
            revokeBulkPermission();
        } else {
            grantBulkPermission();
        }
    });

    /**
     * Hand `buffer` (containing exactly `seedCount` seed blocks) to the
     * browser as a downloadable .bin file. The buffer is *consumed*
     * synchronously: the Blob is built, wrapped in an object URL,
     * triggered for download via a transient anchor click, the object
     * URL is revoked, and finally the Blob and the input `buffer`
     * reference are nulled so the underlying ArrayBuffer is eligible
     * for collection before we return.
     *
     * For bulk runs, the filename is `spells-<batchIndex>.bin`. For
     * the single-batch case (no wildcards or interval=0) it is
     * `spells.bin`, matching the previous UI behavior.
     *
     * The function is intentionally synchronous with respect to
     * `buffer` ownership: once it returns, the caller is free to
     * allocate a fresh batch.
     */
    function downloadBatch(buffer, seedCount, isBulk) {
        // `let` rather than `const` so we can null the bindings and
        // drop the last references inside this scope, releasing the
        // backing ArrayBuffer as quickly as possible.
        let blob = new Blob([buffer], { type: 'application/octet-stream' });
        let url = URL.createObjectURL(blob);
        let a = document.createElement('a');
        a.href = url;
        a.download = isBulk ? `spells-${batchCounter}.bin` : 'spells.bin';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Release the object URL, the Blob, the anchor, and the input
        // buffer. The browser captures the download target from the
        // URL at click time, so revoking immediately afterwards is
        // safe and is the recommended pattern.
        URL.revokeObjectURL(url);
        url = null;
        blob = null;
        a = null;
        // The caller nulls its own binding in flushBatch; here we just
        // ensure the parameter slot drops the last reference too.
        buffer = null;
    }
    let batchCounter = 0;
    const onBatch = (buffer, batchIndex, seedStart, seedCount) => {
        batchCounter = batchIndex;
        const isBulk = isBulkRun;
        // The buffer is only kept alive through the synchronous
        // `downloadBatch` call. After that, we null the parameter
        // binding so no closure inside the call can keep it alive.
        downloadBatch(buffer, seedCount, isBulk);
        buffer = null;
    };
    let isBulkRun = false;

    $button.addEventListener('click', async () => {
        const err = validateAll();
        if (err) {
            setError(err);
            return;
        }
        const seed = $seed.value;
        const startCount = BigInt($start.value);
        const amount = BigInt($amount.value);
        const downloadInterval = Number($downloadInterval.value);
        isBulkRun = seed.includes('*');
        batchCounter = 0;
        $button.dataset.running = 'true';
        $button.disabled = true;
        $downloadRow.hidden = true;
        if ($downloadLink.href) URL.revokeObjectURL($downloadLink.href);
        $progressRow.hidden = false;
        $progressValue.textContent = `0 / ${expandSeedPattern(seed).length * Number(amount)}`;
        try {
            await computeAllSeeds(
                seed,
                startCount,
                amount,
                isBulkRun ? downloadInterval : 0,
                (done, total) => {
                    $progressValue.textContent = `${addCommas(done)} / ${addCommas(total)} (${(done / total * 100).toFixed(2)}%)`;
                },
                onBatch,
            );
            $downloadMeta.textContent = isBulkRun
                ? `auto-downloaded in batches of ${addCommas(downloadInterval || 'all')}`
                : 'download triggered';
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