import { useEffect, useMemo, useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from 'react';
import { useReducedMotion } from 'motion/react';
import {
  AlertCircle, ArrowDown, ArrowUp, Check, CircleDashed,
  FolderOpen, Layers, ArrowLeftRight, LayoutGrid, LoaderCircle, Plus, RefreshCw,
  Search, Settings, X,
} from 'lucide-react';
import type { BulkAction, SkillSummary, SyncStatus, UsageReport } from '../shared/types';
import { Button, RowMenu } from './AppControls';
import { DeviceIcon, deviceSummary, everywhere, harnessSummary, hasTarget, onDevice, onHarness, type Harness, type SyncDevice } from './Assignment';
import { Checkbox } from './components/ui/checkbox';
import { Switch } from './components/ui/switch';
import { Tooltip } from './components/ui/tooltip';
import { readCount } from './Usage';

type View = 'all' | 'exceptions' | 'review' | `device:${string}`;
export function needsRepair(skill: SkillSummary) {
  return skill.contentState === 'ready' && skill.enabled && skill.issues.some(issue => issue.message === 'Some links are missing.');
}
export function hasActiveLinks(skill: SkillSummary) {
  return !skill.enabled && skill.linkedDestinations.length > 0;
}
function inView(skill: SkillSummary, view: View, harnesses: Harness[], devices: SyncDevice[]) {
  const assignment = skill.assignment ?? everywhere;
  if (view === 'all') return true;
  if (view === 'exceptions') return !!assignment.deviceIds || harnessSummary(assignment, harnesses) !== null;
  if (view === 'review') return skill.contentState !== 'ready' || skill.issues.length > 0 || hasActiveLinks(skill);
  const device = devices.find(d => d.id === view.slice('device:'.length));
  return skill.enabled && !!device && onDevice(assignment, device.id) && device.harnessIds.some(id => onHarness(assignment, id));
}
const normalize = (s: string) => s.toLowerCase().replace(/[-_./]+/g, ' ').trim();
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

interface CollectionProps {
  skills: SkillSummary[];
  devices: SyncDevice[];
  harnesses: Harness[];
  usage: UsageReport | null;
  loaded: boolean;
  busy: boolean;
  workingRows: string[];
  inert: boolean;
  detailId?: string;
  chosen: string[];
  setChosen: Dispatch<SetStateAction<string[]>>;
  syncStatus: SyncStatus | null;
  syncing: boolean;
  revealLabel: string;
  notice: ReactNode;
  onSettings(origin: HTMLElement): void;
  onSync(): void;
  onSetup(origin: HTMLElement): void;
  onImport(origin: HTMLElement): void;
  onOpen(skill: SkillSummary, origin: HTMLElement, edit?: boolean): void;
  onToggle(skill: SkillSummary, repair?: boolean): void;
  onKeep(id: string): void;
  onRemoveLinks(id: string): void;
  onReveal(id: string): void;
  onDelete(skill: SkillSummary, origin?: HTMLElement): void;
  onBulk(action: BulkAction, origin: HTMLElement): void;
}

export function Collection(props: CollectionProps) {
  const { skills, devices, harnesses, usage, loaded, busy, workingRows, inert, chosen, setChosen, syncStatus, syncing } = props;
  const [view, setView] = useState<View>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ by: 'name' | 'reads'; descending: boolean }>({ by: 'name', descending: false });
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const keyboardRow = useRef<{ id: string; position: number } | null>(null);
  const reduceMotion = useReducedMotion();
  const isMac = window.skillsManager.platform === 'darwin';
  const views: { id: View; name: string; icon: ReactNode }[] = [
    { id: 'all', name: 'All skills', icon: <LayoutGrid size={17} /> },
    { id: 'exceptions', name: 'Exceptions', icon: <ArrowLeftRight size={17} /> },
    { id: 'review', name: 'Needs review', icon: <AlertCircle size={17} /> },
  ];
  const deviceViews = devices.map(device => ({ id: `device:${device.id}` as View, name: device.name, icon: <DeviceIcon id={device.id} />, error: device.error }));
  const title = [...views, ...deviceViews].find(item => item.id === view)?.name;
  const count = (id: View) => skills.filter(s => inView(s, id, harnesses, devices)).length;
  useEffect(() => {
    if (!title) setView('all');
  }, [title]);
  const index = useMemo(() => skills.map(skill => ({
    skill, name: normalize(skill.name),
    text: normalize([skill.name, skill.linkName, skill.description, ...skill.sources.map(s => s.repository ?? s.path)].join(' ')),
  })), [skills]);
  const filtered = useMemo(() => {
    const term = normalize(query);
    const words = term.split(/\s+/);
    const rank = (name: string) => name === term ? 0 : name.startsWith(term) ? 1 : words.every(w => name.includes(w)) ? 2 : 3;
    return index
      .filter(({ skill, text }) => inView(skill, view, harnesses, devices) && words.every(word => text.includes(word)))
      .sort((a, b) => {
        const direction = sort.descending ? -1 : 1;
        if (sort.by === 'name') return rank(a.name) - rank(b.name) || direction * collator.compare(a.name, b.name);
        const left = readCount(usage, a.skill.id), right = readCount(usage, b.skill.id);
        // Unknown counts stay last in both directions.
        const byReads = left === undefined || right === undefined
          ? Number(left === undefined) - Number(right === undefined) : direction * (left - right);
        return byReads || rank(a.name) - rank(b.name) || collator.compare(a.name, b.name);
      })
      .map(item => item.skill);
  }, [index, query, view, harnesses, devices, sort, usage]);
  const selected = filtered.filter(s => chosen.includes(s.id));
  const allSelected = selected.length > 0 && selected.length === filtered.length;
  const syncIssue = syncStatus?.lastResult && (!syncStatus.lastResult.ok || syncStatus.lastResult.conflicts.length > 0);
  const canSync = !!syncStatus?.config.directory;
  const syncLabel = syncIssue ? 'Sync issues' : syncing ? 'Syncing…' : 'Sync now';
  const usagePending = !usage || usage.scanning;
  const sortBy = (by: 'name' | 'reads') => setSort(current => ({ by, descending: current.by === by ? !current.descending : by === 'reads' }));
  const sortArrow = sort.descending ? <ArrowDown size={13} /> : <ArrowUp size={13} />;
  const selectAll = () => setChosen(filtered.map(skill => skill.id));
  useEffect(() => {
    setChosen([]);
    anchor.current = null;
    list.current?.scrollTo(0, 0);
  }, [query, view, setChosen]);
  useEffect(() => {
    setChosen(ids => ids.some(id => !filtered.some(skill => skill.id === id))
      ? ids.filter(id => filtered.some(skill => skill.id === id)) : ids);
  }, [filtered, setChosen]);
  useEffect(() => {
    if (inert) return;
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || document.querySelector('[role="menu"]')) return;
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      const command = e.metaKey || e.ctrlKey;
      if ((command && ['k', 'f'].includes(e.key.toLowerCase())) || (!command && !typing && e.key === '/')) {
        e.preventDefault();
        search.current?.select();
      } else if (command && e.key.toLowerCase() === 'i' && !busy) {
        e.preventDefault();
        props.onImport(e.target instanceof HTMLElement ? e.target : search.current!);
      } else if (e.key === 'Escape' && !props.detailId) {
        if (chosen.length) setChosen([]);
        else if (query) { setQuery(''); search.current?.focus(); }
        else setView('all');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [inert, busy, props.detailId, props.onImport, chosen.length, query, setChosen]);

  function selectRow(id: string, range: boolean) {
    const from = range ? filtered.findIndex(s => s.id === anchor.current) : -1;
    const to = filtered.findIndex(s => s.id === id);
    const ids = from < 0 ? [id] : filtered.slice(Math.min(from, to), Math.max(from, to) + 1).map(s => s.id);
    if (from < 0) anchor.current = id;
    setChosen(current => current.includes(id) ? current.filter(i => !ids.includes(i)) : [...new Set([...current, ...ids])]);
  }
  function focusRow(position: number) {
    if (position < 0 || !filtered.length) { search.current?.focus(); return; }
    const row = list.current?.querySelectorAll<HTMLButtonElement>('.skill-select')[Math.min(position, filtered.length - 1)];
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  }
  useEffect(() => {
    const previous = keyboardRow.current;
    if (!previous || workingRows.includes(previous.id)) return;
    keyboardRow.current = null;
    if (document.activeElement === document.body && !inert && !filtered.some(s => s.id === previous.id)) {
      focusRow(previous.position);
    }
  }, [filtered, workingRows, inert]);

  function clearFilters() { setView('all'); setQuery(''); search.current?.focus(); }
  return <>
    <aside className="app-sidebar" inert={inert}>
      <div className="brand"><span className="brand-symbol"><Layers size={20} strokeWidth={2.2} /></span>Skills Manager</div>
      <nav aria-label="Collection">
        {views.map(item => {
          const total = count(item.id);
          if (item.id === 'review' && !total && view !== 'review') return null;
          return <button key={item.id} aria-pressed={view === item.id} className={item.id === 'review' ? 'warning' : ''}
            onClick={() => setView(item.id)}>{item.icon}{item.name}<span className="nav-count">{total}</span></button>;
        })}
        <h2>Devices</h2>
        {deviceViews.map(item => <button key={item.id} aria-pressed={view === item.id} className={item.error ? 'warning' : ''} title={item.error ?? item.name}
          onClick={() => setView(item.id)}>
          {item.icon}<span className="nav-label">{item.name}</span>
          {item.error && <AlertCircle size={14} aria-label="Sync failed" />}<span className="nav-count">{count(item.id)}</span>
        </button>)}
      </nav>
      <div className="sidebar-actions">
        {canSync && <button className={syncIssue ? 'warning' : ''} disabled={busy || syncing}
          title={syncStatus.lastSyncAt ? new Date(syncStatus.lastSyncAt).toLocaleString() : syncLabel}
          onClick={event => syncIssue ? props.onSettings(event.currentTarget) : props.onSync()}>
          {syncIssue ? <AlertCircle size={16} /> : <RefreshCw size={16} className={syncing ? 'spin' : ''} />}{syncLabel}
        </button>}
        <button disabled={busy} onClick={event => props.onSetup(event.currentTarget)}><FolderOpen size={17} />Setup</button>
        <button disabled={busy} onClick={event => props.onSettings(event.currentTarget)}><Settings size={17} />Settings</button>
      </div>
    </aside>
    <main className="collection" inert={inert} aria-busy={busy}>
      <header className="toolbar">
        <h1>{title}</h1>
        <div className="search">
          <Search size={16} />
          <input ref={search} type="text" aria-label="Search skills" placeholder="Search skills" autoFocus spellCheck={false}
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); focusRow(e.key === 'ArrowDown' ? 0 : filtered.length - 1); }
              if (e.key === 'Enter' && filtered.length && !busy && !e.repeat) {
                e.preventDefault();
                if ((e.metaKey || e.ctrlKey) && filtered[0].contentState === 'ready') props.onToggle(filtered[0]);
                else props.onOpen(filtered[0], e.currentTarget);
              }
            }} />
          {query ? <button className="clear-search" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={15} /></button> : <kbd>{isMac ? '⌘ K' : 'Ctrl K'}</kbd>}
        </div>
        <button className="import-button" disabled={busy} title={isMac ? '⌘ I' : 'Ctrl I'} onClick={e => props.onImport(e.currentTarget)}><Plus size={16} />Import</button>
      </header>
      {props.notice}
      {filtered.length > 0 && <>
        <div className={selected.length ? 'list-heading selecting' : 'list-heading'}>
          <Checkbox aria-label="Select all visible skills" disabled={busy} checked={allSelected}
            aria-checked={selected.length && !allSelected ? 'mixed' : undefined} className={selected.length && !allSelected ? 'selection-partial' : undefined}
            onCheckedChange={() => allSelected ? setChosen([]) : selectAll()} />
          {selected.length ? <div className="bulk-bar" aria-label="Selected skills">
            <span role="status">{selected.length} selected</span>
            {selected.some(s => s.contentState === 'changed') && <Button disabled={busy || selected.some(s => !['ready', 'changed'].includes(s.contentState))} onClick={e => props.onBulk('keep', e.currentTarget)}>Keep current files</Button>}
            <Button disabled={busy || selected.some(s => s.contentState !== 'ready' || !hasTarget(s.assignment ?? everywhere, devices))} onClick={e => props.onBulk('enable', e.currentTarget)}>Enable</Button>
            <Button disabled={busy || selected.some(s => s.contentState === 'missing')} onClick={e => props.onBulk('disable', e.currentTarget)}>Disable</Button>
            <Button variant="ghost" className="danger-text text-red-400" disabled={busy || selected.some(s => s.contentState === 'missing')} onClick={e => props.onBulk('delete', e.currentTarget)}>Delete</Button>
            <Button variant="ghost" aria-label="Clear selection" onClick={() => setChosen([])}><X size={15} /></Button>
          </div> : <>
            <button className="sort-button" onClick={() => sortBy('name')} aria-label={sort.by === 'name' && !sort.descending ? 'Skill, sort Z to A' : 'Skill, sort A to Z'}>
              Skill {sort.by === 'name' && sortArrow}<span aria-live="polite">{filtered.length}</span>
            </button>
            <Tooltip side="bottom" className="max-w-64 [overflow-wrap:anywhere]" content={<>
              Recorded skill reads and activations on this computer, including audits.
              {!!usage?.sources.length && <><br />{usage.sources.join(' · ')}</>}
              {usage?.error && <><br />{usage.error}</>}
            </>}>
              <button className="sort-button reads-heading" aria-busy={usagePending} onClick={() => sortBy('reads')}
                aria-label={sort.by !== 'reads' || !sort.descending ? 'Reads, sort most first' : 'Reads, sort fewest first'}>
                {usagePending ? <LoaderCircle size={12} className="spin" /> : usage.error ? <AlertCircle size={12} /> : null}
                Reads{sort.by === 'reads' && sortArrow}
              </button>
            </Tooltip>
            <span className="dest-heading">Sync to</span>
            <span className="enabled-heading">Enabled</span>
          </>}
        </div>
        <div className="skill-list" ref={list} onKeyDown={e => {
          if (e.defaultPrevented || !(e.target instanceof HTMLElement) || !e.currentTarget.contains(e.target)) return;
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && !busy) { e.preventDefault(); selectAll(); }
        }}>
          {filtered.map((skill, position) => {
            const working = workingRows.includes(skill.id);
            const blocked = busy || working;
            const changed = skill.contentState === 'changed';
            const missing = skill.contentState === 'missing';
            const ready = skill.contentState === 'ready';
            const assignment = skill.assignment ?? everywhere;
            const reads = readCount(usage, skill.id);
            const onDevices = deviceSummary(assignment, devices);
            const onHarnesses = harnessSummary(assignment, harnesses);
            const onlyDevice = assignment.deviceIds && devices.filter(d => onDevice(assignment, d.id));
            const open = (origin: HTMLElement, edit = false) => props.onOpen(skill, origin, edit);
            return <article key={skill.id} className={['skill-row', props.detailId === skill.id && 'current', chosen.includes(skill.id) && 'is-selected'].filter(Boolean).join(' ')}>
              <Checkbox aria-label={`Select ${skill.name}`} disabled={busy} checked={chosen.includes(skill.id)}
                onClick={e => { e.preventDefault(); selectRow(skill.id, e.shiftKey); }} />
              <button className="skill-select" aria-label={`Open ${skill.name}`} aria-keyshortcuts="Space Enter"
                onClick={e => { if (!busy) open(e.currentTarget); }}
                onKeyDown={e => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); focusRow(position + (e.key === 'ArrowDown' ? 1 : -1)); }
                  if (e.key === ' ') {
                    e.preventDefault();
                    if (e.repeat || blocked) return;
                    if (e.shiftKey) selectRow(skill.id, false);
                    else if (ready) {
                      keyboardRow.current = { id: skill.id, position };
                      props.onToggle(skill);
                    }
                  }
                }}>
                <strong>{skill.name}</strong>
                {skill.description && <span>{skill.description}</span>}
              </button>
              <div className="row-reads">
                {reads !== undefined ? <>{reads.toLocaleString()}<span className="sr-only"> reads</span></>
                  : !usagePending && <><span aria-hidden="true">–</span><span className="sr-only">Reads unavailable</span></>}
              </div>
              <div className="row-destinations">
                {changed ? <button className="quick-fix" disabled={blocked} onClick={() => props.onKeep(skill.id)}><Check size={14} />Keep current files</button>
                : !ready ? <button className="quick-fix" onClick={e => open(e.currentTarget)}><AlertCircle size={14} />{missing ? 'Files missing' : 'Files need review'}</button>
                : needsRepair(skill) ? <button className="quick-fix" disabled={blocked} onClick={() => props.onToggle(skill, true)}>Repair</button>
                : hasActiveLinks(skill) ? <button className="quick-fix" disabled={blocked} onClick={() => props.onRemoveLinks(skill.id)}>Remove active links</button>
                : <button className="sync-scope" aria-label={`Edit sync for ${skill.name}`} title={[onDevices, onHarnesses].filter(Boolean).join(' · ') || undefined} disabled={blocked} onClick={e => open(e.currentTarget, true)}>
                  {!onDevices && !onHarnesses && <span className="sync-everywhere">Everywhere</span>}
                  {onDevices && <span>{onlyDevice?.length === 1 && <DeviceIcon id={onlyDevice[0]!.id} size={15} />}<span>{onDevices}</span></span>}
                  {onHarnesses && <small>{onHarnesses}</small>}
                </button>}
              </div>
              <div className="row-toggle">
                {ready ?
                  <Switch label={`${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`} checked={skill.enabled} thumbTransition={reduceMotion ? { duration: 0 } : undefined}
                    disabled={busy} aria-busy={working || undefined} className="skill-toggle [&>span]:sr-only px-1" onToggle={() => { if (!working) props.onToggle(skill); }} /> : <CircleDashed size={15} />}
              </div>
              <RowMenu label={`Actions for ${skill.name}`} actions={[
                ...(ready ? [{ label: 'Edit sync', disabled: blocked, onSelect: (origin: HTMLButtonElement | null) => { if (origin) open(origin, true); } }] : []),
                ...(!missing ? [{ label: props.revealLabel, disabled: blocked, onSelect: () => props.onReveal(skill.id) }] : []),
                { label: missing ? 'Remove from collection' : 'Delete skill', destructive: true, disabled: blocked, onSelect: origin => props.onDelete(skill, origin ?? undefined) },
              ]} />
            </article>;
          })}
        </div>
      </>}
      {(!loaded || !filtered.length) && <div className="empty">
        {!loaded ? <LoaderCircle className="spin" size={24} aria-label="Loading…" /> : <>
          <Layers size={32} />
          <h2>{!skills.length ? 'Bring your skills together' : query ? 'No matching skills' : view === 'review' ? 'No issues' : view === 'exceptions' ? 'No exceptions' : 'No skills on this device'}</h2>
          {!skills.length ? <Button variant="secondary" disabled={busy} onClick={e => props.onSetup(e.currentTarget)}><FolderOpen size={16} />Review existing skills</Button>
            : <Button disabled={busy} onClick={clearFilters}>Show all skills</Button>}
        </>}
      </div>}
    </main>
  </>;
}
