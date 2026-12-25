/* Sahanaz WebVM runtime — bytecode VM interpreter (fetch → decode → execute → dispatch)
 * Works in browsers and Node. Exposes global __sah.
 * v0.1: xorshift keystream placeholder for bytecode masking; BLAKE3-XOF integration is tracked for M3.
 */
(function (root) {
  'use strict';

  var OPS = {
    PUSH_K: 0, PUSH_UNDEF: 1, PUSH_NULL: 2, PUSH_TRUE: 3, PUSH_FALSE: 4,
    LOAD_ARG: 5, STORE_ARG: 6, LOAD_LOCAL: 7, STORE_LOCAL: 8,
    POP: 9, DUP: 10, SWAP: 11,
    ADD: 12, SUB: 13, MUL: 14, DIV: 15, MOD: 16, POW: 17,
    BIT_AND: 18, BIT_OR: 19, BIT_XOR: 20, SHL: 21, SHR: 22, USHR: 23,
    LT: 24, GT: 25, LE: 26, GE: 27, EQ: 28, NEQ: 29, SEQ: 30, SNEQ: 31,
    IN: 32, INSTANCEOF: 33,
    NEG: 34, NOT: 35, BIT_NOT: 36, TYPEOF: 37, VOID: 38,
    JMP: 39, JMP_IF_FALSE: 40, JMP_IF_TRUE: 41, JMP_IF_NULLISH: 42,
    CALL: 43, CALL_METHOD: 44, NEW: 45, RET: 46,
    GET_PROP: 47, SET_PROP: 48, GET_ELEM: 49, SET_ELEM: 50,
    NEW_ARRAY: 51, NEW_OBJECT: 52, OBJECT_SET: 53,
    THROW: 54, AWAIT: 55, LOAD_THIS: 56, PUSH_ARGUMENTS: 57,
    GET_GLOBAL: 58
  };

  var G = (typeof globalThis !== 'undefined') ? globalThis : root;
  var registry = {};
  var nextId = 1;

  function define(id, meta) {
    registry[id] = meta;
    return id;
  }

  function hash32(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) | 0;
    }
    return h | 0;
  }

  // key derived from consts/params/name: tampering consts or handler table changes the seed
  function keyOf(fn) {
    return hash32(JSON.stringify(fn.consts) + '|' + (fn.params || []).join(',') + '|' + (fn.name || ''));
  }

  // xorshift32 keystream (placeholder; swap to BLAKE3-XOF in M3)
  function unmask(code, seed) {
    var x = (seed | 0) || 1;
    var out = new Array(code.length);
    for (var i = 0; i < code.length; i++) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      out[i] = (code[i] ^ x) | 0;
    }
    return out;
  }

  function* run(fn, args, thisArg) {
    var code = unmask(fn.code, keyOf(fn));
    var K = fn.consts;
    var stack = [];
    var sp = 0;
    var slots = new Array(fn.slots);
    for (var i = 0; i < slots.length; i++) slots[i] = undefined;
    var argLen = args ? args.length : 0;
    for (i = 0; i < argLen && i < slots.length; i++) slots[i] = args[i];
    var pc = 0;
    var handlers = fn.handlers || [];

    function push(v) { stack[sp++] = v; }
    function pop() { return stack[--sp]; }

    while (true) {
      try {
        while (true) {
          var op = code[pc++];
          var a, b, c, obj, key, val, fnv, arr, n;
          switch (op) {
            case OPS.PUSH_K: push(K[code[pc++]]); break;
            case OPS.PUSH_UNDEF: push(undefined); break;
            case OPS.PUSH_NULL: push(null); break;
            case OPS.PUSH_TRUE: push(true); break;
            case OPS.PUSH_FALSE: push(false); break;
            case OPS.LOAD_ARG: push(slots[code[pc++]]); break;
            case OPS.STORE_ARG: slots[code[pc++]] = pop(); break;
            case OPS.LOAD_LOCAL: push(slots[code[pc++]]); break;
            case OPS.STORE_LOCAL: slots[code[pc++]] = pop(); break;
            case OPS.POP: sp--; break;
            case OPS.DUP: push(stack[sp - 1]); break;
            case OPS.SWAP: a = stack[sp - 1]; stack[sp - 1] = stack[sp - 2]; stack[sp - 2] = a; break;
            case OPS.ADD: b = pop(); a = pop(); push(a + b); break;
            case OPS.SUB: b = pop(); a = pop(); push(a - b); break;
            case OPS.MUL: b = pop(); a = pop(); push(a * b); break;
            case OPS.DIV: b = pop(); a = pop(); push(a / b); break;
            case OPS.MOD: b = pop(); a = pop(); push(a % b); break;
            case OPS.POW: b = pop(); a = pop(); push(Math.pow(a, b)); break;
            case OPS.BIT_AND: b = pop(); a = pop(); push(a & b); break;
            case OPS.BIT_OR: b = pop(); a = pop(); push(a | b); break;
            case OPS.BIT_XOR: b = pop(); a = pop(); push(a ^ b); break;
            case OPS.SHL: b = pop(); a = pop(); push(a << b); break;
            case OPS.SHR: b = pop(); a = pop(); push(a >> b); break;
            case OPS.USHR: b = pop(); a = pop(); push(a >>> b); break;
            case OPS.LT: b = pop(); a = pop(); push(a < b); break;
            case OPS.GT: b = pop(); a = pop(); push(a > b); break;
            case OPS.LE: b = pop(); a = pop(); push(a <= b); break;
            case OPS.GE: b = pop(); a = pop(); push(a >= b); break;
            case OPS.EQ: b = pop(); a = pop(); push(a == b); break;
            case OPS.NEQ: b = pop(); a = pop(); push(a != b); break;
            case OPS.SEQ: b = pop(); a = pop(); push(a === b); break;
            case OPS.SNEQ: b = pop(); a = pop(); push(a !== b); break;
            case OPS.IN: b = pop(); a = pop(); push(a in b); break;
            case OPS.INSTANCEOF: b = pop(); a = pop(); push(a instanceof b); break;
            case OPS.NEG: push(-pop()); break;
            case OPS.NOT: push(!pop()); break;
            case OPS.BIT_NOT: push(~pop()); break;
            case OPS.TYPEOF: push(typeof pop()); break;
            case OPS.VOID: pop(); push(undefined); break;
            case OPS.JMP: pc = code[pc]; break;
            case OPS.JMP_IF_FALSE: a = code[pc++]; if (!pop()) pc = a; break;
            case OPS.JMP_IF_TRUE: a = code[pc++]; if (pop()) pc = a; break;
            case OPS.JMP_IF_NULLISH: a = code[pc++]; if (stack[sp - 1] == null) pc = a; break;
            case OPS.CALL:
              n = code[pc++];
              arr = new Array(n);
              for (i = n - 1; i >= 0; i--) arr[i] = pop();
              fnv = pop();
              if (typeof fnv !== 'function') throw new TypeError('callee is not a function');
              push(fnv.apply(undefined, arr));
              break;
            case OPS.CALL_METHOD:
              n = code[pc++];
              arr = new Array(n);
              for (i = n - 1; i >= 0; i--) arr[i] = pop();
              key = pop();
              obj = pop();
              fnv = obj[key];
              if (typeof fnv !== 'function') throw new TypeError(String(key) + ' is not a function');
              push(fnv.apply(obj, arr));
              break;
            case OPS.NEW:
              n = code[pc++];
              arr = new Array(n);
              for (i = n - 1; i >= 0; i--) arr[i] = pop();
              fnv = pop();
              push(Reflect.construct(fnv, arr));
              break;
            case OPS.RET: return pop();
            case OPS.GET_PROP:
              obj = pop();
              if (obj == null) throw new TypeError('Cannot read properties of ' + obj);
              push(obj[K[code[pc++]]]);
              break;
            case OPS.SET_PROP:
              val = pop(); obj = pop(); key = K[code[pc++]];
              if (obj == null) throw new TypeError('Cannot set properties of ' + obj);
              obj[key] = val; push(val);
              break;
            case OPS.GET_ELEM:
              key = pop(); obj = pop();
              if (obj == null) throw new TypeError('Cannot read properties of ' + obj);
              push(obj[key]);
              break;
            case OPS.SET_ELEM:
              val = pop(); key = pop(); obj = pop();
              if (obj == null) throw new TypeError('Cannot set properties of ' + obj);
              obj[key] = val; push(val);
              break;
            case OPS.NEW_ARRAY:
              n = code[pc++];
              arr = new Array(n);
              for (i = n - 1; i >= 0; i--) arr[i] = pop();
              push(arr);
              break;
            case OPS.NEW_OBJECT: push({}); break;
            case OPS.OBJECT_SET:
              val = pop(); key = pop(); obj = pop();
              obj[key] = val; push(obj);
              break;
            case OPS.THROW: throw pop();
            case OPS.AWAIT:
              val = pop();
              val = yield val; // suspend; driver resumes with resolved value
              push(val);
              break;
            case OPS.LOAD_THIS: push(thisArg); break;
            case OPS.PUSH_ARGUMENTS: push(Array.prototype.slice.call(args || [])); break;
            case OPS.GET_GLOBAL:
              key = K[code[pc++]];
              if (!(key in G)) throw new ReferenceError(key + ' is not defined');
              push(G[key]);
              break;
            default:
              throw new Error('SAH: bad opcode ' + op + ' at pc ' + (pc - 1));
          }
        }
      } catch (e) {
        var at = pc - 1;
        var h = null;
        for (var hi = 0; hi < handlers.length; hi++) {
          var hh = handlers[hi];
          if (at >= hh.start && at < hh.end) { h = hh; break; }
        }
        if (!h) throw e;
        sp = h.stack;
        stack.length = sp;
        push(e);
        pc = h.handler;
      }
    }
  }

  function exec(id, args, thisArg) {
    var fn = registry[id];
    if (!fn) throw new Error('SAH: unknown function #' + id);
    var gen = run(fn, args, thisArg);
    if (!fn.isAsync) {
      var r = gen.next();
      if (!r.done) throw new Error('SAH: sync function yielded');
      return r.value;
    }
    return new Promise(function (resolve, reject) {
      function step(method, arg) {
        var res;
        try { res = gen[method](arg); } catch (e) { reject(e); return; }
        if (res.done) { resolve(res.value); return; }
        Promise.resolve(res.value).then(
          function (v) { step('next', v); },
          function (e) { step('throw', e); }
        );
      }
      step('next');
    });
  }

  var api = {
    define: define,
    exec: exec,
    nextId: function () { return nextId++; },
    OPS: OPS,
    keyOf: keyOf,
    hash32: hash32
  };

  root.__sah = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
