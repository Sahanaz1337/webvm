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

/**
 * AST-level obfuscation (string-array encoding + local identifier renaming).
 * Skips module specifiers, directives, require/import string args.
 */
function obfuscateAst(source, opts = {}) {
  const stringArray = !!opts.stringArray;
  const rename = !!opts.identifierRenaming;
  if (!stringArray && !rename) return source;

  const ast = parser.parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });

  if (rename) {
    traverse(ast, {
      Program(programPath) {
        programPath.traverse({
          Function(fnPath) {
            const bodySrc = source;
            if (bodySrc.includes('eval(')) return;
            const scope = fnPath.scope;
            const bindings = scope.bindings;
            for (const name of Object.keys(bindings)) {
              const b = bindings[name];
              if (b.kind !== 'var' && b.kind !== 'let' && b.kind !== 'const' && b.kind !== 'param') continue;
              if (b.scope !== scope) continue;
              const fresh = '_0x' + randHex(6);
              try { scope.rename(name, fresh); } catch (e) { /* keep original */ }
            }
          }
        });
      }
    });
  }

  if (stringArray) {
    const key = 1 + Math.floor(Math.random() * 254);
    const strings = [];
    const indices = new Map();
    const threshold = opts.stringThreshold || 2;
    const decName = uniqueName(source);

    const skipPath = (p) => {
      if (p.isDirectiveLiteral && p.isDirectiveLiteral()) return true;
      if (p.parentPath.isDirective()) return true;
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
