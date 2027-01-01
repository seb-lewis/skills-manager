import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { Destination, DeviceInput, RemoteDevice } from '../shared/types';
import { Button } from './AppControls';
import { DeviceIcon } from './Assignment';
import { DestinationIcon } from './DestinationIcons';
import { Checkbox } from './components/ui/checkbox';
import { Input } from './components/ui/input';

/** A harness folder relative to the home folder, as it would be on another device. */
function remotePath(destination: Destination, destinations: Destination[]): string {
  const sample = destinations.find(d => d.displayPath?.startsWith('~'));
  if (!sample) return '';
  const home = sample.path.slice(0, sample.path.length - sample.displayPath!.length + 1);
  const folder = destination.defaultPath ?? destination.path;
  return folder.startsWith(home) ? `~${folder.slice(home.length).replaceAll('\\', '/')}` : '';
}

export function DeviceSettings({ devices, destinations, busy, onConnect, onRemove, onRetry }: {
  devices: RemoteDevice[]; destinations: Destination[]; busy: boolean;
  onConnect: (input: DeviceInput, done: () => void) => void;
  onRemove: (id: string) => void; onRetry: () => void;
}) {
  const [editing, setEditing] = useState<RemoteDevice | null | undefined>();
  const adding = editing !== undefined;
  const [host, setHost] = useState('');
  const [user, setUser] = useState('');
  const [port, setPort] = useState('');
  const [name, setName] = useState('');
  const [paths, setPaths] = useState<Record<string, string>>({});
  const harnesses = destinations.filter(d => d.writable);
  function start(device: RemoteDevice | null) {
    setEditing(device);
    if (device) {
      setHost(device.host); setUser(device.user ?? ''); setPort(String(device.port ?? ''));
      setName(device.name); setPaths(device.paths);
      return;
    }
    setHost(''); setUser(''); setPort(''); setName('');
    setPaths(Object.fromEntries(harnesses.map(d => [d.id, remotePath(d, destinations)]).filter(([, folder]) => folder)));
  }
  function toggle(destination: Destination) {
    setPaths(current => {
      if (!(destination.id in current)) return { ...current, [destination.id]: remotePath(destination, destinations) };
      const { [destination.id]: _, ...rest } = current;
      return rest;
    });
  }
  const folders = Object.values(paths);
  return <>
    <div className="settings-section-heading">
      <h3>Devices</h3>
      {!adding && <Button size="compact" disabled={busy} onClick={() => start(null)}><Plus size={14} />Connect device</Button>}
    </div>
    {adding && <form className="destination-editor" onSubmit={event => {
      event.preventDefault();
      onConnect({
        id: editing?.id,
        name: name.trim() || host.trim(), host: host.trim(),
        ...(user.trim() ? { user: user.trim() } : {}), ...(port ? { port: Number(port) } : {}),
        paths: Object.fromEntries(Object.entries(paths).map(([id, folder]) => [id, folder.trim()])),
      }, () => setEditing(undefined));
    }}>
      {!editing && <div className="device-fields">
        <label>SSH host<Input size="compact" autoFocus required disabled={busy} spellCheck={false} value={host} onChange={event => setHost(event.target.value)} /></label>
        <label>User<Input size="compact" placeholder="Optional" disabled={busy} spellCheck={false} value={user} onChange={event => setUser(event.target.value)} /></label>
        <label>Port<Input size="compact" inputMode="numeric" pattern="[0-9]+" maxLength={5} placeholder="Optional" disabled={busy} value={port} onChange={event => setPort(event.target.value)} /></label>
      </div>}
      <div className="device-fields"><label>Name<Input size="compact" placeholder={host} disabled={busy} value={name} onChange={event => setName(event.target.value)} /></label></div>
      <div role="group" aria-label="Harnesses">
        {harnesses.map(d => <div className="device-harness" key={d.id}>
          <label><Checkbox disabled={busy} checked={d.id in paths} onCheckedChange={() => toggle(d)} /><DestinationIcon destination={d} />{d.name}</label>
          {d.id in paths && <Input size="compact" aria-label={`${d.name} folder`} disabled={busy} spellCheck={false} value={paths[d.id] ?? ''}
            onChange={event => setPaths(current => ({ ...current, [d.id]: event.target.value }))} />}
        </div>)}
      </div>
      <div className="destination-editor-actions">
        <Button type="button" size="compact" disabled={busy} onClick={() => setEditing(undefined)}>Cancel</Button>
        <Button size="compact" type="submit" variant="secondary" disabled={busy || !host.trim() || !folders.length || folders.some(folder => !folder.trim())}>{editing ? 'Save' : busy ? 'Connecting…' : 'Connect'}</Button>
      </div>
    </form>}
    {!adding && devices.length > 0 && <div className="destination-list">
      {devices.map(device => {
        const address = `${device.user ? `${device.user}@` : ''}${device.host}${device.port ? `:${device.port}` : ''}`;
        return <div className="destination-row" key={device.id}>
          <DeviceIcon id={device.id} />
          <div className="destination-meta">
            <strong>{device.name}</strong>
            {address !== device.name && <code title={address}>{address}</code>}
            {device.error && <small className="device-error" role="alert">{device.error}</small>}
          </div>
          <div className="destination-row-actions">
            <Button size="compact" disabled={busy} aria-label={`Edit ${device.name}`} onClick={() => start(device)}>Edit</Button>
            {device.error && <Button size="compact" disabled={busy} aria-label={`Retry ${device.name}`} onClick={onRetry}>Retry</Button>}
            <Button size="compact" variant="ghost" className="danger-text text-red-400" disabled={busy} aria-label={`Remove ${device.name}`} onClick={() => onRemove(device.id)}>Remove</Button>
          </div>
        </div>;
      })}
    </div>}
  </>;
}
