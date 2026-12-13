import type { Destination, DestinationMutationResult, HeadlessSetupResult, SyncConfig, SyncResult } from '../shared/types';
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
  listDestinations: boolean;
  addDestination: boolean;
  updateDestinationId?: string;
  removeDestinationId?: string;
  resetDestinationId?: string;
  destId?: string;
  destName?: string;
  destPath?: string;
  destIcon?: string;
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
  configuredDestinations?: Destination[];
  destinationMutation?: DestinationMutationResult;
}

const HEADLESS_FLAGS = new Set([
  '--sync-once',
  '--setup-existing',
  '--configure-sync',
  '--list-destinations',
  '--add-destination',
  '--update-destination',
  '--remove-destination',
  '--reset-destination',
  '--help',
  '-h',
]);

export function isHeadlessArgs(argv: string[]): boolean {
  return argv.some(arg => HEADLESS_FLAGS.has(arg)
    || arg.startsWith('--update-destination=')
    || arg.startsWith('--remove-destination=')
    || arg.startsWith('--reset-destination='));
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
    listDestinations: false,
    addDestination: false,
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
    else if (arg === '--list-destinations') { parsed.listDestinations = true; parsed.headless = true; }
    else if (arg === '--add-destination') { parsed.addDestination = true; parsed.headless = true; }
    else if (arg === '--update-destination') { parsed.updateDestinationId = nextValue(i, arg); parsed.headless = true; i++; }
    else if (arg.startsWith('--update-destination=')) { parsed.updateDestinationId = arg.slice('--update-destination='.length); parsed.headless = true; }
    else if (arg === '--remove-destination') { parsed.removeDestinationId = nextValue(i, arg); parsed.headless = true; i++; }
    else if (arg.startsWith('--remove-destination=')) { parsed.removeDestinationId = arg.slice('--remove-destination='.length); parsed.headless = true; }
    else if (arg === '--reset-destination') { parsed.resetDestinationId = nextValue(i, arg); parsed.headless = true; i++; }
    else if (arg.startsWith('--reset-destination=')) { parsed.resetDestinationId = arg.slice('--reset-destination='.length); parsed.headless = true; }
    else if (arg === '--dest-id') { parsed.destId = nextValue(i, arg); i++; }
    else if (arg.startsWith('--dest-id=')) parsed.destId = arg.slice('--dest-id='.length);
    else if (arg === '--dest-name') { parsed.destName = nextValue(i, arg); i++; }
    else if (arg.startsWith('--dest-name=')) parsed.destName = arg.slice('--dest-name='.length);
    else if (arg === '--dest-path') { parsed.destPath = nextValue(i, arg); i++; }
    else if (arg.startsWith('--dest-path=')) parsed.destPath = arg.slice('--dest-path='.length);
    else if (arg === '--dest-icon') { parsed.destIcon = nextValue(i, arg); i++; }
    else if (arg.startsWith('--dest-icon=')) parsed.destIcon = arg.slice('--dest-icon='.length);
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
  '  --list-destinations        List configured local destinations',
  '  --add-destination          Add a custom local destination (requires --dest-name and --dest-path)',
  '  --update-destination <id>  Edit a destination label, path, or icon (with --dest-name / --dest-path / --dest-icon)',
  '  --remove-destination <id>  Safely remove a custom local destination',
  '  --reset-destination <id>   Reset a built-in destination to its default label, path, and icon',
  '    --dest-name <name>       Destination display name',
  '    --dest-path <path>       Absolute destination skills folder path (or ~/...)',
  '    --dest-id <id>           Optional explicit stable destination ID',
  '    --dest-icon <id|auto>    Optional local destination icon override (or "auto" to reset)',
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
  let configuredDestinations: Destination[] | undefined;
  let destinationMutation: DestinationMutationResult | undefined;
  let ok = true;

  if (args.addDestination) {
    if (!args.destName || !args.destPath) throw new Error('--add-destination requires --dest-name and --dest-path.');
    const icon = args.destIcon && args.destIcon !== 'auto' ? args.destIcon : undefined;
    destinationMutation = await service.addDestination({
      ...(args.destId ? { id: args.destId } : {}),
      name: args.destName,
      path: args.destPath,
      ...(icon ? { icon } : {}),
    });
    if (!destinationMutation.ok) ok = false;
  }

  if (args.updateDestinationId) {
    if (args.destName === undefined && args.destPath === undefined && args.destIcon === undefined) {
      throw new Error('--update-destination requires --dest-name, --dest-path, and/or --dest-icon.');
    }
    const icon = args.destIcon === undefined
      ? undefined
      : args.destIcon === 'auto' || args.destIcon === ''
        ? null
        : args.destIcon;
    destinationMutation = await service.updateDestination({
      id: args.updateDestinationId,
      ...(args.destName !== undefined ? { name: args.destName } : {}),
      ...(args.destPath !== undefined ? { path: args.destPath } : {}),
      ...(icon !== undefined ? { icon } : {}),
    });
    if (!destinationMutation.ok) ok = false;
  }

  if (args.resetDestinationId) {
    destinationMutation = await service.resetDestination(args.resetDestinationId);
    if (!destinationMutation.ok) ok = false;
  }

  if (args.removeDestinationId) {
    destinationMutation = await service.removeDestination(args.removeDestinationId);
    if (!destinationMutation.ok) ok = false;
  }

  if (args.listDestinations) {
    configuredDestinations = await service.destinations();
  }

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

  const payload = {
    ok,
    ...(configuredDestinations ? { destinations: configuredDestinations } : {}),
    ...(destinationMutation ? { destinationMutation } : {}),
    ...(config ? { config } : {}),
    ...(setup ? { setup } : {}),
    ...(sync ? { sync } : {}),
  };
  if (args.json) {
    return {
      exitCode: ok ? 0 : 1,
      text: JSON.stringify(payload, null, 2),
      config,
      setup,
      sync,
      configuredDestinations,
      destinationMutation,
    };
  }

  const lines: string[] = [];
  if (destinationMutation) {
    if (destinationMutation.destination) {
      lines.push(`Destination saved: ${destinationMutation.destination.id} (${destinationMutation.destination.name}) -> ${destinationMutation.destination.path}`);
    } else {
      lines.push(`Destination removed: ${args.removeDestinationId}`);
    }
    for (const issue of destinationMutation.issues) {
      lines.push(`  Issue: ${issue.path}: ${issue.message}`);
    }
  }
  if (configuredDestinations) {
    for (const dest of configuredDestinations) {
      lines.push(`${dest.id}\t${dest.name}\t${dest.path}${dest.builtIn ? '' : '\t(custom)'}`);
    }
  }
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
  return { exitCode: ok ? 0 : 1, text: lines.join('\n'), config, setup, sync, configuredDestinations, destinationMutation };
}
