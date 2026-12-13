import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validDestinationIconId } from '../shared/harnessIcons';
import type { Destination } from '../shared/types';
import { destinationIdFromName, sameName, validDestinationId } from '../shared/validation';
import { atomicJson } from './catalog';
import { exists } from './discovery';
import { inside, pathKey, samePath, type RuntimePaths } from './paths';

export interface StoredDestinationEntry {
  id: string;
  name: string;
  path: string;
  icon?: string;
}

export interface DestinationsConfigFile {
  version: 1;
  overrides: Record<string, { name?: string; path?: string; icon?: string }>;
  custom: StoredDestinationEntry[];
}

const POSIX_SYSTEM_ROOTS = [
  '/System',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/proc',
];

function windowsSystemRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    env.SystemRoot || 'C:\\Windows',
    env.ProgramFiles || 'C:\\Program Files',
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
  ].filter(Boolean);
}

export function formatDisplayPath(target: string, home: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(target);
  const resolvedHome = path.resolve(home);
  if (samePath(resolved, resolvedHome, platform)) return '~';
  if (inside(resolvedHome, resolved, platform)) {
    const rel = path.relative(resolvedHome, resolved);
    const sep = platform === 'win32' ? '\\' : '/';
    return `~${sep}${rel}`;
  }
  return resolved;
}

export function expandUserPath(raw: string, home: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(home, trimmed.slice(2));
  }
  return trimmed;
}

export function isUnsafeSystemPath(
  resolved: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const root = path.parse(resolved).root;
  if (root && samePath(resolved, root, platform)) return true;
  if (platform === 'win32') {
    return windowsSystemRoots(env).some(sys => inside(sys, resolved, 'win32'));
  }
  return POSIX_SYSTEM_ROOTS.some(sys => inside(sys, resolved, platform));
}

export function validateDestinationName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 80 || /[\0\r\n]/.test(name)) {
    throw new Error('Enter a destination name.');
  }
  return name;
}

export function validateDestinationIcon(raw: string): string {
  const icon = raw.trim().toLowerCase();
  if (!validDestinationIconId(icon)) {
    throw new Error('Choose a valid destination icon.');
  }
  return icon;
}

export function resolveDestinationId(name: string, explicitId?: string): string {
  const candidate = explicitId !== undefined ? explicitId.trim().toLowerCase() : destinationIdFromName(name);
  if (!validDestinationId(candidate)) {
    throw new Error('Destination name must include letters or numbers.');
  }
  return candidate;
}

function lexicalPathCheck(
  rawPath: string,
  home: string,
  store: string,
  otherDestinations: Destination[],
  syncDirectory?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new Error('Enter a destination folder path.');
  }
  const expanded = expandUserPath(trimmed, home);
  if (!path.isAbsolute(expanded)) {
    throw new Error('Destination path must be an absolute path.');
  }
  const resolved = path.resolve(expanded);
  const root = path.parse(resolved).root;
  if (root && samePath(resolved, root, platform)) {
    throw new Error('Choose a dedicated skills folder, not the filesystem root.');
  }
  if (inside(resolved, home, platform)) {
    throw new Error('Destination cannot be your home folder or a parent of it.');
  }
  if (isUnsafeSystemPath(resolved, platform)) {
    throw new Error('Choose a dedicated skills folder, not a system directory.');
  }
  if (inside(store, resolved, platform) || inside(resolved, store, platform)) {
    throw new Error('Destination cannot overlap ~/.skills-manager.');
  }
  if (syncDirectory) {
    const expandedSync = expandUserPath(syncDirectory, home);
    if (path.isAbsolute(expandedSync)) {
      const resolvedSync = path.resolve(expandedSync);
      if (inside(resolvedSync, resolved, platform) || inside(resolved, resolvedSync, platform)) {
        throw new Error('Destination cannot overlap the sync folder.');
      }
    }
  }
  for (const other of otherDestinations) {
    if (inside(other.path, resolved, platform) || inside(resolved, other.path, platform)) {
      throw new Error(`Destination overlaps ${other.name}.`);
    }
  }
  return resolved;
}

