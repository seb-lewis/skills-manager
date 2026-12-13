import fs from 'node:fs/promises';
import path from 'node:path';
import { pathKey } from './paths';

const WINDOWS_RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

export async function safeChmod(file: string, mode: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'win32') {
    // Windows only honors the user-write bit (read-only attribute).
    await fs.chmod(file, (mode & 0o200) ? 0o666 : 0o444).catch(() => undefined);
    return;
  }
  await fs.chmod(file, mode);
}

// Call only after validating ownership of the containing tree. Never follow links.
export async function writableDirectories(folder: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const stat = await fs.lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Folder changed: ${folder}`);
  if (platform === 'win32') {
    await fs.chmod(folder, 0o666).catch(() => undefined);
  } else {
    await fs.chmod(folder, (stat.mode & 0o777) | 0o700);
  }
  const entries = await fs.readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    const child = path.join(folder, entry.name);
    if (entry.isDirectory()) await writableDirectories(child, platform);
    else if (platform === 'win32' && entry.isFile()) await fs.chmod(child, 0o666).catch(() => undefined);
  }
}

/** Create a directory link: NTFS junction on Windows (no admin required), symlink on POSIX. */
export async function createDirectoryLink(
  target: string,
  file: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === 'win32') {
    const resolved = path.isAbsolute(target) ? path.resolve(target) : path.resolve(path.dirname(file), target);
    await fs.symlink(resolved, file, 'junction');
    return;
  }
  await fs.symlink(target, file);
}

/** Remove a symlink or Windows directory junction without ever removing target contents. */
export async function removeLink(file: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const stat = await fs.lstat(file);
  if (!stat.isSymbolicLink()) throw new Error(`Not a link: ${file}`);
  try {
    await fs.unlink(file);
  } catch (error) {
    if (platform === 'win32' && error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EISDIR')) {
      await fs.rmdir(file);
      return;
    }
    throw error;
  }
}

/** Normalize readlink targets across POSIX symlinks and Windows junctions (which may append a trailing backslash). */
export function normalizeLinkTarget(target: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return target;
  const cleaned = target.replace(/^\\\\\?\\/, '');
  if (path.isAbsolute(cleaned)) return pathKey(cleaned, 'win32');
  return cleaned.replace(/[\\/]+$/, '').toLowerCase();
}

export function sameLinkTarget(
  actual: string,
  expected: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return normalizeLinkTarget(actual, platform) === normalizeLinkTarget(expected, platform);
}

export async function renameWithRetry(
  from: string,
  to: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const attempts = platform === 'win32' ? 5 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (attempt < attempts && WINDOWS_RETRYABLE.has(code)) {
        await new Promise(resolve => setTimeout(resolve, 25 * attempt));
        continue;
      }
      throw error;
    }
  }
}
