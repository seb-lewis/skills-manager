import { createReadStream, existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createZstdDecompress } from 'node:zlib';
import type { UsageReport } from '../shared/types';
import { readCatalog } from './catalog';
import { resolvePaths } from './paths';

type ReadEvent = { key: string; skill: string; at: number };
type Tool = { name: string; input: Record<string, string>; id: string };
type Agent = 'Claude Code' | 'Codex' | 'Pi' | 'OpenCode' | 'Antigravity';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const failed = /No such file or directory|Permission denied|exited with code [1-9]|^Exit code:\s*[1-9]|^\[BLOCKED\]|^Tool call failed|^Error:|\[exit:[1-9]|"exit_code"\s*:\s*[1-9]|^Script running with cell ID|^Script failed/im;

// Extract literal reads only. Never execute agent commands or count a mention, listing or edit.
function targets({ name, input }: Tool): string[] {
  const tool = name.split('__').pop()!;
  if (tool === 'Skill' || tool === 'skill') return [input.skill ?? input.name].filter(Boolean);
  if (['Read', 'read', 'ctx_read', 'read_file'].includes(tool)) {
    const file = input.file_path ?? input.filePath ?? input.path;
    return file?.endsWith('SKILL.md') ? [file] : [];
  }
  if (!['Bash', 'bash', 'exec_command', 'ctx_shell', 'exec', 'shell_command', 'shell'].includes(tool)) return [];
  const command = input.cmd ?? input.command ?? '';
  if (typeof command !== 'string') return [];
  const result = new Set<string>();
  for (const part of command.split(/[;&|\n]/)) {
    if (!part.includes('SKILL.md') || /^\s*(?:#|echo\b|printf\b|cat\s*<<)/.test(part)) continue;
    const read = part.match(/(?:^|[\s"'`(])(?:\/bin\/)?(?:cat|head|tail|sed|less|bat|Get-Content|readFile(?:Sync)?|ctx_read)(?:\s|\()/i);
    if (!read && !/(?:ctx_read|\.read_text\(|\.readFile\()/.test(part)) continue;
    const args = part.slice(read?.index ?? 0);
    for (const match of args.matchAll(/(?:~|\$HOME|[A-Za-z]:)?(?:[\\/][^\s"'\x60;|()<>\\/]+)+[\\/]SKILL\.md(?=$|[\s"'\x60),;\\])/gi)) result.add(match[0]);
  }
  return [...result];
}

function toolOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(block => block?.text ?? '').join('\n');
  return '';
}

async function scanFile(file: string, agent: Agent, start: number, end: number) {
  const events: ReadEvent[] = [];
  const pending = new Map<string, { skills: string[]; offset: number }>();
  let position = start;
  function line(bytes: Buffer) {
    const offset = position;
    position += bytes.length + 1;
    if (!bytes.includes('SKILL.md') && !bytes.includes('"Skill"') && !pending.size) return;
    if (agent === 'Codex' && !bytes.includes('"response_item"')) return;
    if (agent === 'Claude Code' && !bytes.includes('"tool_use_id"') && !bytes.includes('"tool_use"')) return;
    let row;
    try { row = JSON.parse(bytes.toString()); } catch { return; }
    const at = Date.parse(row.timestamp ?? row.created_at);
    if (!Number.isFinite(at)) return;
    function call(tool: Tool) {
      if (!tool.id || !tool.input || typeof tool.name !== 'string') return;
      const skills = targets(tool);
      if (skills.length) pending.set(tool.id, { skills, offset });
    }
    function finish(id: string, output: unknown, error = false) {
      const saved = pending.get(id);
      if (!saved) return;
      pending.delete(id);
      const text = toolOutput(output);
      if (error || !text.trim() || failed.test(text.slice(0, 1500))) return;
      for (const skill of saved.skills) events.push({ key: id, skill, at });
    }
    if (agent === 'Antigravity') {
      if (row.type === 'GENERIC' && pending.size) {
        finish(pending.keys().next().value!, row.content, row.status !== 'DONE');
      }
      if (row.type === 'PLANNER_RESPONSE' && row.status === 'DONE') {
        for (const [i, tool] of (row.tool_calls ?? []).entries()) {
          if (tool.name === 'read_file' && tool.args?.Path?.endsWith('/SKILL.md')) {
            call({ id: file + ':' + row.step_index + ':' + i, name: 'read_file', input: { path: tool.args.Path } });
          }
        }
      }
    } else if (agent === 'Codex') {
      if (row.type !== 'response_item') return;
      const item = row.payload;
      if (!item) return;
      if (item.type === 'custom_tool_call') call({ id: item.call_id, name: item.name, input: { cmd: item.input } });
      if (item.type === 'function_call') {
        let input;
        try { input = JSON.parse(item.arguments); } catch { return; }
        call({ id: item.call_id, name: item.name, input });
      }
      if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') finish(item.call_id, item.output);
      if (item.type === 'message' && item.role === 'user' && Array.isArray(item.content)) {
        for (const block of item.content) {
          const skill = block.text?.match(/^\s*<skill>\s*<name>[^<]+<\/name>\s*<path>([^<]+\/SKILL\.md)<\/path>/)?.[1];
          if (skill) events.push({ key: item.id ?? row.timestamp, skill, at });
        }
      }
    } else {
      const msg = row.message;
      if (msg?.role === 'toolResult') finish(msg.toolCallId, msg.content, msg.isError);
      if (!Array.isArray(msg?.content)) return;
      for (const block of msg.content) {
        if (msg.role === 'assistant' && (block.type === 'tool_use' || block.type === 'toolCall')) {
          call({ id: block.id, name: block.name, input: block.input ?? block.arguments });
        }
        if (msg.role === 'user' && block.type === 'tool_result') finish(block.tool_use_id, block.content, block.is_error);
      }
    }
  }
  const compressed = file.endsWith('.zst');
  const raw = createReadStream(file, { start, end: end - 1, highWaterMark: 512 * 1024 });
  const stream = compressed ? raw.pipe(createZstdDecompress({ chunkSize: 512 * 1024 })) : raw;
  if (compressed) raw.on('error', error => stream.destroy(error));
  const empty = Buffer.alloc(0);
  let remainder = empty;
  try {
    for await (const chunk of stream) {
      let from = 0;
      let to;
      while ((to = chunk.indexOf(10, from)) !== -1) {
        line(remainder.length ? Buffer.concat([remainder, chunk.subarray(from, to)]) : chunk.subarray(from, to));
        remainder = empty;
        from = to + 1;
      }
      if (from < chunk.length) remainder = Buffer.concat([remainder, chunk.subarray(from)]);
    }
    if (remainder.length) line(remainder);
  } finally {
    raw.destroy();
  }
  // Retry an incomplete final line or a tool whose response lands on the next pass.
  let cursor = position - (remainder.length ? remainder.length + 1 : 0);
  for (const call of pending.values()) cursor = Math.min(cursor, call.offset);
  return { events, cursor: compressed ? end : cursor };
}

export async function scanUsage(home: string, progress?: (report: UsageReport) => void): Promise<UsageReport> {
  const paths = resolvePaths(home);
  const catalog = await readCatalog(paths.catalog);
  if (!catalog.length) return { scanning: false, sources: [], skills: {} };
  const sources = new Set<string>();
  const aliases = new Map<string, string>();
  const names = new Map<string, string>();
  const normalize = (s: string) => s.replaceAll('\\', '/').replace(/^(?:~|\$HOME)\//, home.replaceAll('\\', '/') + '/').toLowerCase();
  const roots = [...paths.destinations, ...paths.builtInDestinations];
  for (const skill of catalog) {
    for (const name of [skill.name, skill.linkName]) names.set(name.toLowerCase(), skill.id);
    for (const dir of [skill.canonicalPath, ...roots.map(r => path.join(r.path, skill.linkName)), ...skill.sources.filter(s => s.replaced).map(s => s.path)]) {
      aliases.set(normalize(path.join(dir, 'SKILL.md')), skill.id);
    }
  }
  await fs.mkdir(paths.store, { recursive: true });
  const cache = path.join(paths.store, 'reads.sqlite');
  const db = new DatabaseSync(cache);
  if (process.platform !== 'win32') await fs.chmod(cache, 0o600);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS files(key TEXT PRIMARY KEY, size INTEGER, mtime REAL, cursor INTEGER);
    CREATE TABLE IF NOT EXISTS reads(agent TEXT, event TEXT, skill TEXT, at INTEGER, PRIMARY KEY(agent,event,skill)) WITHOUT ROWID;`);
  const checkpoints = new Map(db.prepare('SELECT * FROM files').all().map(row => [row.key, row]));
  const save = db.prepare('INSERT OR REPLACE INTO files VALUES(?,?,?,?)');
  const insert = db.prepare('INSERT OR IGNORE INTO reads VALUES(?,?,?,?)');
  let errors = 0;
  function store(agent: Agent, { key, at, skill }: ReadEvent) {
    if (typeof skill !== 'string' || !Number.isFinite(at)) return;
    const id = skill.endsWith('SKILL.md') ? aliases.get(normalize(skill)) : names.get(skill.toLowerCase());
    if (id) insert.run(agent, digest(key), id, at);
  }
  function report(scanning: boolean): UsageReport {
    const usage: UsageReport = { scanning, skills: {}, sources: [...sources] };
    const days = new Map(db.prepare(`SELECT skill, count(DISTINCT date(at / 1000, 'unixepoch', 'localtime')) n
      FROM reads GROUP BY skill`).all().map(row => [row.skill, Number(row.n)]));
    if (errors) usage.error = 'Some history could not be read.';
    for (const row of db.prepare('SELECT agent,skill,count(*) AS n,max(at) AS last FROM reads GROUP BY agent,skill').all()) {
      const stats = usage.skills[String(row.skill)] ??= { reads: 0, days: days.get(row.skill)!, byAgent: {} };
      stats.byAgent[String(row.agent)] = Number(row.n);
      stats.reads += Number(row.n);
      const last = new Date(Number(row.last)).toISOString();
      if (!stats.lastRead || stats.lastRead < last) stats.lastRead = last;
    }
    return usage;
  }
  let lastUpdate = 0;
  async function visit(file: string, agent: Agent) {
    const { size, mtimeMs } = statSync(file);
    if (!size) return;
    const key = digest(file);
    const prev = checkpoints.get(key);
    if (prev && prev.size === size && prev.mtime === mtimeMs) return;
    const start = prev && Number(prev.size) < size && !file.endsWith('.zst') ? Number(prev.cursor) : 0;
    const { events, cursor } = await scanFile(file, agent, start, size);
    db.exec('BEGIN');
    try {
      for (const event of events) store(agent, event);
      save.run(key, size, mtimeMs, cursor);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (progress && Date.now() - lastUpdate > 3000) {
      lastUpdate = Date.now();
      progress(report(true));
    }
  }
  try {
    const folders: [Agent, string][] = [
      ['Claude Code', '.claude/projects'],
      ['Pi', '.pi/agent/sessions'],
      ['Antigravity', '.gemini/antigravity-cli/brain'],
      ['Codex', '.codex/sessions'],
      ['Codex', '.codex/archived_sessions'],
    ];
    for (const [agent, dir] of folders) {
      const root = path.join(home, dir);
      if (!existsSync(root)) continue;
      sources.add(agent);
      try {
        const entries = await fs.readdir(root, { recursive: agent !== 'Antigravity', withFileTypes: true });
        for (const entry of entries) {
          let file: string;
          if (agent === 'Antigravity') {
            if (!entry.isDirectory()) continue;
            file = path.join(root, entry.name, '.system_generated/logs/transcript_full.jsonl');
            if (!existsSync(file)) continue;
          } else {
            if (!entry.isFile() || !/\.jsonl(\.zst)?$/.test(entry.name)) continue;
            file = path.join(entry.parentPath, entry.name);
          }
          try { await visit(file, agent); }
          catch { errors++; }
        }
      } catch { errors++; }
    }
    for (const [agent, file] of [
      ['OpenCode', path.join(home, '.local/share/opencode/opencode.db')],
      ['Antigravity', path.join(home, '.t3/userdata/statev2.sqlite')],
    ] as const) {
      if (!existsSync(file)) continue;
      sources.add(agent);
      const key = digest(file);
      const cursor = Number(checkpoints.get(key)?.cursor ?? 0);
      try {
        const source = new DatabaseSync(file, { readOnly: true });
        try {
          const events: ReadEvent[] = [];
          let next = cursor;
          if (agent === 'OpenCode') {
            // Revisit in-flight calls when their result arrives, without scanning older outputs.
            const rows = source.prepare(`SELECT rowid, id, time_updated, json_extract(data,'$.tool') tool,
              json_extract(data,'$.state.status') status, json_extract(data,'$.state.input') input,
              json_extract(data,'$.state.time.end') ended FROM part
              WHERE rowid > ? AND (instr(data,'SKILL.md') OR instr(data,'"skill"'))
                AND json_extract(data,'$.tool') IN ('skill','read','bash') ORDER BY rowid`);
            next = Number(source.prepare('SELECT max(rowid) AS last FROM part').get()?.last ?? 0);
            for (const row of rows.all(cursor)) {
              if (row.status === 'running' || row.status === 'pending') next = Math.min(next, Number(row.rowid) - 1);
              if (row.status !== 'completed' || typeof row.input !== 'string') continue;
              const input = JSON.parse(row.input);
              for (const skill of targets({ id: String(row.id), name: String(row.tool), input })) {
                events.push({ key: String(row.id), skill, at: Number(row.ended ?? row.time_updated) });
              }
            }
          } else {
            // T3-hosted Antigravity publishes completed tool metadata separately from the CLI.
            next = Date.now();
            const rows = source.prepare(`SELECT ti.turn_item_id id, ti.updated_at at, json_extract(ti.payload_json,'$.input.Path') file
              FROM orchestration_v2_projection_runs r CROSS JOIN orchestration_v2_projection_turn_items ti ON ti.run_id=r.run_id
              WHERE r.provider='antigravity' AND (r.completed_at IS NULL OR r.completed_at >= ?)
                AND ti.type='dynamic_tool' AND ti.status='completed' AND json_extract(ti.payload_json,'$.toolName')='Read'
                AND json_extract(ti.payload_json,'$.input.Path') LIKE '%/SKILL.md'`);
            for (const row of rows.all(new Date(cursor).toISOString())) {
              events.push({ key: String(row.id), skill: String(row.file), at: Date.parse(String(row.at)) });
            }
          }
          db.exec('BEGIN');
          for (const event of events) store(agent, event);
          save.run(key, 0, Date.now(), next);
          db.exec('COMMIT');
        } finally { source.close(); }
      } catch {
        if (db.isTransaction) db.exec('ROLLBACK');
        errors++;
      }
    }
    return report(false);
  } finally { db.close(); }
}
