import { ModuleRef } from './all_randoms.js';

export const gfdRanges = (() => {
    const set = new Set();
    for (let i = 2; i <= 8; i++) {
        for (let ii = 0; ii < i; ii++) {
            set.add(ii / i);
        }
    }
    const bases = ([0.15, 0.15 * 1.1, 0.15 * 1.01, 0.15 * 1.11]).map(x => [x, x * 0.1, x * 5]).flat(Infinity);
    for (let i in bases) {
        for (let ii = 0; ii < 1; ii += 0.15) {
            const result = bases[i] + ii;
            if (result < 1) {
                set.add(1 - result);
            }
        } 
    }
    const result = Array.from(set).sort((a, b) => a - b).filter(x => x < 1);
    // Filter all ranges less than 5 * EPSILON to eliminte floating point errors
    for (let i = 0; i < result.length; i++) {
        if (i === 0) { continue; }
        if (result[i] - result[i - 1] < 5 * Number.EPSILON) {
            result.splice(i - 1, 1);
            i--;
        }
    }
    return result;
})();
export function getOneSpell(seed, count) {
    ModuleRef.seedrandom(seed+'/'+count);
    const GFDRand = ModuleRef.random();
    let gfdRangeIndex = 0;
    for (gfdRangeIndex; gfdRangeIndex < gfdRanges.length; gfdRangeIndex++) {
        if (GFDRand < gfdRanges[gfdRangeIndex]) {
            break;
        }
    }
    ModuleRef.random(); ModuleRef.random(); // Skip two for GC locations
    const [one, two, three, four, five, six] = [
        ModuleRef.random(), ModuleRef.random(), 
        ModuleRef.random(), ModuleRef.random(),
        ModuleRef.random(), ModuleRef.random()
    ];
    let cf = false;
    let bs = false;
    let ef = false;
    let dfBS = false;
    let sweet = false;

    // Hardcoding all the outcomes in terms of branches for performance.

    // Default predictions
    if (three < 0.15) {
        // Force storm drop
        if (four < 0.0001 && five >= 0.5) {
            // Sweet
            sweet = true;
        } 
    } else {
        // Frenzy, Lucky, optional Click frenzy
        if (one < 0.1) {
            // Storm, storm, blab
            if (two < 0.25) {
                // Building Special
                if (four < 0.0001) {
                    // Sweet
                    if (five >= 6 / 7) {
                        sweet = true;
                    } 
                    if (five >= 6 / 8 && five < 7 / 8) {
                        bs = true;
                    }
                    if (five >= 5 / 7 && five < 6 / 7) {
                        dfBS = true;
                    }
                    if (five >= 2 / 8 && five < 3 / 8) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (five >= 6 / 7) {
                        bs = true;
                    } 
                    if (five >= 5 / 6) {
                        dfBS = true;
                    } 
                    if (five >= 2 / 7 && five < 3 / 7) {
                        cf = true;
                    }
                }
            } else {
                // Nothing
                if (four < 0.0001) {
                    // Sweet
                    if (five >= 5 / 6) {
                        sweet = true;
                    }
                    if (five >= 2 / 7 && five < 3 / 7) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (five >= 2 / 6 && five < 3 / 6) {
                        cf = true;
                    }
                }
            }
        } else {
            // Nothing
            if (two < 0.25) {
                // Building special
                if (four < 0.0001) {
                    // Sweet
                    if (five >= 3 / 4) {
                        sweet = true;
                    }
                    if (five >= 3 / 5 && five < 4 / 5) {
                        bs = true;
                    } 
                    if (five >= 2 / 4 && five < 3 / 4) {
                        dfBS = true;
                    } 
                    if (five >= 2 / 5 && five < 3 / 5) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (five >= 3 / 4) {
                        bs = true;
                    } 
                    if (five >= 2 / 3) {
                        dfBS = true;
                    } 
                    if (five >= 2 / 4 && five < 3 / 4) {
                        cf = true;
                    }
                }
            } else {
                // Nothing
                if (four < 0.0001) {
                    // Sweet
                    if (five >= 2 / 3) {
                        sweet = true;
                    }
                    if (five >= 2 / 4 && five < 3 / 4) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (five >= 2 / 3) {
                        cf = true;
                    }
                }
            }
        }
    }

    // Seasonal predictions
    if (four < 0.15) {
        // Force storm drop
        if (five < 0.0001 && six >= 0.5) {
            // Sweet
            sweet = true;
        } 
    } else {
        // Frenzy, Lucky, optional Click frenzy
        if (two < 0.1) {
            // Storm, storm, blab
            if (three < 0.25) {
                // Building Special
                if (five < 0.0001) {
                    // Sweet
                    if (six >= 6 / 7) {
                        sweet = true;
                    } 
                    if (six >= 6 / 8 && six < 7 / 8) {
                        bs = true;
                    }
                    if (six >= 5 / 7 && six < 6 / 7) {
                        dfBS = true;
                    }
                    if (six >= 2 / 8 && six < 3 / 8) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (six >= 6 / 7) {
                        bs = true;
                    } 
                    if (six >= 5 / 6) {
                        dfBS = true;
                    } 
                    if (six >= 2 / 7 && six < 3 / 7) {
                        cf = true;
                    }
                }
            } else {
                // Nothing
                if (five < 0.0001) {
                    // Sweet
                    if (six >= 5 / 6) {
                        sweet = true;
                    }
                    if (six >= 2 / 7 && six < 3 / 7) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (six >= 2 / 6 && six < 3 / 6) {
                        cf = true;
                    }
                }
            }
        } else {
            // Nothing
            if (three < 0.25) {
                // Building special
                if (five < 0.0001) {
                    // Sweet
                    if (six >= 3 / 4) {
                        sweet = true;
                    }
                    if (six >= 3 / 5 && six < 4 / 5) {
                        bs = true;
                    } 
                    if (six >= 2 / 4 && six < 3 / 4) {
                        dfBS = true;
                    } 
                    if (six >= 2 / 5 && six < 3 / 5) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (six >= 3 / 4) {
                        bs = true;
                    } 
                    if (six >= 2 / 3) {
                        dfBS = true;
                    } 
                    if (six >= 2 / 4 && six < 3 / 4) {
                        cf = true;
                    }
                }
            } else {
                // Nothing
                if (five < 0.0001) {
                    // Sweet
                    if (six >= 2 / 3) {
                        sweet = true;
                    }
                    if (six >= 2 / 4 && six < 3 / 4) {
                        cf = true;
                    }
                } else {
                    // Nothing
                    if (six >= 2 / 3) {
                        cf = true;
                    }
                }
            }
        }
    }

    // Default predictions - backfire
    if (three >= 0.1) {
        // Skip forced blab
        // Clot, Ruin
        if (one < 0.1) {
            // Cursed finger, Elder frenzy
            if (two < 0.003) {
                // Sweet
                if (four >= 4 / 5) {
                    sweet = true;
                }
                if (four >= 3 / 5 && four < 4 / 5) {
                    ef = true;
                }
            } else {
                // Nothing
                if (four >= 3 / 4) {
                    ef = true;
                }
            }
        } else {
            // Nothing
            if (two < 0.003) {
                // Sweet
                if (four >= 2 / 3) {
                    sweet = true;
                }
            }
        }
    }

    // Seasonal predictions - backfire
    if (four >= 0.1) {
        // Skip forced blab
        // Clot, Ruin
        if (two < 0.1) {
            // Cursed finger, Elder frenzy
            if (three < 0.003) {
                // Sweet
                if (five >= 4 / 5) {
                    sweet = true;
                }
                if (five >= 3 / 5 && five < 4 / 5) {
                    ef = true;
                }
            } else {
                // Nothing
                if (five >= 3 / 4) {
                    ef = true;
                }
            }
        } else {
            // Nothing
            if (three < 0.003) {
                // Sweet
                if (five >= 2 / 3) {
                    sweet = true;
                }
            }
        }
    }

    return (dfBS?1:0) + (ef?2:0) + (bs?4:0) + (cf?8:0) + (sweet?16:0) + (gfdRangeIndex * 32);
}