'use strict';

const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const generate = require('@babel/generator').default;
const t = require('@babel/types');

const OPS = require('../runtime/sah-runtime.js').OPS;

class Unsupported extends Error {}

function fail(msg) { throw new Unsupported(msg); }

const BIN = {
  '+': OPS.ADD, '-': OPS.SUB, '*': OPS.MUL, '/': OPS.DIV, '%': OPS.MOD, '**': OPS.POW,
  '&': OPS.BIT_AND, '|': OPS.BIT_OR, '^': OPS.BIT_XOR, '<<': OPS.SHL, '>>': OPS.SHR, '>>>': OPS.USHR,
  '<': OPS.LT, '>': OPS.GT, '<=': OPS.LE, '>=': OPS.GE,
  '==': OPS.EQ, '!=': OPS.NEQ, '===': OPS.SEQ, '!==': OPS.SNEQ,
  in: OPS.IN, instanceof: OPS.INSTANCEOF
};

function mask(code, key) {
  let x = (key | 0) || 1;
  const out = new Array(code.length);
  for (let i = 0; i < code.length; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    out[i] = (code[i] ^ x) | 0;
  }
  return out;
}

class Emitter {
  constructor(fnPath, node, id) {
    this.fnPath = fnPath;
    this.node = node;
    this.id = id;
    this.selfName = (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id ? node.id.name : null;
    this.code = [];
    this.consts = [];
    this.constMap = new Map();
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

  emit(...words) {
    const at = this.code.length;
    for (const w of words) this.code.push(w);
    return at;
  }

  emitJump(op) { this.code.push(op); const idx = this.code.length; this.code.push(-1); return idx; }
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
    if (body.type !== 'BlockStatement') fail('non-block body');
    for (const st of body.body) this.stmt(st);
    this.emit(OPS.PUSH_UNDEF, OPS.RET);
    return this;
  }

  // ---------- statements ----------
  stmt(node) {
    switch (node.type) {
      case 'ExpressionStatement': {
        this.expr(node.expression);
        this.emit(OPS.POP);
        break;
      }
      case 'VariableDeclaration': {
        for (const d of node.declarations) {
          if (d.id.type !== 'Identifier') fail('destructuring');
          const slot = this.slots.get(d.id.name);
          if (d.init) {
            this.expr(d.init);
            this.emit(OPS.STORE_LOCAL, slot);
          } else if (node.kind !== 'var') {
            this.emit(OPS.PUSH_UNDEF, OPS.STORE_LOCAL, slot);
          }
        }
        break;
      }
      case 'ReturnStatement': {
        if (node.argument) this.expr(node.argument); else this.emit(OPS.PUSH_UNDEF);
        this.emit(OPS.RET);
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
        this.loops.push({ breaks: [], continues: [], continueTarget: start });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        for (const p of ctx.continues) this.patch(p, start);
        this.emit(OPS.JMP, start);
        const end = this.here();
        this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'DoWhileStatement': {
        const start = this.here();
        this.loops.push({ breaks: [], continues: [], continueTarget: -1 });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        const condPos = this.here();
        for (const p of ctx.continues) this.patch(p, condPos);
        this.expr(node.test);
        this.emit(OPS.JMP_IF_TRUE, start);
        const end = this.here();
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'ForStatement': {
        if (node.init) {
          if (node.init.type === 'VariableDeclaration') this.stmt(node.init);
          else this.expr(node.init), this.emit(OPS.POP);
        }
        const condPos = this.here();
        let jEnd = -1;
        if (node.test) {
          this.expr(node.test);
          jEnd = this.emitJump(OPS.JMP_IF_FALSE);
        }
        this.loops.push({ breaks: [], continues: [], continueTarget: -1 });
        this.stmt(node.body);
        const ctx = this.loops.pop();
        const updatePos = this.here();
        for (const p of ctx.continues) this.patch(p, updatePos);
        if (node.update) { this.expr(node.update); this.emit(OPS.POP); }
        this.emit(OPS.JMP, condPos);
        const end = this.here();
        if (jEnd !== -1) this.patch(jEnd, end);
        for (const p of ctx.breaks) this.patch(p, end);
        break;
      }
      case 'BreakStatement': {
        if (node.label) fail('labeled break');
        if (!this.loops.length) fail('break outside loop');
        const ctx = this.loops[this.loops.length - 1];
        ctx.breaks.push(this.emitJump(OPS.JMP));
        break;
      }
      case 'ContinueStatement': {
        if (node.label) fail('labeled continue');
        if (!this.loops.length) fail('continue outside loop');
        const ctx = this.loops[this.loops.length - 1];
        ctx.continues.push(this.emitJump(OPS.JMP));
        break;
      }
      case 'ThrowStatement': {
        this.expr(node.argument);
        this.emit(OPS.THROW);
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
          this.emit(OPS.STORE_LOCAL, slot);
        } else {
          this.emit(OPS.POP);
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
        this.emit(OPS.PUSH_K, this.addConst(node.value));
        break;
      case 'NullLiteral':
        this.emit(OPS.PUSH_NULL);
        break;
      case 'ThisExpression':
        this.emit(OPS.LOAD_THIS);
        break;
      case 'Identifier': {
        const name = node.name;
        if (name === 'arguments') { this.emit(OPS.PUSH_ARGUMENTS); break; }
        if (name === 'undefined') { this.emit(OPS.PUSH_UNDEF); break; }
        if (this.slots.has(name)) { this.emit(OPS.LOAD_LOCAL, this.slots.get(name)); break; }
        if (name === this.selfName) fail('self reference');
        this.emit(OPS.GET_GLOBAL, this.addConst(name));
        break;
      }
      case 'BinaryExpression': {
        const op = BIN[node.operator];
        if (op === undefined) fail('binary ' + node.operator);
        this.expr(node.left);
        this.expr(node.right);
        this.emit(op);
        break;
      }
      case 'LogicalExpression': {
        if (node.operator === '&&') {
          this.expr(node.left);
          this.emit(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_FALSE);
          this.emit(OPS.POP);
          this.expr(node.right);
          this.patch(j, this.here());
        } else if (node.operator === '||') {
          this.expr(node.left);
          this.emit(OPS.DUP);
          const j = this.emitJump(OPS.JMP_IF_TRUE);
          this.emit(OPS.POP);
          this.expr(node.right);
          this.patch(j, this.here());
        } else if (node.operator === '??') {
          this.expr(node.left);
          const jRight = this.emitJump(OPS.JMP_IF_NULLISH);
          const jEnd = this.emitJump(OPS.JMP);
          this.patch(jRight, this.here());
          this.emit(OPS.POP);
          this.expr(node.right);
          this.patch(jEnd, this.here());
        } else fail('logical ' + node.operator);
        break;
      }
      case 'UnaryExpression': {
        if (node.operator === '-') { this.expr(node.argument); this.emit(OPS.NEG); }
        else if (node.operator === '+') {
          this.emit(OPS.GET_GLOBAL, this.addConst('Number'));
          this.expr(node.argument);
          this.emit(OPS.CALL, 1);
        } else if (node.operator === '!') { this.expr(node.argument); this.emit(OPS.NOT); }
        else if (node.operator === '~') { this.expr(node.argument); this.emit(OPS.BIT_NOT); }
        else if (node.operator === 'void') { this.expr(node.argument); this.emit(OPS.VOID); }
        else if (node.operator === 'typeof') {
          if (node.argument.type === 'Identifier' && !this.slots.has(node.argument.name) &&
              node.argument.name !== 'arguments' && node.argument.name !== 'undefined' && node.argument.name !== this.selfName) {
            this.emit(OPS.PUSH_K, this.addConst('undefined'));
          } else {
            this.expr(node.argument);
            this.emit(OPS.TYPEOF);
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
          this.emit(OPS.LOAD_LOCAL, slot, OPS.PUSH_K, this.addConst(1), delta, OPS.DUP, OPS.STORE_LOCAL, slot);
        } else {
          this.emit(OPS.LOAD_LOCAL, slot, OPS.DUP, OPS.PUSH_K, this.addConst(1), delta, OPS.DUP, OPS.STORE_LOCAL, slot, OPS.POP);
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
            this.emit(OPS.LOAD_LOCAL, slot);
            this.expr(node.right);
            this.emit(op);
          }
          this.emit(OPS.DUP, OPS.STORE_LOCAL, slot);
        } else if (node.left.type === 'MemberExpression' && node.operator === '=') {
          this.expr(node.left.object);
          if (node.left.computed) {
            this.expr(node.left.property);
            this.expr(node.right);
            this.emit(OPS.SET_ELEM);
          } else {
            if (node.left.property.type !== 'Identifier') fail('member key');
            this.emit(OPS.PUSH_K, this.addConst(node.left.property.name));
            this.expr(node.right);
            this.emit(OPS.SET_PROP);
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
            this.emit(OPS.PUSH_K, this.addConst(node.callee.property.name));
          }
          for (const a of node.arguments) this.expr(a);
          this.emit(OPS.CALL_METHOD, node.arguments.length);
        } else if (node.callee.type === 'Super' || node.callee.type === 'Import') {
          fail('super/import call');
        } else {
          this.expr(node.callee);
          for (const a of node.arguments) this.expr(a);
          this.emit(OPS.CALL, node.arguments.length);
        }
        break;
      }
      case 'NewExpression': {
        for (const a of node.arguments) if (a.type === 'SpreadElement') fail('spread');
        this.expr(node.callee);
        for (const a of node.arguments) this.expr(a);
        this.emit(OPS.NEW, node.arguments.length);
        break;
      }
      case 'MemberExpression': {
        if (node.optional) fail('optional member');
        this.expr(node.object);
        if (node.computed) {
          this.expr(node.property);
          this.emit(OPS.GET_ELEM);
        } else {
          if (node.property.type !== 'Identifier') fail('member key');
          this.emit(OPS.GET_PROP, this.addConst(node.property.name));
        }
        break;
      }
      case 'ArrayExpression': {
        for (const el of node.elements) {
          if (!el || el.type === 'SpreadElement') fail('array hole/spread');
          this.expr(el);
        }
        this.emit(OPS.NEW_ARRAY, node.elements.length);
        break;
      }
      case 'ObjectExpression': {
        this.emit(OPS.NEW_OBJECT);
        for (const prop of node.properties) {
          if (prop.type !== 'ObjectProperty' || prop.method) fail('object prop ' + prop.type);
          if (prop.computed) this.expr(prop.key);
          else {
            let k;
            if (prop.key.type === 'Identifier') k = prop.key.name;
            else if (prop.key.type === 'StringLiteral') k = prop.key.value;
            else if (prop.key.type === 'NumericLiteral') k = String(prop.key.value);
            else fail('object key ' + prop.key.type);
            this.emit(OPS.PUSH_K, this.addConst(k));
          }
          this.expr(prop.value);
          this.emit(OPS.OBJECT_SET);
        }
        break;
      }
      case 'TemplateLiteral': {
        this.emit(OPS.PUSH_K, this.addConst(node.quasis[0].value.cooked));
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          this.emit(OPS.ADD);
          const q = node.quasis[i + 1].value.cooked;
          if (q !== '') {
            this.emit(OPS.PUSH_K, this.addConst(q), OPS.ADD);
          }
        }
        break;
      }
      case 'SequenceExpression': {
        for (let i = 0; i < node.expressions.length; i++) {
          this.expr(node.expressions[i]);
          if (i < node.expressions.length - 1) this.emit(OPS.POP);
        }
        break;
      }
      case 'AwaitExpression': {
        this.expr(node.argument);
        this.emit(OPS.AWAIT);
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

  traverse(ast, {
    FunctionDeclaration(p) { tryVirtualize(p); },
    FunctionExpression(p) { tryVirtualize(p); }
  });

  function tryVirtualize(p) {
    const node = p.node;
    if (node.generator) return;
    if (node.body.type !== 'BlockStatement') return;
    if (p.parentPath && p.parentPath.node && p.parentPath.node.type === 'ObjectMethod') return;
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
      name: node.id ? node.id.name : '(anonymous)',
      params: node.params.map((x) => x.name),
      isAsync: !!node.async,
      slots: em.slotCount,
      consts: em.consts,
      handlers: em.handlers,
      code: []
    };
    meta.code = mask(em.code, require('../runtime/sah-runtime.js').keyOf(meta));
    definitions.push(meta);
    // replace body with: return __sah.exec(ID, arguments, this);
    node.body = t.blockStatement([
      t.returnStatement(
        t.callExpression(t.identifier('__sah.exec'), [
          t.numericLiteral(id),
          t.identifier('arguments'),
          t.thisExpression()
        ])
      )
    ]);
  }

  const out = generate(ast, { comments: true }, source);
  return { code: out.code, definitions, count: definitions.length, nextId };
}

module.exports = { compileSource, Unsupported };
