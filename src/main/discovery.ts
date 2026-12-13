import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { inside, pathKey, samePath, validName, type RuntimePaths } from './paths';
import type { Issue, ScanResult, ScannedSkill } from '../shared/types';

function isMissing(error: unknown): boolean { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }

export async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; }
  catch (error) { if (isMissing(error)) return false; throw error; }
}

/** OS metadata and Syncthing transport temp files excluded from portable sync trees. */
export function isSyncJunk(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === '.ds_store'
    || lower === 'thumbs.db'
    || lower === 'desktop.ini'
    || lower.startsWith('.syncthing.');
}

export async function treeHash(root: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('Import canceled.');
  const hash = createHash('sha256');
  const realRoot = await fs.realpath(root);
  function entry(parts: (string | number)[]): void { hash.update(JSON.stringify(parts) + '\n'); }
  const rootStat = await fs.stat(realRoot);
  if (!rootStat.isDirectory()) throw new Error(`Skill folder is not a directory: ${root}`);
  entry(['.', rootStat.mode & 0o777, 'directory']);
  async function walk(folder: string): Promise<void> {
    for (const name of (await fs.readdir(folder)).sort()) {
      if (signal?.aborted) throw new Error('Import canceled.');
      const file = path.join(folder, name);
      const stat = await fs.lstat(file);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (stat.isSymbolicLink()) {
        const link = await fs.readlink(file);
        if (path.isAbsolute(link) || !inside(root, path.resolve(path.dirname(file), link)) || !inside(realRoot, await fs.realpath(file))) throw new Error(`Link leaves skill folder: ${file}`);
        entry([relative, stat.mode & 0o777, 'link', link.split(path.sep).join('/')]);
      } else if (stat.isDirectory()) {
        entry([relative, stat.mode & 0o777, 'directory']);
        await walk(file);
      } else if (stat.isFile()) {
        entry([relative, stat.mode & 0o777, 'file', createHash('sha256').update(await fs.readFile(file, { signal })).digest('hex')]);
      } else throw new Error(`Unsupported file: ${file}`);
    }
  }
  await walk(root);
  return hash.digest('hex');
}

/**
 * OS-independent content hash for bidirectional cross-platform sync.
 * Ignores OS-specific file mode bits and OS/Syncthing junk files, normalizes path separators,
 * and collects POSIX executable file paths when running on POSIX.
 */
export async function portableTreeHash(
  root: string,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform,
): Promise<{ hash: string; executableFiles: string[] }> {
  if (signal?.aborted) throw new Error('Operation canceled.');
  const hash = createHash('sha256');
  const executableFiles: string[] = [];
  const realRoot = await fs.realpath(root);
  const rootStat = await fs.stat(realRoot);
  if (!rootStat.isDirectory()) throw new Error(`Skill folder is not a directory: ${root}`);
  function entry(parts: string[]): void { hash.update(JSON.stringify(parts) + '\n'); }
  entry(['.', 'directory']);
  async function walk(folder: string): Promise<void> {
    const names = (await fs.readdir(folder)).filter(name => !isSyncJunk(name)).sort();
    for (const name of names) {
      if (signal?.aborted) throw new Error('Operation canceled.');
      const file = path.join(folder, name);
      const stat = await fs.lstat(file);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (stat.isSymbolicLink()) {
        const link = await fs.readlink(file);
        if (path.isAbsolute(link) || !inside(root, path.resolve(path.dirname(file), link)) || !inside(realRoot, await fs.realpath(file))) {
          throw new Error(`Link leaves skill folder: ${file}`);
        }
        entry([relative, 'link', link.split(path.sep).join('/')]);
      } else if (stat.isDirectory()) {
        entry([relative, 'directory']);
        await walk(file);
      } else if (stat.isFile()) {
        const digest = createHash('sha256').update(await fs.readFile(file, { signal })).digest('hex');
        entry([relative, 'file', digest]);
        if (platform !== 'win32' && (stat.mode & 0o111) !== 0) executableFiles.push(relative);
      } else {
        throw new Error(`Unsupported file: ${file}`);
      }
    }
  }
  await walk(root);
  return { hash: hash.digest('hex'), executableFiles: executableFiles.sort() };
}

