/**
 * Behavior E2E tests for Skills Manager v0.2.0:
 * Windows compatibility, per-device Syncthing-safe bidirectional sync,
 * scheduled sync serialization, and safe headless CLI (--setup-existing, --sync-once).
 *
 * Pre-test failure list (written before test execution):
 * 1. Directory junctions / Windows readlink trailing backslash or drive-case mismatch breaking ownership/removal.
 * 2. Windows reserved names (CON/NUL/COM1) or trailing dots/spaces breaking cross-OS folder creation.
 * 3. Missing antigravity (~/.gemini/config/skills) destination or failing on existing 20-char hex skill IDs.
 * 4. Pointing sync at an unrelated non-empty directory or missing/unmounted directory or overlapping store/destination.
 * 5. Partial/in-flight Syncthing transfer importing corrupt/incomplete skill files.
 * 6. Malicious/escaping symlink inside a peer snapshot leaking outside skill directory.
 * 7. Concurrent content edits overwriting one machine or spamming duplicate conflict copies on repeat syncs.
 * 8. Unresolvable conflict state failing to converge after user edits the local skill to resolve it.
 * 9. Concurrent edit-vs-delete silently destroying edits in either direction.
 * 10. Remote deletion breaking another local skill that has a supporting symlink to the deleted skill.
 * 11. Accidentally missing local canonical folder propagating as a deletion tombstone to peers.
 * 12. Occupied local destination file being overwritten during sync pull or destination update.
 * 13. Local machine absolute paths leaking into shared state or POSIX execute/directory permissions being clobbered across syncs.
 * 14. OS/Syncthing junk files (.DS_Store, .stfolder, .stignore, .syncthing.*) breaking sync init or causing false diffs.
 * 15. Concurrent destination changes dropping one machine's addition instead of 3-way merging.
 * 16. Headless --setup-existing silently adopting/overwriting name conflicts, external skills, or unsafe skills.
 * 17. Scheduled sync racing with in-flight service mutations or overlapping another process via sync.lock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createSkillsService } from '../../src/main/service';
import { inside, pathKey, resolvePaths, samePath, skillFolderName } from '../../src/main/paths';
import { portableTreeHash, treeHash } from '../../src/main/discovery';
import { sameLinkTarget } from '../../src/main/files';
import { parseImportSource } from '../../src/main/import';
import { createSyncScheduler, getSyncStatus, isAutoSyncEnabled, runSyncOnce, withSyncLock, writeSyncConfig } from '../../src/main/sync';
import { runHeadless } from '../../src/main/headless';
import { hasDisplayPathSegment, isInsideDisplayPath, joinDisplayPath, validName } from '../../src/shared/validation';

const evidence = fileURLToPath(new URL('../../artifacts/quality/', import.meta.url));
async function record(name: string, result: unknown) {
  await fs.mkdir(evidence, { recursive: true });
  await fs.writeFile(path.join(evidence, name), JSON.stringify({ at: new Date().toISOString(), result }, null, 2));
}

async function seedSkill(folder: string, name: string, body = 'Default instructions', options?: { script?: string; mode?: number }) {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} description\n---\n${body}\n`);
  if (options?.script) {
    const scriptPath = path.join(folder, 'run.sh');
    await fs.writeFile(scriptPath, options.script, { mode: 0o755 });
    await fs.chmod(scriptPath, 0o755);
  }
  if (options?.mode) {
    await fs.chmod(folder, options.mode);
  }
}

test('bidirectional per-device sync across two isolated homes handles antigravity, 20-char hex IDs, permissions, 3-way destinations, and occupied files', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-e2e-')));
  const macHome = path.join(workspace, 'mac-home');
  const boxHome = path.join(workspace, 'blackbox-home');
  const sharedDir = path.join(workspace, 'shared-syncthing');
  try {
    await Promise.all([fs.mkdir(macHome, { recursive: true }), fs.mkdir(boxHome, { recursive: true }), fs.mkdir(sharedDir, { recursive: true })]);
    // Simulate a brand-new Syncthing folder with .stfolder and .stignore markers.
    await fs.mkdir(path.join(sharedDir, '.stfolder'));
    await fs.writeFile(path.join(sharedDir, '.stignore'), '*.tmp\n');

    const macPaths = resolvePaths(macHome);
    const boxPaths = resolvePaths(boxHome);
    const macService = createSkillsService(macPaths);
    const boxService = createSkillsService(boxPaths);

    // Seed Mac with an adopted 20-char hex skill ID using antigravity (~/.gemini/config/skills) + executable script + 0700 dir mode.
    const macCanonical = path.join(macPaths.skills, 'ag-helper');
    await seedSkill(macCanonical, 'ag-helper', 'Mac v1 body', { script: '#!/bin/sh\necho v1\n', mode: 0o700 });
    await fs.writeFile(path.join(macCanonical, '.DS_Store'), 'mac finder junk');
    await fs.mkdir(path.join(macHome, '.gemini', 'config', 'skills'), { recursive: true });
    await fs.symlink(macCanonical, path.join(macHome, '.gemini', 'config', 'skills', 'ag-helper'));
    await macService.recover();
    const adoptedMac = await macService.list();
    assert.equal(adoptedMac.length, 1);
    assert.equal(adoptedMac[0]!.id.length, 20);
    assert.deepEqual(adoptedMac[0]!.destinations, ['antigravity']);

    // Add a second skill on Mac via Setup with local replaced source path and agents + claude destinations.
    const macSource = path.join(macHome, '.agents', 'skills', 'review-code');
    await seedSkill(macSource, 'review-code', 'Shared review v1');
    const macPreview = await macService.setupPreview();
    const macApplied = await macService.setupApply({
      previewId: macPreview.previewId,
      skillIds: macPreview.skills.map(s => s.id),
      destinations: ['claude'],
    });
    assert.equal(macApplied.ok, true, JSON.stringify(macApplied.issues));

    // Seed Blackbox with an unrelated file occupying ~/.claude/skills/review-code AND its own existing skill.
    await fs.mkdir(path.join(boxHome, '.claude', 'skills'), { recursive: true });
    const occupiedFile = path.join(boxHome, '.claude', 'skills', 'review-code');
    await fs.writeFile(occupiedFile, 'UNRELATED LOCAL FILE - DO NOT OVERWRITE');
    await seedSkill(path.join(boxHome, '.codex', 'skills', 'box-only'), 'box-only', 'Blackbox native skill');

    // Run headless --configure-sync + --setup-existing on Blackbox (dry-run first, then apply).
    const drySetup = await runHeadless(['--setup-existing', '--dry-run', '--json', '--home', boxHome]);
    assert.equal(drySetup.exitCode, 0);
    assert.equal(drySetup.setup?.adopted.length, 1);
    assert.equal((await boxService.list()).length, 0);

    const cfgMac = await runHeadless(['--configure-sync', '--sync-dir', sharedDir, '--device-id', 'macbook', '--interval', '30', '--home', macHome]);
    assert.equal(cfgMac.exitCode, 0);
    const cfgBox = await runHeadless(['--configure-sync', '--sync-dir', sharedDir, '--device-id', 'blackbox', '--interval', '30', '--home', boxHome]);
    assert.equal(cfgBox.exitCode, 0);

    const boxSetup = await runHeadless(['--setup-existing', '--json', '--home', boxHome]);
    assert.equal(boxSetup.exitCode, 0, boxSetup.text);
    assert.equal(boxSetup.setup?.adopted.length, 1);

    // 1. Mac syncs first -> publishes devices/macbook/state.json & snapshots.
    const macSync1 = await runSyncOnce(macService);
    assert.equal(macSync1.ok, true, JSON.stringify(macSync1.issues));
    assert.deepEqual(macSync1.pushed.sort(), ['ag-helper', 'review-code']);

    // Verify per-device storage & zero local path leakage & zero .DS_Store in shared snapshot.
    const sharedTop = (await fs.readdir(sharedDir)).sort();
    assert.ok(sharedTop.includes('devices'));
    assert.equal(sharedTop.includes('index.json'), false);
    const macDeviceStateRaw = await fs.readFile(path.join(sharedDir, 'devices', 'macbook', 'state.json'), 'utf8');
    assert.equal(macDeviceStateRaw.includes(macHome), false, 'Local home paths must never leak into shared sync state');
    const macDeviceState = JSON.parse(macDeviceStateRaw);
    const agHash = macDeviceState.skills['ag-helper'].portableHash;
    await assert.rejects(fs.lstat(path.join(sharedDir, 'devices', 'macbook', 'skills', 'ag-helper', agHash, '.DS_Store')), { code: 'ENOENT' });

    // 2. Blackbox syncs -> pulls ag-helper (linking antigravity!) & review-code (preserving occupied ~/.claude/skills/review-code!), pushes box-only.
    const boxSync1 = await runSyncOnce(boxService);
    assert.equal(boxSync1.ok, false, 'Occupied claude destination should report an issue without overwriting');
    assert.equal(await fs.readFile(occupiedFile, 'utf8'), 'UNRELATED LOCAL FILE - DO NOT OVERWRITE');
    assert.ok(boxSync1.issues.some(issue => issue.path === occupiedFile));
    assert.deepEqual(boxSync1.pulled.sort(), ['ag-helper', 'review-code']);
    assert.deepEqual(boxSync1.pushed, ['box-only']);
    assert.equal((await fs.lstat(path.join(boxHome, '.gemini', 'config', 'skills', 'ag-helper'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(boxHome, '.agents', 'skills', 'review-code'))).isSymbolicLink(), true);
    assert.equal((await fs.stat(path.join(boxPaths.skills, 'ag-helper', 'run.sh'))).mode & 0o777, 0o755);

    // 3. Mac syncs -> pulls box-only.
    const macSync2 = await runSyncOnce(macService);
    assert.equal(macSync2.ok, true, JSON.stringify(macSync2.issues));
    assert.deepEqual(macSync2.pulled, ['box-only']);
    assert.equal((await fs.lstat(path.join(macHome, '.codex', 'skills', 'box-only'))).isSymbolicLink(), true);

    // Clear unrelated file on Blackbox and verify next sync links cleanly.
    await fs.unlink(occupiedFile);

    // 4. Independent concurrent changes: Blackbox edits ag-helper content directly on disk (unaccepted) while Mac changes ag-helper destinations!
    const boxAg = (await boxService.list()).find(s => s.linkName === 'ag-helper')!;
    const macAg = (await macService.list()).find(s => s.linkName === 'ag-helper')!;
    await fs.writeFile(path.join(boxAg.canonicalPath, 'SKILL.md'), '---\nname: ag-helper\ndescription: ag-helper description\n---\nBlackbox edited body v2\n');
    await fs.writeFile(path.join(boxAg.canonicalPath, 'run.sh'), '#!/bin/sh\necho v2\n');
    assert.equal((await macService.setDestinations(macAg.id, ['antigravity', 'pi'])).ok, true);

    // Both sync -> content change from Blackbox and destination change from Mac merge cleanly with ZERO conflicts!
    const boxSync2 = await runSyncOnce(boxService);
    assert.equal(boxSync2.ok, true, JSON.stringify(boxSync2.issues));
    assert.deepEqual(boxSync2.conflicts, []);
    const macSync3 = await runSyncOnce(macService);
    assert.equal(macSync3.ok, true, JSON.stringify(macSync3.issues));
    assert.deepEqual(macSync3.conflicts, []);
    assert.match(await fs.readFile(path.join(macAg.canonicalPath, 'SKILL.md'), 'utf8'), /Blackbox edited body v2/);
    // Verify Mac preserved its 0700 directory mode and 0755 execute mode on run.sh!
    assert.equal((await fs.stat(macAg.canonicalPath)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(path.join(macAg.canonicalPath, 'run.sh'))).mode & 0o777, 0o755);
    // Verify Mac kept its local sources on review-code intact.
    const macReview = (await macService.list()).find(s => s.linkName === 'review-code')!;
    assert.ok(macReview.sources.some(src => src.path === macSource && src.replaced));

    const boxSync3 = await runSyncOnce(boxService);
    assert.equal(boxSync3.ok, true, JSON.stringify(boxSync3.issues));
    assert.deepEqual((await boxService.list()).find(s => s.linkName === 'ag-helper')?.destinations.sort(), ['antigravity', 'pi']);

    // 5. Concurrent destination edits on review-code: Mac adds 'pi', Blackbox adds 'opencode' -> 3-way merge produces both!
    const boxReview = (await boxService.list()).find(s => s.linkName === 'review-code')!;
    assert.equal((await macService.setDestinations(macReview.id, ['agents', 'claude', 'pi'])).ok, true);
    assert.equal((await boxService.setDestinations(boxReview.id, ['agents', 'claude', 'opencode'])).ok, true);
    await runSyncOnce(macService);
    await runSyncOnce(boxService);
    await runSyncOnce(macService);
    const macFinalDests = (await macService.list()).find(s => s.linkName === 'review-code')!.destinations.sort();
    const boxFinalDests = (await boxService.list()).find(s => s.linkName === 'review-code')!.destinations.sort();
    assert.deepEqual(macFinalDests, ['agents', 'claude', 'opencode', 'pi']);
    assert.deepEqual(boxFinalDests, ['agents', 'claude', 'opencode', 'pi']);

    // 6. Disable propagates cleanly.
    assert.equal((await macService.disable(macReview.id)).ok, true);
    await runSyncOnce(macService);
    await runSyncOnce(boxService);
    const boxDisabled = (await boxService.list()).find(s => s.linkName === 'review-code')!;
    assert.equal(boxDisabled.enabled, false);
    assert.deepEqual(boxDisabled.linkedDestinations, []);

    await record('sync-bidirectional-results.json', {
      ok: true,
      macHexIdPreserved: adoptedMac[0]!.id,
      antigravitySynced: true,
      occupiedUnrelatedFilePreserved: true,
      localPathsExcludedFromShared: true,
      macModesPreserved: { dir: '0700', script: '0755' },
      threeWayMergedDestinations: macFinalDests,
      disabledPropagated: true,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('sync handles concurrent content conflicts without spam, converges on resolution, and protects edit-vs-delete and supporting links', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-conflicts-')));
  const macHome = path.join(workspace, 'mac-home');
  const boxHome = path.join(workspace, 'box-home');
  const sharedDir = path.join(workspace, 'shared');
  try {
    await Promise.all([fs.mkdir(macHome), fs.mkdir(boxHome), fs.mkdir(sharedDir)]);
    const macPaths = resolvePaths(macHome);
    const boxPaths = resolvePaths(boxHome);
    const macService = createSkillsService(macPaths);
    const boxService = createSkillsService(boxPaths);
    await writeSyncConfig(macPaths, { enabled: true, directory: sharedDir, deviceId: 'mac' });
    await writeSyncConfig(boxPaths, { enabled: true, directory: sharedDir, deviceId: 'box' });

    // Seed 6 skills on Mac and sync to Blackbox so both share baseline v1.
    for (const name of ['conflict-skill', 'del-vs-edit', 'edit-vs-del', 'clean-delete', 'dep-delete', 'missing-local']) {
      await seedSkill(path.join(macHome, '.agents', 'skills', name), name, `Baseline v1 for ${name}`);
    }
    const preview = await macService.setupPreview();
    assert.equal((await macService.setupApply({ previewId: preview.previewId, skillIds: preview.skills.map(s => s.id), destinations: [] })).ok, true);
    assert.equal((await runSyncOnce(macService)).ok, true);
    assert.equal((await runSyncOnce(boxService)).ok, true);
    assert.equal((await boxService.list()).length, 6);

    // 1. Concurrent content edits on conflict-skill while offline.
    const macConflict = (await macService.list()).find(s => s.linkName === 'conflict-skill')!;
    const boxConflict = (await boxService.list()).find(s => s.linkName === 'conflict-skill')!;
    await fs.writeFile(path.join(macConflict.canonicalPath, 'SKILL.md'), '---\nname: conflict-skill\n---\nMac concurrent edit\n');
    await fs.writeFile(path.join(boxConflict.canonicalPath, 'SKILL.md'), '---\nname: conflict-skill\n---\nBox concurrent edit\n');

    // Sync both while still concurrent (each writes its own device folder without Syncthing file conflict).
    await runSyncOnce(macService);
    const boxFirst = await runSyncOnce(boxService);
    assert.equal(boxFirst.ok, true);
    assert.equal(boxFirst.conflicts.length, 1);
    assert.equal(boxFirst.conflicts[0]!.kind, 'content');
    const conflictCopyName = boxFirst.conflicts[0]!.conflictCopyName!;
    assert.match(conflictCopyName, /^conflict-skill-conflict-[a-f0-9]{8}$/);
    // Box's own copy stays untouched; remote copy is saved disabled with no links.
    assert.match(await fs.readFile(path.join(boxConflict.canonicalPath, 'SKILL.md'), 'utf8'), /Box concurrent edit/);
    const boxSkillsAfterConflict = await boxService.list();
    const copySkill = boxSkillsAfterConflict.find(s => s.linkName === conflictCopyName)!;
    assert.ok(copySkill);
    assert.equal(copySkill.enabled, false);
    assert.deepEqual(copySkill.destinations, []);
    assert.match(await fs.readFile(path.join(copySkill.canonicalPath, 'SKILL.md'), 'utf8'), /Mac concurrent edit/);

    // Repeat sync 2 more times on Box: must NOT create duplicate conflict copies!
    const boxRepeat1 = await runSyncOnce(boxService);
    const boxRepeat2 = await runSyncOnce(boxService);
    assert.equal(boxRepeat1.conflicts.length, 1);
    assert.equal(boxRepeat2.conflicts.length, 1);
    assert.equal((await boxService.list()).filter(s => s.linkName.startsWith('conflict-skill-conflict-')).length, 1);

    // Resolve conflict on Box by editing conflict-skill to merged v3 and deleting conflict copy.
    await fs.writeFile(path.join(boxConflict.canonicalPath, 'SKILL.md'), '---\nname: conflict-skill\n---\nMerged resolution v3\n');
    assert.equal((await boxService.delete(copySkill.id)).ok, true);
    const boxResolved = await runSyncOnce(boxService);
    assert.equal(boxResolved.ok, true);
    assert.deepEqual(boxResolved.conflicts, []);
    const macConverged = await runSyncOnce(macService);
    assert.equal(macConverged.ok, true);
    assert.deepEqual(macConverged.conflicts, []);
    assert.match(await fs.readFile(path.join(macConflict.canonicalPath, 'SKILL.md'), 'utf8'), /Merged resolution v3/);

    // 2. Edit-vs-delete conflicts in both directions.
    const macDelEdit = (await macService.list()).find(s => s.linkName === 'del-vs-edit')!;
    const boxDelEdit = (await boxService.list()).find(s => s.linkName === 'del-vs-edit')!;
    assert.equal((await macService.delete(macDelEdit.id)).ok, true);
    await fs.writeFile(path.join(boxDelEdit.canonicalPath, 'SKILL.md'), '---\nname: del-vs-edit\n---\nBox edited while Mac deleted\n');

    const macEditDel = (await macService.list()).find(s => s.linkName === 'edit-vs-del')!;
    const boxEditDel = (await boxService.list()).find(s => s.linkName === 'edit-vs-del')!;
    await fs.writeFile(path.join(macEditDel.canonicalPath, 'SKILL.md'), '---\nname: edit-vs-del\n---\nMac edited while Box deleted\n');
    assert.equal((await boxService.delete(boxEditDel.id)).ok, true);

    // 3. Clean delete & supporting-link protected delete.
    const macCleanDel = (await macService.list()).find(s => s.linkName === 'clean-delete')!;
    const macDepDel = (await macService.list()).find(s => s.linkName === 'dep-delete')!;
    const boxDepDel = (await boxService.list()).find(s => s.linkName === 'dep-delete')!;
    assert.equal((await macService.delete(macCleanDel.id)).ok, true);
    assert.equal((await macService.delete(macDepDel.id)).ok, true);
    const localConsumer = path.join(boxHome, '.claude', 'skills', 'local-consumer');
    await seedSkill(localConsumer, 'local-consumer', 'Uses dep-delete');
    await fs.symlink(boxDepDel.canonicalPath, path.join(localConsumer, 'dep-link'));

    // 4. Accidentally deleted canonical folder on Mac (missing on disk, still in catalog) must NOT delete Box's copy!
    const macMissing = (await macService.list()).find(s => s.linkName === 'missing-local')!;
    await fs.rm(macMissing.canonicalPath, { recursive: true });

    const macRound = await runSyncOnce(macService);
    assert.ok(macRound.issues.some(issue => issue.message.includes('missing-local')));
    const boxRound = await runSyncOnce(boxService);

    // Verify clean-delete was removed on Box.
    assert.equal((await boxService.list()).some(s => s.linkName === 'clean-delete'), false);
    await assert.rejects(fs.lstat(path.join(boxHome, '.agents', 'skills', 'clean-delete')), { code: 'ENOENT' });

    // Verify dep-delete was PROTECTED on Box because of supporting symlink.
    assert.equal((await boxService.list()).some(s => s.linkName === 'dep-delete'), true);
    assert.ok(boxRound.issues.some(issue => issue.message.includes('dep-delete')));

    // Verify missing-local was NOT deleted on Box.
    assert.equal((await boxService.list()).some(s => s.linkName === 'missing-local'), true);

    // Verify del-vs-edit edits were kept on Box and restored disabled on Mac.
    assert.match(await fs.readFile(path.join(boxDelEdit.canonicalPath, 'SKILL.md'), 'utf8'), /Box edited while Mac deleted/);
    assert.ok(boxRound.conflicts.some(c => c.key === 'del-vs-edit' && c.kind === 'delete-edit'));
    // Verify edit-vs-del edits were restored disabled on Box.
    const boxRestoredEditDel = (await boxService.list()).find(s => s.linkName === 'edit-vs-del')!;
    assert.ok(boxRestoredEditDel);
    assert.equal(boxRestoredEditDel.enabled, false);
    assert.match(await fs.readFile(path.join(boxRestoredEditDel.canonicalPath, 'SKILL.md'), 'utf8'), /Mac edited while Box deleted/);
    assert.ok(boxRound.conflicts.some(c => c.key === 'edit-vs-del' && c.kind === 'edit-delete'));

    // Mac syncs again and gets del-vs-edit restored disabled too (zero lost edits!).
    const macAfter = await runSyncOnce(macService);
    const macRestoredDelEdit = (await macService.list()).find(s => s.linkName === 'del-vs-edit')!;
    assert.ok(macRestoredDelEdit);
    assert.equal(macRestoredDelEdit.enabled, false);
    assert.match(await fs.readFile(path.join(macRestoredDelEdit.canonicalPath, 'SKILL.md'), 'utf8'), /Box edited while Mac deleted/);

    await record('sync-conflicts-results.json', {
      ok: true,
      conflictCopyName,
      noDuplicateConflictSpam: true,
      convergedAfterResolution: true,
      cleanDeletePropagated: true,
      supportingLinkProtected: true,
      missingLocalDidNotTombstone: true,
      editVsDeletePreservedBothDirections: macAfter.conflicts.length >= 1,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('sync rejects unrelated/missing/overlapping directories, skips incomplete Syncthing transfers, and blocks escaping peer symlinks', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-safety-')));
  const home = path.join(workspace, 'home');
  const unrelatedDir = path.join(workspace, 'documents');
  const sharedDir = path.join(workspace, 'shared');
  try {
    await Promise.all([fs.mkdir(home), fs.mkdir(unrelatedDir), fs.mkdir(sharedDir)]);
    await fs.writeFile(path.join(unrelatedDir, 'taxes.pdf'), 'keep unrelated');
    const paths = resolvePaths(home);
    const service = createSkillsService(paths);

    // 1. Unrelated non-empty directory rejected without touching files.
    const badUnrelated = await runSyncOnce(service, { directoryOverride: unrelatedDir, force: true });
    assert.equal(badUnrelated.ok, false);
    assert.match(badUnrelated.issues[0]!.message, /unrelated files/i);
    assert.equal(await fs.readFile(path.join(unrelatedDir, 'taxes.pdf'), 'utf8'), 'keep unrelated');
    await assert.rejects(fs.lstat(path.join(unrelatedDir, 'devices')), { code: 'ENOENT' });

    // 2. Missing directory rejected without creating it.
    const missingDir = path.join(workspace, 'unmounted-sshfs');
    const badMissing = await runSyncOnce(service, { directoryOverride: missingDir, force: true });
    assert.equal(badMissing.ok, false);
    assert.match(badMissing.issues[0]!.message, /does not exist/i);
    await assert.rejects(fs.lstat(missingDir), { code: 'ENOENT' });

    // 3. Overlapping store or destination rejected.
    await assert.rejects(writeSyncConfig(paths, { enabled: true, directory: paths.store }), /cannot overlap/i);
    await assert.rejects(writeSyncConfig(paths, { enabled: true, directory: path.join(home, '.claude', 'skills') }), /cannot overlap/i);

    // 4. Incomplete Syncthing transfer (peer state.json references hash H, but files are half-written) is skipped safely, then succeeds once complete!
    const peerSnapshot = path.join(sharedDir, 'devices', 'peer-1', 'skills', 'incoming');
    const completeFixture = path.join(workspace, 'complete-fixture');
    await seedSkill(completeFixture, 'incoming', 'Complete body');
    const { hash: expectedHash } = await portableTreeHash(completeFixture);
    const targetSnapshot = path.join(peerSnapshot, expectedHash);
    await fs.mkdir(targetSnapshot, { recursive: true });
    await fs.writeFile(path.join(targetSnapshot, 'SKILL.md'), 'partial truncated bytes...');
    await fs.mkdir(path.join(sharedDir, 'devices', 'peer-1'), { recursive: true });
    await fs.writeFile(path.join(sharedDir, 'devices', 'peer-1', 'state.json'), JSON.stringify({
      version: 1,
      app: 'skills-manager',
      deviceId: 'peer-1',
      updatedAt: new Date().toISOString(),
      skills: {
        incoming: {
          key: 'incoming',
          name: 'incoming',
          linkName: 'incoming',
          description: 'Incoming skill',
          enabled: true,
          destinations: ['agents'],
          portableHash: expectedHash,
          executableFiles: [],
          deleted: false,
          contentClock: { 'peer-1': 1 },
          metaClock: { 'peer-1': 1 },
          updatedAt: new Date().toISOString(),
        },
      },
    }));

    const partialSync = await runSyncOnce(service, { directoryOverride: sharedDir, force: true });
    assert.equal(partialSync.ok, true);
    assert.deepEqual(partialSync.pulled, []);
    assert.deepEqual(await service.list(), []);

    // Finish Syncthing transfer -> now sync pulls cleanly!
    await fs.cp(completeFixture, targetSnapshot, { recursive: true, force: true });
    const completeSync = await runSyncOnce(service, { directoryOverride: sharedDir, force: true });
    assert.equal(completeSync.ok, true, JSON.stringify(completeSync.issues));
    assert.deepEqual(completeSync.pulled, ['incoming']);
    assert.equal((await service.list()).length, 1);

    // 5. Malicious peer snapshot with escaping symlink is rejected (portableTreeHash fails -> never pulled!).
    const evilHash = createHash('sha256').update('fake').digest('hex');
    const evilSnapshot = path.join(sharedDir, 'devices', 'peer-1', 'skills', 'evil', evilHash);
    await fs.mkdir(evilSnapshot, { recursive: true });
    await fs.writeFile(path.join(evilSnapshot, 'SKILL.md'), '---\nname: evil\n---\nBad\n');
    await fs.symlink('/etc/passwd', path.join(evilSnapshot, 'leak'));
    const peerState = JSON.parse(await fs.readFile(path.join(sharedDir, 'devices', 'peer-1', 'state.json'), 'utf8'));
    peerState.skills.evil = {
      key: 'evil',
      name: 'evil',
      linkName: 'evil',
      description: 'Evil',
      enabled: true,
      destinations: ['agents'],
      portableHash: evilHash,
      executableFiles: [],
      deleted: false,
      contentClock: { 'peer-1': 1 },
      metaClock: { 'peer-1': 1 },
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(sharedDir, 'devices', 'peer-1', 'state.json'), JSON.stringify(peerState));
    const afterEvil = await runSyncOnce(service, { directoryOverride: sharedDir, force: true });
    assert.equal((await service.list()).some(s => s.linkName === 'evil'), false);
    assert.equal(afterEvil.pulled.includes('evil'), false);

    await record('sync-safety-results.json', {
      ok: true,
      unrelatedDirBlocked: true,
      missingDirBlocked: true,
      overlappingDirBlocked: true,
      partialTransferSkippedThenPulled: true,
      escapingPeerSymlinkBlocked: true,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('headless --setup-existing safely skips conflicts/external/unsafe skills and scheduled sync serializes with operations and lockfile', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-headless-')));
  const home = path.join(workspace, 'blackbox');
  const sharedDir = path.join(workspace, 'shared');
  const externalCache = path.join(workspace, 'ext', '.cache', 'ext-skill');
  try {
    await Promise.all([fs.mkdir(home), fs.mkdir(sharedDir), fs.mkdir(externalCache, { recursive: true })]);
    // 1. Clean skill + identical duplicate across agents & claude + antigravity skill.
    await seedSkill(path.join(home, '.agents', 'skills', 'clean-one'), 'clean-one', 'Identical copy');
    await seedSkill(path.join(home, '.claude', 'skills', 'clean-one-dup'), 'clean-one', 'Identical copy');
    await seedSkill(path.join(home, '.gemini', 'config', 'skills', 'ag-skill'), 'ag-skill', 'Antigravity skill');
    // 2. Name conflict (different content).
    await seedSkill(path.join(home, '.agents', 'skills', 'clash'), 'clash', 'Version A');
    await seedSkill(path.join(home, '.claude', 'skills', 'clash'), 'clash', 'Version B');
    // 3. External skill (.cache).
    await seedSkill(externalCache, 'ext-skill', 'External');
    await fs.symlink(externalCache, path.join(home, '.agents', 'skills', 'ext-skill'));
    // 4. Unsafe skill (escaping symlink).
    await seedSkill(path.join(home, '.agents', 'skills', 'unsafe-skill'), 'unsafe-skill', 'Unsafe');
    await fs.symlink('/etc/passwd', path.join(home, '.agents', 'skills', 'unsafe-skill', 'escape'));

    // Run combined --configure-sync --setup-existing --sync-once headlessly!
    const run = await runHeadless([
      '--configure-sync',
      '--sync-dir', sharedDir,
      '--device-id', 'blackbox',
      '--setup-existing',
      '--sync-once',
      '--json',
      '--home', home,
    ]);
    assert.equal(run.exitCode, 0, run.text);
    assert.equal(run.setup?.adopted.length, 2);
    assert.equal(run.setup?.skippedConflicts.length, 1);
    assert.equal(run.setup?.skippedExternal, 1);
    assert.ok((run.setup?.skippedIssues.length ?? 0) >= 1);
    assert.deepEqual(run.sync?.pushed.sort(), ['ag-skill', 'clean-one']);

    // Verify conflicted, external, and unsafe entries were left completely untouched!
    assert.equal((await fs.lstat(path.join(home, '.agents', 'skills', 'clash'))).isDirectory(), true);
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'clash'))).isDirectory(), true);
    assert.equal((await fs.lstat(path.join(home, '.agents', 'skills', 'unsafe-skill'))).isDirectory(), true);
    assert.equal(await fs.readlink(path.join(home, '.agents', 'skills', 'ext-skill')), externalCache);
    // Clean duplicates were consolidated into symlinks.
    assert.equal((await fs.lstat(path.join(home, '.agents', 'skills', 'clean-one'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'clean-one-dup'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(home, '.gemini', 'config', 'skills', 'ag-skill'))).isSymbolicLink(), true);

    // Test serialization: concurrent sync + disable/enable operations never race or corrupt catalog.
    const paths = resolvePaths(home);
    const service = createSkillsService(paths);
    const skill = (await service.list()).find(s => s.linkName === 'ag-skill')!;
    const [r1, r2, r3, r4] = await Promise.all([
      service.disable(skill.id),
      runSyncOnce(service),
      service.enable(skill.id),
      runSyncOnce(service),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r3.ok, true);
    assert.equal(r4.ok, true);
    assert.equal((await service.list()).find(s => s.id === skill.id)?.enabled, true);

    // Test stale lock recovery & scheduler clean start/stop.
    await fs.writeFile(paths.syncLock, JSON.stringify({ pid: 999999, host: os.hostname(), token: 'stale', createdAt: Date.now() - 10 * 60 * 1000 }));
    let lockEntered = false;
    await withSyncLock(paths, async () => { lockEntered = true; });
    assert.equal(lockEntered, true);
    await assert.rejects(fs.lstat(paths.syncLock), { code: 'ENOENT' });

    const scheduler = createSyncScheduler(paths, () => runSyncOnce(service));
    scheduler.start();
    scheduler.reschedule();
    await scheduler.stop();

    const status = await getSyncStatus(paths);
    assert.equal(status.config.enabled, true);
    assert.equal(status.config.directory, sharedDir);
    assert.ok(status.lastSyncAt);

    await record('headless-and-serialization-results.json', {
      ok: true,
      adopted: run.setup?.adopted,
      skippedConflicts: run.setup?.skippedConflicts.length,
      skippedExternal: run.setup?.skippedExternal,
      pushed: run.sync?.pushed,
      concurrentSerializedOperationsPassed: true,
      staleLockRecovered: true,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('Windows path semantics, reserved names, junction target normalization, and cross-platform display helpers work reliably', async () => {
  // USERPROFILE fallback when HOME is unset.
  const winPaths = resolvePaths(undefined, { USERPROFILE: '/tmp/fake-win-user' });
  assert.equal(winPaths.home, path.resolve('/tmp/fake-win-user'));
  assert.ok(winPaths.destinations.some(d => d.id === 'antigravity' && d.path.endsWith(path.join('.gemini', 'config', 'skills'))));

  // Reserved Windows filenames and trailing dots/spaces rejected.
  for (const bad of ['CON', 'nul', 'AUX.txt', 'COM1', 'LPT9', 'trailing.', 'trailing ']) {
    assert.equal(validName(bad), false, `Expected ${bad} to be rejected`);
  }
  assert.equal(validName('catalog.json'), true);
  assert.equal(validName('my_skill-2'), true);
  assert.equal(skillFolderName('CON'), 'con-skill');
  assert.equal(skillFolderName('My Skill...'), 'my-skill');

  // Windows pathKey, samePath, inside, and junction readlink normalization.
  assert.equal(pathKey('C:\\Users\\Seb\\Skills\\', 'win32'), pathKey('c:\\users\\seb\\skills', 'win32'));
  assert.equal(samePath('C:\\Users\\Seb\\Skills', 'c:\\users\\seb\\skills\\', 'win32'), true);
  assert.equal(sameLinkTarget('\\\\?\\C:\\Users\\Seb\\.skills-manager\\skills\\foo\\', 'C:\\Users\\Seb\\.skills-manager\\skills\\foo', 'win32'), true);
  assert.equal(inside('/tmp/root', '/tmp/root/sub', 'darwin'), true);
  assert.equal(inside('/tmp/root', '/tmp/other', 'darwin'), false);

  // Renderer display helpers with both Windows and POSIX separators.
  assert.equal(isInsideDisplayPath('C:\\Users\\Seb\\.agents\\skills', 'c:\\users\\seb\\.agents\\skills\\foo'), true);
  assert.equal(joinDisplayPath('C:\\Users\\Seb\\.skills-manager\\skills', 'foo'), 'C:\\Users\\Seb\\.skills-manager\\skills\\foo');
  assert.equal(joinDisplayPath('/Users/seb/.skills-manager/skills', 'foo'), '/Users/seb/.skills-manager/skills/foo');
  assert.equal(hasDisplayPathSegment('C:\\Users\\Seb\\.codex\\skills\\foo', '.codex/skills'), true);

  // parseImportSource handles Windows local paths and ~/ or ~\ paths.
  const winLocal = parseImportSource('C:\\Users\\seb\\my-skill');
  assert.equal(winLocal.localPath, 'C:\\Users\\seb\\my-skill');
  const winCmd = parseImportSource('skills add "C:\\Users\\seb\\repo" --skill alpha');
  assert.deepEqual(winCmd.skills, ['alpha']);
  assert.ok(winCmd.localPath);

  await record('windows-compatibility-results.json', {
    ok: true,
    userprofileFallback: true,
    antigravityDestinationIncluded: true,
    reservedNamesBlocked: true,
    junctionTargetNormalized: true,
    windowsDisplayAndImportPathsPassed: true,
  });
});

test('sync preserves exact enabled state with zero destinations across peers and converges without drift', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-zerodest-')));
  const macHome = path.join(workspace, 'mac-home');
  const winHome = path.join(workspace, 'win-home');
  const sharedDir = path.join(workspace, 'shared');
  try {
    await Promise.all([fs.mkdir(macHome), fs.mkdir(winHome), fs.mkdir(sharedDir)]);
    const macPaths = resolvePaths(macHome);
    const winPaths = resolvePaths(winHome);
    const macService = createSkillsService(macPaths);
    const winService = createSkillsService(winPaths);
    await writeSyncConfig(macPaths, { enabled: true, directory: sharedDir, deviceId: 'mac' });
    await writeSyncConfig(winPaths, { enabled: true, directory: sharedDir, deviceId: 'win' });

    // Real adopted Mac skill with enabled=true and zero destinations (canonical folder exists, no links).
    await seedSkill(path.join(macPaths.skills, 'zero-dest-enabled'), 'zero-dest-enabled', 'Enabled without destinations');
    await seedSkill(path.join(macPaths.skills, 'zero-dest-disabled'), 'zero-dest-disabled', 'Disabled without destinations');
    await seedSkill(path.join(macPaths.skills, 'linked-skill'), 'linked-skill', 'Initially linked');
    await fs.mkdir(path.join(macHome, '.agents', 'skills'), { recursive: true });
    await fs.symlink(path.join(macPaths.skills, 'linked-skill'), path.join(macHome, '.agents', 'skills', 'linked-skill'));
    await macService.recover();

    const macInitial = await macService.list();
    const zeroEnabledMac = macInitial.find(s => s.linkName === 'zero-dest-enabled')!;
    const zeroDisabledMac = macInitial.find(s => s.linkName === 'zero-dest-disabled')!;
    assert.equal(zeroEnabledMac.enabled, true);
    assert.deepEqual(zeroEnabledMac.destinations, []);
    assert.deepEqual(zeroEnabledMac.issues, []);
    assert.equal((await macService.disable(zeroDisabledMac.id)).ok, true);

    // Sync Mac -> Win: exact enabled state must be preserved for both zero-destination skills.
    assert.equal((await runSyncOnce(macService)).ok, true);
    const winPull = await runSyncOnce(winService);
    assert.equal(winPull.ok, true, JSON.stringify(winPull.issues));
    assert.deepEqual(winPull.pulled.sort(), ['linked-skill', 'zero-dest-disabled', 'zero-dest-enabled']);

    const winSkills = await winService.list();
    const zeroEnabledWin = winSkills.find(s => s.linkName === 'zero-dest-enabled')!;
    const zeroDisabledWin = winSkills.find(s => s.linkName === 'zero-dest-disabled')!;
    const linkedWin = winSkills.find(s => s.linkName === 'linked-skill')!;
    assert.equal(zeroEnabledWin.enabled, true);
    assert.deepEqual(zeroEnabledWin.destinations, []);
    assert.deepEqual(zeroEnabledWin.linkedDestinations, []);
    assert.deepEqual(zeroEnabledWin.issues, []);
    assert.equal(zeroDisabledWin.enabled, false);
    assert.deepEqual(zeroDisabledWin.destinations, []);
    assert.equal(linkedWin.enabled, true);
    assert.deepEqual(linkedWin.linkedDestinations, ['agents']);

    // Repeat syncs in both directions must be completely idle with zero drift.
    const macIdle = await runSyncOnce(macService);
    assert.equal(macIdle.ok, true);
    assert.equal(macIdle.changed, false);
    assert.deepEqual(macIdle.updatedMetadata, []);
    const winIdle = await runSyncOnce(winService);
    assert.equal(winIdle.ok, true);
    assert.equal(winIdle.changed, false);
    assert.deepEqual(winIdle.updatedMetadata, []);
    assert.equal((await macService.list()).find(s => s.linkName === 'zero-dest-enabled')?.enabled, true);
    assert.equal((await winService.list()).find(s => s.linkName === 'zero-dest-enabled')?.enabled, true);

    // Clearing destinations on Mac while keeping enabled=true removes Win's old link while preserving enabled=true.
    const macCatalog = JSON.parse(await fs.readFile(macPaths.catalog, 'utf8'));
    const macLinkedEntry = macCatalog.find((s: { linkName: string }) => s.linkName === 'linked-skill');
    macLinkedEntry.destinations = [];
    macLinkedEntry.enabled = true;
    await fs.writeFile(macPaths.catalog, JSON.stringify(macCatalog, null, 2));
    assert.equal((await runSyncOnce(macService)).ok, true);
    const winCleared = await runSyncOnce(winService);
    assert.equal(winCleared.ok, true, JSON.stringify(winCleared.issues));
    const winLinkedAfter = (await winService.list()).find(s => s.linkName === 'linked-skill')!;
    assert.equal(winLinkedAfter.enabled, true);
    assert.deepEqual(winLinkedAfter.destinations, []);
    await assert.rejects(fs.lstat(path.join(winHome, '.agents', 'skills', 'linked-skill')), { code: 'ENOENT' });

    // Explicit disable of zero-dest-enabled on Mac propagates enabled=false cleanly to Win.
    assert.equal((await macService.disable(zeroEnabledMac.id)).ok, true);
    assert.equal((await runSyncOnce(macService)).ok, true);
    assert.equal((await runSyncOnce(winService)).ok, true);
    assert.equal((await winService.list()).find(s => s.linkName === 'zero-dest-enabled')?.enabled, false);

    await record('sync-zero-dest-enabled-results.json', {
      ok: true,
      zeroDestEnabledPreservedOnPull: true,
      noDriftOnRepeatSyncs: true,
      clearedDestsRemovedOldLinkAndKeptEnabled: true,
      explicitDisablePropagated: true,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('sync rejects mismatched peer deviceId directories, symlinked snapshot ancestors escaping share, and malformed peer keys', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-containment-')));
  const home = path.join(workspace, 'home');
  const sharedDir = path.join(workspace, 'shared');
  const outsideDir = path.join(workspace, 'outside-secret');
  try {
    await Promise.all([fs.mkdir(home), fs.mkdir(sharedDir), fs.mkdir(outsideDir)]);
    const paths = resolvePaths(home);
    const service = createSkillsService(paths);
    await writeSyncConfig(paths, { enabled: true, directory: sharedDir, deviceId: 'local-dev' });

    // Prepare a valid external skill folder outside the share to test containment bypasses.
    const fixture = path.join(outsideDir, 'valid-fixture');
    await seedSkill(fixture, 'escaped-skill', 'Secret outside content');
    const { hash: validHash } = await portableTreeHash(fixture);

    // 1. Peer directory whose state.json claims a different deviceId (and one claiming path traversal).
    const spoofedDir = path.join(sharedDir, 'devices', 'spoofed-dir');
    const realTargetDir = path.join(sharedDir, 'devices', 'other-peer', 'skills', 'escaped-skill', validHash);
    await fs.mkdir(spoofedDir, { recursive: true });
    await fs.mkdir(path.dirname(realTargetDir), { recursive: true });
    await fs.cp(fixture, realTargetDir, { recursive: true });
    await fs.writeFile(path.join(spoofedDir, 'state.json'), JSON.stringify({
      version: 1,
      app: 'skills-manager',
      deviceId: 'other-peer',
      updatedAt: new Date().toISOString(),
      skills: {
        'escaped-skill': {
          key: 'escaped-skill',
          name: 'escaped-skill',
          linkName: 'escaped-skill',
          description: 'Spoofed',
          enabled: true,
          destinations: ['agents'],
          portableHash: validHash,
          executableFiles: [],
          deleted: false,
          contentClock: { 'other-peer': 1 },
          metaClock: { 'other-peer': 1 },
          updatedAt: new Date().toISOString(),
        },
      },
    }));

    const traversalDir = path.join(sharedDir, 'devices', 'traversal-dir');
    await fs.mkdir(traversalDir, { recursive: true });
    await fs.writeFile(path.join(traversalDir, 'state.json'), JSON.stringify({
      version: 1,
      app: 'skills-manager',
      deviceId: '../../outside-secret',
      updatedAt: new Date().toISOString(),
      skills: {},
    }));

    // 2. Peer whose intermediate skills/ directory is a symlink escaping sharedDir.
    const symSkillsPeer = path.join(sharedDir, 'devices', 'sym-skills');
    const outsideSkillsTree = path.join(outsideDir, 'skills-escape', 'escaped-skill', validHash);
    await fs.mkdir(symSkillsPeer, { recursive: true });
    await fs.mkdir(path.dirname(outsideSkillsTree), { recursive: true });
    await fs.cp(fixture, outsideSkillsTree, { recursive: true });
    await fs.symlink(path.join(outsideDir, 'skills-escape'), path.join(symSkillsPeer, 'skills'));
    await fs.writeFile(path.join(symSkillsPeer, 'state.json'), JSON.stringify({
      version: 1,
      app: 'skills-manager',
      deviceId: 'sym-skills',
      updatedAt: new Date().toISOString(),
      skills: {
        'escaped-skill': {
          key: 'escaped-skill',
          name: 'escaped-skill',
          linkName: 'escaped-skill',
          description: 'Escaped via skills symlink',
          enabled: true,
          destinations: ['agents'],
          portableHash: validHash,
          executableFiles: [],
          deleted: false,
          contentClock: { 'sym-skills': 1 },
          metaClock: { 'sym-skills': 1 },
          updatedAt: new Date().toISOString(),
        },
      },
    }));

    // 3. Peer whose key directory (skills/<key>) is a symlink escaping sharedDir + a mismatched linkName entry.
    const symKeyPeer = path.join(sharedDir, 'devices', 'sym-key');
    const outsideKeyTree = path.join(outsideDir, 'key-escape', validHash);
    await fs.mkdir(path.join(symKeyPeer, 'skills'), { recursive: true });
    await fs.mkdir(path.dirname(outsideKeyTree), { recursive: true });
    await fs.cp(fixture, outsideKeyTree, { recursive: true });
    await fs.symlink(path.join(outsideDir, 'key-escape'), path.join(symKeyPeer, 'skills', 'escaped-key'));
    await fs.writeFile(path.join(symKeyPeer, 'state.json'), JSON.stringify({
      version: 1,
      app: 'skills-manager',
      deviceId: 'sym-key',
      updatedAt: new Date().toISOString(),
      skills: {
        'escaped-key': {
          key: 'escaped-key',
          name: 'escaped-key',
          linkName: 'escaped-key',
          description: 'Escaped via key symlink',
          enabled: true,
          destinations: ['agents'],
          portableHash: validHash,
          executableFiles: [],
          deleted: false,
          contentClock: { 'sym-key': 1 },
          metaClock: { 'sym-key': 1 },
          updatedAt: new Date().toISOString(),
        },
        'mismatched-key': {
          key: 'mismatched-key',
          name: 'mismatched-key',
          linkName: 'different-link-name',
          description: 'Mismatched key and linkName',
          enabled: true,
          destinations: ['agents'],
          portableHash: validHash,
          executableFiles: [],
          deleted: false,
          contentClock: { 'sym-key': 1 },
          metaClock: { 'sym-key': 1 },
          updatedAt: new Date().toISOString(),
        },
      },
    }));

    const result = await runSyncOnce(service);
    assert.deepEqual(result.pulled, []);
    assert.deepEqual(await service.list(), []);
    assert.ok(result.issues.some(issue => issue.path.includes('spoofed-dir') && issue.message.includes('does not match directory')));
    assert.ok(result.issues.some(issue => issue.path.includes('traversal-dir') && issue.message.includes('does not match directory')));

    await record('sync-containment-results.json', {
      ok: true,
      spoofedDeviceIdBlocked: true,
      traversalDeviceIdBlocked: true,
      symlinkedSkillsAncestorBlocked: true,
      symlinkedKeyAncestorBlocked: true,
      mismatchedLinkNameSkipped: true,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('batch sync, detail(), shared disabled-link scanning, baseline hash reuse, and scheduler onDisabled behave accurately', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-sync-perf-')));
  const macHome = path.join(workspace, 'mac-home');
  const winHome = path.join(workspace, 'win-home');
  const sharedDir = path.join(workspace, 'shared');
  try {
    await Promise.all([fs.mkdir(macHome), fs.mkdir(winHome), fs.mkdir(sharedDir)]);
    const macPaths = resolvePaths(macHome);
    const winPaths = resolvePaths(winHome);
    const macService = createSkillsService(macPaths);
    const winService = createSkillsService(winPaths);
    await writeSyncConfig(macPaths, { enabled: true, directory: sharedDir, deviceId: 'mac' });
    await writeSyncConfig(winPaths, { enabled: true, directory: sharedDir, deviceId: 'win' });

    // Seed 24 skills across mixed destinations, zero-dest enabled, and disabled states.
    const count = 24;
    for (let i = 0; i < count; i++) {
      const name = `batch-skill-${String(i).padStart(2, '0')}`;
      const folder = path.join(macPaths.skills, name);
      await seedSkill(folder, name, `Body v1 for ${name}`);
      if (i % 4 === 0) {
        await fs.mkdir(path.join(macHome, '.agents', 'skills'), { recursive: true });
        await fs.symlink(folder, path.join(macHome, '.agents', 'skills', name));
      } else if (i % 4 === 1) {
        await fs.mkdir(path.join(macHome, '.claude', 'skills'), { recursive: true });
        await fs.symlink(folder, path.join(macHome, '.claude', 'skills', name));
      } else if (i % 4 === 2) {
        await fs.mkdir(path.join(macHome, '.gemini', 'config', 'skills'), { recursive: true });
        await fs.symlink(folder, path.join(macHome, '.gemini', 'config', 'skills', name));
      }
      // i % 4 === 3 stays zero-destination enabled or disabled.
    }
    await macService.recover();
    const macSkills = await macService.list();
    assert.equal(macSkills.length, count);
    // Disable 4 skills on Mac (including both linked and zero-dest).
    for (const i of [0, 3, 7, 11]) {
      const target = macSkills.find(s => s.linkName === `batch-skill-${String(i).padStart(2, '0')}`)!;
      assert.equal((await macService.disable(target.id)).ok, true);
    }

    assert.equal((await runSyncOnce(macService)).ok, true);
    const winPull = await runSyncOnce(winService);
    assert.equal(winPull.ok, true, JSON.stringify(winPull.issues));
    assert.equal(winPull.pulled.length, count);

    const winSkills = await winService.list();
    assert.equal(winSkills.length, count);
    assert.equal(winSkills.filter(s => s.issues.length > 0).length, 0);
    // Verify zero-dest enabled skills (15, 19, 23) stayed enabled=true, and disabled (0, 3, 7, 11) stayed enabled=false.
    for (const i of [15, 19, 23]) {
      const s = winSkills.find(item => item.linkName === `batch-skill-${String(i).padStart(2, '0')}`)!;
      assert.equal(s.enabled, true);
      assert.deepEqual(s.destinations, []);
    }
    for (const i of [0, 3, 7, 11]) {
      const s = winSkills.find(item => item.linkName === `batch-skill-${String(i).padStart(2, '0')}`)!;
      assert.equal(s.enabled, false);
    }

    // Idle re-sync reuses localContentHash baseline; verify same-byte-length in-place edit is STILL detected immediately!
    const winIdle = await runSyncOnce(winService);
    assert.equal(winIdle.ok, true);
    assert.equal(winIdle.changed, false);
    const editedSkill = winSkills.find(s => s.linkName === 'batch-skill-01')!;
    const oldMd = await fs.readFile(path.join(editedSkill.canonicalPath, 'SKILL.md'), 'utf8');
    const newMd = oldMd.replace('Body v1', 'Body v2');
    assert.equal(newMd.length, oldMd.length);
    await fs.writeFile(path.join(editedSkill.canonicalPath, 'SKILL.md'), newMd);
    assert.equal((await winService.detail(editedSkill.id)).contentState, 'changed');
    assert.match((await winService.detail(editedSkill.id)).markdown, /Body v2/);
    const winPushEdit = await runSyncOnce(winService);
    assert.equal(winPushEdit.ok, true);
    assert.deepEqual(winPushEdit.pushed, ['batch-skill-01']);
    const macPullEdit = await runSyncOnce(macService);
    assert.equal(macPullEdit.ok, true);
    assert.deepEqual(macPullEdit.pulled, ['batch-skill-01']);

    // Multiple disabled skills with stray active links are all detected by list() and cleaned up by disable().
    const disabledWinA = winSkills.find(s => s.linkName === 'batch-skill-00')!;
    const disabledWinB = winSkills.find(s => s.linkName === 'batch-skill-03')!;
    await fs.mkdir(path.join(winHome, '.codex', 'skills'), { recursive: true });
    await fs.symlink(disabledWinA.canonicalPath, path.join(winHome, '.codex', 'skills', 'stray-a'));
    await fs.symlink(disabledWinB.canonicalPath, path.join(winHome, '.codex', 'skills', 'stray-b'));
    const observed = await winService.list();
    assert.ok(observed.find(s => s.id === disabledWinA.id)?.issues.some(i => i.message.includes('active link')));
    assert.ok(observed.find(s => s.id === disabledWinB.id)?.issues.some(i => i.message.includes('active link')));
    assert.equal((await winService.disable(disabledWinA.id)).ok, true);
    assert.equal((await winService.disable(disabledWinB.id)).ok, true);
    await assert.rejects(fs.lstat(path.join(winHome, '.codex', 'skills', 'stray-a')), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(winHome, '.codex', 'skills', 'stray-b')), { code: 'ENOENT' });

    // Auto-sync helper & scheduler onDisabled callback.
    assert.equal(isAutoSyncEnabled({ enabled: true, directory: sharedDir, intervalSeconds: 60 }), true);
    assert.equal(isAutoSyncEnabled({ enabled: false, directory: sharedDir, intervalSeconds: 60 }), false);
    assert.equal(isAutoSyncEnabled({ enabled: true, directory: '', intervalSeconds: 60 }), false);
    assert.equal(isAutoSyncEnabled({ enabled: true, directory: sharedDir, intervalSeconds: 0 }), false);

    let disabledCallbacks = 0;
    await writeSyncConfig(winPaths, { enabled: false, directory: sharedDir, intervalSeconds: 60 });
    const scheduler = createSyncScheduler(
      winPaths,
      () => runSyncOnce(winService),
      undefined,
      () => { disabledCallbacks++; },
    );
    scheduler.start();
    await new Promise(resolve => setTimeout(resolve, 50));
    await scheduler.stop();
    assert.equal(disabledCallbacks, 1);

    await record('sync-batch-and-scheduler-results.json', {
      ok: true,
      batchPulledCount: count,
      sameLengthEditDetectedAndSynced: true,
      disabledStrayLinksDetectedAndRemoved: true,
      schedulerOnDisabledCalled: disabledCallbacks,
    });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});
