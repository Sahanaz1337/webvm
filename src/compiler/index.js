'use strict';

const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const generate = require('@babel/generator').default;
const t = require('@babel/types');

const OPS = require('../runtime/sah-runtime.js').OPS;
const blake3 = require('../crypto/blake3.js');

class Unsupported extends Error {}
function fail(msg) { throw new Unsupported(msg); }

const BIN = {
  '+': OPS.ADD, '-': OPS.SUB, '*': OPS.MUL, '/': OPS.DIV, '%': OPS.MOD, '**': OPS.POW,
  '&': OPS.BIT_AND, '|': OPS.BIT_OR, '^': OPS.BIT_XOR, '<<': OPS.SHL, '>>': OPS.SHR, '>>>': OPS.USHR,
  '<': OPS.LT, '>': OPS.GT, '<=': OPS.LE, '>=': OPS.GE,
  '==': OPS.EQ, '!=': OPS.NEQ, '===': OPS.SEQ, '!==': OPS.SNEQ,
  in: OPS.IN, instanceof: OPS.INSTANCEOF
};

const NUM_OPCODES = 72;

function blake3Mask(plain, meta) {
  const keyMaterial = JSON.stringify(meta.consts) + '|' + (meta.params || []).join(',') + '|' + (meta.name || '');
  const key32 = blake3.hashBytes(keyMaterial);
  const stream = blake3.xofBytes('webvm-bc|' + (meta.name || '') + '|' + (meta.params || []).join(','), plain.length * 4, key32);
  const out = new Array(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const w = (stream[i * 4] | (stream[i * 4 + 1] << 8) | (stream[i * 4 + 2] << 16) | (stream[i * 4 + 3] << 24)) | 0;
    out[i] = (plain[i] ^ w) | 0;
  }
  return out;
}

function normalizeVariants(v) {
  return Number.isInteger(v) && v >= 1 && v <= 8 ? v : 1;
}

