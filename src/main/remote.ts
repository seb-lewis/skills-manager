import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { RemoteDevice, StoredSkill } from '../shared/types';
import { validName } from '../shared/validation';
import { treeHash } from './discovery';

export type RemoteSkill = Pick<StoredSkill, 'id' | 'linkName' | 'canonicalPath' | 'contentHash'> & { harnesses: string[]; pendingReview: boolean };

async function sshArgs({ host, port, user }: RemoteDevice): Promise<string[]> {
  if (!/^[a-z0-9:][a-z0-9._:%-]*$/i.test(host)) throw new Error('Invalid SSH host.');
  if (user !== undefined && !/^[a-z0-9_][a-z0-9._-]*$/i.test(user)) throw new Error('Invalid SSH user.');
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid SSH port.');
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10'];
  if (user) args.push('-l', user);
  if (port) args.push('-p', String(port));
  // The macOS Tailscale client publishes its verified keys under fully qualified names.
  if (process.platform === 'darwin' && /\.ts\.net\.?$/i.test(host) && (!port || port === 22)) {
    const file = path.join(os.homedir(), 'Library/Application Support/tailscale/ssh_known_hosts');
    const fqdn = host.replace(/\.?$/, '.');
    const keys = await fs.readFile(file, 'utf8').catch(() => '');
    if (keys.split('\n').some(line => line.startsWith(fqdn + ' '))) {
      args.push('-o', `UserKnownHostsFile="${file}"`, '-o', 'UpdateHostKeys=no', '-o', `HostKeyAlias=${fqdn}`);
    }
  }
  return [...args, '--', host, 'python3', '-'];
}

// Send only data on stdin. The remote shell sees a fixed command, never a folder or skill name.
async function run(device: RemoteDevice, skills?: RemoteSkill[], uploads?: Record<string, Entry[]>): Promise<string[]> {
  const args = await sshArgs(device);
  if (!/^[a-f0-9-]+$/.test(device.id) || !Object.keys(device.paths).length) throw new Error('Invalid device.');
  const plan = skills?.map(({ id, linkName, harnesses, contentHash, pendingReview }) => {
    if (!validName(linkName) || !/^[a-f0-9-]+$/.test(id) || !/^[a-f0-9]{64}$/.test(contentHash)) throw new Error('Invalid skill.');
    return { id, linkName, harnesses, contentHash, pendingReview };
  });
  const data = await promisify(gzip)(JSON.stringify({ device: device.id, paths: device.paths, skills: plan, uploads }));
  const child = spawn('ssh', args, { timeout: 120_000, windowsHide: true });
  let output = '', error = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  await new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(error.trim() || 'SSH connection closed.')));
    child.stdin.on('error', err => { if ((err as NodeJS.ErrnoException).code !== 'EPIPE') reject(err); });
    child.stdin.end(`payload = b'${data.toString('base64')}'\n${receiver}`);
  });
  const result = JSON.parse(output.trim());
  if (result.error) throw new Error(result.error);
  return result.missing ?? [];
}

type Entry = { name: string; data?: string; executable?: boolean; link?: string };

async function readSkill(skill: RemoteSkill): Promise<Entry[]> {
  const entries: Entry[] = [];
  const root = skill.canonicalPath;
  async function walk(dir: string) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      const name = path.relative(root, file).split(path.sep).join('/');
      if (item.isDirectory()) {
        entries.push({ name });
        await walk(file);
      } else if (item.isSymbolicLink()) {
        entries.push({ name, link: (await fs.readlink(file)).split(path.sep).join('/') });
      } else if (item.isFile()) {
        entries.push({ name, executable: !!((await fs.stat(file)).mode & 0o111), data: await fs.readFile(file, 'base64') });
      } else throw new Error(`Unsupported skill file: ${name}`);
    }
  }
  await walk(root);
  if (await treeHash(root) !== skill.contentHash) throw new Error(`Skill changed during sync: ${skill.linkName}`);
  return entries;
}

export async function probeDevice(device: RemoteDevice): Promise<void> {
  await run(device);
}

export async function deployDevice(device: RemoteDevice, skills: RemoteSkill[]): Promise<void> {
  const missing = new Set(await run(device, skills));
  if (!missing.size) return;
  const uploads: Record<string, Entry[]> = {};
  for (const skill of skills) if (missing.has(skill.id)) uploads[skill.id] = await readSkill(skill);
  await run(device, skills, uploads);
}

