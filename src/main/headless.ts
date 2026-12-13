import type { HeadlessSetupResult, SyncConfig, SyncResult } from '../shared/types';
import { resolvePaths } from './paths';
import { createSkillsService } from './service';
import { runSyncOnce, writeSyncConfig } from './sync';

export interface ParsedHeadlessArgs {
  headless: boolean;
  help: boolean;
  json: boolean;
  dryRun: boolean;
  setupExisting: boolean;
  syncOnce: boolean;
  configureSync: boolean;
  syncDir?: string;
  intervalSeconds?: number;
  enableSync?: boolean;
  deviceId?: string;
  home?: string;
  destinations: string[];
}

export interface HeadlessOutput {
  exitCode: number;
  text: string;
  setup?: HeadlessSetupResult;
  config?: SyncConfig;
  sync?: SyncResult;
}

const HEADLESS_FLAGS = new Set([
  '--sync-once',
  '--setup-existing',
  '--configure-sync',
  '--help',
  '-h',
]);

export function isHeadlessArgs(argv: string[]): boolean {
  return argv.some(arg => HEADLESS_FLAGS.has(arg));
}

export function parseHeadlessArgs(argv: string[]): ParsedHeadlessArgs {
  const parsed: ParsedHeadlessArgs = {
    headless: false,
    help: false,
    json: false,
    dryRun: false,
    setupExisting: false,
    syncOnce: false,
    configureSync: false,
    destinations: [],
  };

  const nextValue = (index: number, flag: string): string => {
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}.`);
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') { parsed.help = true; parsed.headless = true; }
    else if (arg === '--json') parsed.json = true;
    else if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--setup-existing') { parsed.setupExisting = true; parsed.headless = true; }
    else if (arg === '--sync-once') { parsed.syncOnce = true; parsed.headless = true; }
    else if (arg === '--configure-sync') { parsed.configureSync = true; parsed.headless = true; }
    else if (arg === '--enable') parsed.enableSync = true;
    else if (arg === '--disable') parsed.enableSync = false;
    else if (arg === '--sync-dir') { parsed.syncDir = nextValue(i, arg); i++; }
    else if (arg.startsWith('--sync-dir=')) parsed.syncDir = arg.slice('--sync-dir='.length);
    else if (arg === '--interval') {
      const value = Number(nextValue(i, arg));
      if (!Number.isFinite(value) || value < 0) throw new Error('Invalid --interval value.');
      parsed.intervalSeconds = value;
      i++;
    } else if (arg.startsWith('--interval=')) {
      const value = Number(arg.slice('--interval='.length));
      if (!Number.isFinite(value) || value < 0) throw new Error('Invalid --interval value.');
      parsed.intervalSeconds = value;
    } else if (arg === '--device-id') { parsed.deviceId = nextValue(i, arg); i++; }
    else if (arg.startsWith('--device-id=')) parsed.deviceId = arg.slice('--device-id='.length);
    else if (arg === '--home') { parsed.home = nextValue(i, arg); i++; }
    else if (arg.startsWith('--home=')) parsed.home = arg.slice('--home='.length);
    else if (arg === '--destinations') {
      parsed.destinations.push(...nextValue(i, arg).split(',').map(item => item.trim()).filter(Boolean));
      i++;
    } else if (arg.startsWith('--destinations=')) {
      parsed.destinations.push(...arg.slice('--destinations='.length).split(',').map(item => item.trim()).filter(Boolean));
    }
  }
  return parsed;
}

const HELP_TEXT = [
  'Skills Manager headless CLI',
  '',
  'Options:',
  '  --configure-sync           Write ~/.skills-manager/sync.json',
  '    --sync-dir <path>        Private shared directory synced via Syncthing or SSH',
  '    --interval <seconds>     Automatic sync interval while app is open (default: 60, 0 disables)',
  '    --device-id <id>         Optional stable device identifier',
  '    --enable | --disable     Enable or disable automatic sync (default: --enable with --sync-dir)',
  '  --setup-existing           Safely adopt clean non-conflicting existing personal skills in place',
  '    --dry-run                Preview what --setup-existing would adopt or skip without writing files',
  '    --destinations <ids>     Optional extra comma-separated destination IDs to link',
  '  --sync-once                Run one bidirectional sync cycle and exit',
  '    --sync-dir <path>        Override sync directory for this run',
  '  --home <path>              Override home directory (same as SKILLS_MANAGER_HOME)',
  '  --json                     Print machine-readable JSON output',
  '  --help                     Show this help',
].join('\n');

export async function runHeadlessSetupExisting(
  service: ReturnType<typeof createSkillsService>,
  options: { dryRun?: boolean; destinations?: string[] } = {},
): Promise<HeadlessSetupResult> {
  await service.recover();
  const preview = await service.setupPreview();
  const conflictIds = new Set(preview.conflicts.flatMap(conflict => conflict.skillIds));
  const clean = preview.skills.filter(skill => !skill.external && !skill.issues.length && !conflictIds.has(skill.id));
  const skippedExternal = preview.skills.filter(skill => skill.external).length;
  const skippedIssues = [
    ...preview.issues,
    ...preview.skills.filter(skill => !skill.external && skill.issues.length).flatMap(skill => skill.issues),
  ];
  const skippedConflicts = preview.conflicts.map(conflict => ({
    name: conflict.name,
    paths: preview.skills
      .filter(skill => conflict.skillIds.includes(skill.id))
      .flatMap(skill => [skill.path, ...skill.aliases]),
  }));

  // Group identical copies so reported adopted count reflects unique skills.
  const uniqueCleanByHash = new Map<string, typeof clean>();
  for (const skill of clean) {
    const list = uniqueCleanByHash.get(skill.contentHash) ?? [];
    list.push(skill);
    uniqueCleanByHash.set(skill.contentHash, list);
  }
  const plannedAdopted = [...uniqueCleanByHash.values()].map(group => ({
    name: group[0]!.name,
    linkName: [...group].sort((a, b) => a.path.localeCompare(b.path))[0]!.linkName,
    destinations: [...new Set([...group.flatMap(item => item.destinations), ...(options.destinations ?? [])])].sort(),
  }));

  if (options.dryRun || !clean.length) {
    return {
      ok: true,
      dryRun: Boolean(options.dryRun),
      adopted: plannedAdopted,
      alreadyManaged: preview.existing.length,
      skippedConflicts,
      skippedIssues,
      skippedExternal,
      issues: [],
    };
  }

  const applied = await service.setupApply({
    previewId: preview.previewId,
    skillIds: clean.map(skill => skill.id),
    destinations: options.destinations ?? [],
  });

  return {
    ok: applied.ok,
    dryRun: false,
    adopted: applied.ok ? plannedAdopted : [],
    alreadyManaged: preview.existing.length,
    skippedConflicts,
    skippedIssues,
    skippedExternal,
    issues: applied.issues,
  };
}

export async function runHeadless(argv: string[]): Promise<HeadlessOutput> {
  const args = parseHeadlessArgs(argv);
  if (args.help) {
    return { exitCode: 0, text: HELP_TEXT };
  }

  const paths = resolvePaths(args.home);
  const service = createSkillsService(paths);
  let config: SyncConfig | undefined;
  let setup: HeadlessSetupResult | undefined;
  let sync: SyncResult | undefined;
  let ok = true;

  if (args.configureSync) {
    const patch: Partial<SyncConfig> = {};
    if (args.syncDir !== undefined) patch.directory = args.syncDir;
    if (args.intervalSeconds !== undefined) patch.intervalSeconds = args.intervalSeconds;
    if (args.deviceId !== undefined) patch.deviceId = args.deviceId;
    if (args.enableSync !== undefined) patch.enabled = args.enableSync;
    else if (args.syncDir !== undefined) patch.enabled = true;
    config = await writeSyncConfig(paths, patch);
  }

  if (args.setupExisting) {
    setup = await runHeadlessSetupExisting(service, {
      dryRun: args.dryRun,
      destinations: args.destinations,
    });
    if (!setup.ok) ok = false;
  }

  if (args.syncOnce) {
    if (args.dryRun) {
      throw new Error('--dry-run is only supported with --setup-existing.');
    }
    sync = await runSyncOnce(service, {
      directoryOverride: args.syncDir,
      force: true,
    });
    if (!sync.ok) ok = false;
  }

  const payload = { ok, ...(config ? { config } : {}), ...(setup ? { setup } : {}), ...(sync ? { sync } : {}) };
  if (args.json) {
    return { exitCode: ok ? 0 : 1, text: JSON.stringify(payload, null, 2), config, setup, sync };
  }

  const lines: string[] = [];
  if (config) {
    lines.push(`Sync config written: ${paths.syncConfig} (enabled=${config.enabled}, directory=${config.directory || '(unset)'}, interval=${config.intervalSeconds}s)`);
  }
  if (setup) {
    lines.push(
      `Setup (${setup.dryRun ? 'dry-run' : 'applied'}): ${setup.adopted.length} adopted, ${setup.alreadyManaged} already managed, ${setup.skippedConflicts.length} conflicts skipped, ${setup.skippedIssues.length} issues skipped, ${setup.skippedExternal} external skipped.`,
    );
    for (const conflict of setup.skippedConflicts) {
      lines.push(`  Skipped conflict: ${conflict.name} (${conflict.paths.join(', ')})`);
    }
    for (const issue of setup.issues) {
      lines.push(`  Error: ${issue.path}: ${issue.message}`);
    }
  }
  if (sync) {
    lines.push(
      `Sync (${sync.ok ? 'ok' : 'issues'}): pushed=${sync.pushed.length}, pulled=${sync.pulled.length}, metadata=${sync.updatedMetadata.length}, deletedLocal=${sync.deletedLocal.length}, deletedRemote=${sync.deletedRemote.length}, conflicts=${sync.conflicts.length}, issues=${sync.issues.length}.`,
    );
    for (const conflict of sync.conflicts) {
      lines.push(`  Conflict: ${conflict.message}`);
    }
    for (const issue of sync.issues) {
      lines.push(`  Issue: ${issue.path}: ${issue.message}`);
    }
  }
  return { exitCode: ok ? 0 : 1, text: lines.join('\n'), config, setup, sync };
}