function shufflePerm(n, decoys, variants = 1, randomize = true) {
  const v = normalizeVariants(variants);
  const total = n * v;
  const arr = new Array(total);
  for (let i = 0; i < total; i++) arr[i] = i;
  if (randomize) {
    for (let i = total - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
  }
  const toLocal = new Array(n);
  const perm = new Array(total + decoys);
  const vmap = new Array(total + decoys);
  for (let op = 0; op < n; op++) {
    const group = new Array(v);
    for (let k = 0; k < v; k++) {
      const local = arr[op * v + k];
      group[k] = local;
      perm[local] = op;
      vmap[local] = k;
    }
    toLocal[op] = group;
  }
  for (let i = total; i < total + decoys; i++) {
    perm[i] = Math.floor(Math.random() * n);
    vmap[i] = Math.floor(Math.random() * v);
  }
  return { toLocal, perm, vmap };
}

// ---------------- inner mini VM for nestedVM (VM-in-VM) ----------------

// Compiled once as bytecode. The driver advances this frame synchronously
// until it encounters a real await, retaining the caller's Promise schedule.
const MINI_SRC = `async function sahMiniVM(code, K, env) {
  var slots = env.cells;
  var stack = [];
  var pc = 0;
  while (true) {
    var op = code[pc];
    var a = code[pc + 1];
    var b = code[pc + 2];
    pc = pc + 3;
    env.stats.steps = env.stats.steps + 1;
    if (op === 1) { stack.push(K[a]); }
    else if (op === 2) { stack.push(slots[a].v); }
    else if (op === 3) {
      if (b) { slots[a] = { v: stack.pop() }; }
      else { slots[a].v = stack.pop(); }
    }
    else if (op === 4) { b = stack.pop(); a = stack.pop(); stack.push(a + b); }
    else if (op === 5) { b = stack.pop(); a = stack.pop(); stack.push(a - b); }
    else if (op === 6) { b = stack.pop(); a = stack.pop(); stack.push(a * b); }
    else if (op === 7) { b = stack.pop(); a = stack.pop(); stack.push(a / b); }
    else if (op === 8) { b = stack.pop(); a = stack.pop(); stack.push(a % b); }
    else if (op === 9) { b = stack.pop(); a = stack.pop(); stack.push(a < b); }
    else if (op === 10) { b = stack.pop(); a = stack.pop(); stack.push(a > b); }
    else if (op === 11) { b = stack.pop(); a = stack.pop(); stack.push(a <= b); }
    else if (op === 12) { b = stack.pop(); a = stack.pop(); stack.push(a >= b); }
    else if (op === 13) { b = stack.pop(); a = stack.pop(); stack.push(a == b); }
    else if (op === 14) { b = stack.pop(); a = stack.pop(); stack.push(a != b); }
    else if (op === 15) { b = stack.pop(); a = stack.pop(); stack.push(a === b); }
    else if (op === 16) { b = stack.pop(); a = stack.pop(); stack.push(a !== b); }
    else if (op === 17) { stack.push(!stack.pop()); }
    else if (op === 18) { stack.push(-stack.pop()); }
    else if (op === 19) {
      var current = slots[a].v;
      var previous;
      if (b & 1) { previous = current++; } else { previous = current--; }
      slots[a].v = current;
      stack.push((b & 2) ? current : previous);
    }
    else if (op === 20) { pc = a; }
    else if (op === 21) { if (!stack.pop()) { pc = a; } }
    else if (op === 22) { if (stack.pop()) { pc = a; } }
    else if (op === 23) { stack.pop(); }
    else if (op === 24) { stack.push(stack.pop()[K[a]]); }
    else if (op === 25) { b = stack.pop(); stack.push(stack.pop()[b]); }
    else if (op === 26) { stack.push(env.readGlobal(K[a])); }
    else if (op === 27) { stack.push(env.close(a, K[b], slots)); }
    else if (op === 28) { throw stack.pop(); }
    else if (op === 29) { stack.push(await stack.pop()); }
    else if (op === 30) { return stack.pop(); }
    else if (op === 31) { stack.push([]); }
    else if (op === 32) { b = stack.pop(); stack[stack.length - 1].push(b); }
    else if (op === 33) { b = stack.pop(); env.expand(stack[stack.length - 1], b); }
    else if (op === 34) {
      var values = stack.pop();
      var callee = stack.pop();
      var receiver;
      if (a === 1) { receiver = stack.pop(); } else { receiver = undefined; }
      stack.push(env.invoke(a, callee, receiver, values));
    }
    else if (op === 35) { stack.push(stack[stack.length - 1]); }
    else if (op === 36) { stack.push(undefined); }
    else if (op === 37) { stack.push(env.scope(slots)); }
    else if (op === 38) {
      var scope = env.box(stack.pop());
      var key = K[a];
      var found = key in scope;
      if (found) {
        var blocked = scope[env.unscopables];
        if (blocked !== null && (typeof blocked === 'object' || typeof blocked === 'function')) {
          if (blocked[key]) { found = false; }
        }
      }
      if (found) { stack.push(scope[key]); }
      else { stack.push(env.scope()); }
    }
    else { throw new Error('Unknown inner instruction'); }
    if (pc < 0 || pc >= code.length) { return undefined; }
  }
}`;

const MBIN = { '+': 4, '-': 5, '*': 6, '/': 7, '%': 8, '<': 9, '>': 10, '<=': 11, '>=': 12, '==': 13, '!=': 14, '===': 15, '!==': 16 };

class MiniEmitter {
  constructor(em) {
    this.outer = em;
    this.node = em.node;
    this.code = [];
    this.consts = [];
    this.slots = new Map(em.slots);
    if (new Set(this.node.params.map(p => p.name)).size !== this.node.params.length) fail('mini duplicate param');
    for (const p of this.node.params) {
      if (p.type !== 'Identifier') fail('mini param');
    }
    for (const [name, index] of em.upIndexMap) this.slots.set(name, em.slotCount + index);
  }
  member(e, method) {
    if (e.optional || t.isSuper(e.object) || t.isPrivateName(e.property)) fail('mini member');
    this.expr(e.object);
    if (method) this.e(35);
    if (e.computed) { this.expr(e.property); this.e(25); }
    else this.e(24, this.k(e.property.name));
  }
  call(e) {
    const construct = t.isNewExpression(e);
    const method = !construct && t.isMemberExpression(e.callee);
    if (e.optional || t.isSuper(e.callee) || t.isImport(e.callee)) fail('mini call');
    if (method) this.member(e.callee, true);
    else this.expr(e.callee);
    this.e(31);
    for (const arg of e.arguments) {
      const spread = t.isSpreadElement(arg);
      this.expr(spread ? arg.argument : arg);
      this.e(spread ? 33 : 32);
    }
    this.e(34, construct ? 2 : method ? 1 : 0);
  }
  k(v) { const i = this.consts.length; this.consts.push(v); return i; }
  e(op, a = 0, b = 0) { this.code.push(op, a, b); return this.code.length - 3; }
  jump(op) { return this.e(op, -1, 0); }
  at() { return this.code.length; }
  patch(i, target) { this.code[i + 1] = target; }
  stmt(s) {
    switch (s.type) {
      case 'VariableDeclaration':
        for (const d of s.declarations) {
          if (d.id.type !== 'Identifier' || !d.init) fail('mini decl');
          for (const slot of this.outer.loopBindings(d.id)) {
            this.e(36);
            this.e(3, slot, 1);
          }
          this.expr(d.init);
          this.e(3, this.slots.get(d.id.name));
        }
        break;
      // An expression produces one value. A statement discards it, including
      // in a loop, so an empty return cannot observe a previous expression.
      case 'ExpressionStatement': this.discard(s.expression); break;
      case 'BlockStatement': for (const x of s.body) this.stmt(x); break;
      case 'WithStatement':
        if (!this.outer.scopePlan || this.outer.scopePlan.kind !== 'with') fail('mini with');
        this.expr(s.object);
        this.e(38, this.k(this.outer.scopePlan.name));
        this.e(30);
        break;
      case 'ThrowStatement':
        this.expr(s.argument);
        this.e(28);
        break;
      case 'ReturnStatement':
        if (s.argument) this.expr(s.argument);
        this.e(30);
        break;
      case 'IfStatement': {
        this.expr(s.test);
        const jf = this.jump(21);
        this.stmt(s.consequent);
        if (s.alternate) {
          const je = this.jump(20);
          this.patch(jf, this.at());
          this.stmt(s.alternate);
          this.patch(je, this.at());
        } else this.patch(jf, this.at());
        break;
      }
      case 'WhileStatement': {
        const st = this.at();
        this.expr(s.test);
        const jf = this.jump(21);
        this.stmt(s.body);
        this.e(20, st);
        const end = this.at();
        this.patch(jf, end);
        break;
      }
      case 'ForStatement': {
        if (s.init) this.stmt(s.init);
        const cloneIteration = () => {
          for (const slot of this.outer.iterationBindings(s.init)) {
            this.e(2, slot);
            this.e(3, slot, 1);
          }
        };
        cloneIteration();
        const cond = this.at();
        let jf = -1;
        if (s.test) { this.expr(s.test); jf = this.jump(21); }
        this.stmt(s.body);
        cloneIteration();
        if (s.update) this.discard(s.update);
        this.e(20, cond);
        const end = this.at();
        if (jf !== -1) this.patch(jf, end);
        break;
      }
      default: fail('mini stmt ' + s.type);
    }
  }
  discard(expression) {
    this.expr(expression);
    this.e(23);
  }
  expr(e) {
    switch (e.type) {
      case 'StringLiteral':
      case 'BooleanLiteral':
      case 'NumericLiteral': this.e(1, this.k(e.value)); break;
      case 'NullLiteral': this.e(1, this.k(null)); break;
      case 'MemberExpression': this.member(e, false); break;
      case 'AwaitExpression': this.expr(e.argument); this.e(29); break;
      case 'FunctionExpression': {
        const child = this.outer.closures.get(e);
        if (!child) fail('mini closure');
        this.e(27, child.id, this.k(child.specs));
        break;
      }
      case 'NewExpression':
      case 'CallExpression':
        if (this.outer.scopePlan && this.outer.scopePlan.call === e) this.e(37);
        else this.call(e);
        break;
      case 'Identifier':
        if (this.slots.has(e.name)) this.e(2, this.slots.get(e.name));
        else if (e.name === 'undefined') this.e(36);
        else if (this.outer.globalNames.has(e.name)) this.e(26, this.k(e.name));
        else fail('mini id');
        break;
      case 'BinaryExpression': {
        const op = MBIN[e.operator];
        if (!op) fail('mini bin');
        this.expr(e.left); this.expr(e.right); this.e(op);
        break;
      }
      case 'UnaryExpression':
        if (e.operator !== '-' && e.operator !== '!') fail('mini unary');
        this.expr(e.argument); this.e(e.operator === '-' ? 18 : 17);
        break;
      case 'UpdateExpression': {
        if (e.argument.type !== 'Identifier' || !this.slots.has(e.argument.name)) fail('mini update');
        const sl = this.slots.get(e.argument.name);
        // A numeric update performs ToNumeric exactly once, preserving BigInt.
        this.e(19, sl, (e.operator === '++' ? 1 : 0) | (e.prefix ? 2 : 0));
        break;
      }
      case 'AssignmentExpression': {
        if (e.left.type !== 'Identifier' || !this.slots.has(e.left.name)) fail('mini assign');
        const sl = this.slots.get(e.left.name);
        if (e.operator === '=') this.expr(e.right);
        else {
          const b = MBIN[e.operator.slice(0, -1)];
          if (!b) fail('mini op');
          this.e(2, sl); this.expr(e.right); this.e(b);
        }
        this.e(3, sl);
        this.e(2, sl);
        break;
      }
      default: fail('mini expr ' + e.type);
    }
  }
  run() {
    if (this.node.body.type !== 'BlockStatement') { this.expr(this.node.body); this.e(30); return this; }
    for (const s of this.node.body.body) this.stmt(s);
    this.e(30);
    return this;
  }
}

// ---------------- main VM emitter ----------------

class Emitter {
  constructor(fnPath, node, opts = {}) {
    this.fnPath = fnPath;
    this.node = node;
    this.parent = opts.parent || null;
    this.allDefs = opts.allDefs || [];
    this.pathMap = opts.pathMap || new WeakMap();
    this.idRef = opts.idRef || { next: opts.id || 1 };
    this.permEnabled = opts.opcodeRandomization !== false;
    this.handlerVariants = normalizeVariants(opts.handlerVariants);
    this.decoys = opts.handlerDecoys === undefined ? 16 : opts.handlerDecoys;
    this.nestedVMEnabled = !!opts.nestedVM;
    this.doneSet = opts.doneSet || new WeakSet();
    this.outcomes = this.parent ? this.parent.outcomes : opts.outcomes;

    this.code = [];
    this.opPositions = new Set();
    this.consts = [];
    this.constMap = new Map();
    this.handlers = [];
    this.iteratorRegions = [];
    this.iterationCells = {};
    this.loops = [];
    this.slots = new Map();
    this.slotCount = 0;
    this.paramUnpack = [];
    this.cellSlots = new Set();
    this.loopCaptures = new Set();
    this.closures = new Map();
    this.upNames = [];
    this.upIndexMap = new Map();
    this.globalNames = new Set();
  }

  addConst(v) {
    const k = JSON.stringify(v) + ':' + typeof v;
    if (this.constMap.has(k)) return this.constMap.get(k);
    const idx = this.consts.length;
    this.consts.push(v);
    this.constMap.set(k, idx);
    return idx;
  }

  op(opcode, ...operands) {
    this.opPositions.add(this.code.length);
    for (const w of [opcode, ...operands]) this.code.push(w);
    return this.code.length - operands.length - 1;
  }

  emitJump(op) { this.opPositions.add(this.code.length); this.code.push(op); const idx = this.code.length; this.code.push(-1); return idx; }
  patch(idx, target) { this.code[idx] = target; }
  here() { return this.code.length; }

  declare(name, kind) {
    if (this.slots.has(name)) {
      if (kind === 'var' || kind === 'param') return this.slots.get(name);
      fail('duplicate declaration ' + name);
    }
    const s = this.slotCount++;
    this.slots.set(name, s);
    return s;
  }

  ensureUp(name) {
    if (this.upIndexMap.has(name)) return this.upIndexMap.get(name);
    const idx = this.upNames.length;
    this.upNames.push(name);
    this.upIndexMap.set(name, idx);
    return idx;
  }

  resolveUpForChild(name) {
    if (this.slots.has(name)) {
      const s = this.slots.get(name);
      this.cellSlots.add(s);
      return [0, s];
    }
    return [1, this.ensureUp(name)];
  }

  collectPatternNames(pat, cb) {
    if (pat.type === 'Identifier') cb(pat.name);
    else if (pat.type === 'ArrayPattern') {
      for (const e of pat.elements) { if (!e) continue; this.collectPatternNames(e.type === 'AssignmentPattern' ? e.left : e, cb); }
    } else if (pat.type === 'ObjectPattern') {
      for (const pr of pat.properties) {
        if (pr.type !== 'ObjectProperty') fail('object rest');
        this.collectPatternNames(pr.value.type === 'AssignmentPattern' ? pr.value.left : pr.value, cb);
      }
    } else fail('pattern ' + pat.type);
  }

  unpackPattern(pat, sourceSlot) {
    if (pat.type === 'AssignmentPattern') {
      const dst = this.declare('__defv' + this.slotCount, 'var');
      this.op(OPS.LOAD_LOCAL, sourceSlot);
      const jKeep = this.emitJump(OPS.JMP_IF_NOT_UNDEF);
      this.op(OPS.POP);
      this.expr(pat.right);
      this.patch(jKeep, this.here());
      this.op(OPS.STORE_LOCAL, dst);
      this.unpackPattern(pat.left, dst);
      return;
    }
    if (pat.type === 'Identifier') {
      this.op(OPS.LOAD_LOCAL, sourceSlot);
      this.op(OPS.STORE_LOCAL, this.slots.get(pat.name));
      return;
    }
    if (pat.type === 'ArrayPattern') {
      for (let i = 0; i < pat.elements.length; i++) {
        const e = pat.elements[i];
        if (!e) continue;
        if (e.type === 'RestElement') {
          if (e.argument.type !== 'Identifier') fail('rest pattern target');
          const rslot = this.slots.get(e.argument.name);
          this.op(OPS.LOAD_LOCAL, sourceSlot);
          this.op(OPS.SLICE_FROM, i);
          this.op(OPS.STORE_LOCAL, rslot);
          continue;
        }
        const eslot = this.declare('__ptmp' + i + '_' + this.slotCount, 'var');
        this.op(OPS.LOAD_LOCAL, sourceSlot);
        this.op(OPS.PUSH_K, this.addConst(i));
        this.op(OPS.GET_ELEM);
        this.op(OPS.STORE_LOCAL, eslot);
        this.unpackPattern(e, eslot);
      }
      return;
    }
    if (pat.type === 'ObjectPattern') {
      for (const pr of pat.properties) {
        const val = pr.value;
        const eslot = this.declare('__otmp' + this.slotCount, 'var');
        this.op(OPS.LOAD_LOCAL, sourceSlot);
        if (pr.computed) { this.expr(pr.key); this.op(OPS.GET_ELEM); }
        else {
          const key = pr.key.type === 'Identifier' ? pr.key.name : pr.key.value;
          this.op(OPS.GET_PROP, this.addConst(key));
        }
        this.op(OPS.STORE_LOCAL, eslot);
        this.unpackPattern(val, eslot);
      }
      return;
    }
    fail('pattern ' + pat.type);
  }

  // Only captured lexical variables need new storage on a repeated entry.
  // A var binding belongs to the function and stays shared across iterations.
  declareBinding(path, pattern, kind) {
    const repeated = kind !== 'var' && path.findParent(p => p.isFunction() || p.isLoop())?.isLoop();
    this.collectPatternNames(pattern, name => {
      const slot = this.declare(name, kind);
      if (!repeated) return;
      const binding = path.scope.getBinding(name);
      if (!binding) return;
      const outside = p => p.getFunctionParent()?.node !== this.node;
      if (binding.referencePaths.some(outside) || binding.constantViolations.some(outside)) {
        this.loopCaptures.add(slot);
      }
    });
  }

  loopBindings(pattern) {
    const slots = [];
    if (this.loopCaptures.size) this.collectPatternNames(pattern, name => {
      const slot = this.slots.get(name);
      if (this.loopCaptures.has(slot)) slots.push(slot);
    });
    return slots;
  }

  iterationBindings(init) {
    if (!t.isVariableDeclaration(init, { kind: 'let' })) return [];
    return init.declarations.flatMap(d => this.loopBindings(d.id));
  }

  freshBinding(slot, copy) {
    if (copy) this.op(OPS.LOAD_LOCAL, slot);
    else this.op(OPS.PUSH_UNDEF);
    // Negative operands initialize a new cell. Ordinary stores update it.
    this.op(OPS.STORE_LOCAL, ~slot);
  }

  prepare() {
    const node = this.node;

    // Reserve every positional argument before allocating destructured locals.
    // Otherwise the first destructuring pattern overwrites later arguments.
    const patterns = [];
    for (let pi = 0; pi < node.params.length; pi++) {
      const p = node.params[pi];
      if (p.type === 'Identifier') this.declare(p.name, 'param');
      else if (p.type === 'RestElement') {
        if (p.argument.type !== 'Identifier') fail('rest param pattern');
        if (this.slotCount <= pi) this.slotCount = pi + 1;
        this.slots.set(p.argument.name, pi);
        this.paramUnpack.push({ rest: p.argument.name, tmp: pi, restIndex: pi });
      } else if (p.type === 'AssignmentPattern') {
        const defExpr = p.right;
        const inner = p.left;
        if (this.slotCount <= pi) this.slotCount = pi + 1;
        if (inner.type === 'Identifier') {
          this.slots.set(inner.name, pi);
        } else {
          this.paramUnpack.push({ pattern: inner, defaultNode: defExpr, tmp: pi });
          patterns.push(inner);
        }
        if (inner.type === 'Identifier') this.paramUnpack.push({ pattern: inner, defaultNode: defExpr, tmp: pi });
      } else {
        if (p.type !== 'ArrayPattern' && p.type !== 'ObjectPattern') fail('param type');
        if (this.slotCount <= pi) this.slotCount = pi + 1;
        this.paramUnpack.push({ pattern: p, tmp: pi });
        patterns.push(p);
      }
    }
    for (const pattern of patterns) this.collectPatternNames(pattern, nm => this.declare(nm, 'let'));

    const self = this;
    this.fnPath.traverse({
      Function(p) {
        if (p.node === node) return;
        if (p.isFunctionDeclaration() && p.node.id) self.declare(p.node.id.name, 'var');
        p.skip();
      },
      VariableDeclarator(p) {
        self.declareBinding(p, p.node.id, p.parent.kind);
      },
      CatchClause(p) {
        if (p.node.param) self.declareBinding(p, p.node.param, 'let');
      },
      CallExpression(p) {
        if (p.node.arguments.some(arg => t.isSpreadElement(arg))) self.hasSpreadCall = true;
      },
      ReferencedIdentifier(p) {
        const b = p.scope.getBinding(p.node.name);
        if (!b && p.node.name !== 'arguments' && p.node.name !== 'undefined') self.globalNames.add(p.node.name);
      }
    });

    if (node.type === 'ArrowFunctionExpression') {
      let usesArgs = false;
      this.fnPath.traverse({
        Function(p) { if (p.node !== node) p.skip(); },
        Identifier(p) { if (p.node.name === 'arguments' && p.isReferencedIdentifier()) usesArgs = true; }
      });
      if (usesArgs) fail('arrow outer arguments');
    }
  }

  compile() {
    try {
      return this.compileBody();
    } catch (error) {
      // Identify the original failing closure even when its whole parent rolls back.
      if (error instanceof Unsupported && !error.failedNode) error.failedNode = this.node;
      throw error;
    }
  }

  compileBody() {
    this.prepare();
    // Some constructs have only an inner lowering. Never emit a dummy outer
    // call or claim a successful conversion after a failed inner compilation.
    if (this.scopePlan || (this.hasSpreadCall && this.nestedVMEnabled && !this.node.generator && !this.parent)) {
      try {
        this.inner = new MiniEmitter(this).run();
        return this;
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        fail(this.scopePlan ? this.scopePlan.kind : 'spread');
      }
    }
    for (const u of this.paramUnpack) {
      if (u.rest) { this.op(OPS.REST_ARGS, u.restIndex); this.op(OPS.STORE_LOCAL, u.tmp); }
      else if (u.defaultNode) {
        this.op(OPS.LOAD_LOCAL, u.tmp);
        const jKeep = this.emitJump(OPS.JMP_IF_NOT_UNDEF);
        this.op(OPS.POP);
        this.expr(u.defaultNode);
        this.patch(jKeep, this.here());
        this.op(OPS.STORE_LOCAL, u.tmp);
        this.unpackPattern(u.pattern, u.tmp);
      } else this.unpackPattern(u.pattern, u.tmp);
    }
    const body = this.node.body;
    if (body.type === 'BlockStatement') {
      for (const st of body.body) this.stmt(st);
      this.op(OPS.PUSH_UNDEF);
      this.op(OPS.RET);
    } else {
      this.expr(body);
      this.op(OPS.RET);
    }
    return this;
  }

  emitClosure(fnNode) {
    this.doneSet.add(fnNode);
    const childPath = this.pathMap.get(fnNode);
    const childEm = new Emitter(childPath, fnNode, {
      parent: this,
      allDefs: this.allDefs,
      pathMap: this.pathMap,
      idRef: this.idRef,
      opcodeRandomization: this.permEnabled,
      handlerVariants: this.handlerVariants,
      handlerDecoys: this.decoys,
      nestedVM: this.nestedVMEnabled,
      doneSet: this.doneSet
    }).compile();
    const cid = this.idRef.next++;
    const childMeta = buildMeta(childEm, cid, {
      opcodeRandomization: this.permEnabled,
      handlerVariants: this.handlerVariants,
      handlerDecoys: this.decoys,
      nestedVM: this.nestedVMEnabled
    });
    this.allDefs.push(childMeta);
    const specs = childEm.upNames.map((nm) => this.resolveUpForChild(nm));
    this.closures.set(fnNode, { id: cid, specs });
    this.op(OPS.CLOSURE, cid, specs.length);
    for (const [k, idx] of specs) { this.code.push(k, idx); }
  }

  // ---------- statements ----------
  stmt(node) {
    switch (node.type) {
      case 'FunctionDeclaration': {
        if (!node.id) fail('anon fn decl');
        this.emitClosure(node);
        const slot = this.slots.get(node.id.name);
        if (slot !== undefined) this.op(OPS.STORE_LOCAL, slot);
        else this.op(OPS.UPVAL_STORE, this.ensureUp(node.id.name));
        break;
      }
      case 'ExpressionStatement':
        this.expr(node.expression);
        this.op(OPS.POP);
        break;
      case 'VariableDeclaration':
        for (const d of node.declarations) {
          for (const slot of this.loopBindings(d.id)) this.freshBinding(slot, false);
          if (d.id.type !== 'Identifier') {
            if (!d.init) fail('pattern without init');
            const tmp = this.declare('__dtmp' + this.slotCount, 'var');
            this.expr(d.init);
            this.op(OPS.STORE_LOCAL, tmp);
            this.unpackPattern(d.id, tmp);
            continue;
          }
          const slot = this.slots.get(d.id.name);
          if (d.init) { this.expr(d.init); this.op(OPS.STORE_LOCAL, slot); }
          else if (node.kind !== 'var') { this.op(OPS.PUSH_UNDEF); this.op(OPS.STORE_LOCAL, slot); }
        }
        break;
      case 'ReturnStatement':
        if (node.argument) this.expr(node.argument); else this.op(OPS.PUSH_UNDEF);
        this.op(OPS.RET);
        break;
      case 'IfStatement': {
        this.expr(node.test);
        const jElse = this.emitJump(OPS.JMP_IF_FALSE);
        this.stmt(node.consequent);
        if (node.alternate) {
          const jEnd = this.emitJump(OPS.JMP);
          this.patch(jElse, this.here());
          this.stmt(node.alternate);
          this.patch(jEnd, this.here());
        } else this.patch(jElse, this.here());
        break;
      }
      case 'BlockStatement':
        for (const st of node.body) this.stmt(st);
        break;
      case 'WhileStatement': {
        const start = this.here();
        this.expr(node.test);
        const jEnd = this.emitJump(OPS.JMP_IF_FALSE);
        this.loops.push({ breaks: [], continues: [], isLoop: true });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        for (const p of ctx.continues) this.patch(p, start);
        this.op(OPS.JMP, start);
        const end = this.here();
        this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'DoWhileStatement': {
        const start = this.here();
        this.loops.push({ breaks: [], continues: [], isLoop: true });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        const condPos = this.here();
        for (const p of ctx.continues) this.patch(p, condPos);
        this.expr(node.test);
        this.op(OPS.JMP_IF_TRUE, start);
        const end = this.here();
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'ForStatement': {
        if (node.init) {
          if (node.init.type === 'VariableDeclaration') this.stmt(node.init);
          else { this.expr(node.init); this.op(OPS.POP); }
        }
        // The first test and each update use a fresh copy of the let bindings.
        const bindings = this.iterationBindings(node.init);
        for (const slot of bindings) this.freshBinding(slot, true);
        const condPos = this.here();
        let jEnd = -1;
        if (node.test) { this.expr(node.test); jEnd = this.emitJump(OPS.JMP_IF_FALSE); }
        this.loops.push({ breaks: [], continues: [], isLoop: true });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        const updatePos = this.here();
        for (const p of ctx.continues) this.patch(p, updatePos);
        for (const slot of bindings) this.freshBinding(slot, true);
        if (node.update) { this.expr(node.update); this.op(OPS.POP); }
        this.op(OPS.JMP, condPos);
        const end = this.here();
        if (jEnd !== -1) this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        if (node.await) fail('for-await');
        let storeSlot = -1, storeUp = -1, pattern = null;
        if (node.left.type === 'VariableDeclaration') {
          const d = node.left.declarations[0];
          if (d.id.type === 'Identifier') storeSlot = this.slots.get(d.id.name);
          else pattern = d.id;
        } else if (node.left.type === 'Identifier') {
          const sl = this.slots.get(node.left.name);
          if (sl !== undefined) storeSlot = sl;
          else storeUp = this.ensureUp(node.left.name);
        } else fail('for left');
        const itSlot = this.declare('__it' + this.slotCount, 'var');
        const valSlot = this.declare('__iv' + this.slotCount, 'var');
        this.expr(node.right);
        this.op(OPS.FOR_START, node.type === 'ForInStatement' ? 1 : 0);
        this.op(OPS.STORE_LOCAL, itSlot);
        const start = this.here();
        this.op(OPS.FOR_STEP, itSlot, valSlot);
        const jEnd = this.emitJump(OPS.JMP_IF_FALSE);
        // IteratorClose applies only after a successful IteratorStepValue.
        const bodyStart = this.here();
        if (pattern) this.unpackPattern(pattern, valSlot);
        else if (storeSlot !== -1) { this.op(OPS.LOAD_LOCAL, valSlot); this.op(OPS.STORE_LOCAL, storeSlot); }
        else if (storeUp !== -1) { this.op(OPS.LOAD_LOCAL, valSlot); this.op(OPS.UPVAL_STORE, storeUp); }
        this.loops.push({ breaks: [], continues: [], isLoop: true });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        for (const p of ctx.continues) this.patch(p, start);
        this.op(OPS.JMP, start);
        const end = this.here();
        this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        // A captured let/const in the loop head has a fresh binding on each
        // step. A var declaration or assignment keeps the existing binding.
        if (node.left.type === 'VariableDeclaration' && node.left.kind !== 'var') {
          const captured = [];
          this.collectPatternNames(node.left.declarations[0].id, name => {
            const slot = this.slots.get(name);
            if (this.cellSlots.has(slot)) captured.push(slot);
          });
          if (captured.length) this.iterationCells[itSlot] = captured;
        }
        // Nested loops finish compiling first, giving inside-out close order.
        if (node.type === 'ForOfStatement') {
          this.iteratorRegions.push({ start: bodyStart, end, slot: itSlot });
        }
        break;
      }
      case 'SwitchStatement': {
        const tmp = this.declare('__sw' + this.slotCount, 'var');
        this.expr(node.discriminant);
        this.op(OPS.STORE_LOCAL, tmp);
        const caseTests = [];
        let defaultIdx = -1;
        for (let i = 0; i < node.cases.length; i++) {
          const cs = node.cases[i];
          if (!cs.test) { defaultIdx = i; continue; }
          this.op(OPS.LOAD_LOCAL, tmp);
          this.expr(cs.test);
          this.op(OPS.SEQ);
          caseTests.push(this.emitJump(OPS.JMP_IF_TRUE));
        }
        const jDefault = this.emitJump(OPS.JMP);
        const swCtx = { breaks: [], continues: [], isLoop: false };
        this.loops.push(swCtx);
        const bodyStarts = new Array(node.cases.length).fill(-1);
        for (let i = 0; i < node.cases.length; i++) {
          bodyStarts[i] = this.here();
          for (const st of node.cases[i].consequent) this.stmt(st);
        }
        this.loops.pop();
        const end = this.here();
        for (const bp of swCtx.breaks) this.patch(bp, end);
        for (let i = 0, ci = 0; i < node.cases.length; i++) {
          if (node.cases[i].test) { this.patch(caseTests[ci], bodyStarts[i]); ci++; }
        }
        this.patch(jDefault, defaultIdx !== -1 ? bodyStarts[defaultIdx] : end);
        break;
      }
      case 'BreakStatement':
        if (node.label || !this.loops.length) fail('break');
        this.loops[this.loops.length - 1].breaks.push(this.emitJump(OPS.JMP));
        break;
      case 'ContinueStatement': {
        if (node.label) fail('labeled continue');
        let target = null;
        for (let i = this.loops.length - 1; i >= 0; i--) if (this.loops[i].isLoop) { target = this.loops[i]; break; }
        if (!target) fail('continue outside loop');
        target.continues.push(this.emitJump(OPS.JMP));
        break;
      }
      case 'ThrowStatement':
        this.expr(node.argument);
        this.op(OPS.THROW);
        break;
      case 'TryStatement': {
        if (node.finalizer || !node.handler) fail('finally');
        const h = node.handler;
        const jOver = this.emitJump(OPS.JMP);
        const handlerPc = this.here();
        if (h.param) {
          for (const slot of this.loopBindings(h.param)) this.freshBinding(slot, false);
          if (h.param.type === 'Identifier') this.op(OPS.STORE_LOCAL, this.slots.get(h.param.name));
          else { const es = this.declare('__ep' + this.slotCount, 'var'); this.op(OPS.STORE_LOCAL, es); this.unpackPattern(h.param, es); }
        } else this.op(OPS.POP);
        for (const st of h.body.body) this.stmt(st);
        const jEnd = this.emitJump(OPS.JMP);
        const tryStart = this.here();
        this.patch(jOver, tryStart);
        for (const st of node.block.body) this.stmt(st);
        const tryEnd = this.here();
        this.patch(jEnd, tryEnd);
        this.handlers.push({ start: tryStart, end: tryEnd, handler: handlerPc, stack: 0 });
        break;
      }
      case 'EmptyStatement':
      case 'DebuggerStatement':
        break;
      default:
        fail('stmt ' + node.type);
    }
  }

  // ---------- expressions ----------
  expr(node) {
    switch (node.type) {
      case 'NumericLiteral':
      case 'StringLiteral':
      case 'BooleanLiteral':
        this.op(OPS.PUSH_K, this.addConst(node.value));
        break;
      case 'NullLiteral': this.op(OPS.PUSH_NULL); break;
      case 'ThisExpression': this.op(OPS.LOAD_THIS); break;
      case 'Identifier': {
        const name = node.name;
        if (name === 'arguments') { this.op(OPS.PUSH_ARGUMENTS); break; }
        if (name === 'undefined') { this.op(OPS.PUSH_UNDEF); break; }
        if (this.slots.has(name)) { this.op(OPS.LOAD_LOCAL, this.slots.get(name)); break; }
        if (this.globalNames.has(name)) { this.op(OPS.GET_GLOBAL, this.addConst(name)); break; }
        this.op(OPS.UPVAL_LOAD, this.ensureUp(name));
        break;
      }
      case 'BinaryExpression': {
        const op = BIN[node.operator];
        if (op === undefined) fail('binary ' + node.operator);
        this.expr(node.left); this.expr(node.right); this.op(op);
        break;
      }
      case 'LogicalExpression': {
        if (node.operator === '&&') {
          this.expr(node.left); this.op(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_FALSE);
          this.op(OPS.POP); this.expr(node.right); this.patch(j, this.here());
        } else if (node.operator === '||') {
          this.expr(node.left); this.op(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_TRUE);
          this.op(OPS.POP); this.expr(node.right); this.patch(j, this.here());
        } else if (node.operator === '??') {
          this.expr(node.left);
          const jRight = this.emitJump(OPS.JMP_IF_NULLISH);
          const jEnd = this.emitJump(OPS.JMP);
          this.patch(jRight, this.here());
          this.op(OPS.POP); this.expr(node.right);
          this.patch(jEnd, this.here());
        } else fail('logical');
        break;
      }
      case 'UnaryExpression': {
        if (node.operator === '-') { this.expr(node.argument); this.op(OPS.NEG); }
        else if (node.operator === '+') { this.expr(node.argument); this.op(OPS.POS); }
        else if (node.operator === '!') { this.expr(node.argument); this.op(OPS.NOT); }
        else if (node.operator === '~') { this.expr(node.argument); this.op(OPS.BIT_NOT); }
        else if (node.operator === 'void') { this.expr(node.argument); this.op(OPS.VOID); }
        else if (node.operator === 'typeof') {
          if (node.argument.type === 'Identifier' && !this.slots.has(node.argument.name) && this.globalNames.has(node.argument.name)) {
            this.op(OPS.PUSH_K, this.addConst('undefined'));
          } else { this.expr(node.argument); this.op(OPS.TYPEOF); }
        } else fail('unary ' + node.operator);
        break;
      }
      case 'UpdateExpression': {
        if (node.argument.type !== 'Identifier') fail('update non-identifier');
        const name = node.argument.name;
        const local = this.slots.has(name);
        if (!local && this.globalNames.has(name)) fail('update global');
        const idx = local ? this.slots.get(name) : this.ensureUp(name);
        this.op(local ? OPS.LOAD_LOCAL : OPS.UPVAL_LOAD, idx);
        this.op(OPS.UPDATE_VALUE, (node.operator === '++' ? 1 : 0) | (node.prefix ? 2 : 0));
        this.op(local ? OPS.STORE_LOCAL : OPS.UPVAL_STORE, idx);
        break;
      }
      case 'AssignmentExpression': {
        if (node.left.type === 'Identifier') {
          const name = node.left.name;
          let idx = this.slots.get(name);
          let loadOp = OPS.LOAD_LOCAL, storeOp = OPS.STORE_LOCAL;
          if (idx === undefined) {
            if (this.globalNames.has(name)) fail('assign global');
            idx = this.ensureUp(name);
            loadOp = OPS.UPVAL_LOAD; storeOp = OPS.UPVAL_STORE;
          }
          if (node.operator === '=') this.expr(node.right);
          else {
            const op = BIN[node.operator.slice(0, -1)];
            if (op === undefined) fail('assign op');
            this.op(loadOp, idx); this.expr(node.right); this.op(op);
          }
          this.op(OPS.DUP); this.op(storeOp, idx);
        } else if (node.left.type === 'MemberExpression' && node.operator === '=') {
          this.expr(node.left.object);
          if (node.left.computed) {
            this.expr(node.left.property);
            this.expr(node.right);
            this.op(OPS.SET_ELEM);
          } else {
            if (node.left.property.type !== 'Identifier') fail('member key');
            this.expr(node.right);
            this.op(OPS.SET_PROP, this.addConst(node.left.property.name));
          }
        } else fail('assign target');
        break;
      }
      case 'ConditionalExpression': {
        this.expr(node.test);
        const jElse = this.emitJump(OPS.JMP_IF_FALSE);
        this.expr(node.consequent);
        const jEnd = this.emitJump(OPS.JMP);
        this.patch(jElse, this.here());
        this.expr(node.alternate);
        this.patch(jEnd, this.here());
        break;
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        this.emitClosure(node);
        break;
      case 'CallExpression': {
        if (node.optional) fail('optional call');
        for (const a of node.arguments) if (a.type === 'SpreadElement') fail('spread');
        if (node.callee.type === 'MemberExpression') {
          if (node.callee.optional) fail('optional member call');
          // Resolve the property before evaluating any arguments. Keep both
          // the original receiver and the selected callable across side effects.
          this.expr(node.callee.object);
          this.op(OPS.DUP);
          if (node.callee.computed) {
            this.expr(node.callee.property);
            this.op(OPS.GET_ELEM);
          } else {
            if (node.callee.property.type !== 'Identifier') fail('member key');
            this.op(OPS.GET_PROP, this.addConst(node.callee.property.name));
          }
          for (const a of node.arguments) this.expr(a);
          this.op(OPS.CALL_RECEIVER, node.arguments.length);
        } else if (node.callee.type === 'Super' || node.callee.type === 'Import') {
          fail('super/import call');
        } else {
          this.expr(node.callee);
          for (const a of node.arguments) this.expr(a);
          this.op(OPS.CALL, node.arguments.length);
        }
        break;
      }
      case 'NewExpression': {
        for (const a of node.arguments) if (a.type === 'SpreadElement') fail('spread');
        this.expr(node.callee);
        for (const a of node.arguments) this.expr(a);
        this.op(OPS.NEW, node.arguments.length);
        break;
      }
      case 'MemberExpression': {
        if (node.optional || node.object.type === 'Super') fail('optional/super member');
        this.expr(node.object);
        if (node.computed) { this.expr(node.property); this.op(OPS.GET_ELEM); }
        else {
          if (node.property.type !== 'Identifier') fail('member key');
          this.op(OPS.GET_PROP, this.addConst(node.property.name));
        }
        break;
      }
      case 'ArrayExpression':
        for (const el of node.elements) {
          if (!el) fail('array hole');
          if (el.type === 'SpreadElement') fail('spread');
          this.expr(el);
        }
        this.op(OPS.NEW_ARRAY, node.elements.length);
        break;
      case 'ObjectExpression':
        this.op(OPS.NEW_OBJECT);
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') fail('spread');
          if (prop.type !== 'ObjectProperty' || prop.method) fail('object prop');
          if (prop.computed) this.expr(prop.key);
          else {
            let k;
            if (prop.key.type === 'Identifier') k = prop.key.name;
            else if (prop.key.type === 'StringLiteral') k = prop.key.value;
            else if (prop.key.type === 'NumericLiteral') k = String(prop.key.value);
            else fail('object key');
            this.op(OPS.PUSH_K, this.addConst(k));
          }
          this.expr(prop.value);
          this.op(OPS.OBJECT_SET);
        }
        break;
      case 'TemplateLiteral':
        this.op(OPS.PUSH_K, this.addConst(node.quasis[0].value.cooked));
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          this.op(OPS.ADD);
          const q = node.quasis[i + 1].value.cooked;
          if (q !== '') { this.op(OPS.PUSH_K, this.addConst(q)); this.op(OPS.ADD); }
        }
        break;
      case 'SequenceExpression':
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          if (i < node.expressions.length - 1) this.op(OPS.POP);
        }
        break;
      case 'YieldExpression':
        if (node.delegate) { if (node.argument) this.expr(node.argument); else this.op(OPS.PUSH_UNDEF); this.op(OPS.YIELD_STAR); }
        else { if (node.argument) this.expr(node.argument); else this.op(OPS.PUSH_UNDEF); this.op(OPS.YIELD); }
        break;
      case 'AwaitExpression':
        this.expr(node.argument);
        this.op(OPS.AWAIT);
        break;
      default:
        fail('expr ' + node.type);
    }
  }
}

function appendDecoyRegion(codeArr, opPositions, meta, decoyCount) {
  if (decoyCount <= 0) return codeArr;
  const decoyOffset = codeArr.length;
  let constStart, fakeN;
  if (meta.decoy && typeof meta.decoy.constStart === 'number') {
    constStart = meta.decoy.constStart;
    fakeN = meta.decoy.fakeN;
  } else {
    constStart = meta.consts.length;
    fakeN = Math.min(decoyCount, 12);
    for (let i = 0; i < fakeN; i++) {
      meta.consts.push('__sah_decoy_key_' + ((i * 2654435761 + meta.id) >>> 0).toString(16) + '_' + i);
    }
  }
  const dcode = [];
  const markOp = (op) => { opPositions.add(decoyOffset + dcode.length); dcode.push(op); };
  // Stack-safe executable decoy bytecode: maintains depth >= 1 and ends with RET.
  markOp(OPS.PUSH_K);
  dcode.push(constStart);
  const rounds = Math.max(4, decoyCount * 2);
  for (let i = 0; i < rounds; i++) {
    const k = i % 4;
    if (k === 0) {
      markOp(OPS.PUSH_K); dcode.push(constStart + ((i + 1) % fakeN));
      markOp(OPS.ADD);
      markOp(OPS.DUP);
      markOp(OPS.POP);
    } else if (k === 1) {
      markOp(OPS.PUSH_TRUE);
      markOp(OPS.PUSH_FALSE);
      markOp(OPS.BIT_XOR);
      markOp(OPS.ADD);
    } else if (k === 2) {
      markOp(OPS.DUP);
      markOp(OPS.TYPEOF);
      markOp(OPS.SWAP);
      markOp(OPS.POP);
    } else {
      markOp(OPS.PUSH_K); dcode.push(constStart + ((i + 3) % fakeN));
      markOp(OPS.SWAP);
      markOp(OPS.POP);
    }
  }
  markOp(OPS.RET);
  meta.decoy = { offset: decoyOffset, count: decoyCount, constStart, fakeN };
  return codeArr.concat(dcode);
}

function encodeBytecode(rawCode, opPositions, meta, opts) {
  const variants = normalizeVariants(opts.handlerVariants);
  const randomize = opts.opcodeRandomization !== false;
  const decoySlots = opts.handlerDecoys === undefined ? 16 : opts.handlerDecoys;
  let finalCode = rawCode;
  if (randomize || variants > 1) {
    const pr = shufflePerm(NUM_OPCODES, decoySlots, variants, randomize);
    // Use a per-opcode shuffled bag so variant selection stays random across builds
    // while distributing evenly across all configured variants within a function.
    const bags = new Map();
    const pickVariant = (op) => {
      const choices = pr.toLocal[op];
      if (choices.length === 1) return choices[0];
      let bag = bags.get(op);
      if (!bag || bag.length === 0) {
        bag = choices.slice();
        for (let j = bag.length - 1; j > 0; j--) {
          const r = Math.floor(Math.random() * (j + 1));
          const tmp = bag[j]; bag[j] = bag[r]; bag[r] = tmp;
        }
        bags.set(op, bag);
      }
      return bag.pop();
    };
    finalCode = rawCode.map((w, i) => (opPositions.has(i) ? pickVariant(w) : w));
    meta.perm = pr.perm;
    if (variants > 1) {
      meta.vmap = pr.vmap;
      meta.variants = variants;
    } else {
      delete meta.vmap;
      delete meta.variants;
    }
  } else {
    delete meta.perm;
    delete meta.vmap;
    delete meta.variants;
  }
  meta.code = blake3Mask(finalCode, meta);
}

function buildMeta(em, id, opts) {
  const meta = {
    id,
    name: (em.node.id && em.node.id.name) || (em.parent ? 'closure' : em.node.type),
    params: em.node.params.filter((x) => x.type === 'Identifier').map((x) => x.name),
    isAsync: !!em.node.async,
    isGenerator: !!em.node.generator,
    argumentCount: em.node.params.length,
    slots: em.slotCount,
    consts: em.consts,
    handlers: em.handlers,
    cellSlots: Array.from(em.cellSlots),
    upNames: em.upNames,
    code: []
  };

  if (em.iteratorRegions.length) meta.iteratorRegions = em.iteratorRegions;
  if (Object.keys(em.iterationCells).length) meta.iterationCells = em.iterationCells;
  if (em.parent) {
    const name = em.fnPath ? reportName(em.fnPath) : fnDisplayName(em.node);
    const boundary = em.node.params.findIndex(p => t.isAssignmentPattern(p) || t.isRestElement(p));
    if (t.isArrowFunctionExpression(em.node)) meta.lexicalThis = true;
    else if (!em.fnPath.isInStrictMode() && !em.node.body.directives?.some(d => d.value.value === 'use strict')) {
      meta.sloppyThis = true;
    }
    meta.closureName = name === '(anonymous)' ? '' : name;
    meta.closureLength = boundary < 0 ? em.node.params.length : boundary;
  }

  // Decoy bytecode: unreachable encrypted region + plausible fake constants.
  // Static dumping sees fake key material; decoy-mode execution runs this region.
  const decoyCount = opts.decoyBytecode === undefined
    ? (opts.handlerDecoys === undefined ? 16 : opts.handlerDecoys)
    : opts.decoyBytecode;
  const fullCode = appendDecoyRegion(em.code, em.opPositions, meta, decoyCount);
  encodeBytecode(fullCode, em.opPositions, meta, opts);

  let singleReason, detail;
  if (!opts.nestedVM) singleReason = 'nested_disabled';
  else if (meta.isGenerator) singleReason = 'generator';
  else if (em.upNames.length && !em.parent) singleReason = 'upvalue';
  else {
    try {
      const mini = em.inner || new MiniEmitter(em).run();
      meta.nested = { code: mini.code, consts: mini.consts };
      const shellOps = new Set([0, 1]);
      const shell = appendDecoyRegion([OPS.PUSH_UNDEF, OPS.RET], shellOps, meta, decoyCount);
      encodeBytecode(shell, shellOps, meta, opts);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      singleReason = 'nested_unsupported';
      detail = e.message;
    }
  }
  // Keep reporting separate from the emitted runtime definitions.
  if (em.inner && !meta.nested) fail(em.scopePlan ? em.scopePlan.kind : 'spread');
  const decision = meta.nested
    ? { status: 'nested', reason: 'nested_enabled' }
    : { status: 'single', reason: singleReason };
  if (detail) decision.detail = detail;
  if (em.scopePlan) decision.nativeScope = em.scopePlan.kind;
  em.outcomes.set(meta, { node: em.node, decision });
  return meta;
}

function matchesPat(pat, text) {
  if (!pat || !text) return false;
  const str = String(pat);
  if (str.includes('*')) {
    const re = new RegExp('^' + str.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return re.test(text);
  }
  return String(text).includes(str);
}

function fnDisplayName(node) {
  if (node.id && node.id.name) return node.id.name;
  return '(anonymous)';
}

function fnScore(node) {
  let n = 0;
  try { t.traverseFast(node, () => { n++; }); } catch (e) { n = 10; }
  return Math.min(100, Math.round(n * 1.5));
}

function parseSource(source) {
  return parser.parse(source, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    errorRecovery: false
  });
}

function scopeReason(node) {
  if (t.isWithStatement(node)) return 'with';
  if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'eval' })) return 'direct_eval';
  return null;
}

