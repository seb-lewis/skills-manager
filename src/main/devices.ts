import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Assignment, DeviceInput, RemoteDevice, SkillSummary } from '../shared/types';
import { atomicJson } from './catalog';
import { deployDevice, probeDevice } from './remote';
import type { SkillsService } from './service';

export function createDevices(service: SkillsService, changed: () => void) {
  const file = path.join(service.paths.store, 'devices.json');
  const errors = new Map<string, string>();
  const running = new Map<string, Promise<void>>();
  const pending = new Set<string>();
  const removing = new Set<string>();
  let stopped = false;

  async function list(): Promise<RemoteDevice[]> {
    const raw = await fs.readFile(file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    });
    const devices: RemoteDevice[] = JSON.parse(raw);
    return devices.map(device => ({ ...device, error: errors.get(device.id) }));
  }

  async function save(devices: RemoteDevice[]) {
    await atomicJson(file, devices.map(({ error, ...device }) => device));
    return list();
  }

  async function connect(input: DeviceInput) {
    const devices = await list();
    const current = devices.find(d => d.id === input.id);
    if (input.id !== undefined && (!current || current.host !== input.host || current.user !== input.user || current.port !== input.port)) {
      throw new Error('Unknown connection.');
    }
    const device = { ...input, id: current?.id ?? randomUUID() };
    if (devices.some(d => d.id !== device.id && (d.name === device.name ||
      (d.host === device.host && d.user === device.user && (d.port ?? 22) === (device.port ?? 22))))) {
      throw new Error('Device already connected.');
    }
    await probeDevice(device);
    return save(current ? devices.map(d => d.id === current.id ? device : d) : [...devices, device]);
  }

  async function remove(id: string) {
    const devices = await list();
    const device = devices.find(d => d.id === id);
    if (!device) throw new Error('Device not found.');
    removing.add(id);
    pending.delete(id);
    try {
      await running.get(id);
      await deployDevice(device, []);
      errors.delete(id);
      return await save(devices.filter(d => d.id !== id));
    } finally {
      removing.delete(id);
    }
  }

  async function validate(assignment: Assignment) {
    const { deviceIds, excludedHarnesses } = assignment;
    const devices = await list();
    const targets = [
      { id: 'local', harnesses: service.paths.destinations.filter(d => d.writable).map(d => d.id) },
      ...devices.map(d => ({ id: d.id, harnesses: Object.keys(d.paths) })),
    ];
    if (deviceIds?.some(id => !targets.some(t => t.id === id))) throw new Error('Unknown device.');
    if (!targets.some(t => (!deviceIds || deviceIds.includes(t.id)) && t.harnesses.some(h => !excludedHarnesses.includes(h)))) {
      throw new Error('Choose a device with a selected harness.');
    }
    return assignment;
  }

  function report(id: string, message?: string) {
    if (errors.get(id) === message) return;
    if (message) errors.set(id, message);
    else errors.delete(id);
    changed();
  }

  async function deploy(device: RemoteDevice, snapshot: Promise<SkillSummary[]>) {
    const skills = await snapshot;
    const selected = skills.flatMap(skill => {
      if (!skill.enabled || (skill.assignment?.deviceIds && !skill.assignment.deviceIds.includes(device.id))) return [];
      const harnesses = Object.keys(device.paths).filter(id => !skill.assignment?.excludedHarnesses.includes(id));
      if (!harnesses.length) return [];
      const pendingReview = skill.contentState !== 'ready';
      return [{ id: skill.id, linkName: skill.linkName, canonicalPath: skill.canonicalPath, contentHash: skill.contentHash, pendingReview, harnesses }];
    });
    await deployDevice(device, selected);
  }

  // One outstanding transfer per device. Further changes collapse into one fresh snapshot.
  async function sync(only?: string): Promise<void> {
    const devices = await list();
    let snapshot: Promise<SkillSummary[]> | undefined;
    await Promise.all(devices.map(device => {
      const { id } = device;
      if (stopped || removing.has(id) || (only && only !== id)) return;
      if (running.has(id)) {
        pending.add(id);
        return running.get(id);
      }
      snapshot ??= service.withTransaction(async tx => {
        if (await tx.hasPendingOperations()) throw new Error('Finish recovery before syncing.');
        return tx.list({ checkLinks: false });
      });
      const task = deploy(device, snapshot).then(
        () => report(id),
        error => report(id, error instanceof Error ? error.message : String(error)),
      ).finally(() => {
        running.delete(id);
        if (pending.delete(id)) return sync(id);
      });
      running.set(id, task);
      return task;
    }));
  }

  let timer: NodeJS.Timeout | undefined;
  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => void sync().catch(console.error), 200);
  }
  const interval = setInterval(schedule, 60_000);
  interval.unref();
  async function stop() {
    stopped = true;
    clearInterval(interval);
    clearTimeout(timer);
    await Promise.all(running.values());
  }
  return { list, connect, remove, validate, sync, schedule, stop };
}
