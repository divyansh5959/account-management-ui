import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// The look comes only from stock Tabler and AG Grid's default theme: no style blocks, style attributes or own stylesheets.
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const appFiles = ['index.html', ...readdirSync(new URL('../js', import.meta.url)).map((f) => `js/${f}`)];

test('no custom CSS in the app files', () => {
  for (const f of appFiles) {
    const src = read(f);
    for (const bad of [/<style\b/i, /\bstyle\s*=/i, /\.style\b/, /['"]style['"]/, /cssText/, /insertRule/, /adoptedStyleSheets/]) {
      assert.doesNotMatch(src, bad, `${f} matches ${bad}`);
    }
  }
});

test('the only stylesheets are the vendored Tabler ones', () => {
  const links = [...read('index.html').matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, ['vendor/tabler/tabler.min.css', 'vendor/tabler-icons/tabler-icons.min.css']);
});
