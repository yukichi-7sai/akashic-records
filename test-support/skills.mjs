import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';

const write = ['akashic-records-save-conversation', 'akashic-records-save-experience'];
const read = ['akashic-records-search'];
const all = [...write, ...read];
const visible = { reader: read, writer: write, editor: all };

export async function checkSkills(client, role, modern) {
  const skills = new SkillsClient(client);
  assert.ok(skills.supported && skills.directoryRead);
  const listing = await skills.list();
  assert.deepEqual(listing.skills.map(s => s.frontmatter.name).sort(), visible[role]);
  if (modern) {
    assert.equal(listing.cacheScope, 'private');
    assert.equal(listing.ttlMs, 0);
  }
  // Hosts without the extension can also browse these as ordinary resources.
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map(r => r.uri).sort(), visible[role].map(name => 'skill://' + name + '/SKILL.md'));
  for (const name of all) {
    const base = 'skill://' + name;
    const uri = base + '/SKILL.md';
    const metadata = base + '/agents/openai.yaml';
    if (!visible[role].includes(name)) {
      await assert.rejects(skills.get(uri), { code: -32602 });
      await assert.rejects(skills.readDirectory(base), { code: -32602 });
      for (const file of [uri, metadata]) await assert.rejects(client.readResource({ uri: file }), { code: -32602 });
      continue;
    }
    const { skill } = await skills.get(uri);
    assert.deepEqual(skill, listing.skills.find(s => s.uri === uri));
    assert.deepEqual(skill.resources.map(r => r.uri).sort(), [uri, metadata]);
    const directory = await skills.readDirectory(base + '/agents');
    assert.deepEqual(directory.resources.map(r => r.uri), [metadata]);
    for (const ref of ['SKILL.md', 'agents/openai.yaml']) {
      const file = await skills.read(skill, ref);
      assert.equal(file.verified, true);
      const local = new URL('../skills/' + name + '/' + ref, import.meta.url);
      assert.deepEqual(Buffer.from(file.bytes), readFileSync(local));
    }
  }
}
