import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const stylesheet = await readFile(new URL('../src/index.css', import.meta.url), 'utf8');

test('uses black text for yellow and amber status utilities without replacing their surfaces', () => {
  assert.match(stylesheet, /:where\(:not\(svg\)\)\[class\*="text-yellow-"\][\s\S]*?:where\(:not\(svg\)\)\[class\*="text-amber-"\][\s\S]*?color:\s*#000\s*!important;/);
  assert.match(stylesheet, /\[class\*="text-yellow-"\]\s*>\s*svg:not\(\[class\*="text-"\]\)[\s\S]*?color:\s*#facc15\s*!important;/);
  assert.match(stylesheet, /\[class\*="text-amber-"\]\s*>\s*svg:not\(\[class\*="text-"\]\)[\s\S]*?color:\s*#fbbf24\s*!important;/);
});

test('keeps AI CLI live output readable without overriding semantic child colors', () => {
  assert.match(stylesheet, /\.ai-live-output\s*\{\s*color:\s*#f3f4f6\s*;/);
  assert.doesNotMatch(stylesheet, /\.ai-live-output \*/);
});
