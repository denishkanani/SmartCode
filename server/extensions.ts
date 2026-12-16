import {
  deleteLocalExtension,
  getLocalExtensionById,
  listLocalExtensions,
  logActivity,
  setLocalExtensionEnabled,
  updateLocalExtensionSettings,
  upsertLocalExtension,
} from './db.ts';
import type {
  ExtensionPermission,
  LocalExtensionManifest,
  LocalExtensionRecord,
} from '../src/types/smartcode.ts';

const SMARTCODE_IDE_VERSION = '1.0.0';

const ALLOWED_PERMISSIONS = new Set<ExtensionPermission>([
  'workspace:read',
  'editor:commands',
  'ui:panels',
  'diagnostics:read',
  'templates:register',
]);

const BUILTIN_EXTENSIONS: LocalExtensionManifest[] = [
  {
    id: 'smartcode.ide-typescript-tools',
    name: 'TypeScript & JS Navigation Pack',
    version: '1.0.0',
    description: 'Provides AST symbol outline, Go to Definition, Find References, and import resolution inside SmartCode.',
    author: 'SmartCode Core',
    minSmartCodeVersion: '1.0.0',
    permissions: ['workspace:read', 'editor:commands', 'diagnostics:read'],
    contributes: {
      commands: [
        { id: 'ide.goToDefinition', title: 'Go to Symbol Definition', shortcut: 'F12' },
        { id: 'ide.findReferences', title: 'Find All Symbol References', shortcut: 'Shift+F12' },
      ],
      settings: [
        {
          key: 'showImportLinks',
          label: 'Show Import Links in Outline',
          type: 'boolean',
          defaultValue: true,
          description: 'Display resolved internal and external module imports in the Code Navigation panel.',
        },
        {
          key: 'maxSymbolResults',
          label: 'Max Symbol Search Results',
          type: 'number',
          defaultValue: 80,
        },
      ],
    },
  },
  {
    id: 'smartcode.ide-git-lens-lite',
    name: 'Git Diff & Status Visualizer',
    version: '1.0.0',
    description: 'Enables explorer Git status badges, side-by-side diff inspection, and hunk-level staging shortcuts.',
    author: 'SmartCode Core',
    minSmartCodeVersion: '1.0.0',
    permissions: ['workspace:read', 'ui:panels'],
    contributes: {
      commands: [
        { id: 'git.toggleSideBySideDiff', title: 'Toggle Side-by-Side Diff View' },
      ],
      settings: [
        {
          key: 'showExplorerBadges',
          label: 'Show Git Status Badges in Explorer',
          type: 'boolean',
          defaultValue: true,
        },
      ],
    },
  },
  {
    id: 'smartcode.ide-project-templates',
    name: 'Local Project Templates Pack',
    version: '1.0.0',
    description: 'Registers starter templates for Node.js, React+Vite, Express, Python, FastAPI, HTML/CSS/JS, and TypeScript.',
    author: 'SmartCode Core',
    minSmartCodeVersion: '1.0.0',
    permissions: ['templates:register', 'ui:panels'],
    contributes: {
      settings: [
        {
          key: 'autoInitializeCheckpoint',
          label: 'Create Initial Safety Backup on Scaffold',
          type: 'boolean',
          defaultValue: true,
        },
      ],
    },
  },
];

function parseSemver(ver: string): [number, number, number] | null {
  const m = ver.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i]! > b[i]!) return 1;
    if (a[i]! < b[i]!) return -1;
  }
  return 0;
}

export function seedBuiltinExtensionsIfNeeded(): void {
  for (const manifest of BUILTIN_EXTENSIONS) {
    if (!getLocalExtensionById(manifest.id)) {
      upsertLocalExtension({
        manifest,
        sourceType: 'builtin',
        sourcePath: `builtin://${manifest.id}`,
        enabled: true,
      });
    }
  }
}

