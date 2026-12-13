const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function validName(name: string): boolean {
  return /^[a-zA-Z0-9_][a-zA-Z0-9._ -]{0,254}$/.test(name)
    && !/[. ]$/.test(name)
    && !WINDOWS_RESERVED_NAME.test(name);
}

export function sameName(a: string, b: string): boolean { return a.toLowerCase() === b.toLowerCase(); }

const DESTINATION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function validDestinationId(id: string): boolean {
  return DESTINATION_ID_RE.test(id);
}

/** Derive a stable cross-machine destination ID from a display name. */
export function destinationIdFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return slug;
}

/** Cross-platform path helpers safe for renderer use without node:path. */
export function normalizeDisplayPath(file: string): string {
  return file.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function isInsideDisplayPath(parent: string, child: string): boolean {
  const normParent = normalizeDisplayPath(parent);
  const normChild = normalizeDisplayPath(child);
  const caseInsensitive = /^[a-zA-Z]:\//.test(normParent) || /^[a-zA-Z]:\//.test(normChild);
  const a = caseInsensitive ? normParent.toLowerCase() : normParent;
  const b = caseInsensitive ? normChild.toLowerCase() : normChild;
  return b === a || b.startsWith(`${a}/`);
}

export function joinDisplayPath(base: string, name: string): string {
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const trimmed = base.replace(/[\\/]+$/, '');
  return `${trimmed}${sep}${name}`;
}

export function hasDisplayPathSegment(file: string, segmentPath: string): boolean {
  const normFile = normalizeDisplayPath(file).toLowerCase();
  const normSeg = normalizeDisplayPath(segmentPath).toLowerCase();
  return normFile.includes(`/${normSeg}/`) || normFile.endsWith(`/${normSeg}`);
}
