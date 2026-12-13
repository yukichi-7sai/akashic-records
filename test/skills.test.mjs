import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, linkSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSkillCatalogs } from '../src/mcp/skills.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-skills-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(new URL('../skills', import.meta.url), root, { recursive: true });
  return root;
}

test('only reviewed files enter the catalog even if other files and skills are present', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'akashic-records-search', 'private.txt'), 'local fixture');
  cpSync(join(root, 'akashic-records-search'), join(root, 'extra'), { recursive: true });
  writeFileSync(join(root, 'extra', 'SKILL.md'), '---\nname: extra\ndescription: Local only.\n---\n');
  const skillsFor = await loadSkillCatalogs(root);
  assert.equal(skillsFor({}), undefined);
  const { entries } = skillsFor({ readable: true, writable: true });
  assert.equal(entries.length, 3);
  for (const { resources } of entries) {
    assert.equal(resources.length, 2);
    assert.ok(resources.every(file => !file.uri.includes('private.txt')));
  }
});

test('reject broken bundles and links at startup without printing file contents or paths', async t => {
  for (const kind of ['invalid', 'missing', 'link', 'directory']) {
    if (kind === 'directory' && process.platform === 'win32') continue;
    const root = fixture(t);
    const folder = join(root, 'akashic-records-search');
    const target = join(folder, kind === 'directory' ? 'agents' : 'SKILL.md');
    const original = join(root, 'original');
    renameSync(target, original);
    if (kind === 'invalid') writeFileSync(target, 'private malformed fixture');
    if (kind === 'link') linkSync(original, target);
    if (kind === 'directory') symlinkSync(original, target, 'dir');
    await assert.rejects(loadSkillCatalogs(root), error => {
      assert.match(error.message, /^Cannot load bundled MCP skills/u);
      assert.ok(!error.message.includes(root) && !error.message.includes('private malformed fixture'));
      return true;
    }, kind);
  }
});
