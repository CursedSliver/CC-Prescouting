import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getOneSpell, gfdRanges } from '../src/get_one_spell.js';


    test('should have exactly 66 gfd ranges', () => {
        assert.equal(gfdRanges.length, 66, `gfdRanges.length is ${gfdRanges.length}, expected 66`);
        console.log(gfdRanges.join(', '));
    });