import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { parse } from 'yaml';
import type {
  Issue,
  SourceRecord,
  StoredSkill,
  SyncConfig,
  SyncConflict,
  SyncResult,
  SyncStatus,
} from '../shared/types';
import { sameName, validDestinationId, validName } from '../shared/validation';
import { atomicJson, readCatalog } from './catalog';
import { exists, isSyncJunk, portableTreeHash, treeHash } from './discovery';
import { removeLink, renameWithRetry, safeChmod, writableDirectories } from './files';
import { inside, samePath, type RuntimePaths } from './paths';
import type { DestinationLinkIndex, SkillsService, SkillsTransaction } from './service';

type VectorClock = Record<string, number>;

interface PortableSourceRecord {
  repository?: string;
  revision?: string;
  subpath?: string;
}

interface SharedSkillRecord {
  key: string;
  name: string;
  linkName: string;
  description: string;
  enabled: boolean;
  destinations: string[];
  portableHash: string;
  executableFiles: string[];
  deleted: boolean;
  contentClock: VectorClock;
  metaClock: VectorClock;
  updatedAt: string;
  deletedAt?: string;
  sources?: PortableSourceRecord[];
}

interface DeviceStateFile {
  version: 1;
  app: 'skills-manager';
  deviceId: string;
  updatedAt: string;
  skills: Record<string, SharedSkillRecord>;
}

interface LocalConflictRecord {
  localHash: string;
  peerHash: string;
  peerContentClock: VectorClock;
  conflictCopyId: string;
  conflictCopyName: string;
}

interface LocalSkillSyncBaseline {
  skillId?: string;
  key: string;
  name: string;
  linkName: string;
  description: string;
  enabled: boolean;
  destinations: string[];
  portableHash: string;
  localContentHash?: string;
  metaHash: string;
  executableFiles: string[];
  deleted: boolean;
  contentClock: VectorClock;
  metaClock: VectorClock;
  updatedAt: string;
  deletedAt?: string;
  conflict?: LocalConflictRecord;
}

interface LocalSyncState {
  version: 1;
  deviceId: string;
  lastSyncAt?: string;
  lastResult?: SyncResult;
  skills: Record<string, LocalSkillSyncBaseline>;
  conflictCopies: string[];
}

const DEFAULT_INTERVAL_SECONDS = 60;
const MIN_INTERVAL_SECONDS = 10;
const MAX_INTERVAL_SECONDS = 86_400;
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_WAIT_MS = 15_000;
const DEVICE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const ALLOWED_SHARED_ROOT_META = new Set([
  '.stfolder',
  '.stignore',
  '.stversions',
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
]);

function isAllowedSharedRootEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'devices' || ALLOWED_SHARED_ROOT_META.has(lower) || lower.startsWith('.syncthing.');
}

async function mapConcurrent<T, R>(items: T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await work(items[index]!, index);
    }
  }));
  return results;
}

function isValidClock(raw: unknown): raw is VectorClock {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!DEVICE_ID_RE.test(k) || typeof v !== 'number' || !Number.isInteger(v) || v < 0) return false;
  }
  return true;
}

function isValidSharedSkillRecord(key: string, raw: unknown): raw is SharedSkillRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  if (typeof record.linkName !== 'string' || !validName(record.linkName) || record.linkName.toLowerCase() !== key) return false;
  if (record.key !== undefined && record.key !== key) return false;
  if (typeof record.name !== 'string' || typeof record.description !== 'string') return false;
  if (typeof record.enabled !== 'boolean' || typeof record.deleted !== 'boolean') return false;
  if (!Array.isArray(record.destinations) || !record.destinations.every(d => typeof d === 'string')) return false;
  if (typeof record.portableHash !== 'string') return false;
  if (!Array.isArray(record.executableFiles) || !record.executableFiles.every(f => typeof f === 'string')) return false;
  if (!isValidClock(record.contentClock) || !isValidClock(record.metaClock)) return false;
  if (typeof record.updatedAt !== 'string') return false;
  if (record.sources !== undefined && !Array.isArray(record.sources)) return false;
  return true;
}

/** Verify every existing ancestor between sharedDir and target is a real directory (never a symlink) staying inside sharedDir. */
async function assertPathWithinShare(sharedDir: string, target: string, expectLeafType?: 'directory' | 'file'): Promise<void> {
  const resolvedShared = path.resolve(sharedDir);
  const resolvedTarget = path.resolve(target);
  if (!inside(resolvedShared, resolvedTarget)) {
    throw new Error(`Sync path escapes shared directory: ${target}`);
  }
  const rel = path.relative(resolvedShared, resolvedTarget);
  if (!rel) return;
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = resolvedShared;
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]!);
    if (!await exists(cursor)) break;
    const stat = await fs.lstat(cursor);
    if (stat.isSymbolicLink()) {
      throw new Error(`Sync path contains symlink: ${cursor}`);
    }
    const isLeaf = i === parts.length - 1;
    if (isLeaf && expectLeafType === 'file') {
      if (!stat.isFile()) throw new Error(`Sync path is not a file: ${cursor}`);
    } else if (!stat.isDirectory()) {
      throw new Error(`Sync path is not a directory: ${cursor}`);
    }
    const real = await fs.realpath(cursor);
    if (!inside(resolvedShared, real)) {
      throw new Error(`Sync path resolves outside shared directory: ${cursor}`);
    }
  }
}

export function isAutoSyncEnabled(config: SyncConfig): boolean {
  return config.enabled && Boolean(config.directory) && config.intervalSeconds > 0;
}

function compareClocks(a: VectorClock, b: VectorClock): 'equal' | 'after' | 'before' | 'concurrent' {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let aGreater = false;
  let bGreater = false;
  for (const key of keys) {
    const av = a[key] ?? 0;
    const bv = b[key] ?? 0;
    if (av > bv) aGreater = true;
    else if (bv > av) bGreater = true;
  }
  if (!aGreater && !bGreater) return 'equal';
  if (aGreater && !bGreater) return 'after';
  if (bGreater && !aGreater) return 'before';
  return 'concurrent';
}

function mergeClocks(a: VectorClock, b: VectorClock): VectorClock {
  const out: VectorClock = { ...a };
  for (const [key, value] of Object.entries(b)) out[key] = Math.max(out[key] ?? 0, value);
  return out;
}

function bumpClock(clock: VectorClock, deviceId: string): VectorClock {
  return { ...clock, [deviceId]: (clock[deviceId] ?? 0) + 1 };
}

function computeMetaHash(meta: { name: string; description: string; enabled: boolean; destinations: string[] }): string {
  return createHash('sha256')
    .update(JSON.stringify({
      name: meta.name,
      description: meta.description,
      enabled: meta.enabled,
      destinations: [...new Set(meta.destinations)].sort(),
    }))
    .digest('hex');
}

function portableSources(sources: SourceRecord[]): PortableSourceRecord[] {
  const seen = new Set<string>();
  const result: PortableSourceRecord[] = [];
  for (const source of sources) {
    if (!source.repository) continue;
    const entry: PortableSourceRecord = {
      repository: source.repository,
      ...(source.revision ? { revision: source.revision } : {}),
      ...(source.subpath ? { subpath: source.subpath } : {}),
    };
    const key = JSON.stringify(entry);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(entry);
    }
  }
  return result;
}

function defaultDeviceId(): string {
  const host = os.hostname().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 32) || 'device';
  return `${host}-${randomBytes(4).toString('hex')}`;
}

export function normalizeSyncConfig(raw: unknown): SyncConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, directory: '', intervalSeconds: DEFAULT_INTERVAL_SECONDS };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled === true;
  const directory = typeof obj.directory === 'string' ? obj.directory.trim() : '';
  let intervalSeconds = DEFAULT_INTERVAL_SECONDS;
  if (typeof obj.intervalSeconds === 'number' && Number.isFinite(obj.intervalSeconds)) {
    const rounded = Math.round(obj.intervalSeconds);
    intervalSeconds = rounded === 0 ? 0 : Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, rounded));
  }
  const deviceId = typeof obj.deviceId === 'string' && DEVICE_ID_RE.test(obj.deviceId.trim()) ? obj.deviceId.trim() : undefined;
  return { enabled, directory, intervalSeconds, ...(deviceId ? { deviceId } : {}) };
}

