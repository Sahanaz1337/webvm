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
