// Tests for the Slack step in release-slack-notification.yml.
//
// slackapi/slack-github-action v2 and later take the webhook settings as step
// inputs. The v1 `SLACK_WEBHOOK_TYPE` env var is ignored, and a step without
// the `webhook-type` input fails. Dozens of release workflows call this file at
// @main, so these tests read the real YAML and check the step is wired the way
// the current major version needs.
//
// Run with: node --test tests/*.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const WORKFLOW_PATH = new URL(
  '../.github/workflows/release-slack-notification.yml',
  import.meta.url,
);

const indentOf = (line) => line.match(/^\s*/)[0].length;

// The lines of the step that uses the Slack action, from its `- name:` line to
// the end of the step. Throws if the step can't be found.
function slackStepLines(yamlText) {
  const lines = yamlText.split('\n');
  const usesLine = lines.findIndex((line) =>
    /^\s*uses:\s*slackapi\/slack-github-action@/.test(line),
  );
  if (usesLine === -1) {
    throw new Error('step using slackapi/slack-github-action not found');
  }
  const keyIndent = indentOf(lines[usesLine]);
  const step = [];
  for (let i = usesLine; i < lines.length; i++) {
    if (lines[i].trim() !== '' && indentOf(lines[i]) < keyIndent) break;
    step.push(lines[i]);
  }
  return { step, keyIndent };
}

// The keys under a mapping such as `with:` or `env:` in the step, as an object
// of raw string values. Block scalars (`key: |`) get their dedented body.
function mappingUnder(step, keyIndent, name) {
  const start = step.findIndex(
    (line) => indentOf(line) === keyIndent && line.trim() === `${name}:`,
  );
  if (start === -1) return {};
  const entries = {};
  let childIndent = null;
  for (let i = start + 1; i < step.length; i++) {
    const line = step[i];
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = indentOf(line);
    if (indent <= keyIndent) break;
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue; // inside a block scalar
    const entry = line.trim().match(/^([\w-]+):\s*(.*)$/);
    if (!entry) {
      throw new Error(`unsupported YAML under \`${name}:\` — expected \`key: value\`, got: ${line.trim()}`);
    }
    const [, key, value] = entry;
    if (value === '|') {
      const body = [];
      for (let j = i + 1; j < step.length; j++) {
        if (step[j].trim() !== '' && indentOf(step[j]) <= childIndent) break;
        body.push(step[j]);
      }
      const bodyIndent = Math.min(
        ...body.filter((l) => l.trim() !== '').map(indentOf),
      );
      entries[key] = body.map((l) => l.slice(bodyIndent)).join('\n');
    } else {
      entries[key] = value;
    }
  }
  return entries;
}

const { step, keyIndent } = slackStepLines(readFileSync(WORKFLOW_PATH, 'utf8'));
const inputs = mappingUnder(step, keyIndent, 'with');
const env = mappingUnder(step, keyIndent, 'env');

test('the webhook URL is passed as the `webhook` input', () => {
  assert.equal(inputs.webhook, '${{ secrets.SLACK_WEBHOOK_URL_RELEASES }}');
});

test('the webhook type is passed as an input, in the v2+ spelling', () => {
  assert.equal(inputs['webhook-type'], 'incoming-webhook');
});

// v1 failed the step when the post failed. v2+ only logs a warning unless
// `errors` is set, which would let a broken webhook go unnoticed.
test('a failed post fails the step', () => {
  assert.equal(inputs.errors, 'true');
});

test('no v1-only env vars are left behind', () => {
  assert.equal(env.SLACK_WEBHOOK_TYPE, undefined);
  assert.equal(env.SLACK_WEBHOOK_URL, undefined);
});

// Render the payload the way the runner does: replace each `${{ … }}`
// expression with its value. `toJson(x)` yields a JSON literal; anything else
// is interpolated as plain text.
function renderPayload(template, release, repository) {
  const values = {
    'github.repository': repository,
    'github.event.release.name': release.name,
    'github.event.release.html_url': release.html_url,
    'github.event.release.body': release.body,
  };
  return template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression) => {
    const toJson = expression.match(/^toJson\((.*)\)$/i);
    const path = toJson ? toJson[1] : expression;
    if (!(path in values)) {
      throw new Error(`test has no value for expression: ${expression}`);
    }
    return toJson ? JSON.stringify(values[path], null, 2) : values[path];
  });
}

test('the payload renders to valid JSON for a multi-line release body', () => {
  const release = {
    name: 'v1.2.3',
    html_url: 'https://github.com/edsights/example/releases/tag/v1.2.3',
    body: '## What\'s Changed\r\n* Fix "quoted" thing by @someone\r\n\r\n**Full Changelog**: a...b',
  };
  const payload = JSON.parse(
    renderPayload(inputs.payload, release, 'edsights/example'),
  );
  assert.match(payload.text, /edsights\/example/);
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.attachments[0].title, release.name);
  assert.equal(payload.attachments[0].title_link, release.html_url);
  assert.equal(payload.attachments[0].text, release.body);
});