function hasDynamicScope(source) {
  let found = false;
  t.traverseFast(parseSource(source), node => {
    if (scopeReason(node)) found = true;
  });
  return found;
}

// Only isolated functions with simple bindings can share a lexical operation
// with the original realm. Keep arbitrary code strings, writes, nested scopes
// and mixed scripts entirely native. In particular never run eval at build time.
function lexicalPlan(p, program) {
  const node = p.node;
  if (program.body.length !== 1 || node.async || node.generator ||
      !(p.isFunctionDeclaration() || p.isFunctionExpression()) ||
      p.scope.hasBinding('__sah', true)) return null;
  const names = new Set();
  for (const param of node.params) {
    if (!t.isIdentifier(param) || ['eval', 'arguments'].includes(param.name) || names.has(param.name)) return null;
    names.add(param.name);
  }
  const body = node.body.body;
  const tail = body.at(-1);
  if (body.length === 1 && t.isWithStatement(tail) && t.isIdentifier(tail.object) &&
      names.has(tail.object.name)) {
    const items = t.isBlockStatement(tail.body) ? tail.body.body : [tail.body];
    if (items.length !== 1 || !t.isReturnStatement(items[0]) || !t.isIdentifier(items[0].argument)) return null;
    const id = items[0].argument;
    return { kind: 'with', name: id.name, callback: t.arrowFunctionExpression([], t.cloneNode(id)) };
  }
  if (!t.isReturnStatement(tail) || scopeReason(tail.argument) !== 'direct_eval') return null;
  const call = tail.argument;
  if (call.arguments.length !== 1 || !t.isStringLiteral(call.arguments[0])) return null;

  function readOnly(e) {
    if (t.isIdentifier(e)) return names.has(e.name);
    if (t.isNumericLiteral(e) || t.isStringLiteral(e) || t.isBooleanLiteral(e) || t.isNullLiteral(e)) return true;
    return t.isBinaryExpression(e) && Object.hasOwn(MBIN, e.operator) && readOnly(e.left) && readOnly(e.right);
  }

  const cells = p.scope.generateUidIdentifier('cells');
  const locals = [];
  for (const statement of body.slice(0, -1)) {
    if (!t.isVariableDeclaration(statement, { kind: 'const' })) return null;
    for (const decl of statement.declarations) {
      if (!t.isIdentifier(decl.id) || !readOnly(decl.init) ||
          names.has(decl.id.name) || ['eval', 'arguments'].includes(decl.id.name)) return null;
      const slot = t.memberExpression(t.cloneNode(cells), t.numericLiteral(names.size), true);
      const value = t.memberExpression(slot, t.identifier('v'));
      locals.push(t.variableDeclaration('const', [t.variableDeclarator(t.cloneNode(decl.id), value)]));
      names.add(decl.id.name);
    }
  }
  try {
    if (!readOnly(parser.parseExpression(call.arguments[0].value))) return null;
  } catch { return null; }
  // The original direct call is retained so a changed eval binding, source
  // restrictions and exceptions are still handled by the caller's JS engine.
  const callback = t.arrowFunctionExpression([cells],
    t.blockStatement([...locals, t.returnStatement(t.cloneNode(call))]));
  return { kind: 'direct_eval', call, callback };
}

