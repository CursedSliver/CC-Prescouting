// all_randoms.js
// ---------------------------------------------------------------
// Instantiates every random number generator the page exposes.
//
//   window.OriginalRNG  — David Bau's reference seedrandom IIFE
//                         (rehosted off-Math so it does not pollute
//                         Math.seedrandom / Math.random).
//   window.ModuleRef    — The Emscripten-compiled seedrandom
//                         (seedrandom.js / seedrandom.wasm).
//
// Each subject owns the same two-function surface:
//   .seedrandom(seed)   — reseed the generator
//   .random()           — advance state and return a number in [0, 1)
//
// `readyPromise` resolves to the populated `ModuleRef` once the WASM
// module has finished loading. Both Node (`node --test`) and the
// browser need an async handle here: `Module()` returns a Promise,
// so synchronous import-side consumers (like the test suite) must
// `await readyPromise` before reading `.seedrandom` / `.random`.
// ---------------------------------------------------------------

import Module from '../seedrandom.js';
'use strict';

// --- Reference: David Bau's seedrandom IIFE ------------------------------
// The minified body uses argument `c` as BOTH the math source (c.pow,
// c.floor — implicit via JavaScript coercion) and the destination namespace
// (c.seedrandom, c.random). Installing onto a non-Math namespace that
// inherits from Math via Object.create(Math) keeps Math.seedrandom clean
// while still letting the IIFE call c.pow(), c.floor() etc. through the
// prototype chain.
export const OriginalRNG = Object.create(Math);
(function(a,b,c,d,e,f){function k(a){var b,c=a.length,e=this,f=0,g=e.i=e.j=0,h=e.S=[];for(c||(a=[c++]);d>f;)h[f]=f++;for(f=0;d>f;f++)h[f]=h[g=j&g+a[f%c]+(b=h[f])],h[g]=b;(e.g=function(a){for(var b,c=0,f=e.i,g=e.j,h=e.S;a--;)b=h[f=j&f+1],c=c*d+h[j&(h[f]=h[g=j&g+b])+(h[g]=b)];return e.i=f,e.j=g,c})(d)}function l(a,b){var e,c=[],d=(typeof a)[0];if(b&&"o"==d)for(e in a)try{c.push(l(a[e],b-1))}catch(f){}return c.length?c:"s"==d?a:a+"\0"}function m(a,b){for(var d,c=a+"",e=0;c.length>e;)b[j&e]=j&(d^=19*b[j&e])+c.charCodeAt(e++);return o(b)}function n(c){try{return a.crypto.getRandomValues(c=new Uint8Array(d)),o(c)}catch(e){return[+new Date,a,a.navigator.plugins,a.screen,o(b)]}}function o(a){return String.fromCharCode.apply(0,a)}var g=c.pow(d,e),h=c.pow(2,f),i=2*h,j=d-1;c.seedrandom=function(a,f){var j=[],p=m(l(f?[a,o(b)]:0 in arguments?a:n(),3),j),q=new k(j);return m(o(q.S),b),c.random=function(){for(var a=q.g(e),b=g,c=0;h>a;)a=(a+c)*d,b*=d,c=q.g(1);for(;a>=i;)a/=2,b/=2,c>>>=1;return(a+c)/b},p},m(c.random(),b)})(this,[],OriginalRNG,256,6,52);

// --- WASM: Emscripten-compiled seedrandom -------------------------------
// Module() is the factory exported by seedrandom.js (built from
// seedrandom.cpp / seedrandom_exports.cpp). It returns a Promise that
// resolves to { seedrandom, random }.
export const ModuleRef = {
    seedrandom: null,
    random: null,
    ready: false,
    loadError: null,
};

// Exposed as `await readyPromise` (or `.then(m => m)`) by any consumer
// that needs to use ModuleRef synchronously after load — notably the
// Node test suite. In the browser, `app.js` can simply `await
// readyPromise` once at startup, then ignore it; the populated
// `ModuleRef` object stays usable synchronously afterwards.
export const readyPromise = (typeof Module !== 'undefined' && Module)
    ? Promise.resolve(Module()).then(
        (instance) => {
            ModuleRef.seedrandom = instance.seedrandom;
            ModuleRef.random = instance.random;
            ModuleRef.ready = true;
            return ModuleRef;
        },
        (err) => {
            ModuleRef.loadError = err;
            throw err;
        }
    )
    : Promise.reject(new Error('seedrandom.js module factory is unavailable'));
