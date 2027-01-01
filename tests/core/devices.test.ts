import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDevices } from '../../src/main/devices';
import { createSkillsService } from '../../src/main/service';
import { resolvePaths } from '../../src/main/paths';

// Run the actual receiver in two isolated home directories without a network or SSH server.
test('device sync handles a new device, fixed assignments, offline edits, collisions and removal', {
  skip: process.platform === 'win32',
}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-devices-')));
  const oldPath = process.env.PATH;
  const service = createSkillsService(resolvePaths(path.join(root, 'local')));
  const devices = createDevices(service, () => {});
  t.after(async () => {
    await devices.stop();
    process.env.PATH = oldPath;
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(root, 'ssh'), `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
export HOME="$(dirname "$0")/$2"
if [ -f "$HOME/offline" ]; then echo offline >&2; exit 1; fi
exec python3 -
`, { mode: 0o755 });
  process.env.PATH = root + path.delimiter + oldPath;
  const paths = { claude: '~/.claude/skills', codex: '~/.codex/skills' };
  for (const host of ['first', 'second']) await fs.mkdir(path.join(root, host));
  const [first] = await devices.connect({ name: 'One', host: 'first', paths });
  const source = path.join(root, 'source');
  for (const name of ['review', 'writing']) {
    await fs.mkdir(path.join(source, name), { recursive: true });
    await fs.writeFile(path.join(source, name, 'SKILL.md'), `---\nname: ${name}\n---\n${name}`);
  }
  const preview = await service.previewImport(source);
  const result = await service.applyImport({ previewId: preview.previewId, skillIds: preview.skills.map(s => s.id),
    destinations: [], assignment: { excludedHarnesses: [] } });
  const review = result.skills.find(s => s.name === 'review')!;
  await service.setAssignment(review.id, { deviceIds: [first.id], excludedHarnesses: ['codex'] });
  await devices.connect({ name: 'Two', host: 'second', paths });
  const one = path.join(root, 'first/.claude/skills');
  const two = path.join(root, 'second/.codex/skills');
  await fs.mkdir(path.join(two, 'writing'), { recursive: true });
  await fs.writeFile(path.join(two, 'writing/mine'), 'preserve');
  await devices.sync();
  assert.match((await devices.list())[1].error!, /occupied/);
  assert.equal(await fs.readFile(path.join(two, 'writing/mine'), 'utf8'), 'preserve');
  assert.ok((await fs.lstat(path.join(root, 'second/.claude/skills/writing'))).isSymbolicLink());
  await assert.rejects(fs.lstat(path.join(root, 'second/.claude/skills/review')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(path.join(root, 'first/.codex/skills/review')), { code: 'ENOENT' });
  const remote = path.join(one, 'review/SKILL.md');
  const before = await fs.readFile(remote, 'utf8');
  const offline = path.join(root, 'first/offline');
  await fs.writeFile(offline, '');
  await fs.appendFile(path.join(review.canonicalPath, 'SKILL.md'), ' updated');
  await service.acceptChanges(review.id);
  await devices.sync();
  assert.match((await devices.list())[0].error!, /offline/);
  assert.equal(await fs.readFile(remote, 'utf8'), before);
  await fs.unlink(offline);
  await devices.sync();
  assert.equal(await fs.readFile(remote, 'utf8'), before + ' updated');
  await devices.connect({ ...first, paths: { ...paths, pi: '~/.pi/skills', claude: '~/new/claude' } });
  await devices.sync();
  assert.equal(await fs.readFile(path.join(root, 'first/.pi/skills/review/SKILL.md'), 'utf8'), before + ' updated');
  await assert.rejects(fs.lstat(path.join(one, 'review')), { code: 'ENOENT' });
  await devices.remove(first.id);
  await assert.rejects(fs.lstat(path.join(root, 'first/new/claude/review')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(two, 'writing/mine'), 'utf8'), 'preserve');
});