function reportName(p) {
  const { node, parent } = p;
  if (node.id) return fnDisplayName(node);
  if (t.isVariableDeclarator(parent) && t.isIdentifier(parent.id)) return parent.id.name;
  const owner = t.isObjectProperty(parent) ? parent : node;
  if (!owner.computed && t.isIdentifier(owner.key)) return owner.key.name;
  if (t.isPrivateName(owner.key)) return '#' + owner.key.id.name;
  return fnDisplayName(node);
}

// The source's own async function must await each suspension. Wrapping a
// second driver Promise changes when the result reaches a caller's .then().
function asyncFunctionBody(em, call) {
  const uid = name => em.fnPath.scope.generateUidIdentifier(name).name;
  const it = uid('iterator'), step = uid('step'), value = uid('value'), error = uid('error');
  if (em.node.generator) {
    // Perform each suspension in the original async generator. An extra
    // async iterator in between introduces observable microtask delays.
    const task = uid('task');
    const body = parser.parse(`async function* wrapper() {
      const ${it} = begin();
      let ${step} = ${it}.next();
      try {
        while (!${step}.done) {
          const ${task} = ${step}.value;
          let ${value};
          try {
            if (${task}.type === 'await') ${value} = await ${task}.value;
            else if (${task}.type === 'yield') ${value} = yield ${task}.value;
            else ${value} = yield* ${task}.value;
          } catch (${error}) { ${step} = ${it}.throw(${error}); continue; }
          ${step} = ${it}.next(${value});
        }
        return ${step}.value;
      } finally {
        if (!${step}.done) ${it}.return();
      }
    }`).program.body[0].body;
    body.body[0].declarations[0].init = call;
    return body;
  }
  const body = parser.parse(`async function wrapper() {
    const ${it} = begin();
    let ${step} = ${it}.next();
    while (!${step}.done) {
      let ${value};
      try { ${value} = await ${step}.value; }
      catch (${error}) { ${step} = ${it}.throw(${error}); continue; }
      ${step} = ${it}.next(${value});
    }
    return ${step}.value;
  }`).program.body[0].body;
  call.arguments.push(t.booleanLiteral(true));
  body.body[0].declarations[0].init = call;
  return body;
}