// Linux receiver. Each device owns a private set of immutable versions. Only exact
// links into that namespace may be replaced or removed in a harness directory.
const receiver = String.raw`
import base64, gzip, json, os, re, shutil, sys, tempfile, uuid
from pathlib import Path

def require(condition, message):
    if not condition:
        raise ValueError(message)

def publish(store, target, entries):
    with tempfile.TemporaryDirectory(dir=store) as temp:
        stage = Path(temp) / "skill"
        stage.mkdir()
        for item in entries:
            name = Path(item["name"])
            require(not name.is_absolute() and ".." not in name.parts, "Invalid skill entry")
            out = stage / name
            require(out.parent.resolve() == out.parent, "Linked parent directory")
            if "link" in item:
                link = Path(item["link"])
                require(not link.is_absolute(), "Absolute skill link")
                out.symlink_to(link)
            elif "data" in item:
                with out.open("xb") as f:
                    f.write(base64.b64decode(item["data"], validate=True))
                if item["executable"]:
                    out.chmod(0o755)
            else:
                out.mkdir()
        for item in entries:
            if "link" in item:
                require(stage in (stage / item["name"]).resolve(strict=True).parents, "Link escapes skill")
        require((stage / "SKILL.md").is_file(), "Missing SKILL.md")
        stage.rename(target)

def main(request):
    home = Path.home().resolve()
    manager = home / ".skills-manager"
    store = manager / "remote" / request["device"]
    for directory in (manager, store.parent, store):
        require(not directory.is_symlink() and (not directory.exists() or directory.is_dir()), "Invalid store: " + str(directory))
    folders = {}
    for key, raw in request["paths"].items():
        folder = Path(raw).expanduser()
        require(folder.is_absolute() and ".." not in folder.parts and folder.resolve() == folder, "Use an absolute or ~/ folder without links: " + raw)
        require(folder != home and folder not in home.parents and ".system" not in folder.parts
                and folder.parts[1] not in {"bin","sbin","usr","etc","lib","lib64","dev","proc","sys","boot"}
                and manager not in folder.parents and manager != folder and not (folder / "SKILL.md").exists(), "Invalid harness folder: " + raw)
        for other in folders.values():
            require(folder != other and folder not in other.parents and other not in folder.parents, "Overlapping harness folders")
        folders[key] = folder
    for folder in [store, *folders.values()]:
        parent = next(p for p in [folder, *folder.parents] if p.exists())
        require(parent.is_dir() and os.access(parent, os.W_OK | os.X_OK), "Cannot write to " + str(parent))
    if "skills" not in request:
        return {}
    desired = {}
    versions = {}
    conflicts = []
    for skill in request["skills"]:
        target = store / (skill["id"] + "-" + skill["contentHash"])
        require(not target.is_symlink() and (not target.exists() or (target / "SKILL.md").is_file()), "Invalid stored skill: " + skill["linkName"])
        if skill["pendingReview"] and not target.exists():
            continue
        versions[skill["id"]] = target
        for harness in skill["harnesses"]:
            link = folders[harness] / skill["linkName"]
            require(link not in desired, "Duplicate destination: " + str(link))
            desired[link] = target
    index = store / "links.json"
    require(not index.is_symlink(), "Invalid remote index")
    previous = json.loads(index.read_text()) if index.exists() else {}
    owned = {}
    for name, value in previous.items():
        link, target = Path(name), Path(value)
        # A harness folder may have moved since the last successful sync.
        require(link.is_absolute() and link.parent.resolve() == link.parent and ".system" not in link.parts
                and target.parent == store and re.fullmatch("[a-f0-9-]+-[a-f0-9]{64}", target.name)
                and not link.name.startswith("."), "Invalid remote link record")
        if link.is_symlink() and os.readlink(link) == value:
            owned[link] = target
    for link, target in list(desired.items()):
        if os.path.lexists(link) and link not in owned:
            if not link.is_symlink() or os.readlink(link) != str(target):
                conflicts.append("Destination occupied: " + str(link))
                del desired[link]
    active = set(desired.values())
    versions = {key: target for key, target in versions.items() if target in active}
    missing = [key for key, target in versions.items() if not target.exists()]
    if missing and "uploads" not in request:
        return {"missing": missing}
    result = {"missing": [], "error": "\n".join(conflicts)}
    if not desired and not previous:
        return result
    store.mkdir(parents=True, exist_ok=True, mode=0o700)
    for key in missing:
        publish(store, versions[key], request["uploads"][key])
    if owned == desired and len(previous) == len(owned):
        return result
    for link, target in desired.items():
        if owned.get(link) == target:
            continue
        link.parent.mkdir(parents=True, exist_ok=True)
        if link in owned:
            tmp = link.parent / (".skills-manager-" + uuid.uuid4().hex)
            tmp.symlink_to(target)
            try:
                require(link.is_symlink() and os.readlink(link) == str(owned[link]), "Link changed: " + str(link))
                tmp.replace(link)
            finally:
                tmp.unlink(missing_ok=True)
        elif not os.path.lexists(link):
            link.symlink_to(target)
    for link in owned.keys() - desired.keys():
        if link.is_symlink() and os.readlink(link) == str(owned[link]):
            link.unlink()
    with tempfile.NamedTemporaryFile(mode="w", dir=store, delete=False) as temp:
        json.dump({str(k): str(v) for k, v in desired.items()}, temp)
    os.replace(temp.name, index)
    for old in set(previous.values()) - set(map(str, desired.values())):
        if Path(old).is_dir() and not Path(old).is_symlink():
            shutil.rmtree(old)
    if not desired:
        index.unlink()
        if not any(store.iterdir()):
            store.rmdir()
    return result

try:
    print(json.dumps(main(json.loads(gzip.decompress(base64.b64decode(payload))))))
except Exception as error:
    sys.exit(str(error))
`;
