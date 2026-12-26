/* Sahanaz WebVM runtime — bytecode VM interpreter (fetch → decode → execute → dispatch)
 * Works in browsers and Node. Exposes global __sah.
 * Bytecode encrypted with BLAKE3-XOF keystream; key derived from consts/params/name (not stored).
 * Opcode numbers permuted per function via fn.perm.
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
    GET_GLOBAL: 58, CLOSURE: 59, UPVAL_LOAD: 60, UPVAL_STORE: 61,
    FOR_START: 62, FOR_STEP: 63,
    JMP_IF_NOT_UNDEF: 64, REST_ARGS: 65, SLICE_FROM: 66, YIELD: 67, YIELD_STAR: 68, CALL_RECEIVER: 69, UPDATE_VALUE: 70, POS: 71
  };

  var G = (typeof globalThis !== 'undefined') ? globalThis : root;
  var registry = {};
  var nextId = 1;
  var defense = root.__sahDefense || (typeof require === 'function' ? require('./sah-defense.js') : null);

  function define(id, meta) {
    registry[id] = meta;
    if (defense && defense.register) {
      try { defense.register(id, meta); } catch (e) { /* ignore */ }
    }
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

  var blake3lib = (typeof root !== 'undefined' && root.blake3js) ? root.blake3js
    : (typeof require === 'function' ? require('../crypto/blake3.js') : null);

  function utf8(s) {
    var out = [], i, c, cp;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00); i++; }
        else cp = c;
      } else cp = c;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    return new Uint8Array(out);
  }

  function unmask(meta) {
    var keyStr = JSON.stringify(meta.consts) + '|' + (meta.params || []).join(',') + '|' + (meta.name || '');
    var key32 = blake3lib.hashBytes(utf8(keyStr));
    var stream = blake3lib.xofBytes(utf8('webvm-bc|' + (meta.name || '') + '|' + (meta.params || []).join(',')), meta.code.length * 4, key32);
    var out = new Array(meta.code.length);
    for (var i = 0; i < meta.code.length; i++) {
      var w = (stream[i * 4] | (stream[i * 4 + 1] << 8) | (stream[i * 4 + 2] << 16) | (stream[i * 4 + 3] << 24)) | 0;
      out[i] = (meta.code[i] ^ w) | 0;
    }
    return out;
  }

  // Each engine owns its registered program cache, instruction decoder,
  // frame and counters. Only immutable function definitions are shared.
  var execution = typeof __SAH_EXECUTION_OPTIONS__ === 'undefined' ? {} : __SAH_EXECUTION_OPTIONS__;
  var capacity = execution && execution.enginePoolSize;
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 32) capacity = 1;
  var superOps = !!(execution && execution.superOps === true);

  // Randomized opcode handler variants (1..8) plus arity-specialized call paths.
  var variants = execution && execution.handlerVariants;
  if (!Number.isInteger(variants) || variants < 1 || variants > 8) variants = 1;
  var variantHits = new Array(variants).fill(0);
  var decoyExecutions = 0;
  var decoySteps = 0;

  var BIN_TABLE = [
    function (a, b) { return a + b; },
    function (a, b) { return a - b; },
    function (a, b) { return a * b; },
    function (a, b) { return a / b; },
    function (a, b) { return a % b; },
    function (a, b) { return a ** b; },
    function (a, b) { return a & b; },
    function (a, b) { return a | b; },
    function (a, b) { return a ^ b; },
    function (a, b) { return a << b; },
    function (a, b) { return a >> b; },
    function (a, b) { return a >>> b; },
    function (a, b) { return a < b; },
    function (a, b) { return a > b; },
    function (a, b) { return a <= b; },
    function (a, b) { return a >= b; },
    function (a, b) { return a == b; },
    function (a, b) { return a != b; },
    function (a, b) { return a === b; },
    function (a, b) { return a !== b; },
    function (a, b) { return a in b; },
    function (a, b) { return a instanceof b; }
  ];
  var BIN_REV = BIN_TABLE.slice().reverse();
  var BIN_XOR = new Array(32);
  var BIN_ROT = new Array(22);
  var BIN_BUCKETS = [{}, {}, {}, {}];
  for (var bi = 0; bi < BIN_TABLE.length; bi++) {
    var bop = OPS.ADD + bi;
    BIN_XOR[(bop ^ 0x15) & 31] = BIN_TABLE[bi];
    BIN_ROT[(bi + 7) % 22] = BIN_TABLE[bi];
    BIN_BUCKETS[bop & 3][bop >> 2] = BIN_TABLE[bi];
  }

  var UNARY_TABLE = [
    function (a) { return -a; },
    function (a) { return !a; },
    function (a) { return ~a; },
    function (a) { return typeof a; },
    function () { return undefined; }
  ];
  var UNARY_REV = UNARY_TABLE.slice().reverse();

  function evalBinSwitch(op, a, b) {
    switch (op) {
      case OPS.ADD: return a + b;
      case OPS.SUB: return a - b;
      case OPS.MUL: return a * b;
      case OPS.DIV: return a / b;
      case OPS.MOD: return a % b;
      case OPS.POW: return a ** b;
      case OPS.BIT_AND: return a & b;
      case OPS.BIT_OR: return a | b;
      case OPS.BIT_XOR: return a ^ b;
      case OPS.SHL: return a << b;
      case OPS.SHR: return a >> b;
      case OPS.USHR: return a >>> b;
      case OPS.LT: return a < b;
      case OPS.GT: return a > b;
      case OPS.LE: return a <= b;
      case OPS.GE: return a >= b;
      case OPS.EQ: return a == b;
      case OPS.NEQ: return a != b;
      case OPS.SEQ: return a === b;
      case OPS.SNEQ: return a !== b;
      case OPS.IN: return a in b;
      case OPS.INSTANCEOF: return a instanceof b;
    }
  }

  function evalBinTree(op, a, b) {
    if (op < OPS.LT) {
      if (op < OPS.BIT_AND) {
        if (op <= OPS.MUL) return op === OPS.ADD ? a + b : op === OPS.SUB ? a - b : a * b;
        return op === OPS.DIV ? a / b : op === OPS.MOD ? a % b : a ** b;
      }
      if (op <= OPS.BIT_XOR) return op === OPS.BIT_AND ? a & b : op === OPS.BIT_OR ? a | b : a ^ b;
      return op === OPS.SHL ? a << b : op === OPS.SHR ? a >> b : a >>> b;
    }
    if (op < OPS.SEQ) {
      if (op <= OPS.LE) return op === OPS.LT ? a < b : op === OPS.GT ? a > b : a <= b;
      return op === OPS.GE ? a >= b : op === OPS.EQ ? a == b : a != b;
    }
    if (op <= OPS.SNEQ) return op === OPS.SEQ ? a === b : a !== b;
    return op === OPS.IN ? a in b : a instanceof b;
  }

  function makeVariant(vid) {
    var binFns = [
      function (op, st, sp) { var b = st[--sp], a = st[--sp]; st[sp++] = evalBinSwitch(op, a, b); return sp; },
      function (op, st, sp) { var p = sp - 2; st[p] = BIN_TABLE[op - 12](st[p], st[p + 1]); return p + 1; },
      function (op, st, sp) { var b = st[sp - 1], a = st[sp - 2]; st[sp - 2] = BIN_REV[33 - op](a, b); return sp - 1; },
      function (op, st, sp) { var b = st[--sp], a = st[--sp]; st[sp++] = evalBinTree(op, a, b); return sp; },
      function (op, st, sp) { var p = sp - 2; st[p] = BIN_XOR[(op ^ 0x15) & 31](st[p], st[p + 1]); return p + 1; },
      function (op, st, sp) { var pair = [st[sp - 2], st[sp - 1]]; st[sp - 2] = BIN_TABLE[op - 12](pair[0], pair[1]); return sp - 1; },
      function (op, st, sp) { var b = st[--sp], a = st[--sp]; st[sp++] = BIN_ROT[((op - 12) + 7) % 22](a, b); return sp; },
      function (op, st, sp) { var p = sp - 2; st[p] = BIN_BUCKETS[op & 3][op >> 2](st[p], st[p + 1]); return p + 1; }
    ];
    var unaryFns = [
      function (op, st, sp) {
        var a = st[--sp];
        st[sp++] = op === OPS.NEG ? -a : op === OPS.NOT ? !a : op === OPS.BIT_NOT ? ~a : op === OPS.TYPEOF ? typeof a : undefined;
        return sp;
      },
      function (op, st, sp) { var p = sp - 1; st[p] = UNARY_TABLE[op - 34](st[p]); return sp; },
      function (op, st, sp) { var p = sp - 1; st[p] = UNARY_REV[38 - op](st[p]); return sp; },
      function (op, st, sp) { var a = st[sp - 1]; st[sp - 1] = op < OPS.BIT_NOT ? (op === OPS.NEG ? -a : !a) : UNARY_TABLE[op - 34](a); return sp; },
      function (op, st, sp) { var v = st[--sp]; var r = UNARY_TABLE[(op - 34) & 7](v); st[sp++] = r; return sp; },
      function (op, st, sp) { var box = [st[sp - 1]]; st[sp - 1] = UNARY_REV[38 - op](box[0]); return sp; },
      function (op, st, sp) { var p = sp - 1; if (op === OPS.VOID) { st[p] = undefined; return sp; } st[p] = UNARY_TABLE[op - 34](st[p]); return sp; },
      function (op, st, sp) { var idx = (op - 34) ^ 0; st[sp - 1] = UNARY_TABLE[idx](st[sp - 1]); return sp; }
    ];
    var pushKFns = [
      function (st, sp, val) { st[sp++] = val; return sp; },
      function (st, sp, val) { st[sp] = val; return sp + 1; },
      function (st, sp, val) { var next = sp + 1; st[next - 1] = val; return next; },
      function (st, sp, val) { st[sp] = undefined; st[sp] = val; return sp + 1; },
      function (st, sp, val) { var slot = sp; st[slot] = val; return slot + 1; },
      function (st, sp, val) { var box = [val]; st[sp++] = box[0]; return sp; },
      function (st, sp, val) { st[sp] = val; return (sp + 1) | 0; },
      function (st, sp, val) { var p = sp; st[p++] = val; return p; }
    ];
    var propFns = [
      function (st, sp, key) { var o = st[--sp]; st[sp++] = o[key]; return sp; },
      function (st, sp, key) { var p = sp - 1; st[p] = st[p][key]; return sp; },
      function (st, sp, key) { var o = st[sp - 1]; var v = o[key]; st[sp - 1] = v; return sp; },
      function (st, sp, key) { var p = sp - 1; var r = st[p][key]; st[p] = r; return p + 1; },
      function (st, sp, key) { var o = st[--sp]; var k = key; st[sp++] = o[k]; return sp; },
      function (st, sp, key) { var target = st[sp - 1]; st[sp - 1] = target[key]; return sp; },
      function (st, sp, key) { var idx = sp - 1; var out = st[idx][key]; st[idx] = out; return sp; },
      function (st, sp, key) { var o = st[sp - 1]; st[sp - 1] = undefined; st[sp - 1] = o[key]; return sp; }
    ];
    var updateFns = [
      function (st, sp, flags) { var a = st[--sp], b = (flags & 1) ? a++ : a--; st[sp++] = (flags & 2) ? a : b; st[sp++] = a; return sp; },
      function (st, sp, flags) { var p = sp - 1, a = st[p], b = (flags & 1) ? a++ : a--; st[p] = (flags & 2) ? a : b; st[p + 1] = a; return p + 2; },
      function (st, sp, flags) { var a = st[--sp], prev = (flags & 1) === 1 ? a++ : a--; st[sp] = (flags & 2) === 2 ? a : prev; st[sp + 1] = a; return sp + 2; },
      function (st, sp, flags) { var a = st[sp - 1], res; if (flags & 1) { res = a++; } else { res = a--; } st[sp - 1] = (flags & 2) ? a : res; st[sp] = a; return sp + 1; },
      function (st, sp, flags) { var inc = (flags & 1) !== 0, pre = (flags & 2) !== 0, a = st[--sp], b = inc ? a++ : a--; st[sp++] = pre ? a : b; st[sp++] = a; return sp; },
      function (st, sp, flags) { var p = sp - 1, cur = st[p], old = (flags & 1) ? cur++ : cur--; st[p++] = (flags & 2) ? cur : old; st[p++] = cur; return p; },
      function (st, sp, flags) { var a = st[--sp]; var b = (flags & 1) ? a++ : a--; var out = (flags & 2) ? a : b; st[sp] = out; st[sp + 1] = a; return sp + 2; },
      function (st, sp, flags) { var slot = sp - 1, v = st[slot], before = (flags & 1) ? v++ : v--; st[slot] = (flags & 2) ? v : before; st[slot + 1] = v; return slot + 2; }
    ];
    return {
      id: vid,
      bin: binFns[vid],
      unary: unaryFns[vid],
      pushK: pushKFns[vid],
      getProp: propFns[vid],
      update: updateFns[vid]
    };
  }

  var activeHandlers = new Array(variants);
  for (var hv = 0; hv < variants; hv++) activeHandlers[hv] = makeVariant(hv);

  // Suspended calls cannot share stacks or locals. They can reuse the
  // immutable program for a definition, even across concurrent invocations.
  var suspendedPrograms = new WeakMap();
  var suspendedStats = { decodedPrograms: 0, cacheHits: 0 };

  function createEngine(sharedPrograms) {
    var programs = sharedPrograms || new WeakMap();
    var engine = {
      busy: false, calls: 0, slots: [], stack: [],
      decodedPrograms: 0, cacheHits: 0, instructions: 0, fused: [0, 0, 0, 0],
      variantHits: new Array(variants).fill(0),
      lastVariant: 0,
      start: function (fn, args, receiver, cells) {
        var program = programs.get(fn);
        if (program) {
          engine.cacheHits++;
        } else {
          program = { code: unmask(fn), perm: fn.perm || null, vmap: fn.vmap || null };
          programs.set(fn, program);
          engine.decodedPrograms++;
        }
        engine.calls++;
        return run(fn, args, receiver, cells, engine, program);
      },
      decode: function (op, table, vmap) {
        engine.instructions++;
        var v = vmap ? (vmap[op] % variants) : 0;
        engine.lastVariant = v;
        engine.variantHits[v]++;
        variantHits[v]++;
        return table ? table[op] : op;
      }
    };
    return engine;
  }

  var engines = [], cursor = 0, overflow = 0, fusedPairs = 0;
  for (var ei = 0; ei < capacity; ei++) {
    engines.push(createEngine());
  }

  // Arity-specialized call paths (0..6 args + generic slot 0).
  var plainCalls = new Array(variants).fill(0);
  var methodCalls = new Array(variants).fill(0);
  var constructCalls = new Array(variants).fill(0);
  var callWith = Function.prototype.call.bind(Function.prototype.call);
  var reflectApply = Reflect.apply;
  var reflectConstruct = Reflect.construct;

  function invoke(op, fn, receiver, s, i, count, internal) {
    var index = count + 1 < variants ? count + 1 : 0;
    var construct = op === OPS.NEW;
    var calls = construct ? constructCalls : op === OPS.CALL ? plainCalls : methodCalls;
    if (!internal) calls[index]++;
    if (index === 0) {
      var args = s.slice(i, i + count);
      return construct ? reflectConstruct(fn, args) : reflectApply(fn, receiver, args);
    }
    if (construct) {
      switch (count) {
        case 0: return new fn();
        case 1: return new fn(s[i]);
        case 2: return new fn(s[i], s[i+1]);
        case 3: return new fn(s[i], s[i+1], s[i+2]);
        case 4: return new fn(s[i], s[i+1], s[i+2], s[i+3]);
        case 5: return new fn(s[i], s[i+1], s[i+2], s[i+3], s[i+4]);
        case 6: return new fn(s[i], s[i+1], s[i+2], s[i+3], s[i+4], s[i+5]);
      }
    }
    switch (count) {
      case 0: return callWith(fn, receiver);
      case 1: return callWith(fn, receiver, s[i]);
      case 2: return callWith(fn, receiver, s[i], s[i+1]);
      case 3: return callWith(fn, receiver, s[i], s[i+1], s[i+2]);
      case 4: return callWith(fn, receiver, s[i], s[i+1], s[i+2], s[i+3]);
      case 5: return callWith(fn, receiver, s[i], s[i+1], s[i+2], s[i+3], s[i+4]);
      case 6: return callWith(fn, receiver, s[i], s[i+1], s[i+2], s[i+3], s[i+4], s[i+5]);
    }
  }

  var nestedStats = Object.create(null);

  function executionStats() {
    var nested = {};
    Object.keys(nestedStats).forEach(function (id) {
      nested[id] = Object.assign({}, nestedStats[id]);
    });
    return {
      nested: nested,
      suspended: Object.assign({}, suspendedStats),
      enginePoolSize: engines.length, superOps: superOps, fusedPairs: fusedPairs,
      handlerVariants: variants,
      variantHits: variantHits.slice(),
      decoyExecutions: decoyExecutions,
      decoySteps: decoySteps,
      callHandlers: { plain: plainCalls.slice(), method: methodCalls.slice(), construct: constructCalls.slice() },
      overflow: overflow,
      calls: engines.map(function (engine) { return engine.calls; }),
      engines: engines.map(function (engine, id) {
        return { id: id, calls: engine.calls, decodedPrograms: engine.decodedPrograms,
          cacheHits: engine.cacheHits, instructions: engine.instructions, fused: engine.fused.slice(),
          variantHits: engine.variantHits.slice() };
      }),
      busy: engines.filter(function (engine) { return engine.busy; }).length
    };
  }

  function runSync(fn, args, thisArg, upcells) {
    var engine;
    for (var i = 0; i < engines.length; i++) {
      var index = (cursor + i) % engines.length;
      if (!engines[index].busy) {
        engine = engines[index];
        cursor = (index + 1) % engines.length;
        engine.busy = true;
        break;
      }
    }
    if (!engine) { engine = createEngine(); overflow++; }
    try {
      var result = engine.start(fn, args, thisArg, upcells).next();
      if (!result.done) throw new Error('SAH: sync function yielded');
      return result.value;
    } finally {
      // Never retain arguments, return values or exception objects.
      // Captures live in separate cells, never in these recycled arrays.
      engine.stack.length = engine.slots.length = 0;
      engine.busy = false;
    }
  }

  function requireObject(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      throw new TypeError('Iterator must return an object');
    }
    return value;
  }

  function* enumerableKeys(value) {
    for (var key in value) yield key;
  }

  function* run(fn, args, thisArg, upcells, engine, program) {
    upcells = upcells || [];
    var code = program.code;
    var perm = program.perm;
    var vmap = program.vmap;
    var K = fn.consts;
    var stack = engine.stack;
    var sp = 0;
    var slots = engine.slots;
    slots.length = fn.slots;
    for (var i = 0; i < slots.length; i++) slots[i] = undefined;
    var argLen = args ? args.length : 0;
    // Extra arguments remain available through arguments/rest only.
    var formalCount = fn.argumentCount === undefined ? slots.length : fn.argumentCount;
    for (i = 0; i < argLen && i < formalCount && i < slots.length; i++) slots[i] = args[i];
    var cellMap = {};
    var cellSlots = fn.cellSlots || [];
    for (var cs = 0; cs < cellSlots.length; cs++) {
      var cslot = cellSlots[cs];
      cellMap[cslot] = { v: slots[cslot] };
    }
    function readSlot(s) { return cellMap[s] ? cellMap[s].v : slots[s]; }
    function writeSlot(s, v) { if (cellMap[s]) cellMap[s].v = v; else slots[s] = v; }
    function getCell(s) { if (!cellMap[s]) cellMap[s] = { v: slots[s] }; return cellMap[s]; }
    var pc = 0;
    var handlers = fn.handlers || [];
    var regions = fn.iteratorRegions;

    function closeIterators(at, target, throwing) {
      for (var j = 0; j < regions.length; j++) {
        var region = regions[j];
        if (at < region.start || at >= region.end) continue;
        if (target >= region.start && target < region.end) continue;
        var record = readSlot(region.slot);
        if (!record) continue;
        // Mark closed before any user code can throw or reenter.
        writeSlot(region.slot, undefined);
        try {
          var finish = record.iterator.return;
          if (finish != null) requireObject(callWith(finish, record.iterator));
        } catch (closeError) {
          // A pending throw takes precedence over a failure during cleanup.
          if (!throwing) throw closeError;
        }
      }
    }

    function push(v) { stack[sp++] = v; }
    function pop() { return stack[--sp]; }

    while (true) {
      try {
        while (true) {
          var rawOp = code[pc++];
          var op = engine.decode(rawOp, perm, vmap);
          var vh = activeHandlers[engine.lastVariant];
          var a, b, c, obj, key, val, fnv, arr, n, cid;
          switch (op) {
            case OPS.PUSH_K: sp = vh.pushK(stack, sp, K[code[pc++]]); break;
            case OPS.PUSH_UNDEF: push(undefined); break;
            case OPS.PUSH_NULL: push(null); break;
            case OPS.PUSH_TRUE: push(true); break;
            case OPS.PUSH_FALSE: push(false); break;
            case OPS.LOAD_ARG: sp = vh.pushK(stack, sp, readSlot(code[pc++])); break;
            case OPS.STORE_ARG: writeSlot(code[pc++], pop()); break;
            case OPS.LOAD_LOCAL:
              a = readSlot(code[pc++]);
              // Fuse adjacent reads in the interpreter only. The original
              // instructions and all branch / exception offsets are intact.
              if (superOps) {
                var nextRaw = code[pc];
                b = perm ? perm[nextRaw] : nextRaw;
                if (b === OPS.GET_PROP) {
                  pc++;
                  key = K[code[pc++]];
                  fusedPairs++;
                  engine.fused[0]++;
                  push(a[key]);
                  break;
                }
                if (b === OPS.LOAD_LOCAL || b === OPS.PUSH_K) {
                  pc++;
                  push(a);
                  push(b === OPS.LOAD_LOCAL ? readSlot(code[pc++]) : K[code[pc++]]);
                  fusedPairs++;
                  engine.fused[b === OPS.LOAD_LOCAL ? 1 : 2]++;
                  break;
                }
                if (b === OPS.RET) {
                  fusedPairs++;
                  engine.fused[3]++;
                  if (regions) closeIterators(pc - 1, -1, false);
                  return a;
                }
              }
              sp = vh.pushK(stack, sp, a);
              break;
            case OPS.STORE_LOCAL:
              a = code[pc++];
              if (a < 0) cellMap[~a] = { v: pop() };
              else writeSlot(a, pop());
              break;
            case OPS.POP: sp--; break;
            case OPS.DUP: push(stack[sp - 1]); break;
            case OPS.SWAP: a = stack[sp - 1]; stack[sp - 1] = stack[sp - 2]; stack[sp - 2] = a; break;
            case OPS.ADD:
            case OPS.SUB:
            case OPS.MUL:
            case OPS.DIV:
            case OPS.MOD:
            case OPS.POW:
            case OPS.BIT_AND:
            case OPS.BIT_OR:
            case OPS.BIT_XOR:
            case OPS.SHL:
            case OPS.SHR:
            case OPS.USHR:
            case OPS.LT:
            case OPS.GT:
            case OPS.LE:
            case OPS.GE:
            case OPS.EQ:
            case OPS.NEQ:
            case OPS.SEQ:
            case OPS.SNEQ:
            case OPS.IN:
            case OPS.INSTANCEOF:
              sp = vh.bin(op, stack, sp);
              break;
            case OPS.UPDATE_VALUE:
              // Preserve native coercion order and the original numeric type.
              // The following store consumes the new value, leaving the result.
              sp = vh.update(stack, sp, code[pc++]);
              break;
            case OPS.POS: push(+pop()); break;
            case OPS.NEG:
            case OPS.NOT:
            case OPS.BIT_NOT:
            case OPS.TYPEOF:
            case OPS.VOID:
              sp = vh.unary(op, stack, sp);
              break;
            case OPS.JMP:
              if (regions && code[pc] > pc) closeIterators(pc - 1, code[pc], false);
              pc = code[pc];
              break;
            case OPS.JMP_IF_FALSE: a = code[pc++]; if (!pop()) pc = a; break;
            case OPS.JMP_IF_TRUE: a = code[pc++]; if (pop()) pc = a; break;
            case OPS.JMP_IF_NULLISH: a = code[pc++]; if (stack[sp - 1] == null) pc = a; break;
            case OPS.CALL:
            case OPS.CALL_RECEIVER:
            case OPS.CALL_METHOD:
            case OPS.NEW:
              n = code[pc++];
              sp -= n;
              var start = sp;
              fnv = pop();
              obj = undefined;
              if (op === OPS.CALL_RECEIVER || op === OPS.CALL_METHOD) {
                obj = pop();
                // Compatibility with the key-based method calls in old files.
                if (op === OPS.CALL_METHOD) fnv = obj[fnv];
              }
              push(invoke(op, fnv, obj, stack, start, n, fn.isMiniVm));
              break;
            case OPS.RET:
              val = pop();
              if (regions) closeIterators(pc - 1, -1, false);
              return val;
            case OPS.GET_PROP:
              key = K[code[pc++]];
              sp = vh.getProp(stack, sp, key);
              break;
            case OPS.SET_PROP:
              val = pop(); obj = pop(); key = K[code[pc++]];
              if (obj == null) throw new TypeError('Cannot set properties of ' + obj);
              obj[key] = val; push(val);
              break;
            case OPS.GET_ELEM:
              key = pop(); obj = pop();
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
              // AWAIT and YIELD are distinct suspension points for async generators.
              val = yield fn.isGenerator ? { type: 'await', value: val } : val;
              push(val);
              break;
            case OPS.JMP_IF_NOT_UNDEF: a = code[pc++]; if (stack[sp - 1] !== undefined) pc = a; break;
            case OPS.REST_ARGS: push(Array.prototype.slice.call(args || [], code[pc++])); break;
            case OPS.SLICE_FROM: obj = pop(); push(Array.prototype.slice.call(obj || [], code[pc++])); break;
            case OPS.YIELD:
            case OPS.YIELD_STAR: {
              // Native delegation forwards next/throw/return. A consumer's
              // return exits without resuming the instruction or throwing.
              var returning = true;
              val = pop();
              try {
                if (fn.isAsync) {
                  push(yield { type: op === OPS.YIELD ? 'yield' : 'delegate', value: val });
                } else {
                  push(op === OPS.YIELD ? yield val : yield* val);
                }
                returning = false;
              } catch (sentError) {
                returning = false;
                throw sentError;
              } finally {
                if (returning && regions) closeIterators(pc - 1, -1, false);
              }
              break;
            }
            case OPS.LOAD_THIS: push(thisArg); break;
            case OPS.PUSH_ARGUMENTS: push(Array.prototype.slice.call(args || [])); break;
            case OPS.GET_GLOBAL:
              key = K[code[pc++]];
              if (!(key in G)) throw new ReferenceError(key + ' is not defined');
              push(G[key]);
              break;
            case OPS.UPVAL_LOAD: push(upcells[code[pc++]].v); break;
            case OPS.UPVAL_STORE: upcells[code[pc++]].v = pop(); break;
            case OPS.CLOSURE:
              cid = code[pc++];
              var cnt = code[pc++];
              var ucells = new Array(cnt);
              for (var ci = 0; ci < cnt; ci++) {
                var uk = code[pc++]; var ui = code[pc++];
                ucells[ci] = (uk === 0) ? getCell(ui) : upcells[ui];
              }
              push(makeClosure(cid, ucells, thisArg));
              break;
            case OPS.FOR_START:
              var kind = code[pc++];
              obj = pop();
              var iterator = kind === 1 ? enumerableKeys(obj) : requireObject(obj[Symbol.iterator]());
              push({ iterator: iterator, next: iterator.next });
              break;
            case OPS.FOR_STEP:
              var fslot = code[pc++];
              var vslot = code[pc++];
              var fit = readSlot(fslot);
              var fres = requireObject(callWith(fit.next, fit.iterator));
              if (fres.done) {
                writeSlot(fslot, undefined);
                push(false);
              } else {
                val = fres.value;
                var freshCells = fn.iterationCells && fn.iterationCells[fslot];
                if (freshCells) {
                  for (i = 0; i < freshCells.length; i++) cellMap[freshCells[i]] = { v: undefined };
                }
                writeSlot(vslot, val);
                push(true);
              }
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
        if (regions) closeIterators(at, h ? h.handler : -1, true);
        if (!h) throw e;
        sp = h.stack;
        stack.length = sp;
        push(e);
        pc = h.handler;
      }
    }
  }

  var miniVmId = null;
  function setMiniId(id) { miniVmId = id; }

  function makeClosure(id, ucells, lexicalThis) {
    var metadata = registry[id];
    function receiver(value) {
      if (!metadata || !metadata.sloppyThis) return value;
      return value == null ? G : Object(value);
    }
    // Closures have no source wrapper. Match the async generator protocol
    // emitted for top-level functions in asyncFunctionBody.
    var closure;
    if (metadata && metadata.lexicalThis) {
      closure = (...args) => exec(id, args, lexicalThis, ucells);
    } else if (metadata && metadata.isGenerator && metadata.isAsync) {
      closure = async function* () {
        var it = exec(id, arguments, receiver(this), ucells);
        var step = it.next();
        try {
          while (!step.done) {
            var task = step.value, result;
            try {
              if (task.type === 'await') result = await task.value;
              else if (task.type === 'yield') result = yield task.value;
              else result = yield* task.value;
            } catch (error) { step = it.throw(error); continue; }
            step = it.next(result);
          }
          return step.value;
        } finally {
          if (!step.done) it.return();
        }
      };
    } else {
      closure = function () { return exec(id, arguments, receiver(this), ucells); };
    }
    // Preserve the descriptors of native functions, including arity before
    // the first default or rest parameter. Older definitions have no fields.
    if (metadata && metadata.closureLength !== undefined) {
      Object.defineProperties(closure, {
        name: { value: metadata.closureName, configurable: true },
        length: { value: metadata.closureLength, configurable: true }
      });
    }
    return closure;
  }

  function readGlobal(key) {
    if (!(key in G)) throw new ReferenceError(key + ' is not defined');
    return G[key];
  }

  function closeInner(id, bindings, cells) {
    var parentSlots = this.locals;
    var captured = bindings.map(function (spec) {
      return cells[spec[0] === 0 ? spec[1] : parentSlots + spec[1]];
    });
    return makeClosure(id, captured);
  }

  function expandArguments(values, source) {
    // Use JS iterator semantics, including abrupt completion, before
    // evaluating the next argument or entering the callee.
    var items = [...source];
    for (var i = 0; i < items.length; i++) values.push(items[i]);
  }

  function callInner(kind, callee, receiver, values) {
    var op = kind === 2 ? OPS.NEW : kind === 1 ? OPS.CALL_RECEIVER : OPS.CALL;
    return invoke(op, callee, receiver, values, 0, values.length);
  }

  function boxScope(value) {
    if (value == null) throw new TypeError('Cannot convert undefined or null to object');
    return Object(value);
  }

  function innerArguments(fn, args, upcells, scope) {
    var stats = nestedStats[fn.id];
    if (!stats) stats = nestedStats[fn.id] = { name: fn.name, calls: 0, steps: 0, nativeScopeCalls: 0 };
    stats.calls++;
    // A closure shares references only to cells that it captures. All other
    // cells and the inner operand stack have per-invocation lifetimes.
    var cells = new Array(fn.slots);
    for (var i = 0; i < cells.length; i++) {
      cells[i] = { v: i < fn.params.length && args && i < args.length ? args[i] : undefined };
    }
    if (upcells) for (var j = 0; j < upcells.length; j++) cells.push(upcells[j]);
    return [fn.nested.code, fn.nested.consts, {
      cells: cells, locals: fn.slots, stats: stats,
      readGlobal: readGlobal, close: closeInner, expand: expandArguments, invoke: callInner,
      unscopables: Symbol.unscopables, box: boxScope,
      scope: function (values) { stats.nativeScopeCalls++; return scope(values); }
    }];
  }

  function* asyncSteps(gen, t0) {
    var value = yield* gen;
    if (defense) defense.afterExec(t0);
    return value;
  }

  function runDecoy(fn) {
    if (!fn || !fn.decoy || typeof fn.decoy.offset !== 'number') {
      return { value: undefined, steps: 0 };
    }
    var engine = createEngine();
    var code;
    try { code = unmask(fn); } catch (e) { return { value: undefined, steps: 0 }; }
    var perm = fn.perm || null;
    var vmap = fn.vmap || null;
    var K = fn.consts || [];
    var pc = fn.decoy.offset;
    if (pc < 0 || pc >= code.length) return { value: undefined, steps: 0 };
    var stack = engine.stack;
    var sp = 0;
    var steps = 0;
    var maxSteps = 512;
    try {
      while (pc >= 0 && pc < code.length && steps < maxSteps) {
        var rawOp = code[pc++];
        var op = engine.decode(rawOp, perm, vmap);
        var vh = activeHandlers[engine.lastVariant];
        steps++;
        if (op === OPS.RET) {
          decoyExecutions++;
          decoySteps += steps;
          return { value: sp > 0 ? stack[--sp] : undefined, steps: steps };
        }
        if (op === OPS.PUSH_K) { sp = vh.pushK(stack, sp, K[code[pc++]]); }
        else if (op === OPS.PUSH_UNDEF) { stack[sp++] = undefined; }
        else if (op === OPS.PUSH_NULL) { stack[sp++] = null; }
        else if (op === OPS.PUSH_TRUE) { stack[sp++] = true; }
        else if (op === OPS.PUSH_FALSE) { stack[sp++] = false; }
        else if (op === OPS.POP) { if (sp > 0) sp--; }
        else if (op === OPS.DUP) { stack[sp++] = sp > 0 ? stack[sp - 1] : undefined; }
        else if (op === OPS.SWAP) {
          if (sp >= 2) { var t = stack[sp - 1]; stack[sp - 1] = stack[sp - 2]; stack[sp - 2] = t; }
        }
        else if (op >= OPS.ADD && op <= OPS.INSTANCEOF) { sp = vh.bin(op, stack, sp); }
        else if (op >= OPS.NEG && op <= OPS.VOID) { sp = vh.unary(op, stack, sp); }
        else break;
      }
    } catch (e) { /* tampered decoy code still falls back safely */ }
    decoyExecutions++;
    decoySteps += steps;
    return { value: sp > 0 ? stack[sp - 1] : undefined, steps: steps };
  }

  function exec(id, args, thisArg, upcells, nativeAwait, scope) {
    var fn = registry[id];
    if (!fn) throw new Error('SAH: unknown function #' + id);
    var t0 = defense ? defense.now() : 0;
    if (defense) {
      var useDecoy = false;
      var decoy;
      if (typeof defense.shouldDecoy === 'function') {
        if (defense.shouldDecoy(id, fn, args)) {
          var decoyRun = runDecoy(fn);
          decoy = defense.finalizeDecoy(id, args, fn, decoyRun.value, decoyRun.steps);
          useDecoy = true;
        }
      } else {
        decoy = defense.beforeExec(id, fn, args);
        useDecoy = decoy !== null && decoy !== undefined;
      }
      if (useDecoy) {
        if (fn.isAsync && !nativeAwait) return Promise.resolve(decoy);
        if (fn.isGenerator || nativeAwait) return (function* () { return decoy; })();
        return decoy;
      }
    }
    var asynchronous = fn.isAsync;
    if (fn.nested) {
      if (miniVmId === null || !registry[miniVmId]) throw new Error('SAH: nested VM interpreter not registered');
      args = innerArguments(fn, args, upcells, scope);
      fn = registry[miniVmId];
      upcells = null;
      thisArg = undefined;
    }
    if (!asynchronous && !fn.isGenerator) {
      var r = runSync(fn, args, thisArg, upcells);
      if (defense) defense.afterExec(t0);
      return r;
    }
    // A suspended function owns an engine until its iterator is released.
    // It never occupies or mutates a pool entry while suspended.
    var suspended = createEngine(suspendedPrograms);
    var gen = suspended.start(fn, args, thisArg, upcells);
    suspendedStats.decodedPrograms += suspended.decodedPrograms;
    suspendedStats.cacheHits += suspended.cacheHits;
    if (fn.isGenerator) {
      if (defense) defense.afterExec(t0);
      return gen;
    }
    if (nativeAwait) return asyncSteps(gen, t0);
    return new Promise(function (resolve, reject) {
      function step(method, arg) {
        var res;
        try { res = gen[method](arg); } catch (e) { reject(e); return; }
        if (res.done) {
          if (defense) defense.afterExec(t0);
          resolve(res.value);
          return;
        }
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
    executionStats: executionStats,
    nextId: function () { return nextId++; },
    OPS: OPS,
    keyOf: keyOf,
    hash32: hash32,
    setMiniId: setMiniId,
    _getMeta: function (id) { return registry[id]; }
  };

  var exposed = api;
  if (defense && defense.init) {
    try { exposed = defense.init(G.__SAH_DEFENSE_CONFIG__ || null, api, root.__sahGuard || null); }
    catch (e) { exposed = api; }
  }
  root.__sah = exposed;
  if (typeof module !== 'undefined' && module.exports) module.exports = exposed;
})(typeof globalThis !== 'undefined' ? globalThis : this);