export function validateExtensionManifest(raw: unknown): LocalExtensionManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Extension manifest must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;

  // Strictly reject executable script fields (no arbitrary JS code loading!)
  for (const forbiddenKey of ['main', 'script', 'scripts', 'code', 'entry', 'entrypoint', 'exec', 'module', 'browser']) {
    if (forbiddenKey in obj) {
      throw new Error(
        `Security policy violation: extension manifest cannot contain executable field "${forbiddenKey}". Arbitrary code execution is blocked.`,
      );
    }
  }

  const id = typeof obj['id'] === 'string' ? obj['id'].trim() : '';
  if (!/^[a-z0-9][a-z0-9._-]{2,64}$/.test(id)) {
    throw new Error('Invalid extension id (must be 3-65 lowercase alphanumeric, dot, underscore, or hyphen characters).');
  }

  const name = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
  if (name.length < 2 || name.length > 80) {
    throw new Error('Extension name must be between 2 and 80 characters.');
  }

  const version = typeof obj['version'] === 'string' ? obj['version'].trim() : '';
  if (!parseSemver(version)) {
    throw new Error('Extension version must follow semver format (e.g. 1.0.0).');
  }

  const minVerRaw =
    typeof obj['minSmartCodeVersion'] === 'string' ? obj['minSmartCodeVersion'].trim() : '1.0.0';
  const minVer = parseSemver(minVerRaw);
  const currentVer = parseSemver(SMARTCODE_IDE_VERSION)!;
  if (!minVer) {
    throw new Error('minSmartCodeVersion must follow semver format (e.g. 1.0.0).');
  }
  if (compareSemver(minVer, currentVer) > 0) {
    throw new Error(
      `Incompatible extension: requires SmartCode >= ${minVerRaw} (current ${SMARTCODE_IDE_VERSION}).`,
    );
  }

  const rawPerms = obj['permissions'];
  if (!Array.isArray(rawPerms)) {
    throw new Error('Extension manifest must declare a permissions array.');
  }
  const permissions: ExtensionPermission[] = [];
  for (const p of rawPerms) {
    if (typeof p !== 'string' || !ALLOWED_PERMISSIONS.has(p as ExtensionPermission)) {
      throw new Error(
        `Permission "${String(p)}" is not allowed. Allowed permissions: ${Array.from(ALLOWED_PERMISSIONS).join(', ')}.`,
      );
    }
    if (!permissions.includes(p as ExtensionPermission)) {
      permissions.push(p as ExtensionPermission);
    }
  }

  const description = typeof obj['description'] === 'string' ? obj['description'].trim().slice(0, 400) : '';
  const author = typeof obj['author'] === 'string' ? obj['author'].trim().slice(0, 80) : 'Local Author';

  const manifest: LocalExtensionManifest = {
    id,
    name,
    version,
    description,
    author,
    minSmartCodeVersion: minVerRaw,
    permissions,
  };

  if (obj['contributes'] && typeof obj['contributes'] === 'object') {
    const c = obj['contributes'] as Record<string, unknown>;
    manifest.contributes = {};
    if (Array.isArray(c['commands'])) {
      manifest.contributes.commands = c['commands']
        .filter((cmd): cmd is Record<string, unknown> => Boolean(cmd && typeof cmd === 'object'))
        .slice(0, 20)
        .map((cmd) => ({
          id: String(cmd['id'] || '').trim().slice(0, 80),
          title: String(cmd['title'] || '').trim().slice(0, 100),
          shortcut: typeof cmd['shortcut'] === 'string' ? cmd['shortcut'].trim().slice(0, 40) : undefined,
        }))
        .filter((cmd) => cmd.id && cmd.title);
    }
    if (Array.isArray(c['settings'])) {
      manifest.contributes.settings = c['settings']
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .slice(0, 25)
        .map((s) => {
          const t = s['type'];
          const type: 'boolean' | 'string' | 'number' | 'select' =
            t === 'boolean' || t === 'number' || t === 'select' ? t : 'string';
          const def = s['defaultValue'];
          const defaultValue: boolean | string | number =
            typeof def === 'boolean' || typeof def === 'number' || typeof def === 'string' ? def : '';
          return {
            key: String(s['key'] || '').trim().slice(0, 60),
            label: String(s['label'] || '').trim().slice(0, 80),
            type,
            defaultValue,
            options: Array.isArray(s['options']) ? s['options'].map(String).slice(0, 20) : undefined,
            description: typeof s['description'] === 'string' ? s['description'].slice(0, 200) : undefined,
          };
        })
        .filter((s) => s.key && s.label);
    }
  }

  return manifest;
}

export function getRegisteredExtensions(): LocalExtensionRecord[] {
  seedBuiltinExtensionsIfNeeded();
  return listLocalExtensions();
}

export function installLocalExtensionManifest(
  rawManifest: unknown,
  sourcePath = 'manual-local-manifest.json',
): LocalExtensionRecord {
  seedBuiltinExtensionsIfNeeded();
  const manifest = validateExtensionManifest(rawManifest);
  const cleanSource = sourcePath.trim().slice(0, 200) || 'local-manifest.json';
  if (/^https?:\/\//i.test(cleanSource)) {
    throw new Error('Security policy violation: remote URL extension installation is blocked. Use local trusted manifests only.');
  }
  const existing = getLocalExtensionById(manifest.id);
  if (existing?.sourceType === 'builtin') {
    throw new Error(`Cannot overwrite built-in SmartCode capability pack "${manifest.id}".`);
  }
  const record = upsertLocalExtension({
    manifest,
    sourceType: 'local_package',
    sourcePath: cleanSource,
    enabled: true,
  });
  logActivity(
    null,
    'security',
    `Installed local declarative extension "${record.name}" (${record.id}@${record.version}) with permissions [${record.permissions.join(', ')}]`,
    'info',
  );
  return record;
}

export function toggleExtensionState(id: string, enabled: boolean): LocalExtensionRecord {
  seedBuiltinExtensionsIfNeeded();
  const updated = setLocalExtensionEnabled(id, enabled);
  logActivity(null, 'settings', `${enabled ? 'Enabled' : 'Disabled'} extension "${updated.name}" (${id})`, 'info');
  return updated;
}

export function saveExtensionSettings(
  id: string,
  settingsValues: Record<string, boolean | string | number>,
): LocalExtensionRecord {
  seedBuiltinExtensionsIfNeeded();
  const updated = updateLocalExtensionSettings(id, settingsValues);
  logActivity(null, 'settings', `Updated settings for extension "${updated.name}" (${id})`, 'info');
  return updated;
}

export function uninstallLocalExtension(id: string): { deleted: boolean } {
  seedBuiltinExtensionsIfNeeded();
  const existing = getLocalExtensionById(id);
  if (!existing) throw new Error(`Extension "${id}" not found.`);
  if (existing.sourceType === 'builtin') {
    throw new Error('Built-in SmartCode capability packs cannot be uninstalled (disable them instead).');
  }
  const deleted = deleteLocalExtension(id);
  if (deleted) {
    logActivity(null, 'security', `Uninstalled local extension "${existing.name}" (${id})`, 'info');
  }
  return { deleted };
}
