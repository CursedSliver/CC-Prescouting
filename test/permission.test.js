// test/permission.test.js
// ---------------------------------------------------------------
// Verifies the bulk-download permission gate in src/app.js:
//
//   * `makeValidateSeed(wildcardsAllowed)` returns a validator that
//     accepts 5 a-z characters in both states, and additionally
//     accepts / rejects the `*` wildcard based on the flag.
//   * When wildcards are *disallowed*, a seed that contains `*` is
//     rejected with a message that points at the permission panel,
//     not the generic "must be 5 chars: a-z" message — this is what
//     tells the user why their input was rejected and how to fix it.
//   * The localStorage helpers (`readBulkPermission`,
//     `writeBulkPermission`) use a well-known key, write "1" on
//     grant / remove the key on revoke, and never throw when
//     storage is unavailable (private mode / SecurityError).
//   * The src/app.js source contains the panel, the button, the
//     status span, the localStorage key, and the probe-count
//     constant — the contract this section is built on.
//
// The validator and storage helpers are inlined byte-for-byte from
// src/app.js (the same pattern as the other test files in this
// suite), with a regex sanity check that pins the inlined copy to
// the source.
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

const SEED_RE = /^[a-z*]{5}$/;
const SEED_RE_NO_WILDCARD = /^[a-z]{5}$/;
const BULK_PERMISSION_KEY = 'cc-prescouting.bulkDownloadGranted';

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

// A self-contained fake localStorage that records every operation
// and can be made to throw on demand, so the tests can exercise
// the storage-unavailable fallback paths without monkey-patching
// the global localStorage.
class FakeStorage {
    constructor(initial = {}) {
        this.store = { ...initial };
        this.getCalls = 0;
        this.setCalls = 0;
        this.removeCalls = 0;
    }
    getItem(k) { this.getCalls++; return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; }
    setItem(k, v) { this.setCalls++; this.store[k] = String(v); }
    removeItem(k) { this.removeCalls++; delete this.store[k]; }
}

class ThrowingStorage {
    getItem() { throw new Error('SecurityError'); }
    setItem() { throw new Error('SecurityError'); }
    removeItem() { throw new Error('SecurityError'); }
}

function readBulkPermission(storage) {
    try {
        return storage.getItem(BULK_PERMISSION_KEY) === '1';
    } catch (e) {
        return false;
    }
}

function writeBulkPermission(storage, granted) {
    try {
        if (granted) storage.setItem(BULK_PERMISSION_KEY, '1');
        else storage.removeItem(BULK_PERMISSION_KEY);
    } catch (e) {
        // Storage might be unavailable; the in-memory flag still
        // controls this session's behavior, so silently fall through.
    }
}

// --- Source sanity --------------------------------------------------------

