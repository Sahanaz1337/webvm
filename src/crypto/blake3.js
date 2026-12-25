/* Pure-JS BLAKE3 (hash, keyed hash, derive-key, XOF) — no dependencies.
 * Follows the BLAKE3 spec; verified against official test vectors in test/run-crypto.js.
 * Works in browsers and Node.
 */
(function (root) {
  'use strict';

  var IV = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
  var PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];

  var CHUNK_START = 1, CHUNK_END = 2, PARENT = 4, ROOT = 8;
  var KEYED_HASH = 16, DERIVE_KEY_CONTEXT = 32, DERIVE_KEY_MATERIAL = 64;

  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) | 0; }

  function g(state, a, b, c, d, x, y) {
    state[a] = (state[a] + state[b] + x) | 0;
    state[d] = rotr(state[d] ^ state[a], 16);
    state[c] = (state[c] + state[d]) | 0;
    state[b] = rotr(state[b] ^ state[c], 12);
    state[a] = (state[a] + state[b] + y) | 0;
    state[d] = rotr(state[d] ^ state[a], 8);
    state[c] = (state[c] + state[d]) | 0;
    state[b] = rotr(state[b] ^ state[c], 7);
  }

  function round(s, m) {
    g(s, 0, 4, 8, 12, m[0], m[1]);
    g(s, 1, 5, 9, 13, m[2], m[3]);
    g(s, 2, 6, 10, 14, m[4], m[5]);
    g(s, 3, 7, 11, 15, m[6], m[7]);
    g(s, 0, 5, 10, 15, m[8], m[9]);
    g(s, 1, 6, 11, 12, m[10], m[11]);
    g(s, 2, 7, 8, 13, m[12], m[13]);
    g(s, 3, 4, 9, 14, m[14], m[15]);
  }

  function permute(m) {
    var out = new Array(16);
    for (var i = 0; i < 16; i++) out[i] = m[PERM[i]];
    return out;
  }

  function compress(cv, blockWords, counter, blockLen, flags) {
    var s = [
      cv[0], cv[1], cv[2], cv[3], cv[4], cv[5], cv[6], cv[7],
      IV[0], IV[1], IV[2], IV[3],
      (counter >>> 0), Math.floor(counter / 0x100000000) >>> 0, blockLen | 0, flags | 0
    ];
    var m = blockWords.slice();
    for (var r = 0; r < 7; r++) {
      round(s, m);
      if (r < 6) m = permute(m);
    }
    var out = new Array(16);
    for (var i = 0; i < 8; i++) {
      out[i] = (s[i] ^ s[i + 8]) | 0;
      out[i + 8] = (s[i + 8] ^ cv[i]) | 0;
    }
    return out;
  }

  function wordsFromBytes(bytes, offset, len) {
    var w = new Array(16);
    for (var i = 0; i < 16; i++) w[i] = 0;
    for (var b = 0; b < len; b++) {
      var idx = b >> 2;
      w[idx] |= (bytes[offset + b] & 0xff) << ((b & 3) * 8);
    }
    return w;
  }

  function wordsToBytes(words, byteLen) {
    var out = new Uint8Array(byteLen);
    for (var i = 0; i < byteLen; i++) {
      out[i] = (words[i >> 2] >>> ((i & 3) * 8)) & 0xff;
    }
    return out;
  }

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (Array.isArray(input)) return new Uint8Array(input);
    if (input && input.buffer && input.byteLength !== undefined) {
      return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    }
    if (typeof input === 'string') {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(input);
      var s = unescape(encodeURIComponent(input));
      var arr = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
      return arr;
    }
    return new Uint8Array(0);
  }

  function keyWordsFrom(keyBytes) {
    var kb = toBytes(keyBytes);
    if (kb.length !== 32) throw new Error('BLAKE3 key must be 32 bytes');
    return wordsFromBytes(kb, 0, 32);
  }

  function chunkOutput(chunk, chunkIndex, keyWords, flags) {
    var len = chunk.length;
    var numBlocks = Math.max(1, Math.ceil(len / 64));
    var cv = keyWords;
    for (var b = 0; b < numBlocks; b++) {
      var off = b * 64;
      var blen = Math.min(64, Math.max(0, len - off));
      var bw = wordsFromBytes(chunk, off, blen);
      var bf = flags | (b === 0 ? CHUNK_START : 0) | (b === numBlocks - 1 ? CHUNK_END : 0);
      if (b === numBlocks - 1) {
        return { cv: cv, blockWords: bw, counter: chunkIndex, blockLen: blen, flags: bf };
      }
      var full = compress(cv, bw, chunkIndex, blen, bf);
      cv = full.slice(0, 8);
    }
  }

  function chainingValue(out) {
    return compress(out.cv, out.blockWords, out.counter, out.blockLen, out.flags).slice(0, 8);
  }

  function parentOutput(leftCV, rightCV, keyWords, flags) {
    var bw = leftCV.concat(rightCV);
    return { cv: keyWords, blockWords: bw, counter: 0, blockLen: 64, flags: flags | PARENT };
  }

  function core(input, outLen, keyWords, flags) {
    var bytes = toBytes(input);
    var numChunks = Math.max(1, Math.ceil(bytes.length / 1024));
    var stack = [];
    var lastOut = null;
    for (var c = 0; c < numChunks; c++) {
      var off = c * 1024;
      var end = Math.min(bytes.length, off + 1024);
      var chunk = bytes.subarray(off, end);
      if (c < numChunks - 1) {
        var out = chunkOutput(chunk, c, keyWords, flags);
        var cv = chainingValue(out);
        var total = c + 1;
        var left = cv;
        while ((total & 1) === 0 && stack.length) {
          left = chainingValue(parentOutput(stack.pop(), left, keyWords, flags));
          total = total >>> 1;
        }
        stack.push(left);
      } else {
        lastOut = chunkOutput(chunk, c, keyWords, flags);
      }
    }
    var out = lastOut;
    while (stack.length) {
      out = parentOutput(stack.pop(), chainingValue(out), keyWords, flags);
    }
    // root XOF
    var result = new Uint8Array(outLen);
    var written = 0;
    var blockCounter = 0;
    while (written < outLen) {
      var words = compress(out.cv, out.blockWords, blockCounter++, out.blockLen, out.flags | ROOT);
      var chunkBytes = wordsToBytes(words, 64);
      var n = Math.min(64, outLen - written);
      result.set(chunkBytes.subarray(0, n), written);
      written += n;
    }
    return result;
  }

  function hashBytes(input, outLen) {
    return core(input, outLen || 32, IV, 0);
  }

  function keyedHashBytes(input, key, outLen) {
    return core(input, outLen || 32, keyWordsFrom(key), KEYED_HASH);
  }

  function deriveKeyBytes(context, material, outLen) {
    var contextKey = core(context, 32, IV, DERIVE_KEY_CONTEXT);
    return core(material, outLen || 32, keyWordsFrom(contextKey), DERIVE_KEY_MATERIAL);
  }

  function xofBytes(input, outLen, key) {
    return key ? keyedHashBytes(input, key, outLen) : hashBytes(input, outLen);
  }

  function toHex(bytes) {
    var h = '';
    for (var i = 0; i < bytes.length; i++) h += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return h;
  }

  var api = {
    hashBytes: hashBytes,
    keyedHashBytes: keyedHashBytes,
    deriveKeyBytes: deriveKeyBytes,
    xofBytes: xofBytes,
    toHex: toHex
  };

  root.blake3js = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