export async function readSyncConfig(paths: RuntimePaths): Promise<SyncConfig> {
  if (!await exists(paths.syncConfig)) return { enabled: false, directory: '', intervalSeconds: DEFAULT_INTERVAL_SECONDS };
  const parsed: unknown = JSON.parse(await fs.readFile(paths.syncConfig, 'utf8'));
  return normalizeSyncConfig(parsed);
}

export function resolveSyncDirectory(rawDirectory: string, paths: RuntimePaths): string {
  const trimmed = rawDirectory.trim();
  if (!trimmed) throw new Error('Choose a shared sync directory first.');
  let expanded = trimmed;
  if (trimmed === '~') expanded = paths.home;
  else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) expanded = path.join(paths.home, trimmed.slice(2));
  if (!path.isAbsolute(expanded)) throw new Error('Sync directory must be an absolute path.');
  const resolved = path.resolve(expanded);
  if (inside(paths.store, resolved) || inside(resolved, paths.store)) {
    throw new Error('Sync directory cannot overlap ~/.skills-manager.');
  }
  for (const dest of paths.destinations) {
    if (inside(dest.path, resolved) || inside(resolved, dest.path)) {
      throw new Error(`Sync directory cannot overlap ${dest.name} (${dest.path}).`);
    }
  }
  return resolved;
}

export async function writeSyncConfig(paths: RuntimePaths, patch: Partial<SyncConfig>): Promise<SyncConfig> {
  const current = await readSyncConfig(paths).catch(() => normalizeSyncConfig(null));
  const next = normalizeSyncConfig({ ...current, ...patch });
  if (next.directory) resolveSyncDirectory(next.directory, paths);
  if (next.enabled && !next.directory) throw new Error('Choose a shared sync directory before enabling sync.');
  await atomicJson(paths.syncConfig, next);
  return next;
}

async function readLocalSyncState(paths: RuntimePaths, preferredDeviceId?: string): Promise<LocalSyncState> {
  if (await exists(paths.syncState)) {
    try {
      const parsed = JSON.parse(await fs.readFile(paths.syncState, 'utf8')) as Partial<LocalSyncState>;
      if (parsed && parsed.version === 1 && typeof parsed.skills === 'object' && parsed.skills) {
        const deviceId = preferredDeviceId || (typeof parsed.deviceId === 'string' && DEVICE_ID_RE.test(parsed.deviceId) ? parsed.deviceId : defaultDeviceId());
        return {
          version: 1,
          deviceId,
          lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
          lastResult: parsed.lastResult,
          skills: parsed.skills,
          conflictCopies: Array.isArray(parsed.conflictCopies) ? parsed.conflictCopies.filter((id): id is string => typeof id === 'string') : [],
        };
      }
    } catch {
      // Fall through to clean state; existing local skills will safely adopt/reconcile.
    }
  }
  return {
    version: 1,
    deviceId: preferredDeviceId || defaultDeviceId(),
    skills: {},
    conflictCopies: [],
  };
}