function reportCoverage(records) {
  const coverage = { total: records.size, nested: 0, single: 0, fallback: 0, skipped: 0, functions: [] };
  for (const [node, { name, decision }] of records) {
    const { line, column } = node.loc.start;
    coverage[decision.status]++;
    coverage.functions.push({ name, selectorName: fnDisplayName(node), line, column: column + 1, ...decision });
  }
  return coverage;
}

function compileSource(source, opts = {}) {
  const ast = parseSource(source);
  const pathMap = new WeakMap();
  const candidates = [];
  const records = new Map();
  const scopeSites = new Map();
  function checkScope(p) {
    const reason = scopeReason(p.node);
    if (!reason) return;
    const owner = p.getFunctionParent();
    scopeSites.set(owner && owner.node, reason);
  }
  traverse(ast, {
    Function(p) {
      pathMap.set(p.node, p);
      const candidate = p.isFunctionDeclaration() || p.isFunctionExpression() || p.isArrowFunctionExpression()
        || p.isObjectMethod() || p.isClassMethod();
      if (candidate) candidates.push(p);
      // Some closures are visited recursively but their enclosing definition is rolled back.
      const decision = { status: 'fallback', reason: candidate ? 'enclosing_fallback' : 'unsupported_function' };
      records.set(p.node, { name: reportName(p), decision });
    },
    WithStatement: checkScope,
    CallExpression: checkScope
  });
  const dynamicScope = scopeSites.size > 0;
  const skip = (p, reason) => { records.get(p.node).decision = { status: 'skipped', reason }; };

  // selector filter (include / exclude / scoreThreshold / coverage)
  const sel = opts.selector;
  let selectedCandidates = candidates;
  if (sel) {
    const fileName = opts.fileName || '';
    const inc = sel.include || [];
    const exc = sel.exclude || [];
    const thr = sel.scoreThreshold || 0;
    const cov = sel.coverage === undefined ? 1 : sel.coverage;
    // Account for non-candidate methods in the report without adding them to
    // the ranked candidate pool or changing the requested selection ratio.
    const info = Array.from(records.keys(), node => pathMap.get(node)).map((p) => {
      const nm = fnDisplayName(p.node);
      const sc = fnScore(p.node);
      const inInclude = inc.length ? inc.some((pat) => matchesPat(pat, nm) || matchesPat(pat, fileName)) : false;
      const inExclude = exc.some((pat) => matchesPat(pat, nm) || matchesPat(pat, fileName));
      return { p, nm, sc, inInclude, inExclude };
    }).filter((x) => {
      if (x.inExclude) skip(x.p, 'selector_exclude');
      else if (inc.length && !x.inInclude) skip(x.p, 'selector_include');
      else if (records.get(x.p.node).decision.reason === 'unsupported_function') {
        if (!x.inInclude && x.sc < thr) skip(x.p, 'selector_score');
        else if (!x.inInclude && cov === 0) skip(x.p, 'selector_coverage');
      } else return true;
      return false;
    });
    const forced = info.filter((x) => x.inInclude);
    const normal = info.filter((x) => !x.inInclude);
    let filtered = normal.filter((x) => {
      if (x.sc >= thr) return true;
      skip(x.p, 'selector_score');
      return false;
    });
    filtered.sort((a, b) => b.sc - a.sc);
    if (cov < 1) {
      const keep = Math.round(filtered.length * Math.max(0, cov));
      for (const x of filtered.slice(keep)) skip(x.p, 'selector_coverage');
      filtered = filtered.slice(0, keep);
    }
    selectedCandidates = forced.concat(filtered).map((x) => x.p);
  }

  const allDefs = [];
  const done = new WeakSet();
  const outcomes = new WeakMap();
  const idRef = { next: opts.startId || 1 };
  const compiledRoots = [];

  // Compile inner-most last? We compile each root with recursive closure compilation; mark descendants done as they are emitted.
  for (const p of selectedCandidates) {
    const scopePlan = dynamicScope && opts.nestedVM && records.size === 1 &&
      scopeSites.size === 1 && scopeSites.has(p.node) && lexicalPlan(p, ast.program);
    if (dynamicScope && !scopePlan) {
      records.get(p.node).decision = { status: 'fallback', reason: scopeSites.get(p.node) || 'dynamic_scope' };
      continue;
    }
    if (done.has(p.node)) continue;
    const beforeDefs = allDefs.length;
    try {
      const em = new Emitter(p, p.node, {
        parent: null,
        allDefs,
        outcomes,
        pathMap,
        idRef,
        opcodeRandomization: opts.opcodeRandomization,
        handlerVariants: opts.handlerVariants,
        handlerDecoys: opts.handlerDecoys === false ? 0 : 16,
        nestedVM: opts.nestedVM,
        doneSet: done
      });
      em.scopePlan = scopePlan;
      em.compile();
      const id = idRef.next++;
      const meta = buildMeta(em, id, {
        opcodeRandomization: opts.opcodeRandomization,
        handlerVariants: opts.handlerVariants,
        handlerDecoys: opts.handlerDecoys === undefined ? 16 : opts.handlerDecoys,
        decoyBytecode: opts.decoyBytecode,
        nestedVM: opts.nestedVM
      });
      allDefs.push(meta);
      compiledRoots.push({ node: p.node, em, meta });
    } catch (e) {
      allDefs.length = beforeDefs;
      if (!(e instanceof Unsupported)) throw e;
      const failedNode = e.failedNode || p.node;
      const reason = scopeSites.get(failedNode) || (e.message === 'spread' ? 'spread' : 'unsupported_syntax');
      const detail = e.message.replace(/^duplicate declaration .+$/, 'duplicate declaration');
      records.get(failedNode).decision = { status: 'fallback', reason, detail };
      if (failedNode !== p.node) {
        records.get(p.node).decision = { status: 'fallback', reason: 'closure_fallback', detail: reason };
      }
      continue;
    }
  }

  for (const item of compiledRoots) {
    const node = item.node;
    const em = item.em;
    const meta = item.meta;
    // Preserve simple original bindings used by the lexical callbacks.
    if (!em.scopePlan) {
      // Preserve Function.length without running the original defaults twice.
      node.params = node.params.map((param, i) => {
        const id = t.identifier('__warg' + i);
        if (t.isRestElement(param)) return t.restElement(id);
        if (t.isAssignmentPattern(param)) return t.assignmentPattern(id, t.unaryExpression('void', t.numericLiteral(0)));
        return id;
      });
    }
    const upCells = t.arrayExpression(em.upNames.map((nm) =>
      t.objectExpression([t.objectProperty(t.identifier('v'), t.identifier(nm))])
    ));
    const argsExpr = node.type === 'ArrowFunctionExpression'
      ? t.arrayExpression(node.params.map(param => {
        if (t.isRestElement(param)) return t.spreadElement(t.cloneNode(param.argument));
        return t.cloneNode(t.isAssignmentPattern(param) ? param.left : param);
      }))
      : t.identifier('arguments');
    const execCall = t.callExpression(t.identifier('__sah.exec'), [
      t.numericLiteral(meta.id), argsExpr, t.thisExpression(), upCells
    ]);
    if (em.scopePlan) execCall.arguments.push(t.booleanLiteral(false), em.scopePlan.callback);
    const originalBody = node.body;
    node.body = node.async
      ? asyncFunctionBody(em, execCall)
      : t.blockStatement([
        t.returnStatement(node.generator ? t.yieldExpression(execCall, true) : execCall)
      ]);
    if (t.isBlockStatement(originalBody)) node.body.directives = originalBody.directives;
    if (em.scopePlan) {
      // Replace only this body. Preserve the surrounding file and comments.
      source = source.slice(0, originalBody.start) + generate(node.body).code + source.slice(originalBody.end);
    }
  }

  // Only committed definitions count. A closure emitted by a selected parent
  // belongs to the result even if it wasn't separately selected as a root.
  for (const meta of allDefs) {
    const { node, decision } = outcomes.get(meta);
    records.get(node).decision = decision;
  }
  const code = dynamicScope ? source : generate(ast, { comments: true }, source).code;
  return {
    code, definitions: allDefs, count: allDefs.length, nextId: idRef.next,
    dynamicScope, coverage: reportCoverage(records)
  };
}

// Build the mini-VM interpreter itself as bytecode for nestedVM (VM-in-VM)
function buildMiniVmDefinition(startId = 900000, opts = {}) {
  const r = compileSource(MINI_SRC, {
    startId,
    opcodeRandomization: opts.opcodeRandomization !== false,
    handlerVariants: opts.handlerVariants,
    handlerDecoys: false,
    decoyBytecode: 0,
    nestedVM: false
  });
  if (r.definitions.length !== 1) throw new Error('mini VM failed to compile to bytecode');
  const meta = r.definitions[0];
  meta.isMiniVm = true;
  return meta;
}

module.exports = { compileSource, hasDynamicScope, buildMiniVmDefinition, MINI_SRC, Unsupported };