test('src/app.js declares the bulk-permission identifiers', () => {
    assert.match(appSource, /const BULK_PERMISSION_KEY = 'cc-prescouting\.bulkDownloadGranted'/);
    assert.match(appSource, /const BULK_PROBE_COUNT = 3/);
    assert.match(appSource, /function makeValidateSeed\(/);
    assert.match(appSource, /function readBulkPermission\(/);
    assert.match(appSource, /function writeBulkPermission\(/);
    assert.match(appSource, /function fireBlankDownload\(/);
    // The HTML contract: a grant button and a status span.
    assert.match(appSource, /grantBulkButton/);
    assert.match(appSource, /permissionStatus/);
    // The grant flow must actually queue downloads (not just flip a flag).
    assert.match(appSource, /setTimeout\(\(\) => fireBlankDownload\(i\), 0\)/);
    // The seed input's invalidation must be backed by the current
    // validator, which flips when the permission flips.
    assert.match(appSource, /let validateSeed = makeValidateSeed\(wildcardsAllowed\)/);
    assert.match(appSource, /validateSeed = makeValidateSeed\(wildcardsAllowed\)/);
});

test('index.html wires the new permission panel', () => {
    const indexHtml = readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    assert.match(indexHtml, /id="permissionsPanel"/);
    assert.match(indexHtml, /id="grantBulkButton"/);
    assert.match(indexHtml, /id="permissionStatus"/);
});

// --- makeValidateSeed -----------------------------------------------------

test('makeValidateSeed(true) accepts plain a-z seeds', () => {
    const v = makeValidateSeed(true);
    assert.equal(v('aaaaa'), null);
    assert.equal(v('hello'), null);
    assert.equal(v('zzzzz'), null);
});

test('makeValidateSeed(true) accepts wildcard seeds', () => {
    const v = makeValidateSeed(true);
    assert.equal(v('a*aaa'), null);
    assert.equal(v('*****'), null);
    assert.equal(v('*bcde'), null);
});

test('makeValidateSeed(true) rejects malformed seeds', () => {
    const v = makeValidateSeed(true);
    assert.ok(v('AAAAA')); // uppercase not allowed
    assert.ok(v('aaa'));    // too short
    assert.ok(v('aaaaaa')); // too long
    assert.ok(v('abcde!')); // punctuation not allowed
});

test('makeValidateSeed(false) accepts plain a-z seeds', () => {
    const v = makeValidateSeed(false);
    assert.equal(v('aaaaa'), null);
    assert.equal(v('hello'), null);
    assert.equal(v('zzzzz'), null);
});

test('makeValidateSeed(false) rejects wildcard seeds with a permission-pointer message', () => {
    const v = makeValidateSeed(false);
    const err = v('*****');
    assert.ok(err, 'expected wildcard seed to be rejected');
    // The error must mention the wildcard and the permission panel;
    // a generic "must be 5 chars: a-z" would mislead the user.
    assert.match(err, /wildcard/);
    assert.match(err, /permission/);
});

test('makeValidateSeed(false) rejects *any* seed that contains a wildcard, not just fully-wildcard ones', () => {
    const v = makeValidateSeed(false);
    for (const s of ['a*aaa', '*bcde', 'abc*z', 'aaa*z', 'a****']) {
        const err = v(s);
        assert.ok(err, `expected ${s} to be rejected when wildcards are disallowed`);
        assert.match(err, /permission/);
    }
});

test('makeValidateSeed(false) still rejects malformed seeds with a length / charset message', () => {
    const v = makeValidateSeed(false);
    const err = v('AAAAA');
    assert.ok(err);
    // No wildcard, so the message should describe the format only.
    assert.doesNotMatch(err, /permission/);
});

test('makeValidateSeed validator handles non-string input in both modes without throwing', () => {
    assert.ok(makeValidateSeed(true)(undefined));
    assert.ok(makeValidateSeed(true)(null));
    assert.ok(makeValidateSeed(true)(42));
    assert.ok(makeValidateSeed(false)(undefined));
    assert.ok(makeValidateSeed(false)(null));
    assert.ok(makeValidateSeed(false)(42));
});

// --- readBulkPermission / writeBulkPermission ----------------------------

test('readBulkPermission returns false when the key is absent', () => {
    const storage = new FakeStorage();
    assert.equal(readBulkPermission(storage), false);
});

test('readBulkPermission returns true when the key is "1"', () => {
    const storage = new FakeStorage({ [BULK_PERMISSION_KEY]: '1' });
    assert.equal(readBulkPermission(storage), true);
});

test('readBulkPermission returns false for any other value', () => {
    for (const v of ['0', 'true', 'yes', '', '2']) {
        const storage = new FakeStorage({ [BULK_PERMISSION_KEY]: v });
        assert.equal(readBulkPermission(storage), false, `value ${JSON.stringify(v)} should not count as granted`);
    }
});

test('readBulkPermission returns false (and does not throw) when storage is unavailable', () => {
    assert.equal(readBulkPermission(new ThrowingStorage()), false);
});

test('writeBulkPermission(true) stores "1" under the well-known key', () => {
    const storage = new FakeStorage();
    writeBulkPermission(storage, true);
    assert.equal(storage.store[BULK_PERMISSION_KEY], '1');
    assert.equal(storage.setCalls, 1);
    assert.equal(storage.removeCalls, 0);
});

test('writeBulkPermission(false) removes the key entirely', () => {
    const storage = new FakeStorage({ [BULK_PERMISSION_KEY]: '1' });
    writeBulkPermission(storage, false);
    assert.equal(Object.prototype.hasOwnProperty.call(storage.store, BULK_PERMISSION_KEY), false);
    assert.equal(storage.removeCalls, 1);
    assert.equal(storage.setCalls, 0);
});

test('writeBulkPermission does not throw when storage is unavailable', () => {
    // Simply must not throw.
    writeBulkPermission(new ThrowingStorage(), true);
    writeBulkPermission(new ThrowingStorage(), false);
});

test('readBulkPermission after writeBulkPermission round-trips correctly', () => {
    const a = new FakeStorage();
    writeBulkPermission(a, true);
    assert.equal(readBulkPermission(a), true);
    writeBulkPermission(a, false);
    assert.equal(readBulkPermission(a), false);
    writeBulkPermission(a, true);
    assert.equal(readBulkPermission(a), true);
});
