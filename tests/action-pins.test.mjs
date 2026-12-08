// Guards for how this repo references third-party actions.
//
// The reusable workflows and composite actions here are consumed at @main by
// other repos, so an action reference that drifts or breaks lands everywhere at
// once. These tests read the real YAML, with no YAML parser, to keep the repo
// dependency-free.
//
// Run with: node --test tests/*.test.mjs

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const GITHUB_DIR = new URL('../.github/', import.meta.url);

function yamlFilesIn(dirUrl) {
  return readdirSync(dirUrl, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return yamlFilesIn(new URL(`${entry.name}/`, dirUrl));
    }
    return /\.ya?ml$/.test(entry.name) ? [new URL(entry.name, dirUrl)] : [];
  });
}

// Every `uses:` line in the workflows and composite actions, as
// { file, line, target, comment }.
function actionReferences() {
  const files = [
    ...yamlFilesIn(new URL('workflows/', GITHUB_DIR)),
    ...yamlFilesIn(new URL('actions/', GITHUB_DIR)),
  ];
  const references = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, index) => {
      const match = text.match(/^\s*(?:-\s*)?uses:\s*(\S+)\s*(?:#\s*(.*))?$/);
      if (match) {
        references.push({
          file: fileURLToPath(file).split('/.github/').pop(),
          line: index + 1,
          target: match[1],
          comment: (match[2] ?? '').trim(),
        });
      }
    });
  }
  return references;
}

const references = actionReferences();

// Our own reusable workflows and actions are called at @main by design, and
// local paths have no ref at all.
const thirdParty = references.filter(
  ({ target }) => !target.startsWith('./') && !target.startsWith('edsights/'),
);

test('the scan finds action references', () => {
  // Fails loudly if the layout changes and the scan matches nothing.
  assert.ok(thirdParty.length >= 5, `found only ${thirdParty.length} references`);
});

for (const { file, line, target, comment } of thirdParty) {
  test(`${file}:${line} pins ${target.split('@')[0]} to a commit SHA`, () => {
    const ref = target.split('@')[1] ?? '';
    assert.match(
      ref,
      /^[0-9a-f]{40}$/,
      'pin third-party actions to a full commit SHA, not a tag or branch',
    );
    assert.match(
      comment,
      /^v\d+/,
      'follow the SHA with a `# vX.Y.Z` comment so Dependabot and readers know the version',
    );
  });
}

test('Dependabot keeps the action pins current', () => {
  const configUrl = new URL('dependabot.yml', GITHUB_DIR);
  assert.ok(existsSync(configUrl), '.github/dependabot.yml is missing');
  const config = readFileSync(configUrl, 'utf8');
  assert.match(config, /package-ecosystem:\s*github-actions/);
  // `/` covers .github/workflows; the composite actions need their own entry.
  assert.match(config, /^\s*-\s*\/\.github\/actions\/\*\s*$/m);
});
