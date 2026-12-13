import { parseArgs } from 'node:util';
import { importLegacy, LegacyImportError, migrationVersion, prepareLegacyStage } from './converter.mjs';

function selection(kind, raw) {
  const at = raw.indexOf('=');
  if (at <= 0 || at === raw.length - 1) throw new LegacyImportError('Use scope=relative-directory for each staged source');
  const target = raw.slice(0, at);
  const separator = kind === 'experience' ? target.indexOf(':') : -1;
  const scope = separator < 0 ? target : target.slice(0, separator);
  const source = separator < 0 ? undefined : target.slice(separator + 1);
  return { kind, scope, source, directory: raw.slice(at + 1) };
}
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'input-root': { type: 'string' }, output: { type: 'string' },
      'folder-access': { type: 'boolean' },
      conversation: { type: 'string', multiple: true, default: [] },
      experience: { type: 'string', multiple: true, default: [] }
    }
  });
  const [mode] = positionals;
  if (positionals.length !== 1 || !['prepare', 'dry-run', 'apply'].includes(mode)) throw new LegacyImportError('Usage: prepare|dry-run|apply --input-root <absolute-path> [--output <absolute-path>] [--folder-access] [--conversation <scope=dir>] [--experience <scope[:source]=dir>]');
  if (mode === 'prepare') {
    prepareLegacyStage(values['input-root']);
    console.log(JSON.stringify({ mode: 'prepared', migration_version: migrationVersion }));
  } else {
    const selections = [
      ...values.conversation.map(raw => selection('conversation', raw)),
      ...values.experience.map(raw => selection('experience', raw))
    ];
    console.log(JSON.stringify(importLegacy({ inputRoot: values['input-root'], output: values.output,
      selections, apply: mode === 'apply', folderAccess: values['folder-access'] })));
  }
} catch (error) {
  // Neither parsing errors nor filesystem errors may echo a private record or path.
  console.error(error instanceof LegacyImportError ? error.message : 'Legacy converter failed without publishing output');
  process.exitCode = 1;
}
