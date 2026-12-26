'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequestContext } = require('../src/server/request-context');

const fixture = {
  clientIp: '192.0.2.12',
  edgeFingerprint: 'edge-fixture',
  headers: { 'user-agent': 'Fixture/1.0' }
};

test('all eight switch combinations include exactly the requested fields', () => {
  const fields = [
    ['bindIpPrefix', 'clientIp', '198.51.100.12'],
    ['bindEdgeFingerprint', 'edgeFingerprint', 'second-edge'],
    ['bindUserAgent', 'headers', { 'user-agent': 'Fixture/2.0' }]
  ];
  const outputs = new Set();
  for (let mask = 0; mask < 8; mask++) {
    const options = Object.fromEntries(fields.map(([flag], i) => [flag, Boolean(mask & (1 << i))]));
    const read = createRequestContext(options);
    const original = read(fixture);
    if (mask) {
      assert.match(original, /^[a-zA-Z0-9_-]{43}$/);
      assert.equal(createRequestContext(options)({ ...fixture }), original);
      assert.equal(read(null), null);
    } else {
      assert.equal(original, undefined);
      assert.equal(read(), undefined);
    }
    outputs.add(original);
    for (const [flag, key, changed] of fields) {
      assert.equal(read({ ...fixture, [key]: undefined }), options[flag] ? null : original);
      assert.equal(read({ ...fixture, [key]: changed }) !== original, options[flag]);
    }
  }
  assert.equal(outputs.size, 8);
});

test('IPv4 and its IPv6-mapped forms share the same /24', () => {
  const read = createRequestContext({ bindIpPrefix: true });
  const original = read(fixture);
  for (const clientIp of ['192.0.2.255', '::ffff:192.0.2.7', '::FFFF:c000:204', '0:0:0:0:0:ffff:c000:0200']) {
    assert.equal(read({ clientIp }), original, clientIp);
  }
  assert.notEqual(read({ clientIp: '::ffff:c000:300' }), original);
  assert.notEqual(read({ clientIp: '::192.0.2.7' }), original);
});

test('IPv6 uses the first four words after expansion', () => {
  const read = createRequestContext({ bindIpPrefix: true });
  const original = read({ clientIp: '2001:db8:1:2::' });
  assert.ok(original);
  for (const clientIp of ['2001:DB8:1:2::42', '2001:0db8:0001:0002:0:0:1:2', '2001:db8:1:2::192.0.2.7']) {
    assert.equal(read({ clientIp }), original, clientIp);
  }
  assert.notEqual(read({ clientIp: '2001:db8:1:3::1' }), original);
  assert.equal(read({ clientIp: '::' }), read({ clientIp: '::1' }));
  assert.equal(read({ clientIp: '2001::a' }), read({ clientIp: '2001:0:0:0:1::' }));
});

test('only host-provided IP and edge metadata count', () => {
  const readIp = createRequestContext({ bindIpPrefix: true });
  const readEdge = createRequestContext({ bindEdgeFingerprint: true });
  const req = { headers: { 'x-forwarded-for': '192.0.2.7', 'x-real-ip': '192.0.2.7', 'x-edge-fingerprint': 'ignored' } };
  assert.equal(readIp(req), null);
  assert.equal(readEdge(req), null);
  for (const clientIp of [null, 123, 'localhost', '::abcd%eth0', '192.0.2.1:80', '[::1]', '192.0.2.999', '1::2::3']) {
    assert.equal(readIp({ clientIp }), null);
  }
});

test('opaque metadata and user agent limits count UTF-8 bytes', () => {
  const readEdge = createRequestContext({ bindEdgeFingerprint: true });
  const readUa = createRequestContext({ bindUserAgent: true });
  for (const bad of [undefined, '', '  ', 12, ['value'], 'value\n']) {
    assert.equal(readEdge({ edgeFingerprint: bad }), null);
    assert.equal(readUa({ headers: { 'User-Agent': bad } }), null);
  }
  const edge = 'é'.repeat(128);
  const ua = 'é'.repeat(1024);
  assert.ok(readEdge({ edgeFingerprint: edge }));
  assert.equal(readEdge({ edgeFingerprint: edge + 'x' }), null);
  assert.ok(readUa({ headers: { 'User-Agent': ua } }));
  assert.equal(readUa({ headers: { 'user-agent': ua + 'x' } }), null);
  assert.equal(readUa(fixture), readUa({ headers: { 'User-Agent': 'Fixture/1.0' } }));
  assert.equal(readUa({ headers: { 'User-Agent': 'A', 'user-agent': 'B' } }), null);
});