export async function scanRoots(paths: RuntimePaths, roots = paths.destinations, scope: 'personal' | 'repository' = 'personal', signal?: AbortSignal): Promise<ScanResult> {
  const checkCancelled = () => { if (signal?.aborted) throw new Error('Import canceled.'); };
  checkCancelled();
  const skills: ScannedSkill[] = [];
  const issues: Issue[] = [];
  const claudeRoot = paths.destinations.find(d => d.id === 'claude');
  const claudeSynced = claudeRoot ? path.join(claudeRoot.path, 'synced') : path.join(paths.home, '.claude', 'skills', 'synced');
  const realClaudeSynced = scope === 'personal' ? await fs.realpath(claudeSynced).catch(() => undefined) : undefined;
  async function resolveFolder(folder: string): Promise<string | undefined> {
    try { return await fs.realpath(folder); }
    catch (error) {
      const brokenLink = isMissing(error) && (await fs.lstat(folder)).isSymbolicLink();
      issues.push({ path: folder, message: brokenLink ? 'Broken link.' : String(error) });
      return undefined;
    }
  }
  let realStore: string | undefined;
  try { if (await exists(paths.store)) realStore = await fs.realpath(paths.store); }
  catch (error) { issues.push({ path: paths.store, message: String(error) }); }
  const seen = new Set<string>();
  const skillsByRealPath = new Map<string, ScannedSkill>();
  const allowedRealRoots: string[] = [];
  const readableRoots: typeof roots = [];
  for (const root of roots) {
    checkCancelled();
    try {
      if (await exists(root.path)) {
        const realRoot = await resolveFolder(root.path);
        if (realRoot) { allowedRealRoots.push(realRoot); readableRoots.push(root); }
      }
    } catch (error) { issues.push({ path: root.path, message: String(error) }); }
  }
  for (const root of readableRoots) {
    async function walk(folder: string): Promise<void> {
      checkCancelled();
      try {
        if (scope === 'personal' && inside(claudeSynced, folder)) return;
        const realPath = await resolveFolder(folder);
        if (!realPath) return;
        if (realClaudeSynced && inside(realClaudeSynced, realPath)) return;
        if (realStore && inside(realStore, realPath)) return;
        const stat = await fs.lstat(folder);
        if (!(stat.isSymbolicLink() ? await fs.stat(folder) : stat).isDirectory()) return;
        const insideKnownRoot = allowedRealRoots.some((knownRoot) => inside(knownRoot, realPath));
        const external = scope === 'personal' && /(?:^|[\\/])(?:plugins|\.system|\.cache)(?:[\\/]|$)/.test(realPath);
        if (scope === 'repository' && stat.isSymbolicLink() && !insideKnownRoot) {
          issues.push({ path: folder, message: 'Skill link leaves the configured roots.' });
          return;
        }
        const realKey = pathKey(realPath);
        const existing = skillsByRealPath.get(realKey);
        if (existing) {
          const destination = root.id;
          existing.destinations = [...new Set([...existing.destinations, destination])];
          if (!samePath(folder, existing.path) && !existing.aliases.some(alias => samePath(alias, folder))) {
            if (!stat.isSymbolicLink() && (await fs.lstat(existing.path)).isSymbolicLink()) {
              existing.aliases.push(existing.path);
              existing.path = folder;
              existing.id = createHash('sha256').update(folder).digest('hex').slice(0, 20);
              existing.linkName = path.basename(folder);
            } else existing.aliases.push(folder);
          }
          return;
        }
        if (seen.has(realKey)) return;
        if (await exists(path.join(folder, 'SKILL.md'))) {
          seen.add(realKey);
          const itemIssues: Issue[] = [];
          let contentHash = '';
          try { contentHash = await treeHash(realPath, signal); } catch (error) { checkCancelled(); itemIssues.push({ path: folder, message: String(error) }); }
          const markdown = contentHash ? await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8') : '';
          const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
          const metadata: unknown = match ? parse(match[1] ?? '') : {};
          const name = metadata && typeof metadata === 'object' && 'name' in metadata && typeof metadata.name === 'string' ? metadata.name : path.basename(realPath);
          const description = metadata && typeof metadata === 'object' && 'description' in metadata && typeof metadata.description === 'string' ? metadata.description : '';
          const linkName = path.basename(folder);
          if (scope === 'personal' && !external && !validName(linkName)) itemIssues.push({ path: folder, message: 'Skill folder name must use letters, numbers, dots, underscores, spaces, or hyphens.' });
          const skill = { id: createHash('sha256').update(folder).digest('hex').slice(0, 20), name, description, path: folder, realPath, contentHash, linkName, destinations: [root.id], aliases: [], external, issues: itemIssues };
          skills.push(skill);
          skillsByRealPath.set(realKey, skill);
          return;
        }
        if (external) return;
        if (stat.isSymbolicLink() && !samePath(folder, root.path)) return;
        seen.add(realKey);
        for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
          if (entry.name === '.git' || entry.name === 'node_modules' || (scope === 'personal' && (entry.name.startsWith('.') || entry.name === 'plugins'))) continue;
          if (entry.isDirectory() || entry.isSymbolicLink()) await walk(path.join(folder, entry.name));
        }
      } catch (error) { checkCancelled(); issues.push({ path: folder, message: String(error) }); }
    }
    await walk(root.path);
  }
  checkCancelled();
  return { skills, issues, destinations: paths.destinations };
}