async function resolveRealOrNearest(target: string): Promise<string> {
  if (await exists(target)) return fs.realpath(target);
  let cursor = path.dirname(target);
  while (!await exists(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return path.resolve(target);
    cursor = parent;
  }
  return path.join(await fs.realpath(cursor), path.relative(cursor, target));
}

export async function readConfiguredSyncDirectory(syncConfigPath: string): Promise<string | undefined> {
  if (!await exists(syncConfigPath)) return undefined;
  try {
    const raw = JSON.parse(await fs.readFile(syncConfigPath, 'utf8')) as { directory?: unknown };
    return typeof raw.directory === 'string' && raw.directory.trim() ? raw.directory.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function validateDestinationPath(
  rawPath: string,
  paths: RuntimePaths,
  options: { excludeId?: string; syncDirectory?: string } = {},
): Promise<string> {
  const syncDirectory = options.syncDirectory ?? await readConfiguredSyncDirectory(paths.syncConfig);
  const others = paths.destinations.filter(d => d.id !== options.excludeId);
  const resolved = lexicalPathCheck(rawPath, paths.home, paths.store, others, syncDirectory);

  if (await exists(resolved)) {
    const lstat = await fs.lstat(resolved);
    if (lstat.isSymbolicLink()) {
      let targetStat;
      try {
        targetStat = await fs.stat(resolved);
      } catch {
        throw new Error('Destination path is a broken link.');
      }
      if (!targetStat.isDirectory()) {
        throw new Error('Destination path must be a folder, not a file.');
      }
    } else if (!lstat.isDirectory()) {
      throw new Error('Destination path must be a folder, not a file.');
    }
    if (await exists(path.join(resolved, 'SKILL.md'))) {
      throw new Error('Choose a parent skills folder, not an individual skill folder.');
    }
  }

  const realTarget = await resolveRealOrNearest(resolved);
  const realHome = await resolveRealOrNearest(paths.home);
  if (inside(realTarget, realHome)) {
    throw new Error('Destination cannot be your home folder or a parent of it.');
  }
  if (isUnsafeSystemPath(realTarget)) {
    throw new Error('Choose a dedicated skills folder, not a system directory.');
  }
  const realStore = await resolveRealOrNearest(paths.store);
  if (inside(realStore, realTarget) || inside(realTarget, realStore)) {
    throw new Error('Destination cannot overlap ~/.skills-manager.');
  }
  if (syncDirectory) {
    const expandedSync = expandUserPath(syncDirectory, paths.home);
    if (path.isAbsolute(expandedSync)) {
      const realSync = await resolveRealOrNearest(path.resolve(expandedSync));
      if (inside(realSync, realTarget) || inside(realTarget, realSync)) {
        throw new Error('Destination cannot overlap the sync folder.');
      }
    }
  }
  for (const other of others) {
    const realOther = await resolveRealOrNearest(other.path);
    if (inside(realOther, realTarget) || inside(realTarget, realOther)) {
      throw new Error(`Destination overlaps ${other.name}.`);
    }
  }

  return resolved;
}

function emptyConfig(): DestinationsConfigFile {
  return { version: 1, overrides: {}, custom: [] };
}

function parseConfigRaw(raw: unknown): DestinationsConfigFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyConfig();
  const obj = raw as Record<string, unknown>;
  const overrides: Record<string, { name?: string; path?: string; icon?: string }> = {};
  if (obj.overrides && typeof obj.overrides === 'object' && !Array.isArray(obj.overrides)) {
    for (const [id, entry] of Object.entries(obj.overrides as Record<string, unknown>)) {
      if (!validDestinationId(id) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
      const folder = typeof rec.path === 'string' && rec.path.trim() ? rec.path.trim() : undefined;
      const icon = typeof rec.icon === 'string' && validDestinationIconId(rec.icon.trim().toLowerCase())
        ? rec.icon.trim().toLowerCase()
        : undefined;
      if (name || folder || icon) {
        overrides[id] = {
          ...(name ? { name } : {}),
          ...(folder ? { path: folder } : {}),
          ...(icon ? { icon } : {}),
        };
      }
    }
  }
  const custom: StoredDestinationEntry[] = [];
  if (Array.isArray(obj.custom)) {
    for (const entry of obj.custom) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      if (typeof rec.id !== 'string' || !validDestinationId(rec.id)) continue;
      if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
      if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
      const icon = typeof rec.icon === 'string' && validDestinationIconId(rec.icon.trim().toLowerCase())
        ? rec.icon.trim().toLowerCase()
        : undefined;
      custom.push({ id: rec.id, name: rec.name.trim(), path: rec.path.trim(), ...(icon ? { icon } : {}) });
    }
  }
  return { version: 1, overrides, custom };
}

function readSyncDirectorySync(syncConfigPath: string): string | undefined {
  try {
    if (!fsSync.existsSync(syncConfigPath)) return undefined;
    const raw = JSON.parse(fsSync.readFileSync(syncConfigPath, 'utf8')) as { directory?: unknown };
    return typeof raw.directory === 'string' && raw.directory.trim() ? raw.directory.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function buildDestinationsFromConfig(
  config: DestinationsConfigFile,
  builtIns: Destination[],
  home: string,
  store: string,
  syncDirectory?: string,
): Destination[] {
  const result: Destination[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();

  for (const base of builtIns) {
    const override = config.overrides[base.id];
    let name = base.name;
    let destPath = base.path;
    if (override?.name) {
      try {
        const candidateName = validateDestinationName(override.name);
        if (!usedNames.has(candidateName.toLowerCase())) name = candidateName;
      } catch {
        // Keep built-in default name if persisted override is invalid.
      }
    }
    if (override?.path) {
      try {
        destPath = lexicalPathCheck(override.path, home, store, result, syncDirectory);
      } catch {
        // Keep built-in default path if persisted override is invalid or overlapping.
      }
    }
    const icon = override?.icon && validDestinationIconId(override.icon) ? override.icon : undefined;
    usedIds.add(base.id);
    usedNames.add(name.toLowerCase());
    result.push({
      ...base,
      name,
      path: destPath,
      displayPath: formatDisplayPath(destPath, home),
      ...(icon ? { icon } : {}),
      builtIn: true,
      defaultName: base.defaultName ?? base.name,
      defaultPath: base.defaultPath ?? base.path,
    });
  }

  for (const entry of config.custom) {
    if (usedIds.has(entry.id)) continue;
    let name: string;
    let destPath: string;
    try {
      name = validateDestinationName(entry.name);
      if (usedNames.has(name.toLowerCase())) continue;
      destPath = lexicalPathCheck(entry.path, home, store, result, syncDirectory);
    } catch {
      continue;
    }
    const icon = entry.icon && validDestinationIconId(entry.icon) ? entry.icon : undefined;
    usedIds.add(entry.id);
    usedNames.add(name.toLowerCase());
    result.push({
      id: entry.id,
      name,
      path: destPath,
      displayPath: formatDisplayPath(destPath, home),
      ...(icon ? { icon } : {}),
      writable: true,
      availableTo: [name],
      builtIn: false,
    });
  }

  return result;
}

export function loadConfiguredDestinationsSync(
  configPath: string,
  builtIns: Destination[],
  home: string,
  store: string,
  syncConfigPath: string,
): Destination[] {
  let config = emptyConfig();
  try {
    if (fsSync.existsSync(configPath)) {
      config = parseConfigRaw(JSON.parse(fsSync.readFileSync(configPath, 'utf8')));
    }
  } catch {
    config = emptyConfig();
  }
  const syncDirectory = readSyncDirectorySync(syncConfigPath);
  return buildDestinationsFromConfig(config, builtIns, home, store, syncDirectory);
}

export async function readDestinationsConfig(configPath: string): Promise<DestinationsConfigFile> {
  if (!await exists(configPath)) return emptyConfig();
  try {
    return parseConfigRaw(JSON.parse(await fs.readFile(configPath, 'utf8')));
  } catch {
    return emptyConfig();
  }
}

export async function saveDestinationsConfig(
  paths: RuntimePaths,
  destinations: Destination[],
): Promise<void> {
  const overrides: Record<string, { name?: string; path?: string; icon?: string }> = {};
  const custom: StoredDestinationEntry[] = [];
  for (const dest of destinations) {
    const base = paths.builtInDestinations.find(b => b.id === dest.id);
    const icon = dest.icon && validDestinationIconId(dest.icon) ? dest.icon : undefined;
    if (base) {
      const patch: { name?: string; path?: string; icon?: string } = {};
      if (dest.name !== base.name) patch.name = dest.name;
      if (!samePath(dest.path, base.path)) patch.path = dest.path;
      if (icon) patch.icon = icon;
      if (patch.name || patch.path || patch.icon) overrides[dest.id] = patch;
    } else {
      custom.push({ id: dest.id, name: dest.name, path: dest.path, ...(icon ? { icon } : {}) });
    }
  }
  const payload: DestinationsConfigFile = { version: 1, overrides, custom };
  await atomicJson(paths.destinationsConfig, payload);
}

export function checkUniqueDestinationName(
  destinations: Destination[],
  name: string,
  excludeId?: string,
): void {
  const conflict = destinations.find(d => d.id !== excludeId && sameName(d.name, name));
  if (conflict) {
    throw new Error(`A destination named "${conflict.name}" already exists.`);
  }
}

export function destinationPathMapKey(folder: string): string {
  return pathKey(folder);
}