export async function getSyncStatus(paths: RuntimePaths): Promise<SyncStatus> {
  const config = await readSyncConfig(paths);
  const state = await readLocalSyncState(paths, config.deviceId);
  return {
    config,
    configPath: paths.syncConfig,
    lastSyncAt: state.lastSyncAt,
    lastResult: state.lastResult,
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

/** Cross-process file lock so scheduled GUI sync and headless --sync-once never race. */
export async function withSyncLock<T>(paths: RuntimePaths, work: () => Promise<T>): Promise<T> {
  await fs.mkdir(paths.store, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  const token = randomUUID();
  let handle: fs.FileHandle | undefined;
  while (!handle) {
    try {
      handle = await fs.open(paths.syncLock, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: os.hostname(), token, createdAt: Date.now() }));
      await handle.close();
      handle = undefined;
      break;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      let stale = false;
      try {
        const content = JSON.parse(await fs.readFile(paths.syncLock, 'utf8')) as { pid?: number; host?: string; createdAt?: number };
        const age = typeof content.createdAt === 'number' ? Date.now() - content.createdAt : Infinity;
        if (age > LOCK_STALE_MS || (content.host === os.hostname() && typeof content.pid === 'number' && !isPidAlive(content.pid))) {
          stale = true;
        }
      } catch {
        const stat = await fs.stat(paths.syncLock).catch(() => null);
        if (!stat || Date.now() - stat.mtimeMs > LOCK_STALE_MS) stale = true;
      }
      if (stale) {
        await fs.unlink(paths.syncLock).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new Error('Another sync is already running.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try {
    return await work();
  } finally {
    try {
      const current = JSON.parse(await fs.readFile(paths.syncLock, 'utf8')) as { token?: string };
      if (current.token === token) await fs.unlink(paths.syncLock);
    } catch {
      // Lock already removed.
    }
  }
}

async function validateSharedDirectory(sharedDir: string, paths: RuntimePaths): Promise<string> {
  if (!await exists(sharedDir)) {
    throw new Error(`Sync directory does not exist: ${sharedDir}`);
  }
  const realShared = await fs.realpath(sharedDir);
  const stat = await fs.stat(realShared);
  if (!stat.isDirectory()) throw new Error(`Sync path is not a directory: ${sharedDir}`);
  const realStore = await exists(paths.store) ? await fs.realpath(paths.store) : path.resolve(paths.store);
  if (inside(realStore, realShared) || inside(realShared, realStore)) {
    throw new Error('Sync directory cannot overlap ~/.skills-manager.');
  }
  for (const dest of paths.destinations) {
    const realDest = await exists(dest.path) ? await fs.realpath(dest.path) : path.resolve(dest.path);
    if (inside(realDest, realShared) || inside(realShared, realDest)) {
      throw new Error(`Sync directory cannot overlap ${dest.name}.`);
    }
  }
  const entries = await fs.readdir(realShared, { withFileTypes: true });
  const unrelated = entries.filter(entry => !isAllowedSharedRootEntry(entry.name));
  if (unrelated.length > 0) {
    throw new Error(`Sync directory contains unrelated files (${unrelated[0]!.name}) and is not initialized for Skills Manager.`);
  }
  const devicesDir = path.join(realShared, 'devices');
  if (await exists(devicesDir)) {
    const dStat = await fs.lstat(devicesDir);
    if (!dStat.isDirectory() || dStat.isSymbolicLink()) {
      throw new Error(`Sync devices folder is invalid: ${devicesDir}`);
    }
  }
  return realShared;
}

/** Collect existing POSIX modes inside a local skill folder so updates preserve local permissions. */
async function collectLocalModes(root: string): Promise<Map<string, number>> {
  const modes = new Map<string, number>();
  if (process.platform === 'win32' || !await exists(root)) return modes;
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return modes;
  modes.set('.', rootStat.mode & 0o777);
  async function walk(folder: string): Promise<void> {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (isSyncJunk(entry.name)) continue;
      const full = path.join(folder, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      const stat = await fs.lstat(full);
      if (stat.isDirectory()) {
        modes.set(rel, stat.mode & 0o777);
        await walk(full);
      } else if (stat.isFile()) {
        modes.set(rel, stat.mode & 0o777);
      }
    }
  }
  await walk(root);
  return modes;
}

/** Copy a verified portable skill tree, omitting OS/Syncthing junk and preserving local/executable modes. */
async function copyPortableTree(
  source: string,
  target: string,
  options: { executableFiles?: string[]; preservedModes?: Map<string, number> } = {},
): Promise<void> {
  const execSet = new Set(options.executableFiles ?? []);
  const preserved = options.preservedModes;
  const realSource = await fs.realpath(source);
  await fs.mkdir(target, { recursive: true });
  const dirModesToRestore: { dir: string; mode: number }[] = [];

  async function walk(srcFolder: string, dstFolder: string): Promise<void> {
    const names = (await fs.readdir(srcFolder)).filter(name => !isSyncJunk(name)).sort();
    for (const name of names) {
      const from = path.join(srcFolder, name);
      const to = path.join(dstFolder, name);
      const rel = path.relative(source, from).split(path.sep).join('/');
      const stat = await fs.lstat(from);
      if (stat.isSymbolicLink()) {
        const rawLink = await fs.readlink(from);
        if (path.isAbsolute(rawLink) || !inside(source, path.resolve(path.dirname(from), rawLink)) || !inside(realSource, await fs.realpath(from))) {
          throw new Error(`Link leaves skill folder: ${from}`);
        }
        await fs.symlink(rawLink, to);
      } else if (stat.isDirectory()) {
        await fs.mkdir(to, { mode: 0o700 });
        await walk(from, to);
        const existingMode = preserved?.get(rel);
        if (existingMode !== undefined) dirModesToRestore.push({ dir: to, mode: existingMode });
        else if (process.platform !== 'win32') dirModesToRestore.push({ dir: to, mode: 0o755 });
      } else if (stat.isFile()) {
        await fs.copyFile(from, to);
        if (process.platform !== 'win32') {
          const existingMode = preserved?.get(rel);
          if (existingMode !== undefined) {
            const wantExec = execSet.has(rel);
            const mode = wantExec ? (existingMode | 0o111) : existingMode;
            await safeChmod(to, mode);
          } else {
            await safeChmod(to, execSet.has(rel) ? 0o755 : 0o644);
          }
        }
      } else {
        throw new Error(`Unsupported file: ${from}`);
      }
    }
  }

  await walk(source, target);
  // Apply directory modes deepest-first so read-only directories do not block child creation.
  for (const item of dirModesToRestore.reverse()) {
    await safeChmod(item.dir, item.mode);
  }
  if (process.platform !== 'win32') {
    const rootMode = preserved?.get('.');
    if (rootMode !== undefined) await safeChmod(target, rootMode);
  }
}

async function readPeerStates(sharedDir: string, myDeviceId: string, issues: Issue[]): Promise<DeviceStateFile[]> {
  const devicesDir = path.join(sharedDir, 'devices');
  if (!await exists(devicesDir)) return [];
  const entries = (await fs.readdir(devicesDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  const peers: DeviceStateFile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || sameName(entry.name, myDeviceId)) continue;
    if (!DEVICE_ID_RE.test(entry.name)) continue;
    const stateFile = path.join(devicesDir, entry.name, 'state.json');
    if (!await exists(stateFile)) continue;
    try {
      await assertPathWithinShare(sharedDir, stateFile, 'file');
      const parsed = JSON.parse(await fs.readFile(stateFile, 'utf8')) as Partial<DeviceStateFile>;
      if (
        parsed.version !== 1
        || parsed.app !== 'skills-manager'
        || typeof parsed.deviceId !== 'string'
        || !DEVICE_ID_RE.test(parsed.deviceId)
        || parsed.deviceId !== entry.name
        || !parsed.skills
        || typeof parsed.skills !== 'object'
        || Array.isArray(parsed.skills)
      ) {
        issues.push({
          path: stateFile,
          message: typeof parsed.deviceId === 'string' && parsed.deviceId !== entry.name
            ? `Skipped invalid peer sync state: deviceId "${parsed.deviceId}" does not match directory "${entry.name}".`
            : 'Skipped invalid peer sync state.',
        });
        continue;
      }
      peers.push(parsed as DeviceStateFile);
    } catch (error) {
      // Syncthing may still be updating this peer's state.json; retry next cycle.
      issues.push({ path: stateFile, message: `Skipped unreadable peer sync state: ${String(error)}` });
    }
  }
  return peers;
}

/** Locate and hash-verify an immutable snapshot directory for a peer's skill revision. */
async function findVerifiedSnapshot(
  sharedDir: string,
  preferredPeerId: string,
  key: string,
  expectedHash: string,
  peerIds: string[],
): Promise<string | null> {
  if (!/^[a-f0-9]{64}$/.test(expectedHash) || !validName(key)) return null;
  const searchOrder = [preferredPeerId, ...peerIds.filter(id => id !== preferredPeerId)];
  for (const deviceId of searchOrder) {
    if (!DEVICE_ID_RE.test(deviceId)) continue;
    const candidate = path.join(sharedDir, 'devices', deviceId, 'skills', key, expectedHash);
    if (!inside(path.join(sharedDir, 'devices'), candidate)) continue;
    if (!await exists(candidate)) continue;
    try {
      await assertPathWithinShare(sharedDir, candidate, 'directory');
      const skillMd = path.join(candidate, 'SKILL.md');
      if (!await exists(skillMd)) continue;
      const { hash } = await portableTreeHash(candidate);
      if (hash === expectedHash) return candidate;
    } catch {
      // Partial transfer or invalid copy; try another peer or retry next cycle.
    }
  }
  return null;
}

async function ensurePublishedSnapshot(
  sharedDir: string,
  deviceId: string,
  key: string,
  portableHash: string,
  sourceFolder: string,
): Promise<void> {
  if (!DEVICE_ID_RE.test(deviceId) || !validName(key) || !/^[a-f0-9]{64}$/.test(portableHash)) {
    throw new Error(`Invalid sync snapshot coordinates for ${key}.`);
  }
  const deviceRoot = path.join(sharedDir, 'devices', deviceId);
  const target = path.join(deviceRoot, 'skills', key, portableHash);
  await assertPathWithinShare(sharedDir, target, 'directory');
  if (await exists(target)) {
    try {
      const stat = await fs.lstat(target);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        const verified = await portableTreeHash(target);
        if (verified.hash === portableHash) return;
      }
    } catch {
      // Re-stage cleanly if an earlier copy was incomplete.
    }
    if ((await fs.lstat(target)).isDirectory()) await writableDirectories(target);
    await fs.rm(target, { recursive: true, force: true });
  }
  const stagingRoot = path.join(deviceRoot, '.staging');
  await assertPathWithinShare(sharedDir, stagingRoot, 'directory');
  await fs.mkdir(stagingRoot, { recursive: true });
  const staged = path.join(stagingRoot, randomUUID());
  try {
    await copyPortableTree(sourceFolder, staged);
    const verified = await portableTreeHash(staged);
    if (verified.hash !== portableHash) throw new Error(`Sync snapshot verification failed for ${key}.`);
    await assertPathWithinShare(sharedDir, path.dirname(target), 'directory');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await renameWithRetry(staged, target);
  } catch (error) {
    if (await exists(staged)) {
      await writableDirectories(staged).catch(() => undefined);
      await fs.rm(staged, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  }
}

async function pruneOwnSnapshots(
  sharedDir: string,
  deviceId: string,
  activeSkills: Record<string, SharedSkillRecord>,
): Promise<void> {
  if (!DEVICE_ID_RE.test(deviceId)) return;
  const deviceRoot = path.join(sharedDir, 'devices', deviceId);
  const skillsRoot = path.join(deviceRoot, 'skills');
  if (await exists(skillsRoot)) {
    await assertPathWithinShare(sharedDir, skillsRoot, 'directory');
    for (const keyEntry of await fs.readdir(skillsRoot, { withFileTypes: true })) {
      if (!keyEntry.isDirectory() || keyEntry.isSymbolicLink()) continue;
      const keyDir = path.join(skillsRoot, keyEntry.name);
      if (!inside(skillsRoot, keyDir)) continue;
      const record = activeSkills[keyEntry.name];
      if (!record || record.deleted) {
        await writableDirectories(keyDir).catch(() => undefined);
        await fs.rm(keyDir, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      for (const hashEntry of await fs.readdir(keyDir, { withFileTypes: true })) {
        if (hashEntry.name === record.portableHash) continue;
        const oldDir = path.join(keyDir, hashEntry.name);
        if (!inside(keyDir, oldDir)) continue;
        if (hashEntry.isDirectory() && !hashEntry.isSymbolicLink()) await writableDirectories(oldDir).catch(() => undefined);
        await fs.rm(oldDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
  const stagingRoot = path.join(deviceRoot, '.staging');
  if (await exists(stagingRoot)) {
    await assertPathWithinShare(sharedDir, stagingRoot, 'directory');
    await writableDirectories(stagingRoot).catch(() => undefined);
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function parseSkillMetadata(folder: string, fallbackName: string): Promise<{ name: string; description: string }> {
  const markdown = await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  const metadata: unknown = match ? parse(match[1] ?? '') ?? {} : {};
  const name = metadata && typeof metadata === 'object' && 'name' in metadata && typeof metadata.name === 'string' && metadata.name.trim()
    ? metadata.name.trim()
    : fallbackName;
  const description = metadata && typeof metadata === 'object' && 'description' in metadata && typeof metadata.description === 'string'
    ? metadata.description
    : '';
  return { name, description };
}

function chooseUniqueConflictName(baseLinkName: string, remoteHash: string, catalog: StoredSkill[]): string {
  const shortHash = remoteHash.slice(0, 8);
  const basePrefix = baseLinkName.slice(0, 200);
  let candidate = `${basePrefix}-conflict-${shortHash}`;
  let suffix = 2;
  while (!validName(candidate) || catalog.some(item => sameName(item.name, candidate) || sameName(item.linkName, candidate))) {
    candidate = `${basePrefix}-conflict-${shortHash}-${suffix++}`;
  }
  return candidate;
}

/**
 * Safely reconcile a local skill's enabled state and destination links without ever overwriting unrelated files.
 * Preserves the exact desired enabled state and all valid destination IDs (including unmapped cross-machine IDs),
 * while creating or removing links only inside locally configured writable destination roots.
 */
async function reconcileSkillLinks(
  tx: SkillsTransaction,
  skill: StoredSkill,
  desiredEnabled: boolean,
  desiredDestinations: string[],
  issues: Issue[],
  options: { isNewSkill?: boolean; getLinkIndex?: () => Promise<DestinationLinkIndex> } = {},
): Promise<void> {
  // Controller-specific selections stay local even when a peer changes its links.
  const validDestinations = skill.assignment ? skill.destinations : [...new Set(desiredDestinations)].filter(validDestinationId);
  const mappedDestinations = validDestinations.filter(id =>
    tx.paths.destinations.some(root => root.id === id && root.writable),
  );
  skill.destinations = validDestinations;
  skill.enabled = desiredEnabled;

  if (!skill.enabled) {
    if (options.isNewSkill) return;
    try {
      const linkIndex = options.getLinkIndex ? await options.getLinkIndex() : undefined;
      await tx.removeLinks(skill, linkIndex);
    } catch (error) {
      issues.push({ path: skill.canonicalPath, message: String(error) });
    }
    return;
  }

  // Remove links only in locally configured destinations no longer selected (newly installed skills have no prior managed links).
  if (!options.isNewSkill) {
    const desiredSet = new Set(mappedDestinations);
    const unselectedRoots = tx.paths.destinations.filter(root => !desiredSet.has(root.id));
    if (unselectedRoots.length) {
      try {
        const linkIndex = options.getLinkIndex ? await options.getLinkIndex() : undefined;
        for (const entry of await tx.ownedLinks(skill, unselectedRoots, linkIndex)) {
          try {
            await tx.checkLinkParent(entry.file);
            if (!await exists(entry.file)) continue;
            await removeLink(entry.file);
            linkIndex?.removeFile(entry.file);
          } catch (error) {
            issues.push({ path: entry.file, message: String(error) });
          }
        }
      } catch (error) {
        issues.push({ path: skill.canonicalPath, message: String(error) });
      }
    }
  }

  // Link locally configured desired destinations, never creating unmapped paths or overwriting occupied unrelated paths.
  for (const id of mappedDestinations) {
    const root = tx.paths.destinations.find(d => d.id === id && d.writable);
    if (!root) continue;
    for (const file of tx.destinationFiles(skill, root)) {
      try {
        if (await exists(file)) {
          if (await tx.owned(file, skill.canonicalPath)) continue;
          issues.push({ path: file, message: `Skipped linking ${skill.name}: destination is occupied by an unrelated entry.` });
          continue;
        }
        await tx.link(file, skill.canonicalPath);
      } catch (error) {
        issues.push({ path: file, message: String(error) });
      }
    }
  }
}

/** Replace an existing local canonical folder atomically while preserving local permissions. */
async function replaceCanonicalFolder(
  tx: SkillsTransaction,
  skill: StoredSkill,
  snapshotDir: string,
  expectedPortableHash: string,
  executableFiles: string[],
): Promise<string> {
  await fs.mkdir(tx.paths.staging, { recursive: true });
  const staged = path.join(tx.paths.staging, `sync-${randomUUID()}`);
  const backup = path.join(tx.paths.staging, `sync-backup-${randomUUID()}`);
  try {
    const preservedModes = await collectLocalModes(skill.canonicalPath);
    await copyPortableTree(snapshotDir, staged, { executableFiles, preservedModes });
    const verified = await portableTreeHash(staged);
    if (verified.hash !== expectedPortableHash) throw new Error(`Staged sync copy failed verification: ${skill.linkName}`);
    const localHash = await treeHash(staged);
    await renameWithRetry(skill.canonicalPath, backup);
    try {
      await renameWithRetry(staged, skill.canonicalPath);
    } catch (error) {
      await renameWithRetry(backup, skill.canonicalPath).catch(() => undefined);
      throw error;
    }
    await writableDirectories(backup).catch(() => undefined);
    await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined);
    return localHash;
  } catch (error) {
    if (await exists(staged)) {
      await writableDirectories(staged).catch(() => undefined);
      await fs.rm(staged, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  }
}

/** Install a brand-new local canonical folder from a verified shared snapshot. */
async function installCanonicalFolder(
  tx: SkillsTransaction,
  linkName: string,
  snapshotDir: string,
  expectedPortableHash: string,
  executableFiles: string[],
): Promise<{ canonicalPath: string; contentHash: string }> {
  if (!validName(linkName)) throw new Error(`Invalid synced skill folder name: ${linkName}`);
  await fs.mkdir(tx.paths.skills, { recursive: true });
  await fs.mkdir(tx.paths.staging, { recursive: true });
  const target = path.join(tx.paths.skills, linkName);
  if (await exists(target)) throw new Error(`Skill folder is occupied: ${target}`);
  const staged = path.join(tx.paths.staging, `sync-${randomUUID()}`);
  try {
    await copyPortableTree(snapshotDir, staged, { executableFiles });
    const verified = await portableTreeHash(staged);
    if (verified.hash !== expectedPortableHash) throw new Error(`Staged sync copy failed verification: ${linkName}`);
    const contentHash = await treeHash(staged);
    await renameWithRetry(staged, target);
    return { canonicalPath: target, contentHash };
  } catch (error) {
    if (await exists(staged)) {
      await writableDirectories(staged).catch(() => undefined);
      await fs.rm(staged, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  }
}

function mergeDestinations3Way(base: string[], local: string[], remote: string[]): string[] {
  const baseSet = new Set(base);
  const localSet = new Set(local);
  const remoteSet = new Set(remote);
  const out = new Set<string>(base);
  for (const id of localSet) if (!baseSet.has(id)) out.add(id);
  for (const id of remoteSet) if (!baseSet.has(id)) out.add(id);
  for (const id of baseSet) {
    if (!localSet.has(id) && !(!baseSet.has(id) && remoteSet.has(id))) out.delete(id);
    if (!remoteSet.has(id) && !(!baseSet.has(id) && localSet.has(id))) out.delete(id);
  }
  // If one side kept an item from base and the other removed it, removal wins (handled above).
  // Re-add any brand new additions on either side.
  for (const id of localSet) if (!baseSet.has(id)) out.add(id);
  for (const id of remoteSet) if (!baseSet.has(id)) out.add(id);
  return [...out].sort();
}

export interface SyncRunOptions {
  directoryOverride?: string;
  force?: boolean;
}

export async function runSyncOnce(service: SkillsService, options: SyncRunOptions = {}): Promise<SyncResult> {
  const startedAt = new Date().toISOString();
  const paths = service.paths;

  return service.withTransaction(async (tx) => {
    const config = await readSyncConfig(paths);
    const rawDir = options.directoryOverride ?? config.directory;
    if (!options.force && !options.directoryOverride && !config.enabled) {
      return {
        ok: true,
        skipped: true,
        reason: 'Sync is disabled.',
        at: startedAt,
        pushed: [],
        pulled: [],
        updatedMetadata: [],
        deletedLocal: [],
        deletedRemote: [],
        conflicts: [],
        issues: [],
        changed: false,
      };
    }

    const result: SyncResult = {
      ok: true,
      at: startedAt,
      pushed: [],
      pulled: [],
      updatedMetadata: [],
      deletedLocal: [],
      deletedRemote: [],
      conflicts: [],
      issues: [],
      changed: false,
    };

    try {
      const resolvedDir = resolveSyncDirectory(rawDir, paths);
      result.directory = resolvedDir;
      const sharedDir = await validateSharedDirectory(resolvedDir, paths);

      await withSyncLock(paths, async () => {
        await tx.recover(true);
        const pendingOps = await tx.hasPendingOperations();
        const state = await readLocalSyncState(paths, config.deviceId);
        const deviceId = state.deviceId;

        const conflictCopyIds = new Set(state.conflictCopies);
        let catalog = await readCatalog(paths.catalog);
        // Prune deleted conflict copies from tracking.
        for (const id of [...conflictCopyIds]) {
          if (!catalog.some(skill => skill.id === id)) conflictCopyIds.delete(id);
        }

        // Step 1: Validate local skills & auto-accept valid local edits when no pending crash journal exists.
        const summaries = await tx.list({ checkLinks: false });
        const skippedLocalKeys = new Set<string>();
        const localPortable = new Map<string, { skill: StoredSkill; portableHash: string; executableFiles: string[] }>();
        const needsPortableHash: { key: string; skill: StoredSkill }[] = [];

        for (const summary of summaries) {
          if (conflictCopyIds.has(summary.id)) continue;
          const key = summary.linkName.toLowerCase();
          if (summary.contentState === 'missing') {
            skippedLocalKeys.add(key);
            result.issues.push({ path: summary.canonicalPath, message: `Skipped missing skill "${summary.name}" during sync.` });
            continue;
          }
          if (summary.contentState === 'invalid') {
            skippedLocalKeys.add(key);
            result.issues.push({ path: summary.canonicalPath, message: `Skipped invalid skill "${summary.name}" during sync.` });
            continue;
          }
          let current: StoredSkill = summary;
          if (summary.contentState === 'changed') {
            if (pendingOps) {
              skippedLocalKeys.add(key);
              result.issues.push({ path: summary.canonicalPath, message: `Review "${summary.name}" before syncing.` });
              continue;
            }
            try {
              await tx.acceptChanges(summary.id, false);
              catalog = await readCatalog(paths.catalog);
              const refreshed = catalog.find(item => item.id === summary.id);
              if (!refreshed) continue;
              current = refreshed;
            } catch (error) {
              skippedLocalKeys.add(key);
              result.issues.push({ path: summary.canonicalPath, message: `Skipped edited skill "${summary.name}": ${String(error)}` });
              continue;
            }
          }
          const prev = state.skills[key];
          if (
            summary.contentState === 'ready'
            && prev
            && !prev.deleted
            && prev.localContentHash === current.contentHash
            && /^[a-f0-9]{64}$/.test(prev.portableHash)
          ) {
            localPortable.set(key, {
              skill: current,
              portableHash: prev.portableHash,
              executableFiles: prev.executableFiles,
            });
          } else {
            needsPortableHash.push({ key, skill: current });
          }
        }

        const hashedLocals = await mapConcurrent(needsPortableHash, 6, async ({ key, skill }) => {
          try {
            const portable = await portableTreeHash(skill.canonicalPath);
            let executableFiles = portable.executableFiles;
            if (process.platform === 'win32') {
              // Preserve previously known POSIX executable flags for files that still exist on Windows.
              const prevExec = state.skills[key]?.executableFiles ?? [];
              const retained: string[] = [];
              for (const rel of prevExec) {
                if (await exists(path.join(skill.canonicalPath, ...rel.split('/')))) retained.push(rel);
              }
              executableFiles = retained.sort();
            }
            return { key, skill, portableHash: portable.hash, executableFiles, error: undefined };
          } catch (error) {
            return { key, skill, portableHash: '', executableFiles: [] as string[], error };
          }
        });
        for (const item of hashedLocals) {
          if (item.error) {
            skippedLocalKeys.add(item.key);
            result.issues.push({ path: item.skill.canonicalPath, message: String(item.error) });
          } else {
            localPortable.set(item.key, {
              skill: item.skill,
              portableHash: item.portableHash,
              executableFiles: item.executableFiles,
            });
          }
        }

        // Reload fresh catalog after any accepted local edits.
        catalog = await readCatalog(paths.catalog);
        const byId = new Map(catalog.map(skill => [skill.id, skill]));
        for (const [key, entry] of localPortable) {
          const fresh = byId.get(entry.skill.id);
          if (fresh) entry.skill = fresh;
          else localPortable.delete(key);
        }

        // Step 2: Read all peers' states from sharedDir/devices/<peerId>/state.json.
        const peers = await readPeerStates(sharedDir, deviceId, result.issues);
        const peerIds = peers.map(peer => peer.deviceId);

        // Build complete union of skill keys across local catalog, local baseline, and all peers.
        const allKeys = new Set<string>([
          ...localPortable.keys(),
          ...Object.keys(state.skills),
          ...peers.flatMap(peer => Object.keys(peer.skills)),
        ]);

        const nextPublishedSkills: Record<string, SharedSkillRecord> = {};
        const nextBaselines: Record<string, LocalSkillSyncBaseline> = {};
        const snapshotsToPublish: { key: string; portableHash: string; sourceFolder: string }[] = [];
        let catalogDirty = false;
        let sharedLinkIndex: Promise<DestinationLinkIndex> | undefined;
        const getLinkIndex = () => {
          sharedLinkIndex ??= tx.scanDestinationLinks(paths.destinations);
          return sharedLinkIndex;
        };

        for (const key of [...allKeys].sort()) {
          if (!validName(key)) continue;
          if (skippedLocalKeys.has(key)) {
            const prev = state.skills[key];
            if (prev) {
              nextBaselines[key] = prev;
              nextPublishedSkills[key] = {
                key,
                name: prev.name,
                linkName: prev.linkName,
                description: prev.description,
                enabled: prev.enabled,
                destinations: prev.destinations,
                portableHash: prev.portableHash,
                executableFiles: prev.executableFiles,
                deleted: prev.deleted,
                contentClock: prev.contentClock,
                metaClock: prev.metaClock,
                updatedAt: prev.updatedAt,
                ...(prev.deletedAt ? { deletedAt: prev.deletedAt } : {}),
              };
            }
            continue;
          }

          const prev = state.skills[key];
          const localEntry = localPortable.get(key);
          const now = new Date().toISOString();
          let hadLocalBaseline = Boolean(prev);

          // Construct local causal record reflecting any local changes since last sync.
          let record: SharedSkillRecord | undefined;
          let localSkill: StoredSkill | undefined = localEntry?.skill;
          let activeConflict: LocalConflictRecord | undefined = prev?.conflict;
          let localContentChanged = false;
          let localMetaChanged = false;
          let localWasDeleted = false;

          if (localEntry && localSkill) {
            const sortedDests = [...new Set(localSkill.destinations)].sort();
            const currentMetaHash = computeMetaHash({
              name: localSkill.name,
              description: localSkill.description,
              enabled: localSkill.enabled,
              destinations: sortedDests,
            });
            if (!prev) {
              localContentChanged = true;
              localMetaChanged = true;
              record = {
                key,
                name: localSkill.name,
                linkName: localSkill.linkName,
                description: localSkill.description,
                enabled: localSkill.enabled,
                destinations: sortedDests,
                portableHash: localEntry.portableHash,
                executableFiles: localEntry.executableFiles,
                deleted: false,
                contentClock: { [deviceId]: 1 },
                metaClock: { [deviceId]: 1 },
                updatedAt: now,
                sources: portableSources(localSkill.sources),
              };
            } else {
              localContentChanged = prev.deleted || prev.portableHash !== localEntry.portableHash;
              localMetaChanged = prev.deleted || prev.metaHash !== currentMetaHash;
              let contentClock = { ...prev.contentClock };
              let metaClock = { ...prev.metaClock };
              if (localContentChanged) {
                if (activeConflict && localEntry.portableHash !== activeConflict.localHash) {
                  // User edited the conflicted local skill to resolve the conflict: supersede peer clock!
                  contentClock = bumpClock(mergeClocks(contentClock, activeConflict.peerContentClock), deviceId);
                  activeConflict = undefined;
                } else {
                  contentClock = bumpClock(contentClock, deviceId);
                }
              }
              if (localMetaChanged) {
                metaClock = bumpClock(metaClock, deviceId);
              }
              record = {
                key,
                name: localSkill.name,
                linkName: localSkill.linkName,
                description: localSkill.description,
                enabled: localSkill.enabled,
                destinations: sortedDests,
                portableHash: localEntry.portableHash,
                executableFiles: localEntry.executableFiles,
                deleted: false,
                contentClock,
                metaClock,
                updatedAt: localContentChanged || localMetaChanged ? now : prev.updatedAt,
                sources: portableSources(localSkill.sources),
              };
            }
          } else if (prev) {
            if (!prev.deleted) {
              localWasDeleted = true;
              localContentChanged = true;
              localMetaChanged = true;
              record = {
                key,
                name: prev.name,
                linkName: prev.linkName,
                description: prev.description,
                enabled: false,
                destinations: [],
                portableHash: '',
                executableFiles: [],
                deleted: true,
                contentClock: bumpClock(prev.contentClock, deviceId),
                metaClock: bumpClock(prev.metaClock, deviceId),
                updatedAt: now,
                deletedAt: now,
              };
            } else {
              record = {
                key,
                name: prev.name,
                linkName: prev.linkName,
                description: prev.description,
                enabled: false,
                destinations: [],
                portableHash: '',
                executableFiles: [],
                deleted: true,
                contentClock: { ...prev.contentClock },
                metaClock: { ...prev.metaClock },
                updatedAt: prev.updatedAt,
                ...(prev.deletedAt ? { deletedAt: prev.deletedAt } : {}),
              };
            }
          }

          let pushedContent = false;
          let pulledThisSkill = false;
          let updatedMetaThisSkill = false;
          let deletedLocalThisSkill = false;
          let blockedIncomplete = false;
          let peerHadThisSkill = false;

          // Step 3: Merge with every peer's record for `key`.
          for (const peer of peers) {
            const P = peer.skills[key];
            if (!isValidSharedSkillRecord(key, P)) continue;
            peerHadThisSkill = true;

            // Case A: Skill never existed locally.
            if (!record) {
              if (P.deleted) {
                record = { ...P, destinations: [], enabled: false, portableHash: '', executableFiles: [] };
                continue;
              }
              const snapshot = await findVerifiedSnapshot(sharedDir, peer.deviceId, key, P.portableHash, peerIds);
              if (!snapshot) {
                blockedIncomplete = true;
                continue;
              }
              if (catalog.some(item => sameName(item.name, P.name) || sameName(item.linkName, P.linkName))) {
                result.issues.push({ path: path.join(paths.skills, P.linkName), message: `Cannot pull "${P.name}": a different local skill uses the same name.` });
                continue;
              }
              try {
                const installed = await installCanonicalFolder(tx, P.linkName, snapshot, P.portableHash, P.executableFiles);
                const parsedMeta = (P.name && P.description)
                  ? { name: P.name, description: P.description }
                  : await parseSkillMetadata(installed.canonicalPath, P.name);
                const newSkill: StoredSkill = {
                  id: randomUUID(),
                  name: P.name || parsedMeta.name,
                  description: P.description || parsedMeta.description,
                  linkName: P.linkName,
                  canonicalPath: installed.canonicalPath,
                  contentHash: installed.contentHash,
                  sources: (P.sources ?? []).map(src => ({ path: '.', ...src })),
                  enabled: false,
                  destinations: [],
                  linkedDestinations: [],
                  issues: [],
                };
                catalog.push(newSkill);
                await reconcileSkillLinks(tx, newSkill, P.enabled, P.destinations, result.issues, { isNewSkill: true });
                localSkill = newSkill;
                catalogDirty = true;
                pulledThisSkill = true;
                record = {
                  ...P,
                  destinations: [...newSkill.destinations].sort(),
                  enabled: newSkill.enabled,
                  contentClock: { ...P.contentClock },
                  metaClock: { ...P.metaClock },
                };
                hadLocalBaseline = true;
              } catch (error) {
                result.issues.push({ path: path.join(paths.skills, P.linkName), message: `Failed to pull "${P.name}": ${String(error)}` });
              }
              continue;
            }

            // Case B: Skill exists locally (or as tombstone); compare content causality.
            const cmpContent = (!hadLocalBaseline && !record.deleted && !P.deleted)
              ? (record.portableHash === P.portableHash ? 'equal' : 'concurrent')
              : compareClocks(record.contentClock, P.contentClock);

            let contentConflicted = false;

            if (!hadLocalBaseline && !record.deleted && !P.deleted && record.portableHash === P.portableHash) {
              // First-time adoption of an identical skill already present on both machines.
              record.contentClock = mergeClocks(record.contentClock, P.contentClock);
              const unionDests = [...new Set([...record.destinations, ...P.destinations])]
                .filter(validDestinationId)
                .sort();
              const desiredEnabled = P.enabled;
              if (localSkill && (desiredEnabled !== localSkill.enabled || JSON.stringify(unionDests) !== JSON.stringify([...localSkill.destinations].sort()))) {
                await reconcileSkillLinks(tx, localSkill, desiredEnabled, unionDests, result.issues, { getLinkIndex });
                catalogDirty = true;
                updatedMetaThisSkill = true;
              }
              record.destinations = localSkill ? [...localSkill.destinations].sort() : unionDests;
              record.enabled = localSkill ? localSkill.enabled : desiredEnabled;
              const mergedMetaDiffers = computeMetaHash(record) !== computeMetaHash(P);
              record.metaClock = mergedMetaDiffers
                ? bumpClock(mergeClocks(record.metaClock, P.metaClock), deviceId)
                : mergeClocks(record.metaClock, P.metaClock);
              hadLocalBaseline = true;
              continue;
            }

            if (cmpContent === 'before') {
              // Peer content/deletion causally supersedes local.
              if (P.deleted && !record.deleted) {
                if (localSkill) {
                  const supporting = await tx.supportingLinks(localSkill);
                  if (supporting.length > 0) {
                    result.issues.push({
                      path: localSkill.canonicalPath,
                      message: `Cannot delete "${localSkill.name}" from sync because another skill uses it: ${supporting[0]!.file}`,
                    });
                    continue;
                  }
                  if (catalogDirty) {
                    await atomicJson(paths.catalog, catalog);
                    catalogDirty = false;
                  }
                  const removed = await tx.delete(localSkill.id, false);
                  if (!removed.ok) {
                    result.issues.push(...removed.issues);
                    continue;
                  }
                  catalog = await readCatalog(paths.catalog);
                  localSkill = undefined;
                  deletedLocalThisSkill = true;
                }
                activeConflict = undefined;
                record = {
                  ...P,
                  deleted: true,
                  enabled: false,
                  destinations: [],
                  portableHash: '',
                  executableFiles: [],
                  contentClock: mergeClocks(record.contentClock, P.contentClock),
                  metaClock: mergeClocks(record.metaClock, P.metaClock),
                };
                continue;
              } else if (!P.deleted) {
                const snapshot = await findVerifiedSnapshot(sharedDir, peer.deviceId, key, P.portableHash, peerIds);
                if (!snapshot) {
                  blockedIncomplete = true;
                  continue;
                }
                if (record.deleted || !localSkill) {
                  // Recreated remotely after previous deletion.
                  try {
                    const installed = await installCanonicalFolder(tx, P.linkName, snapshot, P.portableHash, P.executableFiles);
                    const parsedMeta = (P.name && P.description)
                      ? { name: P.name, description: P.description }
                      : await parseSkillMetadata(installed.canonicalPath, P.name);
                    const recreated: StoredSkill = {
                      id: randomUUID(),
                      name: P.name || parsedMeta.name,
                      description: P.description || parsedMeta.description,
                      linkName: P.linkName,
                      canonicalPath: installed.canonicalPath,
                      contentHash: installed.contentHash,
                      sources: (P.sources ?? []).map(src => ({ path: '.', ...src })),
                      enabled: false,
                      destinations: [],
                      linkedDestinations: [],
                      issues: [],
                    };
                    catalog.push(recreated);
                    await reconcileSkillLinks(tx, recreated, P.enabled, P.destinations, result.issues, { isNewSkill: true });
                    localSkill = recreated;
                    catalogDirty = true;
                    pulledThisSkill = true;
                    activeConflict = undefined;
                    record = {
                      ...P,
                      destinations: [...recreated.destinations].sort(),
                      enabled: recreated.enabled,
                      contentClock: mergeClocks(record.contentClock, P.contentClock),
                      metaClock: mergeClocks(record.metaClock, P.metaClock),
                    };
                    continue;
                  } catch (error) {
                    result.issues.push({ path: path.join(paths.skills, P.linkName), message: `Failed to restore "${P.name}": ${String(error)}` });
                    continue;
                  }
                } else {
                  // Fast-forward update of existing local canonical folder (preserving local permissions & local sources).
                  try {
                    const newLocalHash = await replaceCanonicalFolder(tx, localSkill, snapshot, P.portableHash, P.executableFiles);
                    const parsedMeta = await parseSkillMetadata(localSkill.canonicalPath, P.name);
                    localSkill.contentHash = newLocalHash;
                    localSkill.name = P.name || parsedMeta.name;
                    localSkill.description = P.description || parsedMeta.description;
                    catalogDirty = true;
                    pulledThisSkill = true;
                    activeConflict = undefined;
                    record.portableHash = P.portableHash;
                    record.executableFiles = P.executableFiles;
                    record.name = localSkill.name;
                    record.description = localSkill.description;
                    record.contentClock = mergeClocks(record.contentClock, P.contentClock);
                    record.updatedAt = P.updatedAt;
                  } catch (error) {
                    result.issues.push({ path: localSkill.canonicalPath, message: `Failed to update "${localSkill.name}": ${String(error)}` });
                    continue;
                  }
                }
              }
            } else if (cmpContent === 'concurrent') {
              if (record.deleted && P.deleted) {
                record.contentClock = mergeClocks(record.contentClock, P.contentClock);
                record.metaClock = mergeClocks(record.metaClock, P.metaClock);
                continue;
              }
              if (!record.deleted && !P.deleted && record.portableHash === P.portableHash) {
                // Both sides independently arrived at the exact same content.
                record.contentClock = mergeClocks(record.contentClock, P.contentClock);
                activeConflict = undefined;
              } else if (!record.deleted && P.deleted) {
                // Local edited while peer deleted: keep local edits safely!
                contentConflicted = true;
                result.conflicts.push({
                  key,
                  name: record.name,
                  kind: 'delete-edit',
                  localPath: localSkill?.canonicalPath,
                  message: `Kept local edits for "${record.name}" instead of applying a concurrent remote deletion.`,
                });
              } else if (record.deleted && !P.deleted) {
                // Local deleted while peer edited: restore peer's edited version safely as disabled!
                const snapshot = await findVerifiedSnapshot(sharedDir, peer.deviceId, key, P.portableHash, peerIds);
                if (!snapshot) {
                  blockedIncomplete = true;
                  continue;
                }
                try {
                  const installed = await installCanonicalFolder(tx, P.linkName, snapshot, P.portableHash, P.executableFiles);
                  const parsedMeta = await parseSkillMetadata(installed.canonicalPath, P.name);
                  const restored: StoredSkill = {
                    id: randomUUID(),
                    name: P.name || parsedMeta.name,
                    description: P.description || parsedMeta.description,
                    linkName: P.linkName,
                    canonicalPath: installed.canonicalPath,
                    contentHash: installed.contentHash,
                    sources: (P.sources ?? []).map(src => ({ path: '.', ...src })),
                    enabled: false,
                    destinations: P.destinations.filter(validDestinationId),
                    linkedDestinations: [],
                    issues: [],
                  };
                  catalog.push(restored);
                  localSkill = restored;
                  catalogDirty = true;
                  pulledThisSkill = true;
                  contentConflicted = true;
                  record = {
                    ...P,
                    enabled: false,
                    destinations: [...restored.destinations].sort(),
                    contentClock: mergeClocks(record.contentClock, P.contentClock),
                    metaClock: bumpClock(mergeClocks(record.metaClock, P.metaClock), deviceId),
                  };
                  result.conflicts.push({
                    key,
                    name: restored.name,
                    kind: 'edit-delete',
                    localPath: restored.canonicalPath,
                    message: `Restored "${restored.name}" disabled because it was edited remotely while deleted locally.`,
                  });
                } catch (error) {
                  result.issues.push({ path: path.join(paths.skills, P.linkName), message: `Failed to restore conflicted skill "${P.name}": ${String(error)}` });
                }
                continue;
              } else {
                // Both sides edited with different content: preserve local untouched, materialize peer as disabled conflict copy.
                contentConflicted = true;
                const alreadyRecorded = activeConflict
                  && activeConflict.localHash === record.portableHash
                  && activeConflict.peerHash === P.portableHash
                  && catalog.some(item => item.id === activeConflict!.conflictCopyId);

                if (alreadyRecorded && activeConflict) {
                  activeConflict.peerContentClock = mergeClocks(activeConflict.peerContentClock, P.contentClock);
                  result.conflicts.push({
                    key,
                    name: record.name,
                    kind: 'content',
                    localPath: localSkill?.canonicalPath,
                    conflictCopyName: activeConflict.conflictCopyName,
                    conflictCopyId: activeConflict.conflictCopyId,
                    message: `Conflict on "${record.name}": local copy preserved; remote copy saved disabled as "${activeConflict.conflictCopyName}".`,
                  });
                } else {
                  const snapshot = await findVerifiedSnapshot(sharedDir, peer.deviceId, key, P.portableHash, peerIds);
                  if (!snapshot) {
                    blockedIncomplete = true;
                    continue;
                  }
                  const conflictName = chooseUniqueConflictName(P.linkName, P.portableHash, catalog);
                  try {
                    const installed = await installCanonicalFolder(tx, conflictName, snapshot, P.portableHash, P.executableFiles);
                    const parsedMeta = await parseSkillMetadata(installed.canonicalPath, conflictName);
                    const conflictSkill: StoredSkill = {
                      id: randomUUID(),
                      name: conflictName,
                      description: P.description || parsedMeta.description,
                      linkName: conflictName,
                      canonicalPath: installed.canonicalPath,
                      contentHash: installed.contentHash,
                      sources: (P.sources ?? []).map(src => ({ path: '.', ...src })),
                      enabled: false,
                      destinations: [],
                      linkedDestinations: [],
                      issues: [],
                    };
                    catalog.push(conflictSkill);
                    conflictCopyIds.add(conflictSkill.id);
                    catalogDirty = true;
                    activeConflict = {
                      localHash: record.portableHash,
                      peerHash: P.portableHash,
                      peerContentClock: { ...P.contentClock },
                      conflictCopyId: conflictSkill.id,
                      conflictCopyName: conflictName,
                    };
                    result.conflicts.push({
                      key,
                      name: record.name,
                      kind: 'content',
                      localPath: localSkill?.canonicalPath,
                      conflictCopyName: conflictName,
                      conflictCopyId: conflictSkill.id,
                      message: `Conflict on "${record.name}": local copy preserved; remote copy saved disabled as "${conflictName}".`,
                    });
                  } catch (error) {
                    result.issues.push({ path: path.join(paths.skills, conflictName), message: `Failed to save conflict copy for "${record.name}": ${String(error)}` });
                  }
                }
              }
            }

            // Reconcile metadata (enabled, destinations, name, description) when both sides are live and not content-conflicted.
            if (!contentConflicted && !record.deleted && !P.deleted && localSkill) {
              const cmpMeta = compareClocks(record.metaClock, P.metaClock);
              if (cmpMeta === 'before') {
                const desiredDests = P.destinations.filter(validDestinationId);
                const nameCollision = !sameName(localSkill.name, P.name)
                  && catalog.some(item => item.id !== localSkill!.id && sameName(item.name, P.name));
                if (!nameCollision) localSkill.name = P.name;
                localSkill.description = P.description;
                await reconcileSkillLinks(tx, localSkill, P.enabled, desiredDests, result.issues, { getLinkIndex });
                catalogDirty = true;
                updatedMetaThisSkill = true;
                record.name = localSkill.name;
                record.description = localSkill.description;
                record.enabled = localSkill.enabled;
                record.destinations = [...localSkill.destinations].sort();
                record.metaClock = mergeClocks(record.metaClock, P.metaClock);
              } else if (cmpMeta === 'concurrent') {
                const localMH = computeMetaHash(record);
                const peerMH = computeMetaHash(P);
                if (localMH === peerMH) {
                  record.metaClock = mergeClocks(record.metaClock, P.metaClock);
                } else {
                  const baseDests = prev?.destinations ?? [];
                  const mergedDests = mergeDestinations3Way(baseDests, record.destinations, P.destinations)
                    .filter(validDestinationId);
                  let mergedEnabled = record.enabled;
                  if (record.enabled !== P.enabled) {
                    if (prev && record.enabled === prev.enabled && P.enabled !== prev.enabled) mergedEnabled = P.enabled;
                    else if (prev && P.enabled === prev.enabled && record.enabled !== prev.enabled) mergedEnabled = record.enabled;
                    else mergedEnabled = P.updatedAt > record.updatedAt ? P.enabled : record.enabled;
                  }
                  await reconcileSkillLinks(tx, localSkill, mergedEnabled, mergedDests, result.issues, { getLinkIndex });
                  catalogDirty = true;
                  updatedMetaThisSkill = true;
                  record.enabled = localSkill.enabled;
                  record.destinations = [...localSkill.destinations].sort();
                  record.metaClock = bumpClock(mergeClocks(record.metaClock, P.metaClock), deviceId);
                }
              }
            }
          }

          if (blockedIncomplete) {
            if (prev) {
              nextBaselines[key] = prev;
              nextPublishedSkills[key] = {
                key,
                name: prev.name,
                linkName: prev.linkName,
                description: prev.description,
                enabled: prev.enabled,
                destinations: prev.destinations,
                portableHash: prev.portableHash,
                executableFiles: prev.executableFiles,
                deleted: prev.deleted,
                contentClock: prev.contentClock,
                metaClock: prev.metaClock,
                updatedAt: prev.updatedAt,
                ...(prev.deletedAt ? { deletedAt: prev.deletedAt } : {}),
              };
            }
            continue;
          }

          if (!record) continue;

          // Determine if we pushed local changes out to our device folder.
          if (!pulledThisSkill && !deletedLocalThisSkill) {
            if (localWasDeleted) {
              result.deletedRemote.push(record.linkName);
            } else if (!record.deleted && (localContentChanged || !peerHadThisSkill)) {
              pushedContent = true;
              result.pushed.push(record.linkName);
            } else if (!record.deleted && localMetaChanged) {
              result.updatedMetadata.push(record.linkName);
            }
          }
          if (pulledThisSkill) result.pulled.push(record.linkName);
          if (updatedMetaThisSkill && !pulledThisSkill) result.updatedMetadata.push(record.linkName);
          if (deletedLocalThisSkill) result.deletedLocal.push(record.linkName);

          // Queue snapshot publication for live skills in our own device folder.
          if (!record.deleted && localSkill) {
            snapshotsToPublish.push({
              key,
              portableHash: record.portableHash,
              sourceFolder: localSkill.canonicalPath,
            });
          }

          nextPublishedSkills[key] = record;
          nextBaselines[key] = {
            ...(localSkill ? { skillId: localSkill.id, localContentHash: localSkill.contentHash } : {}),
            key,
            name: record.name,
            linkName: record.linkName,
            description: record.description,
            enabled: record.enabled,
            destinations: record.destinations,
            portableHash: record.portableHash,
            metaHash: computeMetaHash(record),
            executableFiles: record.executableFiles,
            deleted: record.deleted,
            contentClock: record.contentClock,
            metaClock: record.metaClock,
            updatedAt: record.updatedAt,
            ...(record.deletedAt ? { deletedAt: record.deletedAt } : {}),
            ...(activeConflict ? { conflict: activeConflict } : {}),
          };
          void pushedContent;
        }

        if (catalogDirty) {
          await atomicJson(paths.catalog, catalog);
        }

        // Step 4: Publish verified snapshot files for all live skills concurrently before updating state.json.
        await mapConcurrent(snapshotsToPublish, 6, item =>
          ensurePublishedSnapshot(sharedDir, deviceId, item.key, item.portableHash, item.sourceFolder),
        );

        // Write our per-device state.json atomically AFTER all snapshots are verified & in place.
        const deviceStateFile = path.join(sharedDir, 'devices', deviceId, 'state.json');
        await assertPathWithinShare(sharedDir, deviceStateFile, 'file');
        const deviceState: DeviceStateFile = {
          version: 1,
          app: 'skills-manager',
          deviceId,
          updatedAt: new Date().toISOString(),
          skills: nextPublishedSkills,
        };
        await atomicJson(deviceStateFile, deviceState);
        await pruneOwnSnapshots(sharedDir, deviceId, nextPublishedSkills);

        result.changed = Boolean(
          result.pulled.length || result.updatedMetadata.length || result.deletedLocal.length || result.conflicts.length,
        );
        result.ok = result.issues.length === 0;

        const nextLocalState: LocalSyncState = {
          version: 1,
          deviceId,
          lastSyncAt: new Date().toISOString(),
          lastResult: result,
          skills: nextBaselines,
          conflictCopies: [...conflictCopyIds],
        };
        await atomicJson(paths.syncState, nextLocalState);
      });
    } catch (error) {
      result.ok = false;
      result.issues.push({ path: result.directory ?? paths.syncConfig, message: String(error) });
      // Persist error in sync-state for diagnostics without corrupting baselines.
      try {
        const currentState = await readLocalSyncState(paths, config.deviceId);
        currentState.lastSyncAt = new Date().toISOString();
        currentState.lastResult = result;
        await atomicJson(paths.syncState, currentState);
      } catch {
        // Best-effort diagnostics write.
      }
    }

    return result;
  });
}

export interface SyncScheduler {
  start(): void;
  reschedule(): void;
  stop(): Promise<void>;
}

/**
 * Automatic sequential background sync scheduler while the app is open.
 * Runs each tick through the caller's serialized execution function so sync never overlaps UI/IPC work.
 */
export function createSyncScheduler(
  paths: RuntimePaths,
  runSerializedSync: () => Promise<SyncResult>,
  onSynced?: (result: SyncResult) => void,
  onDisabled?: () => void,
): SyncScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let activeRun: Promise<void> | undefined;

  async function scheduleNext(immediate = false): Promise<void> {
    if (stopped) return;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    let config: SyncConfig;
    try {
      config = await readSyncConfig(paths);
    } catch {
      config = { enabled: false, directory: '', intervalSeconds: DEFAULT_INTERVAL_SECONDS };
    }
    if (stopped) return;
    if (!isAutoSyncEnabled(config)) {
      onDisabled?.();
      return;
    }
    const delayMs = immediate ? 1500 : config.intervalSeconds * 1000;
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      let run!: Promise<void>;
      run = (async () => {
        try {
          const result = await runSerializedSync();
          onSynced?.(result);
        } catch {
          // Errors are captured in sync-state.json; scheduler continues.
        } finally {
          if (activeRun === run) activeRun = undefined;
          if (!stopped) void scheduleNext(false);
        }
      })();
      activeRun = run;
    }, delayMs);
    timer.unref?.();
  }

  return {
    start() {
      stopped = false;
      void scheduleNext(true);
    },
    reschedule() {
      if (stopped) return;
      void scheduleNext(false);
    },
    async stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (activeRun) await activeRun.catch(() => undefined);
    },
  };
}
