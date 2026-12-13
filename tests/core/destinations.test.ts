/**
 * Behavior E2E tests for customizable/configurable destinations:
 * Adding custom named roots, editing built-in and custom labels/paths,
 * safe owned-link migration and unrelated-file protection, path/overlap validation,
 * accidental-adoption prevention, cross-machine sync across two different OS-style homes,
 * unmapped assignment retention + local activation, Undo/Restore, and headless CLI.
 *
 * Pre-test failure list (written before test execution):
 * 1. Relative, empty, root, home/ancestor, system, file, broken-link, or individual-skill (SKILL.md) paths accepted as destination roots.
 * 2. Overlapping destination paths (with ~/.skills-manager, sync folder, or other destinations — lexically or via symlink realpath) allowed.
 * 3. Duplicate names (case-insensitive) or duplicate derived IDs allowed, or built-in destinations accidentally removable.
 * 4. Adding a destination folder containing unmanaged skills accidentally adopting/modifying them before explicit Setup.
 * 5. Changing a destination path losing owned links, touching unrelated files/unmanaged skills/foreign symlinks, or overwriting occupied target paths.
 * 6. Changing a destination path while a disabled skill still has an active link in the old root silently breaking or ignoring it.
 * 7. Removing a custom destination deleting unrelated files or erasing peer machine assignments on sync.
 * 8. Unmapped cross-machine destination IDs being stripped during sync or local edits, triggering false "Some links are missing." warnings, or creating unapproved paths.
 * 9. Absolute local destination paths or destinations.json leaking into the shared sync directory.
 * 10. Local mapping of an unmapped destination failing to activate enabled skills immediately (without restart) or overwriting an occupied unrelated file during activation.
 * 11. Custom or edited built-in destinations failing in Setup, Import, toggles, Restore/Undo, or headless CLI.
 * 12. Top 20 popular harness names/aliases/punctuation/IDs/folders failing auto-recognition, colliding between Antigravity and Gemini CLI, losing Shared Agents generic icon, or false-matching unrelated names/usernames.
 * 13. Manual icon overrides failing local persistence/restart reload, automatic reset, built-in reset, invalid-icon rejection, or altering stable sync IDs, physical symlinks, or shared sync state.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkillsService } from '../../src/main/service';
import { resolvePaths } from '../../src/main/paths';
import { runSyncOnce, writeSyncConfig } from '../../src/main/sync';
import { runHeadless } from '../../src/main/headless';
import { destinationIdFromName, validDestinationId } from '../../src/shared/validation';
import {
  HARNESS_ICON_OPTIONS,
  NEUTRAL_ICON_OPTIONS,
  matchDestinationIcon,
  resolveDestinationIcon,
} from '../../src/shared/harnessIcons';

async function seedSkill(folder: string, name: string, body = 'Instructions') {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} description\n---\n${body}\n`);
}

test('destination validation rejects unsafe, overlapping, duplicate, file, and skill-folder paths', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-dest-validate-')));
  const home = path.join(workspace, 'home');
  const syncDir = path.join(workspace, 'shared-sync');
  try {
    await fs.mkdir(home, { recursive: true });
    await fs.mkdir(syncDir, { recursive: true });
    const paths = resolvePaths(home);
    const service = createSkillsService(paths);
    await writeSyncConfig(paths, { enabled: false, directory: syncDir });

    assert.equal(destinationIdFromName('Cursor IDE'), 'cursor-ide');
    assert.equal(destinationIdFromName('  My_Custom.Harness 2 '), 'my-custom-harness-2');
    assert.equal(validDestinationId('cursor-ide'), true);
    assert.equal(validDestinationId('../bad'), false);

    // Invalid names / IDs
    await assert.rejects(service.addDestination({ name: '   ', path: path.join(home, '.custom', 'skills') }), /Enter a destination name/);
    await assert.rejects(service.addDestination({ name: '!!!', path: path.join(home, '.custom', 'skills') }), /letters or numbers/);
    await assert.rejects(service.addDestination({ name: 'claude code', path: path.join(home, '.custom', 'skills') }), /already exists/);
    await assert.rejects(service.addDestination({ name: 'Claude', path: path.join(home, '.custom', 'skills') }), /ID "claude" already exists/);

    // Relative, root, home, ancestor of home, system dir
    await assert.rejects(service.addDestination({ name: 'Rel', path: 'relative/skills' }), /absolute path/);
    await assert.rejects(service.addDestination({ name: 'Root', path: path.parse(home).root }), /filesystem root/);
    await assert.rejects(service.addDestination({ name: 'HomeTilde', path: '~' }), /home folder/);
    await assert.rejects(service.addDestination({ name: 'HomeExact', path: home }), /home folder/);
    await assert.rejects(service.addDestination({ name: 'HomeParent', path: workspace }), /home folder/);
    if (process.platform !== 'win32') {
      await assert.rejects(service.addDestination({ name: 'SysEtc', path: '/etc/skills' }), /system directory/);
    }

    // Overlaps with store, sync dir, and existing built-in destinations (same, child, parent)
    await assert.rejects(service.addDestination({ name: 'StoreSame', path: paths.store }), /overlap ~\/\.skills-manager/);
    await assert.rejects(service.addDestination({ name: 'StoreChild', path: path.join(paths.store, 'custom') }), /overlap ~\/\.skills-manager/);
    await assert.rejects(service.addDestination({ name: 'SyncSame', path: syncDir }), /overlap the sync folder/);
    await assert.rejects(service.addDestination({ name: 'SyncChild', path: path.join(syncDir, 'sub') }), /overlap the sync folder/);
    await assert.rejects(service.addDestination({ name: 'ClaudeSame', path: path.join(home, '.claude', 'skills') }), /overlaps Claude Code/);
    await assert.rejects(service.addDestination({ name: 'ClaudeChild', path: path.join(home, '.claude', 'skills', 'nested') }), /overlaps Claude Code/);
    await assert.rejects(service.addDestination({ name: 'ClaudeParent', path: path.join(home, '.claude') }), /overlaps Claude Code/);

    // Regular file, broken symlink, symlink overlapping existing destination, and individual skill folder
    const regularFile = path.join(home, 'not-a-dir');
    await fs.writeFile(regularFile, 'plain file');
    await assert.rejects(service.addDestination({ name: 'FilePath', path: regularFile }), /not a file/);

    const brokenLink = path.join(home, 'broken-link');
    await fs.symlink(path.join(home, 'does-not-exist'), brokenLink);
    await assert.rejects(service.addDestination({ name: 'BrokenLink', path: brokenLink }), /broken link/);

    const claudeDir = path.join(home, '.claude', 'skills');
    await fs.mkdir(claudeDir, { recursive: true });
    const symlinkToClaude = path.join(home, 'alias-to-claude');
    await fs.symlink(claudeDir, symlinkToClaude);
    await assert.rejects(service.addDestination({ name: 'AliasClaude', path: symlinkToClaude }), /overlaps Claude Code/);

    const singleSkill = path.join(home, '.cursor', 'skills', 'one-skill');
    await seedSkill(singleSkill, 'one-skill');
    await assert.rejects(service.addDestination({ name: 'SingleSkill', path: singleSkill }), /individual skill folder/);

    // Valid custom destination succeeds, then duplicate derived ID or overlapping sync dir fails
    const cursorRoot = path.join(home, '.cursor', 'skills');
    const added = await service.addDestination({ name: 'Cursor', path: cursorRoot });
    assert.equal(added.ok, true);
    assert.equal(added.destination?.id, 'cursor');
    await assert.rejects(service.addDestination({ name: 'cursor!', path: path.join(home, '.cursor2', 'skills') }), /ID "cursor" already exists/);
    await assert.rejects(writeSyncConfig(paths, { enabled: false, directory: path.join(cursorRoot, 'sub') }), /cannot overlap Cursor/);

    // Built-in cannot be removed; custom cannot be reset
    await assert.rejects(service.removeDestination('claude'), /Built-in destinations cannot be removed/);
    await assert.rejects(service.resetDestination('cursor'), /Only built-in destinations can be reset/);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('custom and edited built-in destinations avoid accidental adoption, move owned links safely, protect unrelated files, and support setup/import/restore', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-dest-lifecycle-')));
  const home = path.join(workspace, 'home');
  const outsideTarget = path.join(workspace, 'outside-target');
  const importSource = path.join(workspace, 'import-repo');
  try {
    await Promise.all([
      fs.mkdir(home, { recursive: true }),
      fs.mkdir(outsideTarget, { recursive: true }),
      fs.mkdir(importSource, { recursive: true }),
    ]);
    await fs.writeFile(path.join(outsideTarget, 'keep.txt'), 'outside');

    // Pre-populate a custom harness folder with an existing unmanaged skill and unrelated file.
    const cursorOld = path.join(home, '.cursor', 'skills');
    await seedSkill(path.join(cursorOld, 'cursor-native'), 'cursor-native', 'Native Cursor skill');
    await fs.writeFile(path.join(cursorOld, 'README.txt'), 'UNRELATED FILE');
    await fs.symlink(outsideTarget, path.join(cursorOld, 'foreign-link'));

    const paths = resolvePaths(home);
    const service = createSkillsService(paths);

    // 1. Adding Cursor MUST NOT accidentally adopt cursor-native or touch unrelated files.
    const added = await service.addDestination({ name: 'Cursor', path: '~/.cursor/skills' });
    assert.equal(added.ok, true);
    assert.equal(added.destination?.id, 'cursor');
    assert.equal(added.destination?.path, cursorOld);
    assert.equal((await service.list()).length, 0, 'Adding destination must not accidentally adopt existing skills');
    assert.equal((await fs.lstat(path.join(cursorOld, 'cursor-native'))).isSymbolicLink(), false);
    assert.equal(await fs.readFile(path.join(cursorOld, 'README.txt'), 'utf8'), 'UNRELATED FILE');

    // Persisted locally and survives reload.
    const reloadedPaths = resolvePaths(home);
    assert.ok(reloadedPaths.destinations.some(d => d.id === 'cursor' && d.path === cursorOld));

    // 2. Setup discovers cursor-native immediately without restart and adopts it cleanly.
    const setupPrev = await service.setupPreview();
    assert.equal(setupPrev.skills.length, 1);
    assert.deepEqual(setupPrev.skills[0]!.destinations, ['cursor']);
    const setupRes = await service.setupApply({
      previewId: setupPrev.previewId,
      skillIds: [setupPrev.skills[0]!.id],
      destinations: ['claude'],
    });
    assert.equal(setupRes.ok, true, JSON.stringify(setupRes.issues));
    assert.equal((await fs.lstat(path.join(cursorOld, 'cursor-native'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(home, '.claude', 'skills', 'cursor-native'))).isSymbolicLink(), true);

    // 3. Import into custom destination works immediately.
    await seedSkill(path.join(importSource, 'imported-one'), 'imported-one', 'Imported body');
    const impPrev = await service.previewImport(importSource);
    const impRes = await service.applyImport({
      previewId: impPrev.previewId,
      skillIds: [impPrev.skills[0]!.id],
      destinations: ['cursor'],
    });
    assert.equal(impRes.ok, true, JSON.stringify(impRes.issues));
    assert.equal((await fs.lstat(path.join(cursorOld, 'imported-one'))).isSymbolicLink(), true);

    // Also add an unmanaged skill in cursorOld that must NOT be moved when cursor path changes.
    await seedSkill(path.join(cursorOld, 'leave-me-alone'), 'leave-me-alone', 'Unmanaged');

    // 4. Changing Cursor path to a folder where a target link path is occupied MUST reject before moving anything.
    const cursorNew = path.join(home, 'custom-tools', 'cursor-skills');
    await fs.mkdir(cursorNew, { recursive: true });
    await fs.writeFile(path.join(cursorNew, 'imported-one'), 'OCCUPIED TARGET');
    await assert.rejects(
      service.updateDestination({ id: 'cursor', name: 'Cursor IDE', path: cursorNew }),
      /already exists/,
    );
    // Old links and occupied file remain completely intact!
    assert.equal((await fs.lstat(path.join(cursorOld, 'cursor-native'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(cursorOld, 'imported-one'))).isSymbolicLink(), true);
    assert.equal(await fs.readFile(path.join(cursorNew, 'imported-one'), 'utf8'), 'OCCUPIED TARGET');
    assert.equal(paths.destinations.find(d => d.id === 'cursor')?.path, cursorOld);

    // 5. Changing path when a disabled skill has an active link in old root MUST reject with actionable error.
    await fs.unlink(path.join(cursorNew, 'imported-one'));
    const importedSkill = (await service.list()).find(s => s.linkName === 'imported-one')!;
    await service.disable(importedSkill.id);
    // Simulate a leftover active link for the disabled skill in cursorOld.
    await fs.symlink(importedSkill.canonicalPath, path.join(cursorOld, 'imported-one'));
    await assert.rejects(
      service.updateDestination({ id: 'cursor', name: 'Cursor IDE', path: cursorNew }),
      /Remove active links for "imported-one"/,
    );
    await service.disable(importedSkill.id); // cleans up active link
    await service.enable(importedSkill.id);

    // 6. Now move Cursor to cursorNew and rename to "Cursor IDE" -> ONLY owned links move; unrelated entries stay in cursorOld!
    const movedCursor = await service.updateDestination({ id: 'cursor', name: 'Cursor IDE', path: cursorNew });
    assert.equal(movedCursor.ok, true);
    assert.equal(movedCursor.destination?.id, 'cursor');
    assert.equal(movedCursor.destination?.name, 'Cursor IDE');
    assert.equal(movedCursor.destination?.path, cursorNew);
    // Owned links moved to cursorNew:
    assert.equal((await fs.lstat(path.join(cursorNew, 'cursor-native'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(cursorNew, 'imported-one'))).isSymbolicLink(), true);
    await assert.rejects(fs.lstat(path.join(cursorOld, 'cursor-native')), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(cursorOld, 'imported-one')), { code: 'ENOENT' });
    // Unrelated entries untouched in cursorOld:
    assert.equal(await fs.readFile(path.join(cursorOld, 'README.txt'), 'utf8'), 'UNRELATED FILE');
    assert.equal((await fs.lstat(path.join(cursorOld, 'leave-me-alone'))).isDirectory(), true);
    assert.equal((await fs.lstat(path.join(cursorOld, 'foreign-link'))).isSymbolicLink(), true);

    // 7. Edit built-in Claude Code label & path -> moves owned links, then reset restores default path & label!
    const claudeCustom = path.join(home, 'alt-claude', 'skills');
    const claudeDefault = path.join(home, '.claude', 'skills');
    await fs.writeFile(path.join(claudeDefault, 'claude-unrelated.txt'), 'KEEP ME');
    const movedClaude = await service.updateDestination({ id: 'claude', name: 'Claude Personal', path: claudeCustom });
    assert.equal(movedClaude.ok, true);
    assert.equal(movedClaude.destination?.name, 'Claude Personal');
    assert.equal((await fs.lstat(path.join(claudeCustom, 'cursor-native'))).isSymbolicLink(), true);
    await assert.rejects(fs.lstat(path.join(claudeDefault, 'cursor-native')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(claudeDefault, 'claude-unrelated.txt'), 'utf8'), 'KEEP ME');

    const resetClaude = await service.resetDestination('claude');
    assert.equal(resetClaude.ok, true);
    assert.equal(resetClaude.destination?.name, 'Claude Code');
    assert.equal(resetClaude.destination?.path, claudeDefault);
    assert.equal((await fs.lstat(path.join(claudeDefault, 'cursor-native'))).isSymbolicLink(), true);
    await assert.rejects(fs.lstat(path.join(claudeCustom, 'cursor-native')), { code: 'ENOENT' });

    // 8. Removing custom destination removes ONLY owned links, preserves unrelated files, and keeps unmapped ID without errors.
    await fs.writeFile(path.join(cursorNew, 'notes.txt'), 'KEEP NOTES');
    const removedCursor = await service.removeDestination('cursor');
    assert.equal(removedCursor.ok, true);
    assert.equal(paths.destinations.some(d => d.id === 'cursor'), false);
    await assert.rejects(fs.lstat(path.join(cursorNew, 'cursor-native')), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(cursorNew, 'imported-one')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(cursorNew, 'notes.txt'), 'utf8'), 'KEEP NOTES');
    const afterRemove = await service.list();
    assert.equal(afterRemove.every(s => s.issues.length === 0), true, 'Unmapped removed destination must not create missing-link issues');

    // Re-adding "Cursor" immediately re-activates enabled skills assigned to 'cursor', then Undo/Restore restores them cleanly!
    const reAdded = await service.addDestination({ name: 'Cursor', path: cursorNew });
    assert.equal(reAdded.ok, true);
    assert.equal((await fs.lstat(path.join(cursorNew, 'cursor-native'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(cursorNew, 'imported-one'))).isSymbolicLink(), true);

    const restorePrev = await service.restorePreview();
    assert.equal(restorePrev.issues.length, 0, JSON.stringify(restorePrev.issues));
    const nativeRestore = restorePrev.skills.find(s => s.name === 'cursor-native')!;
    assert.ok(nativeRestore.locations.includes(path.join(cursorNew, 'cursor-native')));
    assert.ok(nativeRestore.locations.includes(path.join(claudeDefault, 'cursor-native')));
    const restored = await service.restoreApply(restorePrev.previewId);
    assert.equal(restored.ok, true);
    assert.equal((await fs.lstat(path.join(cursorNew, 'cursor-native'))).isSymbolicLink(), false);
    assert.equal((await fs.lstat(path.join(cursorNew, 'cursor-native'))).isDirectory(), true);
    assert.equal(await fs.readFile(path.join(cursorNew, 'notes.txt'), 'utf8'), 'KEEP NOTES');
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('cross-machine sync across two different OS-style homes retains unmapped assignments, never leaks absolute roots, and activates on local mapping', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-dest-sync-')));
  // Two distinct OS-style home directory structures: macOS-style vs Windows-style paths.
  const macHome = path.join(workspace, 'Users', 'alice');
  const winStyleHome = path.join(workspace, 'C-Users', 'Bob');
  const sharedDir = path.join(workspace, 'SyncthingShare');
  try {
    await Promise.all([
      fs.mkdir(macHome, { recursive: true }),
      fs.mkdir(winStyleHome, { recursive: true }),
      fs.mkdir(sharedDir, { recursive: true }),
    ]);

    const macPaths = resolvePaths(macHome);
    const winPaths = resolvePaths(winStyleHome);
    const macService = createSkillsService(macPaths);
    const winService = createSkillsService(winPaths);

    // Machine A (macOS-style): customize built-in Claude path & add custom "Cursor" harness.
    const macClaudeCustom = path.join(macHome, 'Library', 'Application Support', 'Claude', 'skills');
    const macCursorRoot = path.join(macHome, '.cursor', 'skills');
    await macService.updateDestination({ id: 'claude', path: macClaudeCustom });
    await macService.addDestination({ name: 'Cursor', path: macCursorRoot });

    // Machine B (Windows-style): customize built-in Claude path to AppData\Roaming style, do NOT map Cursor yet!
    const winClaudeCustom = path.join(winStyleHome, 'AppData', 'Roaming', 'Claude', 'skills');
    const winCursorRoot = path.join(winStyleHome, 'AppData', 'Roaming', 'Cursor', 'skills');
    await winService.updateDestination({ id: 'claude', path: winClaudeCustom });

    // Seed two skills on Machine A: one in ['claude', 'cursor'], one ONLY in ['cursor'].
    await seedSkill(path.join(macCursorRoot, 'dual-skill'), 'dual-skill', 'Dual skill v1');
    await seedSkill(path.join(macCursorRoot, 'cursor-only'), 'cursor-only', 'Cursor only v1');
    const macPreview = await macService.setupPreview();
    assert.equal(macPreview.skills.length, 2);
    const dualScanned = macPreview.skills.find(s => s.name === 'dual-skill')!;
    const onlyScanned = macPreview.skills.find(s => s.name === 'cursor-only')!;
    assert.equal((await macService.setupApply({ previewId: macPreview.previewId, skillIds: [dualScanned.id], destinations: ['claude'] })).ok, true);
    const macPreview2 = await macService.setupPreview();
    const onlyScanned2 = macPreview2.skills.find(s => s.name === 'cursor-only')!;
    assert.equal((await macService.setupApply({ previewId: macPreview2.previewId, skillIds: [onlyScanned2.id], destinations: [] })).ok, true);
    void onlyScanned;

    await writeSyncConfig(macPaths, { enabled: true, directory: sharedDir, deviceId: 'mac-workstation', intervalSeconds: 60 });
    await writeSyncConfig(winPaths, { enabled: true, directory: sharedDir, deviceId: 'win-workstation', intervalSeconds: 60 });

    // 1. Machine A syncs -> verify ZERO absolute destination paths or destinations.json in shared directory!
    const macSync1 = await runSyncOnce(macService);
    assert.equal(macSync1.ok, true, JSON.stringify(macSync1.issues));
    const macStateRaw = await fs.readFile(path.join(sharedDir, 'devices', 'mac-workstation', 'state.json'), 'utf8');
    assert.equal(macStateRaw.includes(macHome), false, 'Absolute mac home path must never leak into sync state');
    assert.equal(macStateRaw.includes('Library'), false, 'Custom absolute root must never leak into sync state');
    assert.equal(macStateRaw.includes('.cursor'), false, 'Custom absolute root must never leak into sync state');
    assert.equal((await fs.readdir(sharedDir)).includes('destinations.json'), false);

    // 2. Machine B syncs -> pulls both skills, links claude to winClaudeCustom, does NOT create any unapproved cursor path, retains 'cursor' ID!
    const winSync1 = await runSyncOnce(winService);
    assert.equal(winSync1.ok, true, JSON.stringify(winSync1.issues));
    assert.deepEqual(winSync1.pulled.sort(), ['cursor-only', 'dual-skill']);
    assert.equal((await fs.lstat(path.join(winClaudeCustom, 'dual-skill'))).isSymbolicLink(), true);
    await assert.rejects(fs.lstat(path.join(winStyleHome, '.cursor')), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(winCursorRoot), { code: 'ENOENT' });

    const winSkills = await winService.list();
    const winDual = winSkills.find(s => s.linkName === 'dual-skill')!;
    const winOnly = winSkills.find(s => s.linkName === 'cursor-only')!;
    assert.deepEqual([...winDual.destinations].sort(), ['claude', 'cursor']);
    assert.equal(winDual.enabled, true);
    assert.deepEqual(winDual.linkedDestinations, ['claude']);
    assert.equal(winDual.issues.length, 0, 'Unmapped cursor must not trigger missing-link issue');
    assert.deepEqual(winOnly.destinations, ['cursor']);
    assert.equal(winOnly.enabled, true);
    assert.deepEqual(winOnly.linkedDestinations, []);
    assert.equal(winOnly.issues.length, 0);

    // 3. Machine B edits dual-skill local destinations (adding codex) -> MUST retain unmapped 'cursor'!
    const winEditDest = await winService.setDestinations(winDual.id, ['claude', 'codex']);
    assert.equal(winEditDest.ok, true);
    const winDualAfterEdit = winEditDest.skills.find(s => s.id === winDual.id)!;
    assert.deepEqual([...winDualAfterEdit.destinations].sort(), ['claude', 'codex', 'cursor']);

    // Machine B syncs back to Machine A -> Machine A gets 'codex' AND retains 'cursor' linked!
    assert.equal((await runSyncOnce(winService)).ok, true);
    const macSync2 = await runSyncOnce(macService);
    assert.equal(macSync2.ok, true, JSON.stringify(macSync2.issues));
    const macDual = (await macService.list()).find(s => s.linkName === 'dual-skill')!;
    assert.deepEqual([...macDual.destinations].sort(), ['claude', 'codex', 'cursor']);
    assert.equal((await fs.lstat(path.join(macCursorRoot, 'dual-skill'))).isSymbolicLink(), true);
    assert.equal((await fs.lstat(path.join(macHome, '.codex', 'skills', 'dual-skill'))).isSymbolicLink(), true);

    // 4. Machine B maps "Cursor" locally to winCursorRoot (with an unrelated occupied file at cursor-only to test protection!).
    await fs.mkdir(winCursorRoot, { recursive: true });
    await fs.writeFile(path.join(winCursorRoot, 'cursor-only'), 'UNRELATED WINDOWS FILE');
    const mappedOnWin = await winService.addDestination({ name: 'Cursor', path: winCursorRoot });
    assert.equal(mappedOnWin.destination?.id, 'cursor');
    assert.equal(mappedOnWin.ok, false, 'Occupied unrelated entry should report an issue without overwriting');
    // dual-skill activated and linked immediately!
    assert.equal((await fs.lstat(path.join(winCursorRoot, 'dual-skill'))).isSymbolicLink(), true);
    // cursor-only unrelated file protected!
    assert.equal(await fs.readFile(path.join(winCursorRoot, 'cursor-only'), 'utf8'), 'UNRELATED WINDOWS FILE');

    // Clear unrelated file and repair/enable cursor-only -> now links cleanly!
    await fs.unlink(path.join(winCursorRoot, 'cursor-only'));
    const repaired = await winService.enable(winOnly.id);
    assert.equal(repaired.ok, true, JSON.stringify(repaired.issues));
    assert.equal((await fs.lstat(path.join(winCursorRoot, 'cursor-only'))).isSymbolicLink(), true);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('headless CLI supports adding, listing, updating, resetting, removing, and syncing custom destinations', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-dest-cli-')));
  const home = path.join(workspace, 'home');
  const windsurfDir = path.join(home, '.windsurf', 'skills');
  const windsurfMoved = path.join(home, 'tools', 'windsurf-skills');
  try {
    await fs.mkdir(home, { recursive: true });
    await seedSkill(path.join(windsurfDir, 'cli-skill'), 'cli-skill', 'CLI skill body');

    const added = await runHeadless([
      '--add-destination',
      '--dest-name', 'Windsurf',
      '--dest-path', windsurfDir,
      '--setup-existing',
      '--list-destinations',
      '--json',
      '--home', home,
    ]);
    assert.equal(added.exitCode, 0, added.text);
    assert.equal(added.destinationMutation?.destination?.id, 'windsurf');
    assert.equal(added.setup?.adopted.length, 1);
    assert.deepEqual(added.setup?.adopted[0]?.destinations, ['windsurf']);
    assert.ok(added.configuredDestinations?.some(d => d.id === 'windsurf' && d.path === windsurfDir));
    assert.equal((await fs.lstat(path.join(windsurfDir, 'cli-skill'))).isSymbolicLink(), true);

    // Move Windsurf destination headlessly -> owned link moves safely.
    const moved = await runHeadless([
      '--update-destination', 'windsurf',
      '--dest-name', 'Windsurf Next',
      '--dest-path', windsurfMoved,
      '--json',
      '--home', home,
    ]);
    assert.equal(moved.exitCode, 0, moved.text);
    assert.equal((await fs.lstat(path.join(windsurfMoved, 'cli-skill'))).isSymbolicLink(), true);
    await assert.rejects(fs.lstat(path.join(windsurfDir, 'cli-skill')), { code: 'ENOENT' });

    // Remove custom destination headlessly -> removes owned link cleanly.
    const removed = await runHeadless([
      '--remove-destination', 'windsurf',
      '--list-destinations',
      '--json',
      '--home', home,
    ]);
    assert.equal(removed.exitCode, 0, removed.text);
    assert.equal(removed.configuredDestinations?.some(d => d.id === 'windsurf'), false);
    await assert.rejects(fs.lstat(path.join(windsurfMoved, 'cli-skill')), { code: 'ENOENT' });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

test('harness icon recognition covers top 20 harnesses, punctuation/aliases, folders, and Shared Agents without false matches', () => {
  assert.equal(HARNESS_ICON_OPTIONS.length, 20);
  assert.ok(NEUTRAL_ICON_OPTIONS.length >= 6);

  const cases: Array<[Parameters<typeof matchDestinationIcon>[0], string]> = [
    // Exact names, punctuation & aliases for all 20 popular harnesses
    [{ name: 'Claude Code' }, 'claude-code'],
    [{ name: 'claude.code!' }, 'claude-code'],
    [{ name: 'OpenAI Codex' }, 'codex'],
    [{ name: 'Gemini CLI' }, 'gemini-cli'],
    [{ name: 'Antigravity' }, 'antigravity'],
    [{ name: 'Open-Code' }, 'opencode'],
    [{ name: 'Pi' }, 'pi'],
    [{ name: 'Pi Agent' }, 'pi'],
    [{ name: 'Cursor IDE' }, 'cursor'],
    [{ name: 'GitHub Copilot' }, 'github-copilot'],
    [{ name: 'gh-copilot' }, 'github-copilot'],
    [{ name: 'Windsurf' }, 'windsurf'],
    [{ name: 'Cline' }, 'cline'],
    [{ name: 'Roo-Code' }, 'roo-code'],
    [{ name: 'Kilo_Code' }, 'kilo-code'],
    [{ name: 'Sourcegraph Amp' }, 'amp'],
    [{ name: 'Block Goose' }, 'goose'],
    [{ name: 'AWS Kiro' }, 'kiro'],
    [{ name: 'Trae IDE' }, 'trae'],
    [{ name: 'JetBrains Junie' }, 'junie'],
    [{ name: 'OpenHands' }, 'openhands'],
    [{ name: 'OpenDevin' }, 'openhands'],
    [{ name: 'Devin' }, 'devin'],
    [{ name: 'Qwen/Code' }, 'qwen-code'],
    // Built-in stable IDs & Shared Agents preservation
    [{ id: 'agents', name: 'Shared Agents', path: '/Users/dev/.agents/skills' }, 'agents'],
    [{ id: 'agents', name: 'Team Shared', path: '/Users/dev/.agents/skills' }, 'agents'],
    [{ id: 'claude', name: 'Work Tool' }, 'claude-code'],
    [{ id: 'pi', name: 'Personal CLI' }, 'pi'],
    [{ id: 'github-copilot' }, 'github-copilot'],
    // Folder recognition (including Antigravity vs Gemini CLI separation)
    [{ name: 'Work Editor', path: '~/.cursor/skills' }, 'cursor'],
    [{ name: 'Local Harness', path: 'C:\\Users\\bob\\AppData\\Roaming\\Windsurf\\skills' }, 'windsurf'],
    [{ name: 'Local Harness', path: '/Users/dev/.gemini/config/skills' }, 'antigravity'],
    [{ name: 'Local Harness', path: '/Users/dev/.gemini/skills' }, 'gemini-cli'],
    [{ name: 'Local Harness', path: '/Users/dev/.github/copilot/skills' }, 'github-copilot'],
    // Non-false-positives (word boundaries & home username safety)
    [{ name: 'API Tools', path: '/Users/pi/custom-tools/skills' }, 'folder'],
    [{ name: 'Sample Harness', path: '/Users/amp/internal/skills' }, 'folder'],
    [{ name: 'Acme Internal', path: '/Users/dev/acme/skills' }, 'folder'],
  ];

  for (const [input, expected] of cases) {
    assert.equal(matchDestinationIcon(input), expected, `Expected ${expected} for ${JSON.stringify(input)}`);
  }

  // Manual override takes precedence and clears cleanly when omitted.
  const manual = resolveDestinationIcon({ name: 'Acme Internal', icon: 'sparkles' });
  assert.deepEqual(manual, { iconId: 'sparkles', isOverride: true, matchedId: 'folder' });
  const fallback = resolveDestinationIcon({ name: 'Acme Internal', icon: 'not-a-real-icon' });
  assert.deepEqual(fallback, { iconId: 'folder', isOverride: false, matchedId: 'folder' });
});

test('destination icon overrides persist locally, keep stable IDs and untouched links, reset cleanly, and never leak to sync', async () => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-dest-icons-')));
  const home = path.join(workspace, 'home');
  const syncDir = path.join(workspace, 'shared-sync');
  const acmeDir = path.join(home, 'acme', 'skills');
  try {
    await Promise.all([
      fs.mkdir(home, { recursive: true }),
      fs.mkdir(syncDir, { recursive: true }),
      fs.mkdir(acmeDir, { recursive: true }),
    ]);
    await seedSkill(path.join(acmeDir, 'acme-skill'), 'acme-skill', 'Acme instructions');

    const paths = resolvePaths(home);
    const service = createSkillsService(paths);
    await writeSyncConfig(paths, { enabled: true, directory: syncDir, deviceId: 'icon-dev' });

    // Reject invalid icon ID on add.
    await assert.rejects(
      service.addDestination({ name: 'Acme Internal', path: acmeDir, icon: 'bad-icon' }),
      /valid destination icon/,
    );

    // Add custom destination with manual icon override and adopt skill.
    const added = await service.addDestination({ name: 'Acme Internal', path: acmeDir, icon: 'sparkles' });
    assert.equal(added.ok, true);
    assert.equal(added.destination?.id, 'acme-internal');
    assert.equal(added.destination?.icon, 'sparkles');

    const setupPrev = await service.setupPreview();
    assert.equal((await service.setupApply({
      previewId: setupPrev.previewId,
      skillIds: [setupPrev.skills[0]!.id],
      destinations: [],
    })).ok, true);

    const linkPath = path.join(acmeDir, 'acme-skill');
    const statBefore = await fs.lstat(linkPath);
    assert.equal(statBefore.isSymbolicLink(), true);

    // Icon-only edit preserves stable ID and does NOT recreate or touch the symlink inode/mtime!
    const updatedIcon = await service.updateDestination({ id: 'acme-internal', icon: 'bot' });
    assert.equal(updatedIcon.ok, true);
    assert.equal(updatedIcon.destination?.id, 'acme-internal');
    assert.equal(updatedIcon.destination?.icon, 'bot');
    const statAfter = await fs.lstat(linkPath);
    assert.equal(statAfter.ino, statBefore.ino);
    assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);

    // Persists across restart (fresh resolvePaths).
    const reloaded = resolvePaths(home);
    assert.equal(reloaded.destinations.find(d => d.id === 'acme-internal')?.icon, 'bot');

    // Built-in icon override persists and clears on resetDestination.
    const piIcon = await service.updateDestination({ id: 'pi', icon: 'terminal' });
    assert.equal(piIcon.ok, true);
    assert.equal(piIcon.destination?.icon, 'terminal');
    assert.equal(resolvePaths(home).destinations.find(d => d.id === 'pi')?.icon, 'terminal');
    const piReset = await service.resetDestination('pi');
    assert.equal(piReset.ok, true);
    assert.equal(piReset.destination?.icon, undefined);

    // Clearing manual override on custom destination returns to automatic.
    const cleared = await service.updateDestination({ id: 'acme-internal', icon: null });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.destination?.icon, undefined);
    assert.equal(resolvePaths(home).destinations.find(d => d.id === 'acme-internal')?.icon, undefined);

    // Headless CLI --dest-icon sets and resets icon override.
    const cliSet = await runHeadless(['--update-destination', 'acme-internal', '--dest-icon', 'cpu', '--json', '--home', home]);
    assert.equal(cliSet.exitCode, 0, cliSet.text);
    assert.equal(cliSet.destinationMutation?.destination?.icon, 'cpu');
    const cliReset = await runHeadless(['--update-destination', 'acme-internal', '--dest-icon', 'auto', '--json', '--home', home]);
    assert.equal(cliReset.exitCode, 0, cliReset.text);
    assert.equal(cliReset.destinationMutation?.destination?.icon, undefined);

    // Sync state never leaks local icon overrides or destinations.json.
    await service.updateDestination({ id: 'acme-internal', icon: 'sparkles' });
    const syncRes = await runSyncOnce(service);
    assert.equal(syncRes.ok, true, JSON.stringify(syncRes.issues));
    const stateRaw = await fs.readFile(path.join(syncDir, 'devices', 'icon-dev', 'state.json'), 'utf8');
    assert.equal(stateRaw.includes('sparkles'), false, 'Local icon override must not leak into sync state');
    assert.equal((await fs.readdir(syncDir)).includes('destinations.json'), false);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});
