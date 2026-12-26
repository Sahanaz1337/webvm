'use strict';

// Use parser offsets to edit the original text once. Serializing a parsed tree
// would rewrite doctypes, quoting, character references and line endings.
function locate(source, addingModule) {
  const { Parser } = require('parse5');
  class DocumentParser extends Parser {
    onStartTag(token) {
      // A late body tag (e.g. after a header fragment) may be merged into an
      // implicit body by the tree builder. Keep the original token position.
      if (token.tagName === 'body' && !this.tmplInsertionModeStack.length) {
        this.bodyOffset ??= token.location?.endOffset;
      }
      super.onStartTag(token);
    }
  }
  const parser = new DocumentParser({ sourceCodeLocationInfo: true });
  parser.tokenizer.write(source, true);
  const doc = parser.document;
  const root = doc.childNodes.find(node => node.tagName === 'html');
  const head = root.childNodes.find(node => node.tagName === 'head');
  const body = root.childNodes.find(node => node.tagName === 'body');
  let at = head?.sourceCodeLocation?.startTag?.endOffset;
  for (const node of head?.childNodes || []) {
    if (node.nodeName === '#comment' || node.nodeName === '#text') continue;
    if (node.tagName !== 'meta') {
      at ??= node.sourceCodeLocation?.startOffset;
      break;
    }
    // Preserve leading charset and other document metadata before scripts.
    at = node.sourceCodeLocation?.endOffset ?? at;
  }
  if (addingModule) {
    // A module must start after the document's import map.
    for (const node of head?.childNodes || []) {
      if (node.tagName === 'script' && scriptType(node) === 'importmap') {
        at = node.sourceCodeLocation?.endOffset ?? at;
      }
    }
  }
  at ??= body?.sourceCodeLocation?.startTag?.endOffset ?? parser.bodyOffset ??
    body?.childNodes[0]?.sourceCodeLocation?.startOffset ?? root.sourceCodeLocation?.startTag?.endOffset ??
    doc.childNodes.find(n => n.nodeName === '#documentType')?.sourceCodeLocation?.endOffset ?? 0;
  return { root, at };
}

function scriptType(node) {
  const value = node.attrs.find(attr => attr.name === 'type')?.value.trim().toLowerCase() || '';
  if (!value || /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(value)) return 'classic';
  return value;
}

function sourceKey(src) {
  const value = src.trim();
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return value;
  const split = value.search(/[?#]/);
  const pathname = split < 0 ? value : value.slice(0, split);
  const suffix = split < 0 ? '' : value.slice(split);
  if (!pathname || pathname.includes('//')) return value;
  return require('node:path').posix.normalize(pathname) + suffix;
}

function scriptKey(node) {
  const src = node.attrs.find(attr => attr.name === 'src');
  const key = src ? 'src:' + sourceKey(src.value) :
    'inline:' + node.childNodes.map(child => child.value).join('');
  return scriptType(node) + ':' + key;
}

function missingTags(root, tags, fragment) {
  const existing = new Set();
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName === 'script' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      existing.add(scriptKey(node));
    }
    // Template contents live in a separate fragment and are inert.
    if (node.childNodes) for (const child of node.childNodes) pending.push(child);
  }
  if (!existing.size) return tags;

  let start = 0;
  let result = '';
  for (const node of fragment.childNodes) {
    if (node.tagName !== 'script' || !existing.has(scriptKey(node))) continue;
    result += tags.slice(start, node.sourceCodeLocation.startOffset);
    start = node.sourceCodeLocation.endOffset;
  }
  return (result + tags.slice(start)).trim();
}

function injectTags(html, tags) {
  if (!tags) return html;
  const bom = html.startsWith('\uFEFF') ? 1 : 0;
  const fragment = require('parse5').parseFragment(tags, { sourceCodeLocationInfo: true });
  const addingModule = fragment.childNodes.some(n => n.tagName === 'script' && scriptType(n) === 'module');
  const { at, root } = locate(html.slice(bom), addingModule);
  const missing = missingTags(root, tags, fragment);
  if (!missing) return html;
  const offset = bom + at;
  return html.slice(0, offset) + (at ? '\n' : '') + missing + (at ? '' : '\n') + html.slice(offset);
}

module.exports = { injectTags };
