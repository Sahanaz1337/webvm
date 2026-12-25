'use strict';

const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const generate = require('@babel/generator').default;
const t = require('@babel/types');

const OPS = require('../runtime/sah-runtime.js').OPS;
const blake3 = require('../crypto/blake3.js');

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

function shufflePerm(n, decoys = 16) {
  const arr = [];
  for (let i = 0; i < n; i++) arr.push(i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  // local -> semantic table; extra tail slots are decoy entries never referenced
  const inv = new Array(n + decoys);
  for (let i = 0; i < n; i++) inv[arr[i]] = i;
  for (let i = n; i < n + decoys; i++) inv[i] = Math.floor(Math.random() * n);
  return { toLocal: arr, perm: inv };
}

class Unsupported extends Error {}

function fail(msg) { throw new Unsupported(msg); }

const BIN = {
  '+': OPS.ADD, '-': OPS.SUB, '*': OPS.MUL, '/': OPS.DIV, '%': OPS.MOD, '**': OPS.POW,
  '&': OPS.BIT_AND, '|': OPS.BIT_OR, '^': OPS.BIT_XOR, '<<': OPS.SHL, '>>': OPS.SHR, '>>>': OPS.USHR,
  '<': OPS.LT, '>': OPS.GT, '<=': OPS.LE, '>=': OPS.GE,
  '==': OPS.EQ, '!=': OPS.NEQ, '===': OPS.SEQ, '!==': OPS.SNEQ,
  in: OPS.IN, instanceof: OPS.INSTANCEOF
};

class Emitter {
  constructor(fnPath, node, id) {
    this.fnPath = fnPath;
    this.node = node;
    this.id = id;
    this.selfName = ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id) ? node.id.name : null;
    this.code = [];
    this.consts = [];
    this.constMap = new Map();
    this.opPositions = new Set();
    this.breakables = [];
    this.handlers = [];
    this.loops = [];
    this.slots = new Map();
    this.slotCount = 0;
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

  prepare() {
    const node = this.node;
    if (node.generator) fail('generator');
    if (node.type === 'ArrowFunctionExpression') {
      // arrow has no own 'arguments' binding from outer scope in non-strict wrappers; disallow references to outer arguments
      const self = this;
      this.fnPath.traverse({ Identifier(p) { if (p.node.name === 'arguments' && p.isReferencedIdentifier()) fail('arrow arguments'); } });
      void self;
    }
    for (const p of node.params) {
      if (p.type !== 'Identifier') fail('param pattern');
      this.declare(p.name, 'param');
    }
    // free variable check
    const fnPath = this.fnPath;
    let bad = false;
    fnPath.traverse({
      ReferencedIdentifier(p) {
        const b = p.scope.getBinding(p.node.name);
        if (!b) return; // unbound global
        let cur = b.scope.path;
        let inside = false;
        while (cur) { if (cur === fnPath) { inside = true; break; } cur = cur.parentPath; }
        if (!inside) bad = true;
      }
    });
    if (bad) fail('free variable');
    // collect declarations
    const self = this;
    fnPath.traverse({
      VariableDeclarator(p) {
        if (p.node.id.type !== 'Identifier') fail('destructuring');
        self.declare(p.node.id.name, p.parent.kind);
      },
      CatchClause(p) {
        if (p.node.param) {
          if (p.node.param.type !== 'Identifier') fail('catch pattern');
          self.declare(p.node.param.name, 'let');
        }
      }
    });
  }

  compile() {
    this.prepare();
    const body = this.node.body;
    if (body.type === 'BlockStatement') {
      for (const st of body.body) this.stmt(st);
    } else {
      this.expr(body); this.op(OPS.RET);
      return this;
    }
    this.op(OPS.PUSH_UNDEF); this.op(OPS.RET);
    return this;
  }

  // ---------- statements ----------
  stmt(node) {
    switch (node.type) {
      case 'ExpressionStatement': {
        this.expr(node.expression);
        this.op(OPS.POP);
        break;
      }
      case 'VariableDeclaration': {
        for (const d of node.declarations) {
          if (d.id.type !== 'Identifier') fail('destructuring');
          const slot = this.slots.get(d.id.name);
          if (d.init) {
            this.expr(d.init);
            this.op(OPS.STORE_LOCAL, slot);
          } else if (node.kind !== 'var') {
            this.op(OPS.PUSH_UNDEF); this.op(OPS.STORE_LOCAL, slot);
          }
        }
        break;
      }
      case 'ReturnStatement': {
        if (node.argument) this.expr(node.argument); else this.op(OPS.PUSH_UNDEF);
        this.op(OPS.RET);
        break;
      }
      case 'IfStatement': {
        this.expr(node.test);
        const jElse = this.emitJump(OPS.JMP_IF_FALSE);
        this.stmt(node.consequent);
        if (node.alternate) {
          const jEnd = this.emitJump(OPS.JMP);
          this.patch(jElse, this.here());
          this.stmt(node.alternate);
          this.patch(jEnd, this.here());
        } else {
          this.patch(jElse, this.here());
        }
        break;
      }
      case 'BlockStatement': {
        for (const st of node.body) this.stmt(st);
        break;
      }
      case 'WhileStatement': {
        const start = this.here();
        this.expr(node.test);
        const jEnd = this.emitJump(OPS.JMP_IF_FALSE);
        this.loops.push({ breaks: [], continues: [], continueTarget: start, isLoop: true });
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
        this.loops.push({ breaks: [], continues: [], continueTarget: -1, isLoop: true });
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
          else this.expr(node.init), this.op(OPS.POP);
        }
        const condPos = this.here();
        let jEnd = -1;
        if (node.test) {
          this.expr(node.test);
          jEnd = this.emitJump(OPS.JMP_IF_FALSE);
        }
        this.loops.push({ breaks: [], continues: [], continueTarget: -1, isLoop: true });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        const updatePos = this.here();
        for (const p of ctx.continues) this.patch(p, updatePos);
        if (node.update) { this.expr(node.update); this.op(OPS.POP); }
        this.op(OPS.JMP, condPos);
        const end = this.here();
        if (jEnd !== -1) this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'BreakStatement': {
        if (node.label) fail('labeled break');
        if (!this.loops.length) fail('break outside loop');
        this.loops[this.loops.length - 1].breaks.push(this.emitJump(OPS.JMP));
        break;
      }
      case 'ContinueStatement': {
        if (node.label) fail('labeled continue');
        let target = null;
        for (let i = this.loops.length - 1; i >= 0; i--) if (this.loops[i].isLoop) { target = this.loops[i]; break; }
        if (!target) fail('continue outside loop');
        target.continues.push(this.emitJump(OPS.JMP));
        break;
      }
      case 'SwitchStatement': {
        const tmp = this.slotCount++;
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
        const swCtx = { breaks: [], continues: [], isLoop: false }; this.loops.push(swCtx);
        const bodyStarts = new Array(node.cases.length).fill(-1);
        for (let i = 0; i < node.cases.length; i++) {
          bodyStarts[i] = this.here();
          for (const st of node.cases[i].consequent) this.stmt(st);
        }
        this.loops.pop();
        const end = this.here();
        for (const bp of swCtx.breaks) this.patch(bp, end);
        const jAll = caseTests;
        for (let i = 0, ci = 0; i < node.cases.length; i++) {
          if (node.cases[i].test) { this.patch(jAll[ci], bodyStarts[i]); ci++; }
        }
        this.patch(jDefault, defaultIdx !== -1 ? bodyStarts[defaultIdx] : end);

        break;
      }
      case 'ThrowStatement': {
        this.expr(node.argument);
        this.op(OPS.THROW);
        break;
      }
      case 'TryStatement': {
        if (node.finalizer || !node.handler) fail('finally');
        const h = node.handler;
        const jOver = this.emitJump(OPS.JMP);
        const handlerPc = this.here();
        if (h.param) {
          if (h.param.type !== 'Identifier') fail('catch pattern');
          const slot = this.slots.get(h.param.name);
          this.op(OPS.STORE_LOCAL, slot);
        } else {
          this.op(OPS.POP);
        }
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
      case 'NullLiteral':
        this.op(OPS.PUSH_NULL);
        break;
      case 'ThisExpression':
        this.op(OPS.LOAD_THIS);
        break;
      case 'Identifier': {
        const name = node.name;
        if (name === 'arguments') { this.op(OPS.PUSH_ARGUMENTS); break; }
        if (name === 'undefined') { this.op(OPS.PUSH_UNDEF); break; }
        if (this.slots.has(name)) { this.op(OPS.LOAD_LOCAL, this.slots.get(name)); break; }
        if (name === this.selfName) fail('self reference');
        this.op(OPS.GET_GLOBAL, this.addConst(name));
        break;
      }
      case 'BinaryExpression': {
        const op = BIN[node.operator];
        if (op === undefined) fail('binary ' + node.operator);
        this.expr(node.left);
        this.expr(node.right);
        this.op(op);
        break;
      }
      case 'LogicalExpression': {
        if (node.operator === '&&') {
          this.expr(node.left);
          this.op(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_FALSE);
          this.op(OPS.POP);
          this.expr(node.right);
          this.patch(j, this.here());
        } else if (node.operator === '||') {
          this.expr(node.left);
          this.op(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_TRUE);
          this.op(OPS.POP);
          this.expr(node.right);
          this.patch(j, this.here());
        } else if (node.operator === '??') {
          this.expr(node.left);
          const jRight = this.emitJump(OPS.JMP_IF_NULLISH);
          const jEnd = this.emitJump(OPS.JMP);
          this.patch(jRight, this.here());
          this.op(OPS.POP);
          this.expr(node.right);
          this.patch(jEnd, this.here());
        } else fail('logical ' + node.operator);
        break;
      }
      case 'UnaryExpression': {
        if (node.operator === '-') { this.expr(node.argument); this.op(OPS.NEG); }
        else if (node.operator === '+') {
          this.op(OPS.GET_GLOBAL, this.addConst('Number'));
          this.expr(node.argument);
          this.op(OPS.CALL, 1);
        } else if (node.operator === '!') { this.expr(node.argument); this.op(OPS.NOT); }
        else if (node.operator === '~') { this.expr(node.argument); this.op(OPS.BIT_NOT); }
        else if (node.operator === 'void') { this.expr(node.argument); this.op(OPS.VOID); }
        else if (node.operator === 'typeof') {
          if (node.argument.type === 'Identifier' && !this.slots.has(node.argument.name) &&
              node.argument.name !== 'arguments' && node.argument.name !== 'undefined' && node.argument.name !== this.selfName) {
            this.op(OPS.PUSH_K, this.addConst('undefined'));
          } else {
            this.expr(node.argument);
            this.op(OPS.TYPEOF);
          }
        } else fail('unary ' + node.operator);
        break;
      }
      case 'UpdateExpression': {
        if (node.argument.type !== 'Identifier') fail('update non-identifier');
        const slot = this.slots.get(node.argument.name);
        if (slot === undefined) fail('update global');
        const delta = node.operator === '++' ? OPS.ADD : OPS.SUB;
        if (node.prefix) {
          this.op(OPS.LOAD_LOCAL, slot); this.op(OPS.PUSH_K, this.addConst(1)); this.op(delta); this.op(OPS.DUP); this.op(OPS.STORE_LOCAL, slot);
        } else {
          this.op(OPS.LOAD_LOCAL, slot); this.op(OPS.DUP); this.op(OPS.PUSH_K, this.addConst(1)); this.op(delta); this.op(OPS.DUP); this.op(OPS.STORE_LOCAL, slot); this.op(OPS.POP);
        }
        break;
      }
      case 'AssignmentExpression': {
        if (node.left.type === 'Identifier') {
          const slot = this.slots.get(node.left.name);
          if (slot === undefined) fail('assign global/outer');
          if (node.operator === '=') {
            this.expr(node.right);
          } else {
            const op = BIN[node.operator.slice(0, -1)];
            if (op === undefined) fail('assign op ' + node.operator);
            this.op(OPS.LOAD_LOCAL, slot);
            this.expr(node.right);
            this.op(op);
          }
          this.op(OPS.DUP); this.op(OPS.STORE_LOCAL, slot);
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
        } else fail('assign target ' + node.left.type);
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
      case 'CallExpression': {
        if (node.optional) fail('optional call');
        for (const a of node.arguments) if (a.type === 'SpreadElement') fail('spread');
        if (node.callee.type === 'MemberExpression') {
          if (node.callee.optional) fail('optional member call');
          this.expr(node.callee.object);
          if (node.callee.computed) this.expr(node.callee.property);
          else {
            if (node.callee.property.type !== 'Identifier') fail('member key');
            this.op(OPS.PUSH_K, this.addConst(node.callee.property.name));
          }
          for (const a of node.arguments) this.expr(a);
          this.op(OPS.CALL_METHOD, node.arguments.length);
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
        if (node.optional) fail('optional member');
        this.expr(node.object);
        if (node.computed) {
          this.expr(node.property);
          this.op(OPS.GET_ELEM);
        } else {
          if (node.property.type !== 'Identifier') fail('member key');
          this.op(OPS.GET_PROP, this.addConst(node.property.name));
        }
        break;
      }
      case 'ArrayExpression': {
        for (const el of node.elements) {
          if (!el || el.type === 'SpreadElement') fail('array hole/spread');
          this.expr(el);
        }
        this.op(OPS.NEW_ARRAY, node.elements.length);
        break;
      }
      case 'ObjectExpression': {
        this.op(OPS.NEW_OBJECT);
        for (const prop of node.properties) {
          if (prop.type !== 'ObjectProperty' || prop.method) fail('object prop ' + prop.type);
          if (prop.computed) this.expr(prop.key);
          else {
            let k;
            if (prop.key.type === 'Identifier') k = prop.key.name;
            else if (prop.key.type === 'StringLiteral') k = prop.key.value;
            else if (prop.key.type === 'NumericLiteral') k = String(prop.key.value);
            else fail('object key ' + prop.key.type);
            this.op(OPS.PUSH_K, this.addConst(k));
          }
          this.expr(prop.value);
          this.op(OPS.OBJECT_SET);
        }
        break;
      }
      case 'TemplateLiteral': {
        this.op(OPS.PUSH_K, this.addConst(node.quasis[0].value.cooked));
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          this.op(OPS.ADD);
          const q = node.quasis[i + 1].value.cooked;
          if (q !== '') {
            this.op(OPS.PUSH_K, this.addConst(q)); this.op(OPS.ADD);
          }
        }
        break;
      }
      case 'SequenceExpression': {
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          if (i < node.expressions.length - 1) this.op(OPS.POP);
        }
        break;
      }
      case 'AwaitExpression': {
        this.expr(node.argument);
        this.op(OPS.AWAIT);
        break;
      }
      default:
        fail('expr ' + node.type);
    }
  }
}

/**
 * Compile a source file: virtualize eligible functions, replace bodies with VM wrappers.
 * @returns {{code:string, definitions:Array, count:number}}
 */
function compileSource(source, opts = {}) {
  const ast = parser.parse(source, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    errorRecovery: false
  });

  const definitions = [];
  let nextId = opts.startId || 1;
  const permEnabled = opts.opcodeRandomization !== false;
  const decoys = opts.handlerDecoys === false ? 0 : 16;

  traverse(ast, {
    FunctionDeclaration(p) { tryVirtualize(p); },
    FunctionExpression(p) { tryVirtualize(p); },
    ArrowFunctionExpression(p) { tryVirtualize(p); },
    ObjectMethod(p) { tryVirtualize(p); },
    ClassMethod(p) { tryVirtualize(p); }
  });

  function tryVirtualize(p) {
    const node = p.node;
    if (node.generator) return;
    if (node.type === 'ClassMethod' && node.kind === 'get') { /* getters support body too */ }
    let em;
    try {
      em = new Emitter(p, node, nextId).compile();
    } catch (e) {
      if (e instanceof Unsupported) return;
      throw e;
    }
    const id = nextId++;
    const meta = {
      id,
      name: (node.id && node.id.name) || node.type,
      params: node.params.filter((x) => x.type === 'Identifier').map((x) => x.name),
      isAsync: !!node.async,
      slots: em.slotCount,
      consts: em.consts,
      handlers: em.handlers,
      code: []
    };
    let finalCode = em.code;
    if (permEnabled) {
      const pr = shufflePerm(59, decoys);
      finalCode = em.code.map((w, i) => (em.opPositions.has(i) ? pr.toLocal[w] : w));
      meta.perm = pr.perm;
    }
    meta.code = blake3Mask(finalCode, meta);
    definitions.push(meta);

    const argsExpr = node.type === 'ArrowFunctionExpression'
      ? t.arrayExpression(node.params.map((x) => t.identifier(x.name)))
      : t.identifier('arguments');
    const execCall = t.callExpression(t.identifier('__sah.exec'), [
      t.numericLiteral(id), argsExpr, t.thisExpression()
    ]);
    node.body = t.blockStatement([t.returnStatement(execCall)]);
  }

  const out = generate(ast, { comments: true }, source);
  return { code: out.code, definitions, count: definitions.length, nextId };
}

module.exports = { compileSource, Unsupported };
