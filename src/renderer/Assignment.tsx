import { useState, type ReactNode } from 'react';
import { ChevronDown, Laptop, Server } from 'lucide-react';
import type { Assignment, Destination, RemoteDevice } from '../shared/types';
import { Checkbox } from './components/ui/checkbox';
import { DestinationIcon } from './DestinationIcons';

export interface SyncDevice { id: string; name: string; harnessIds: string[]; error?: string }
export interface Harness { id: string; name: string; destination?: Destination }
export const everywhere: Assignment = { excludedHarnesses: [] };

export function syncDevices(destinations: Destination[], remotes: RemoteDevice[], platform: string): SyncDevice[] {
  const name = platform === 'darwin' ? 'This Mac' : platform === 'win32' ? 'This PC' : 'This computer';
  return [
    { id: 'local', name, harnessIds: destinations.filter(d => d.writable).map(d => d.id) },
    ...remotes.map(device => ({ id: device.id, name: device.name, harnessIds: Object.keys(device.paths), error: device.error })),
  ];
}
export function syncHarnesses(destinations: Destination[], devices: SyncDevice[]): Harness[] {
  return [...new Set(devices.flatMap(device => device.harnessIds))].map(id => {
    const destination = destinations.find(d => d.id === id);
    return { id, name: destination?.name ?? id, destination };
  });
}
export const onDevice = (assignment: Assignment, id: string) => !assignment.deviceIds || assignment.deviceIds.includes(id);
export const onHarness = (assignment: Assignment, id: string) => !assignment.excludedHarnesses.includes(id);
export const hasTarget = (assignment: Assignment, devices: SyncDevice[]) =>
  devices.some(device => onDevice(assignment, device.id) && device.harnessIds.some(id => onHarness(assignment, id)));
/** Harness folders on this computer covered by the assignment. */
export const localTargets = (assignment: Assignment, destinations: Destination[]) =>
  onDevice(assignment, 'local') ? destinations.filter(d => d.writable && onHarness(assignment, d.id)).map(d => d.id) : [];

function names(items: { id: string; name: string }[], included: (id: string) => boolean) {
  const chosen = items.filter(item => included(item.id));
  const excluded = items.filter(item => !included(item.id));
  if (!chosen.length) return 'None';
  return excluded.length === 1 && chosen.length > 1 ? `All except ${excluded[0]!.name}` : chosen.map(item => item.name).join(', ');
}
/** null means no restriction. */
export const deviceSummary = (assignment: Assignment, devices: SyncDevice[]) =>
  assignment.deviceIds ? names(devices, id => onDevice(assignment, id)) : null;
export const harnessSummary = (assignment: Assignment, harnesses: Harness[]) =>
  harnesses.some(h => !onHarness(assignment, h.id)) ? names(harnesses, id => onHarness(assignment, id)) : null;

export function DeviceIcon({ id, size = 17 }: { id: string; size?: number }) {
  return id === 'local' ? <Laptop size={size} /> : <Server size={size} />;
}

function Choices({ title, summary, items, checked, busy, onToggle }: {
  title: string; summary: string; items: { id: string; name: string; icon: ReactNode }[];
  checked: (id: string) => boolean; busy: boolean; onToggle: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return <div className="assignment-section" role="group" aria-label={title}>
    <button type="button" className="assignment-trigger" aria-expanded={open} onClick={() => setOpen(!open)}>
      <strong>{title}</strong>{!open && <span title={summary}>{summary}</span>}<ChevronDown size={15} />
    </button>
    {open && items.map(item => <label key={item.id} className="assignment-option">
      {item.icon}<span>{item.name}</span>
      <Checkbox aria-label={item.name} disabled={busy} checked={checked(item.id)} onCheckedChange={() => onToggle(item.id)} />
    </label>)}
  </div>;
}

export function AssignmentFields({ value, onChange, devices, harnesses, busy }: {
  value: Assignment; onChange: (value: Assignment) => void; devices: SyncDevice[]; harnesses: Harness[]; busy: boolean;
}) {
  function toggleDevice(id: string) {
    const ids = devices.map(d => d.id).filter(other => onDevice(value, other) !== (other === id));
    // Every device checked means future devices are included too.
    onChange({ excludedHarnesses: value.excludedHarnesses, ...(ids.length < devices.length ? { deviceIds: ids } : {}) });
  }
  function toggleHarness(id: string) {
    onChange({ ...value, excludedHarnesses: onHarness(value, id) ? [...value.excludedHarnesses, id] : value.excludedHarnesses.filter(other => other !== id) });
  }
  return <div className="assignment-fields">
    <Choices title="Devices" summary={deviceSummary(value, devices) ?? 'All'} busy={busy} checked={id => onDevice(value, id)} onToggle={toggleDevice}
      items={devices.map(d => ({ id: d.id, name: d.name, icon: <DeviceIcon id={d.id} /> }))} />
    <Choices title="Harnesses" summary={harnessSummary(value, harnesses) ?? 'All'} busy={busy} checked={id => onHarness(value, id)} onToggle={toggleHarness}
      items={harnesses.map(h => ({ id: h.id, name: h.name, icon: <DestinationIcon id={h.id} destination={h.destination} /> }))} />
  </div>;
}
