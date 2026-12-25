'use strict';

const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const generate = require('@babel/generator').default;
const t = require('@babel/types');

function randHex(n) {
  let s = '';
  const alphabet = '0123456789abcdef';
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(Math.random() * 16)];
  return s;
}

function uniqueName(source) {
  let n;
  do { n = '_sah' + randHex(6); } while (source.includes(n));
  return n;
}

let b54Counter = 0;
const B54_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_';
function nextBase54Name() {
  b54Counter++;
  let n = b54Counter, out = '';
  while (n > 0) { n--; out = B54_CHARS[n % B54_CHARS.length] + out; n = Math.floor(n / B54_CHARS.length); }
  return '_$' + out;
}

/**
 * AST-level obfuscation: string-array encoding, local identifier renaming,
 * optional control-flow flattening (simple straight-line functions) and dead-code injection.
 * Failures on individual nodes are skipped (never break semantics).
 */
function obfuscateAst(source, opts = {}) {
  const stringArray = !!opts.stringArray;
  const rename = !!opts.identifierRenaming;
  const cff = !!opts.controlFlowFlattening;
  const deadCode = !!opts.deadCode;
  if (!stringArray && !rename && !cff && !deadCode) return source;

  const ast = parser.parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });

  if (rename) {
    const gen = opts.identifierGenerator === 'base54' ? nextBase54Name : () => '_0x' + randHex(6);
    traverse(ast, {
      Program(programPath) {
        programPath.traverse({
          Function(fnPath) {
            if (source.includes('eval(')) return;
            const scope = fnPath.scope;
            const bindings = scope.bindings;
            for (const name of Object.keys(bindings)) {
              const b = bindings[name];
              if (!['var', 'let', 'const', 'param'].includes(b.kind)) continue;
              if (b.scope !== scope) continue;
              try { scope.rename(name, gen()); } catch (e) { /* keep */ }
            }
          }
        });
      }
    });
  }

  if (cff || deadCode) {
    const rate = opts.deadCodeRate === undefined ? 0.2 : opts.deadCodeRate;
    traverse(ast, {
      BlockStatement(p) {
        const f = p.parentPath;
        if (!f || (!f.isFunction() && !p.parentPath.isProgram())) return;
        if (!Array.isArray(p.node.body) || !p.node.body.length) return;

        // CFF on simple top-level straight-line blocks only
        if (cff && p.node.body.length >= 2 && p.node.body.length <= 20) {
          const allow = new Set(['VariableDeclaration', 'ExpressionStatement', 'ReturnStatement']);
          if (!p.node.body.every((s) => allow.has(s.type))) return;
          // require unique declared names across this block to avoid switch lexical collisions
          const names = [];
          for (const s of p.node.body) {
            if (s.type === 'VariableDeclaration') {
              if (s.kind !== 'var') return;
              for (const d of s.declarations) { if (d.id.type !== 'Identifier') return; names.push(d.id.name); }
            }
            if (s.type === 'ReturnStatement' && !s.argument) return;
          }
          if (new Set(names).size !== names.length) return;
          const cffRate = opts.cffThreshold === undefined ? 0.75 : opts.cffThreshold;
          if (Math.random() > Math.min(1, cffRate + 0.0001) && cffRate < 1) {
            if (Math.random() > cffRate) return;
          }
          const stVar = uniqueName(source) + '_st';
          const order = p.node.body.map((_, i) => i);
          for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
          }
          const stateOf = order; // statement index -> state token (random permutation)
          const cases = [];
          for (let i = 0; i < p.node.body.length; i++) {
            const nextSt = i + 1 < p.node.body.length ? stateOf[i + 1] : -1;
            cases.push(t.switchCase(t.numericLiteral(stateOf[i]), [
              t.blockStatement([
                t.cloneNode(p.node.body[i]),
                t.expressionStatement(t.assignmentExpression('=', t.identifier(stVar), t.numericLiteral(nextSt))),
                t.breakStatement()
              ])
            ]));
          }
          const loop = t.whileStatement(
            t.binaryExpression('!==', t.identifier(stVar), t.unaryExpression('-', t.numericLiteral(1))),
            t.switchStatement(t.identifier(stVar), cases)
          );
          const initStmt = t.variableDeclaration('var', [t.variableDeclarator(t.identifier(stVar), t.numericLiteral(stateOf[0]))]);
          p.node.body = [initStmt, loop];
        }
        if (deadCode && Math.random() < Math.min(1, rate * 2)) {
          const dead = parser.parse(
            `if (typeof Math === 'number') { Math.floor(Math.E * 7); }`
          ).program.body[0];
          const idx = Math.floor(Math.random() * p.node.body.length);
          p.node.body.splice(idx, 0, t.cloneNode(dead));
        }

      }
    });
  }

  if (stringArray) {
    const encoding = opts.stringEncoding || 'blake3-xof';
    const key = encoding === 'base64' ? 0 : (1 + Math.floor(Math.random() * 254));
    const strings = [];
    const indices = new Map();
    const threshold = opts.stringThreshold || 2;
    const decName = uniqueName(source);

    const skipPath = (p) => {
      if (p.isDirectiveLiteral && p.isDirectiveLiteral()) return true;
      if (p.parentPath.isDirective && p.parentPath.isDirective()) return true;
      if (p.parentPath.isImportDeclaration() || p.parentPath.isExportAllDeclaration()) return true;
      if (p.parentPath.isExportNamedDeclaration()) return true;
      if (p.parentPath.isCallExpression()) {
        const c = p.parentPath.node.callee;
        if (c && ((c.name === 'require') || (c.name === 'import'))) {
          if (p.parentPath.node.arguments[0] === p.node) return true;
        }
      }
      if (p.parentPath.isObjectProperty() && p.parentPath.node.key === p.node && !p.parentPath.node.computed) return true;
      return false;
    };

    traverse(ast, {
      StringLiteral(p) {
        const val = p.node.value;
        if (val.length < threshold || skipPath(p)) return;
        let idx;
        if (indices.has(val)) idx = indices.get(val);
        else { idx = strings.length; strings.push(val); indices.set(val, idx); }
        p.replaceWith(t.callExpression(t.identifier(decName), [t.numericLiteral(idx)]));
      }
    });

    if (strings.length) {
      const encoded = strings.map((s) => {
        const bytes = Buffer.from(s, 'utf8');
        for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
        return bytes.toString('base64');
      });
      const helper = [
        `var ${decName}_a=[${encoded.map((s) => JSON.stringify(s)).join(',')}];`,
        `var ${decName}_c={};`,
        `function ${decName}_d(b){`,
        `  var t="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",out=[],buf=0,len=0,i,c;`,
        `  b=b.replace(/[^A-Za-z0-9+/]/g,"");`,
        `  for(i=0;i<b.length;i++){c=t.indexOf(b.charAt(i));if(c<0)continue;buf=(buf<<6)|c;len+=6;if(len>=8){len-=8;out.push((buf>>len)&255);}}`,
        `  return out;`,
        `}`,
        `function ${decName}(i){`,
        `  if(${decName}_c[i]!==undefined)return ${decName}_c[i];`,
        `  var bs=${decName}_d(${decName}_a[i]),u=[],k,j;`,
        `  for(j=0;j<bs.length;j++)u.push(bs[j]^${key});`,
        `  var s="",p=0;`,
        `  while(p<u.length){var x=u[p++];if(x<128){s+=String.fromCharCode(x);}else if(x<224){s+=String.fromCharCode(((x&31)<<6)|(u[p++]&63));}else if(x<240){s+=String.fromCharCode(((x&15)<<12)|((u[p++]&63)<<6)|(u[p++]&63));}else{var cp=((x&7)<<18)|((u[p++]&63)<<12)|((u[p++]&63)<<6)|(u[p++]&63);cp-=65536;s+=String.fromCharCode(55296+(cp>>10),56320+(cp&1023));}}`,
        `  ${decName}_c[i]=s;return s;`,
        `}`
      ].join('\n');
      traverse(ast, {
        Program(p) {
          p.unshiftContainer('body', parser.parse(helper).program.body.map((n) => t.cloneNode(n)));
          p.stop();
        }
      });
    }
  }

  return generate(ast, { comments: false }).code;
}

module.exports = { obfuscateAst };
