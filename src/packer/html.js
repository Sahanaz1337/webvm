'use strict';

// Use parser offsets to edit the original text once. Serializing a parsed tree
// would rewrite doctypes, quoting, character references and line endings.
function locate(source) {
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
  at ??= body?.sourceCodeLocation?.startTag?.endOffset ?? parser.bodyOffset ??
    body?.childNodes[0]?.sourceCodeLocation?.startOffset ?? root.sourceCodeLocation?.startTag?.endOffset ??
    doc.childNodes.find(n => n.nodeName === '#documentType')?.sourceCodeLocation?.endOffset ?? 0;
  return { root, at };
}

function scriptKey(node) {
  const src = node.attrs.find(attr => attr.name === 'src');
  if (src) return 'src:' + src.value.replace(/^\.\//, '');
  return 'inline:' + node.childNodes.map(child => child.value).join('');
}

function missingTags(root, tags) {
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
  const fragment = require('parse5').parseFragment(tags, { sourceCodeLocationInfo: true });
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
  const { at, root } = locate(html.slice(bom));
  const missing = missingTags(root, tags);
  if (!missing) return html;
  const offset = bom + at;
  return html.slice(0, offset) + (at ? '\n' : '') + missing + (at ? '' : '\n') + html.slice(offset);
}

module.exports = { injectTags };
