import { constants, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memorySkillFiles, SKILL_LIMITS, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';

const bundledRoot = fileURLToPath(new URL('../../skills', import.meta.url));

// Only reviewed files belong in MCP resources. Never resolve a request URI on disk.
function bundledFiles(root, name) {
  const files = {};
  for (const ref of ['SKILL.md', 'agents/openai.yaml']) {
    const path = join(root, name, ref);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > SKILL_LIMITS.bytes || realpathSync(path) !== path) {
      throw new Error('Invalid bundled skill file');
    }
    files[name + '/' + ref] = readFileSync(path, {
      flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    });
  }
  return files;
}

function catalog(files) {
  return SkillsExtension.load(memorySkillFiles(files), {
    strict: true, cacheHint: { ttlMs: 0, cacheScope: 'private' }
  });
}

// Build separate snapshots so get, directory listings and direct resource reads
// have exactly the same visibility as skills/list, including on stateless HTTP.
export async function loadSkillCatalogs(root = bundledRoot) {
  try {
    const read = bundledFiles(root, 'akashic-records-search');
    const write = {
      ...bundledFiles(root, 'akashic-records-save-conversation'),
      ...bundledFiles(root, 'akashic-records-save-experience')
    };
    const [reader, writer, editor] = await Promise.all([catalog(read), catalog(write), catalog({ ...read, ...write })]);
    return ({ readable, writable }) => {
      if (readable && writable) return editor;
      if (readable) return reader;
      if (writable) return writer;
    };
  } catch {
    throw new Error('Cannot load bundled MCP skills. Check the files in skills/ and restart.');
  }
}
