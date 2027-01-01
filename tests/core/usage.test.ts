import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createSkillsService } from '../../src/main/service';
import { resolvePaths } from '../../src/main/paths';
import { scanUsage } from '../../src/main/usage';

test('usage follows a managed skill across agents, compressed forks, failed tools and incremental writes', async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skills-usage-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const service = createSkillsService(resolvePaths(home));
  const folder = path.join(home, 'import/review');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: review\n---\nReview changes');
  const preview = await service.previewImport(folder);
  const { skills: [skill] } = await service.applyImport({
    previewId: preview.previewId, skillIds: [preview.skills[0].id], destinations: ['agents', 'claude'],
  });
  const timestamp = '2026-11-12T11:30:00Z';
  const file = '~/.agents/skills/review/SKILL.md';
  const codex = (payload: object) => JSON.stringify({ timestamp, type: 'response_item', payload }) + '\n';
  const read = (id: string, cmd: string) => codex({ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }), call_id: id });
  const output = (id: string, text: string) => codex({ type: 'function_call_output', output: text, call_id: id });
  const codexLog = path.join(home, '.codex/sessions/log.jsonl');
  const archive = path.join(home, '.codex/archived_sessions/log.jsonl.zst');
  const claude = path.join(home, '.claude/projects/example/session.jsonl');
  const opencode = path.join(home, '.local/share/opencode/opencode.db');
  for (const f of [codexLog, archive, claude, opencode]) await fs.mkdir(path.dirname(f), { recursive: true });
  const first = read('initial', 'cat ' + file) + output('initial', 'private skill contents');
  await fs.writeFile(archive, zstdCompressSync(first));
  const last = output('late', 'ok');
  await fs.writeFile(codexLog, first +
    read('fail', 'cat ' + file) + output('fail', 'Process exited with code 1') +
    read('mention', 'echo cat ' + file) + output('mention', file) +
    read('project', 'cat /project/.agents/skills/review/SKILL.md') + output('project', 'unrelated') +
    read('late', 'head -40 ' + file) + last.slice(0, 23));
  await fs.writeFile(claude, [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Skill', input: { skill: 'review' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Launched review' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'b', name: 'Read', input: { file_path: file } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'blocked', is_error: true }] },
  ].map(message => JSON.stringify({ timestamp, message })).join('\n'));
  const source = new DatabaseSync(opencode);
  source.exec('CREATE TABLE part(id TEXT, time_updated INTEGER, data TEXT)');
  source.prepare('INSERT INTO part VALUES(?,?,?)').run('oc', Date.parse(timestamp), JSON.stringify({
    tool: 'skill', state: { status: 'completed', input: { name: 'review' } },
  }));
  source.close();
  const initial = await scanUsage(home);
  assert.equal(initial.error, undefined);
  assert.deepEqual(initial.skills[skill.id].byAgent, { Codex: 1, 'Claude Code': 1, OpenCode: 1 });
  await fs.appendFile(codexLog, last.slice(23));
  const next = await scanUsage(home);
  assert.equal(next.skills[skill.id].reads, 4);
  assert.deepEqual(await scanUsage(home), next);
  assert.equal((await fs.readFile(path.join(home, '.skills-manager/reads.sqlite'))).includes('private skill contents'), false);
});
