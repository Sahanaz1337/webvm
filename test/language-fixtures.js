'use strict';

// Each fixture goes through the normal max build as a separate application file.
// Every input is evaluated in both realms. Avoid JSON round trips, which would
// collapse NaN, infinities, signed zero and undefined into misleading results.
const fixtures = [
  {
    name: 'division',
    source: 'function divide(a,b) { return a / b; }',
    cases: [
      ['subject(15,4)', 3.75], ['subject(0,0)', NaN], ['subject(1,0)', Infinity],
      ['subject(1,-0)', -Infinity], ['subject(-0,2)', -0], ['subject(0,-2)', -0],
      ['subject(Number.MIN_VALUE,2)', 0], ['subject(Number.MAX_VALUE,0.5)', Infinity]
    ]
  },
  {
    name: 'branch',
    source: 'function clamp(x,low,high) { if(x < low)return low; if(x > high)return high; return x; }',
    cases: [
      ['subject(-1,0,9)', 0], ['subject(8,0,9)', 8], ['subject(11,0,9)', 9],
      ['subject(NaN,0,9)', NaN], ['subject(-0,0,9)', -0]
    ]
  },
  {
    name: 'for-loop',
    source: 'function total(n) { let s=0; for(let i=0;i<n;i++) { if(i%2===0) s+=i; } return s; }',
    cases: [['subject(0)', 0], ['subject(10)', 20], ['subject(11)', 30]]
  },
  {
    name: 'while-loop',
    source: 'function factorial(n) { let result=1; while(n>1) { result*=n; n--; } return result; }',
    cases: [['subject(0)', 1], ['subject(6)', 720]]
  },
  {
    name: 'post-increment',
    source: 'function previous(n) { return n++; }',
    cases: [['subject(4)', 4]]
  },
  {
    name: 'pre-increment',
    source: 'function next(n) { return ++n; }',
    cases: [['subject(4)', 5]]
  },
  {
    name: 'assignment-expression',
    source: 'function increase(n) { return n+=4; }',
    cases: [['subject(4)', 8]]
  },
  {
    name: 'implicit-return',
    source: 'function positive(n) { if(n>0) return n; }',
    cases: [['subject(4)', 4], ['subject(-1)', undefined]]
  },
  {
    name: 'empty-return',
    source: 'function nonnegative(n) { if(n<0) return; return n; }',
    cases: [['subject(0)', 0], ['subject(-1)', undefined]]
  },
  {
    name: 'invoice',
    source: 'function invoice(order) { return order.price*order.qty-order.discount; }',
    cases: [
      ['subject({qty:4,price:20,discount:2})', 78],
      ['subject({qty:0,price:15,discount:0})', 0]
    ]
  },
  {
    name: 'mutable-closure',
    source: 'function account(start) { return function add(delta) { start+=delta; return start; }; }',
    cases: [['const first=subject(10), second=subject(50); [first(3),second(4),first(-5),second(0)]', [13, 54, 8, 54]]]
  },
  {
    name: 'async',
    source: 'async function quote(p) { const amount=await p; return amount+4; }',
    cases: [
      ['subject(Promise.resolve(6))', 10],
      ['subject(Promise.reject(new TypeError("missing price")))', undefined, 'TypeError']
    ]
  },
  {
    name: 'exception',
    source: 'function validate(value) { if(value<0) throw new RangeError("negative"); return value; }',
    cases: [['subject(-1)', undefined, 'RangeError'], ['subject(0)', 0]]
  },
  {
    name: 'spread',
    source: 'function peak(xs) { return Math.max(...xs); }',
    cases: [
      ['subject([2,-7,19])', 19], ['subject([])', -Infinity],
      ['subject(new Set([3,5,3]))', 5], ['subject(null)', undefined, 'TypeError']
    ]
  },
  {
    name: 'direct-eval',
    source: 'function subtotal(price) { const fee=2; return (eval) /* local */ ("price+fee"); }',
    cases: [['subject(8)', 10]]
  },
  {
    name: 'with',
    source: 'function lookup(order) { with (order) { return quantity; } }',
    cases: [['subject({quantity:6})', 6]]
  }
];

module.exports = fixtures;
