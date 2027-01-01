import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkillsService } from '../../src/main/service';
import { resolvePaths } from '../../src/main/paths';

test('setup, remote-only toggles and later harness additions respect assignment exceptions across restarts', async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-assignment-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const paths = resolvePaths(home);
  const root = path.join(home, '.codex', 'skills');
  const source = path.join(root, 'review');
  const contents = '---\nname: review\n---\nReview changes';
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, 'SKILL.md'), contents);
  await fs.mkdir(path.join(root, '.system'));
  await fs.writeFile(path.join(root, '.system', 'keep'), 'untouched');
  const service = createSkillsService(paths);
  const preview = await service.setupPreview();
  const result = await service.setupApply({
    previewId: preview.previewId, skillIds: preview.skills.map(s => s.id),
    destinations: [], assignment: { excludedHarnesses: ['codex'] },
  });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  const { id, canonicalPath } = result.skills[0];
  const links = paths.destinations.filter(d => d.id !== 'codex').map(d => path.join(d.path, 'review'));
  for (const file of links) assert.equal(await fs.realpath(file), canonicalPath);
  await assert.rejects(fs.lstat(source), { code: 'ENOENT' });

  assert.equal((await service.setAssignment(id, { deviceIds: ['remote'], excludedHarnesses: [] })).ok, true);
  await service.disable(id);
  const restarted = createSkillsService(resolvePaths(home));
  const enabled = await restarted.enable(id);
  assert.equal(enabled.ok, true);
  assert.equal(enabled.skills[0].enabled, true);
  assert.deepEqual(enabled.skills[0].assignment?.deviceIds, ['remote']);
  for (const file of links) await assert.rejects(fs.lstat(file), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(canonicalPath, 'SKILL.md'), 'utf8'), contents);

  await restarted.setAssignment(id, { excludedHarnesses: [] });
  const custom = path.join(home, '.custom', 'skills');
  await restarted.addDestination({ name: 'Custom', path: custom });
  assert.equal(await fs.realpath(path.join(custom, 'review')), canonicalPath);
  assert.equal(await fs.realpath(source), canonicalPath);
  assert.equal(await fs.readFile(path.join(root, '.system', 'keep'), 'utf8'), 'untouched');
});
