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
    JMP_IF_NOT_UNDEF: 64, REST_ARGS: 65, SLICE_FROM: 66, YIELD: 67, YIELD_STAR: 68, CALL_RECEIVER: 69, UPDATE_VALUE: 70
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
  function createEngine() {
    var programs = new WeakMap();
    var engine = {
      busy: false, calls: 0, slots: [], stack: [],
      decodedPrograms: 0, cacheHits: 0, instructions: 0, fused: [0, 0, 0, 0],
      start: function (fn, args, receiver, cells) {
        var program = programs.get(fn);
        if (program) {
          engine.cacheHits++;
        } else {
          program = { code: unmask(fn), perm: fn.perm || null };
          programs.set(fn, program);
          engine.decodedPrograms++;
        }
        engine.calls++;
        return run(fn, args, receiver, cells, engine, program);
      },
      decode: function (op, table) {
        engine.instructions++;
        return table ? table[op] : op;
      }
    };
    return engine;
  }

  var execution = typeof __SAH_EXECUTION_OPTIONS__ === 'undefined' ? {} : __SAH_EXECUTION_OPTIONS__;
  var capacity = execution && execution.enginePoolSize;
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 32) capacity = 1;
  var superOps = !!(execution && execution.superOps === true);
  var engines = [], cursor = 0, overflow = 0, fusedPairs = 0;
  for (var ei = 0; ei < capacity; ei++) {
    engines.push(createEngine());
  }

  // Only argument count selects the path. Common arities avoid allocating
  // a temporary array. The zero slot handles any number of arguments.
  var variants = execution && execution.handlerVariants;
  if (!Number.isInteger(variants) || variants < 1 || variants > 8) variants = 1;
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
      enginePoolSize: engines.length, superOps: superOps, fusedPairs: fusedPairs,
      handlerVariants: variants,
      callHandlers: { plain: plainCalls.slice(), method: methodCalls.slice(), construct: constructCalls.slice() },
      overflow: overflow,
      calls: engines.map(function (engine) { return engine.calls; }),
      engines: engines.map(function (engine, id) {
        return { id: id, calls: engine.calls, decodedPrograms: engine.decodedPrograms,
          cacheHits: engine.cacheHits, instructions: engine.instructions, fused: engine.fused.slice() };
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

  function* run(fn, args, thisArg, upcells, engine, program) {
    upcells = upcells || [];
    var code = program.code;
    var perm = program.perm;
    var K = fn.consts;
    var stack = engine.stack;
    var sp = 0;
    var slots = engine.slots;
    slots.length = fn.slots;
    for (var i = 0; i < slots.length; i++) slots[i] = undefined;
    var argLen = args ? args.length : 0;
    for (i = 0; i < argLen && i < slots.length; i++) slots[i] = args[i];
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

    function push(v) { stack[sp++] = v; }
    function pop() { return stack[--sp]; }

    while (true) {
      try {
        while (true) {
          var rawOp = code[pc++];
          var op = engine.decode(rawOp, perm);
          var a, b, c, obj, key, val, fnv, arr, n, cid;
          switch (op) {
            case OPS.PUSH_K: push(K[code[pc++]]); break;
            case OPS.PUSH_UNDEF: push(undefined); break;
            case OPS.PUSH_NULL: push(null); break;
            case OPS.PUSH_TRUE: push(true); break;
            case OPS.PUSH_FALSE: push(false); break;
            case OPS.LOAD_ARG: push(readSlot(code[pc++])); break;
            case OPS.STORE_ARG: writeSlot(code[pc++], pop()); break;
            case OPS.LOAD_LOCAL:
              a = readSlot(code[pc++]);
              // Fuse adjacent reads in the interpreter only. The original
              // instructions and all branch / exception offsets are intact.
              if (superOps) {
                b = perm ? perm[code[pc]] : code[pc];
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
                  return a;
                }
              }
              push(a);
              break;
            case OPS.STORE_LOCAL: writeSlot(code[pc++], pop()); break;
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
            case OPS.UPDATE_VALUE:
              // Preserve native coercion order and the original numeric type.
              // The following store consumes the new value, leaving the result.
              a = pop();
              c = code[pc++];
              b = (c & 1) ? a++ : a--;
              push((c & 2) ? a : b);
              push(a);
              break;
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
            case OPS.RET: return pop();
            case OPS.GET_PROP:
              obj = pop();
              push(obj[K[code[pc++]]]);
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
              val = yield val; // suspend; driver resumes with resolved value
              push(val);
              break;
            case OPS.JMP_IF_NOT_UNDEF: a = code[pc++]; if (stack[sp - 1] !== undefined) pc = a; break;
            case OPS.REST_ARGS: push(Array.prototype.slice.call(args || [], code[pc++])); break;
            case OPS.SLICE_FROM: obj = pop(); push(Array.prototype.slice.call(obj || [], code[pc++])); break;
            case OPS.YIELD:
              val = pop();
              val = yield { __sahYield: val };
              push(val);
              break;
            case OPS.YIELD_STAR: {
              obj = pop();
              var it = obj[Symbol.iterator]();
              var sent = undefined;
              while (true) {
                var step = it.next(sent);
                if (step.done) { push(step.value); break; }
                sent = yield { __sahYield: step.value };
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
              push(makeClosure(cid, ucells));
              break;
            case OPS.FOR_START:
              var kind = code[pc++];
              obj = pop();
              if (kind === 1) obj = Object.keys(obj);
              push(obj[Symbol.iterator]());
              break;
            case OPS.FOR_STEP:
              var fslot = code[pc++];
              var vslot = code[pc++];
              var fit = readSlot(fslot);
              var fres = fit.next();
              if (fres.done) push(false);
              else { writeSlot(vslot, fres.value); push(true); }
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

  var miniVmId = null;
  function setMiniId(id) { miniVmId = id; }

  function makeClosure(id, ucells) {
    var metadata = registry[id];
    var closure = function () {
      return exec(id, arguments, this, ucells);
    };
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

  // Drive VM inner generator with a JS generator to provide full iterator protocol (next/throw/return + yield*)
  function* driveGenIterator(gen) {
    var input;
    var mode = 'next';
    while (true) {
      var r;
      if (mode === 'throw') { mode = 'next'; r = gen.throw(input); }
      else { r = gen.next(input); }
      if (r.done) return r.value;
      try {
        input = yield r.value.__sahYield;
        mode = 'next';
      } catch (e) {
        input = e;
        mode = 'throw';
      }
    }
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

  function exec(id, args, thisArg, upcells, nativeAwait, scope) {
    var fn = registry[id];
    if (!fn) throw new Error('SAH: unknown function #' + id);
    var t0 = defense ? defense.now() : 0;
    var decoy = defense ? defense.beforeExec(id, fn, args) : null;
    if (decoy !== null && decoy !== undefined) {
      if (fn.isAsync && !nativeAwait) return Promise.resolve(decoy);
      if (fn.isGenerator || nativeAwait) return (function* () { return decoy; })();
      return decoy;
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
    var gen = createEngine().start(fn, args, thisArg, upcells);
    if (fn.isGenerator) {
      var it = driveGenIterator(gen);
      if (defense) defense.afterExec(t0);
      return it;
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
