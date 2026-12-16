// Checks how Renovate updates Go: the go line in go.mod and go.work, and what runs after a Go
// update, so a Go update PR builds without hand edits.
// Run with: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const preset = JSON.parse(readFileSync(new URL('../default.json', import.meta.url), 'utf8'));

test('tidies go.mod and moves imports to the new major version after a Go update', () => {
  // Without gomodUpdateImportPaths, the code still imports the old major version, so the
  // update leaves go.mod half done or go mod tidy puts the old version back.
  assert.ok(preset.postUpdateOptions.includes('gomodTidy'));
  assert.ok(preset.postUpdateOptions.includes('gomodUpdateImportPaths'));
});

test('raises the go line in go.mod and go.work to each new Go release', () => {
  // Renovate reads `go 1.27.4` as "at least 1.27.4" and leaves it there unless a rule bumps it.
  // Later rules win, so fold every rule that matches the go line, in order.
  const rule = Object.assign(
    {},
    ...preset.packageRules.filter(
      (r) =>
        (!r.matchManagers || r.matchManagers.includes('gomod')) &&
        (!r.matchDepTypes || r.matchDepTypes.includes('golang')) &&
        !r.matchUpdateTypes &&
        !r.matchCurrentVersion
    )
  );
  assert.equal(rule.rangeStrategy, 'bump');
  assert.notEqual(rule.enabled, false);
});

test('reads the go line in go.work', () => {
  const manager = preset.customManagers.find((m) => m.datasourceTemplate === 'golang-version');
  const files = manager.managerFilePatterns.map((p) => new RegExp(p.slice(1, -1)));
  assert.ok(files.some((f) => f.test('go.work')));
  assert.ok(!files.some((f) => f.test('go.mod') || f.test('go.work.sum')));
  const pattern = new RegExp(manager.matchStrings[0]);
  const work = 'go 1.27.5\n\nuse (\n\t./libs/go-telemetry\n)\n';
  assert.equal(work.match(pattern).groups.currentValue, '1.27.5');
  assert.equal('use ./a\n'.match(pattern), null);
  assert.equal('// go 1.2\n'.match(pattern), null);
});

test('waits for the golang Docker images before raising the go line', () => {
  // The images come out hours after a Go release and refuse a go.mod that needs a newer Go
  const days = (rule) => parseInt(rule.minimumReleaseAge, 10);
  const goLine = preset.packageRules.find((r) => r.matchDatasources?.includes('golang-version'));
  const others = preset.packageRules.filter((r) => r.minimumReleaseAge && r !== goLine);
  assert.ok(others.every((r) => days(goLine) > days(r)));
});
