import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shellFiles, render } from '../scripts/precache.mjs';

test('precache.js lists every app file (run `npm run precache` if this fails)', () => {
  assert.equal(readFileSync(new URL('../precache.js', import.meta.url), 'utf8'), render(shellFiles()));
});

test('precache list never includes CSV files', () => {
  assert.equal(shellFiles().some((f) => /\.csv$/i.test(f)), false);
});

test('APP_VERSION is defined once, in js/version.js', () => {
  const src = readFileSync(new URL('../js/version.js', import.meta.url), 'utf8');
  assert.match(src, /self\.APP_VERSION = '\d+\.\d+\.\d+';/);
  for (const f of ['../sw.js', '../js/app.js', '../index.html']) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /APP_VERSION\s*=\s*['"]/);
  }
});
