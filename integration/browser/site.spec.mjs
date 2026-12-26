import { expect, test } from '@playwright/test';
import { strengths, frameworks, bundles } from '../matrix.mjs';

for (const bundler of Object.keys(bundles)) {
  for (const framework of frameworks) {
    for (const strength of strengths) {
      test([bundler, framework, strength].join(' / '), async ({ page }) => {
        const errors = [];
        const chunks = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => {
          if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
          if (response.url().includes('/lazy/') && response.url().endsWith('.js')) chunks.push(response.url());
        });
        const site = [process.env.WEBVM_TEST_ORIGIN, bundler, framework, strength, 'index.html'].join('/');
        await page.goto(site, { waitUntil: 'domcontentloaded' });
        const button = page.getByRole('button');
        await expect(button).toHaveText('点击次数 0');
        await expect(button).toHaveCSS('color', 'rgb(48, 84, 202)');
        await expect(page.locator('#status')).toHaveText('已加载');
        await page.getByRole('link', { name: '详情' }).click();
        await expect(page.locator('#route')).toHaveText('#details');
        expect(chunks).toHaveLength(0);
        for (let times = 1; times <= 3; times++) {
          await button.click();
          await expect(button).toHaveText('点击次数 ' + times);
        }
        expect(chunks).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    }
  }
}

async function orderResults(page, profile) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(process.env.WEBVM_TEST_ORIGIN + '/orders/' + profile + '/index.html');
  const results = await page.evaluate(async () => {
    const it = quotes(Promise.resolve(7));
    // Compare by identity in the page, before Playwright serializes anything.
    const original = globalThis.eval, token = {};
    let sameObject;
    try {
      globalThis.eval = () => token;
      sameObject = globalThis.readSubtotal(9) === token;
    } finally {
      globalThis.eval = original;
    }
    return {
      subtotal: [sameObject, globalThis.readSubtotal(9)],
      division: [divide(1, 0), divide(1, -0), divide(-0, 2), divide(0, 0)],
      prices: discounts([10, 20, 30]),
      invoice: [bill.length, bill({ price: 3 }, 4)],
      rest: [total.length, total(1, 4, 5)],
      tax: tax.call({ rate: 9 }).call({ rate: 2 }),
      strict: owner(),
      sequence: [await it.next(), await it.next()]
    };
  });
  expect(errors).toEqual([]);
  return results;
}

for (const strength of strengths) {
  test('orders / native JS parity / ' + strength, async ({ page, context }) => {
    const reference = await orderResults(await context.newPage(), 'native');
    expect(reference).toEqual({
      subtotal: [true, 11],
      division: [Infinity, -Infinity, -0, NaN], prices: [10, 19, 28],
      invoice: [2, 13], rest: [1, 3], tax: 9, strict: true,
      sequence: [{ value: 9, done: false }, { value: 7, done: true }]
    });
    expect(await orderResults(page, strength)).toEqual(reference);
  });
}
