import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// CSS reads words like "both" as settings rather than names, which silently
// switches an animation off.
test('no animation is named after a CSS keyword', () => {
  const css = fs.readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
  assert.ok(names.length > 3);
  for (const n of names) assert.ok(!['both', 'none', 'forwards', 'backwards', 'normal', 'reverse', 'alternate', 'running', 'paused', 'infinite', 'linear', 'ease'].includes(n), n);
});
