import os from 'node:os';
import path from 'node:path';
import type { Destination } from '../shared/types';
import { loadConfiguredDestinationsSync } from './destinations';

export interface RuntimePaths {
  home: string;
  store: string;
  skills: string;
  catalog: string;
  operations: string;
  staging: string;
  syncConfig: string;
  syncState: string;
  syncLock: string;
  destinationsConfig: string;
  builtInDestinations: Destination[];
  destinations: Destination[];
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function pathKey(file: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(file);
  const trimmed = resolved.length > 1 ? resolved.replace(/[\\/]+$/, '') : resolved;
  // Preserve Windows drive root like "C:\\"
  const normalized = platform === 'win32' && /^[a-zA-Z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return pathKey(a, platform) === pathKey(b, platform);
}

export function resolveHome(requestedHome?: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(requestedHome || env.SKILLS_MANAGER_HOME || env.HOME || env.USERPROFILE || os.homedir());
}

export function resolvePaths(requestedHome?: string, env: NodeJS.ProcessEnv = process.env): RuntimePaths {
  const home = resolveHome(requestedHome, env);
  const defaultHome = path.resolve(env.HOME || env.USERPROFILE || os.homedir());
  const store = path.join(home, '.skills-manager');
  const root = (id: string, name: string, folder: string, writable = true, availableTo = [name]): Destination => {
    const resolved = path.resolve(folder);
    return {
      id,
      name,
      path: resolved,
      writable,
      availableTo,
      builtIn: true,
      defaultName: name,
      defaultPath: resolved,
    };
  };
  const isolated = Boolean(env.SKILLS_MANAGER_HOME) || !samePath(home, defaultHome);
  const syncConfig = path.join(store, 'sync.json');
  const destinationsConfig = path.join(store, 'destinations.json');
  const builtInDestinations: Destination[] = [
    root('agents', 'Shared Agents', path.join(home, '.agents', 'skills'), true, ['Codex', 'OpenCode']),
    root('claude', 'Claude Code', path.join(home, '.claude', 'skills'), true, ['Claude Code', 'OpenCode']),
    root('antigravity', 'Antigravity', path.join(home, '.gemini', 'config', 'skills')),
    root('pi', 'Pi', path.join(home, '.pi', 'agent', 'skills')),
    root('opencode', 'OpenCode', path.join((!isolated && env.XDG_CONFIG_HOME) || path.join(home, '.config'), 'opencode', 'skills')),
    root('codex', 'Codex', path.join((!isolated && env.CODEX_HOME) || path.join(home, '.codex'), 'skills')),
  ];
  const destinations = loadConfiguredDestinationsSync(destinationsConfig, builtInDestinations, home, store, syncConfig);
  return {
    home,
    store,
    skills: path.join(store, 'skills'),
    catalog: path.join(store, 'catalog.json'),
    operations: path.join(store, 'operations'),
    staging: path.join(store, 'staging'),
    syncConfig,
    syncState: path.join(store, 'sync-state.json'),
    syncLock: path.join(store, 'sync.lock'),
    destinationsConfig,
    builtInDestinations,
    destinations,
  };
}

export function inside(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const normRoot = pathKey(root, platform);
  const normTarget = pathKey(target, platform);
  const rel = path.relative(normRoot, normTarget);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

export { validName } from '../shared/validation';

/** Normalize imported folder names for cross-platform agent skill paths. */
export function skillFolderName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[.\- ]+|[.\- ]+$/g, '')
    .substring(0, 255)
    .replace(/[.\- ]+$/, '');
  const base = cleaned || 'unnamed-skill';
  return WINDOWS_RESERVED.test(base) ? `${base}-skill` : base;
}
