// Checks which updates Renovate may merge on its own. Renovate merges an update when the
// last matching package rule that sets automerge says true, so these tests go through the
// rules in order, the way Renovate does, for each kind of update. They check this preset's
// own rules only: security fixes (vulnerabilityAlerts) keep the automerge these rules give.
// Run with: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const preset = JSON.parse(readFileSync(new URL('../default.json', import.meta.url), 'utf8'));

const updateTypes = ['major', 'minor', 'patch', 'pin', 'pinDigest', 'digest', 'replacement', 'rollback'];
const managers = ['gomod', 'npm', 'docker-compose', 'dockerfile', 'github-actions', 'custom.regex'];
// For each manager, the dependency types Renovate gives it ('' when it sets none)
const depTypes = {
  gomod: ['require', 'tool', 'indirect', 'golang', 'toolchain', 'replace'],
  npm: ['dependencies', 'devDependencies', 'optionalDependencies', 'engines', 'packageManager'],
  'docker-compose': [''],
  dockerfile: ['final', 'stage'],
  'github-actions': ['action', 'workflow', 'uses-with', 'docker', 'container', 'service', 'github-runner'],
  // 'golang' is the go line in go.work, which the preset reads with a custom manager
  'custom.regex': ['', 'golang'],
};
// Every update a CI tool can get, except major and digest updates, which a person merges
const ciUpdateTypes = new Set(['minor', 'patch', 'pin', 'pinDigest']);
// Current versions as managers write them, and whether each is a 0.x version
const currentValues = [
  { value: '1.4.2', zero: false },
  { value: 'v1.4.2', zero: false },
  { value: '^1.4.2', zero: false },
  { value: '10.4.2', zero: false },
  { value: '0.4.2', zero: true },
  { value: 'v0.4.2', zero: true },
  { value: 'V0.4.2', zero: true },
  { value: '^0.4.2', zero: true },
  { value: '~0.4.2', zero: true },
  { value: '>=0.4.0', zero: true },
  { value: 'release-0.4.2', zero: true },
  { value: '0', zero: true },
];
// Library dependencies: Go modules and npm packages, whose minor updates Renovate merges at 1.0 or later
function isLibrary(manager, depType) {
  return (
    (manager === 'gomod' && ['require', 'tool', 'indirect'].includes(depType)) ||
    (manager === 'npm' && ['dependencies', 'devDependencies', 'optionalDependencies'].includes(depType))
  );
}

function isCiTool(manager, depType) {
  return (manager === 'custom.regex' && depType !== 'golang') || (manager === 'github-actions' && ['action', 'workflow'].includes(depType));
}

function* allUpdates() {
  for (const manager of managers) {
    for (const depType of depTypes[manager]) {
      for (const updateType of updateTypes) {
        for (const { value, zero } of currentValues) yield { manager, depType, updateType, currentValue: value, zero };
      }
    }
  }
}

test('Renovate merges only after its own check of every status, never through GitHub auto-merge', () => {
  // GitHub auto-merge only waits for required checks, and our repositories have none, so it
  // would merge before CI finishes. Renovate's own merge waits until every check has passed.
  assert.equal(preset.platformAutomerge, false);
  assert.notEqual(preset.ignoreTests, true);
});

test('merges patch updates, minor updates of 1.0+ libraries and CI tools, nothing else', () => {
  for (const update of allUpdates()) {
    const { manager, depType, updateType, zero } = update;
    const expected =
      updateType === 'patch' ||
      (updateType === 'minor' && isLibrary(manager, depType) && !zero) ||
      (isCiTool(manager, depType) && ciUpdateTypes.has(updateType));
    assert.equal(
      resolve(update).automerge === true,
      expected,
      `${JSON.stringify(update)} should ${expected ? '' : 'not '}be merged by Renovate`
    );
  }
});

test('leaves a moved action tag to a person', () => {
  // A digest update of a pinned action means its tag now points to other code
  const update = { manager: 'github-actions', depType: 'action', updateType: 'digest', currentValue: 'v7.0.1' };
  assert.notEqual(resolve(update).automerge, true);
});

test('leaves minor updates of 0.x dependencies to a person', () => {
  for (const currentValue of ['0.4.2', 'v0.4.2', '^0.4.2']) {
    const update = { manager: 'npm', depType: 'dependencies', updateType: 'minor', currentValue };
    assert.notEqual(resolve(update).automerge, true, currentValue);
  }
});

test('leaves new Go, Node, OS and image releases to a person, but merges their patch releases', () => {
  // A minor update of a runtime or image (Go 1.27 to 1.28, alpine 3.24 to 3.25) is a new language or OS release
  const runtimes = [
    ['gomod', 'golang'],
    ['gomod', 'toolchain'],
    ['dockerfile', 'final'],
    ['docker-compose', ''],
    ...['uses-with', 'docker', 'container', 'service', 'github-runner'].map((depType) => ['github-actions', depType]),
  ];
  for (const [manager, depType] of runtimes) {
    const update = { manager, depType, currentValue: '1.27.4' };
    assert.notEqual(resolve({ ...update, updateType: 'minor' }).automerge, true, `${manager} ${depType}`);
    assert.equal(resolve({ ...update, updateType: 'patch' }).automerge, true, `${manager} ${depType}`);
  }
});

test('waits 3 days before merging a release on its own', () => {
  for (const rule of preset.packageRules.filter((rule) => rule.automerge === true)) {
    assert.equal(rule.minimumReleaseAge, '3 days', rule.description);
  }
});

test('keeps updates that are merged on their own apart from those a person merges', () => {
  const groups = new Map();
  for (const update of allUpdates()) {
    const { groupSlug, automerge, enabled } = resolve(update);
    if (enabled === false || !groupSlug) continue;
    groups.set(groupSlug, [...(groups.get(groupSlug) ?? []), automerge === true]);
  }
  for (const [slug, merged] of groups) {
    assert.ok(merged.every((m) => m === merged[0]), `Group ${slug} mixes automerged and manual updates`);
  }
});

// Helpers

function resolve({ manager, depType, updateType, currentValue }) {
  const result = {};
  for (const rule of preset.packageRules) {
    if (rule.matchManagers && !rule.matchManagers.includes(manager)) continue;
    if (rule.matchDepTypes && !rule.matchDepTypes.includes(depType)) continue;
    if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType)) continue;
    if (rule.matchCurrentVersion && !matchesRegexPattern(rule.matchCurrentVersion, currentValue)) continue;
    for (const [key, value] of Object.entries(rule)) {
      if (!key.startsWith('match') && key !== 'description') result[key] = value;
    }
  }
  return result;
}

// Renovate's '/regex/' and '!/regex/' patterns
function matchesRegexPattern(pattern, value) {
  const negated = pattern.startsWith('!');
  const [, source, flags] = /^!?\/(.*)\/([a-z]*)$/.exec(pattern);
  return new RegExp(source, flags).test(value) !== negated;
}
