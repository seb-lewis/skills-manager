import { Button, AppDialog, AppAccordion } from "./AppControls";
import { Collection, needsRepair, hasActiveLinks } from "./Collection";
import { AssignmentFields, everywhere, hasTarget, localTargets, onDevice, syncDevices, syncHarnesses } from "./Assignment";
import { DeviceSettings } from "./DeviceSettings";
import { SkillReads } from "./Usage";
import { DestinationIcon, DestinationIconPicker } from "./DestinationIcons";
import { Checkbox } from './components/ui/checkbox';
import { Input } from './components/ui/input';
import { DialogTitle } from './components/ui/dialog';
import { MotionConfig } from 'motion/react';
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import { X, FolderOpen, ArrowUpRight, Plus } from "lucide-react";
import type {
  Assignment,
  BulkAction,
  RemoteDevice,
  RestorePreview,
  Destination,
  ImportPreview,
  SetupPreview,
  SkillDetail,
  SkillSummary,
  SkillsBridge,
  SyncStatus,
  UsageReport,
} from "../shared/types";
import "./style.css";
import { validName, sameName } from "../shared/validation";
import { SetupReview } from "./SetupReview";
import { RestoreReview } from "./RestoreReview";
import { ErrorNotice } from "./ErrorNotice";

declare global {
  interface Window {
    skillsManager: SkillsBridge;
  }
}
type Review =
  | { kind: "import"; preview: ImportPreview }
  | { kind: "setup"; preview: SetupPreview };

function setupSelection(preview: Pick<SetupPreview, "skills" | "conflicts" | "existing">, skipExisting = false): string[] {
  const conflictIds = new Set(preview.conflicts.flatMap((conflict) => conflict.skillIds));
  return preview.skills
    .filter((skill) => !skill.external && !skill.issues.length && !conflictIds.has(skill.id) && (!skipExisting || !preview.existing.some(item => item.name === skill.name && item.contentHash === skill.contentHash)))
    .map((skill) => skill.id);
}

function hasInvalidConflictNames(preview: Pick<SetupPreview, "skills" | "conflicts">, selected: string[], edited: Record<string, string>): boolean {
  const chosen = preview.skills.filter(skill => selected.includes(skill.id));
  const unique = chosen.filter((skill, index) => chosen.findIndex(other => other.contentHash === skill.contentHash) === index);
  const names = unique.map(skill => edited[skill.id]?.trim() ?? skill.name);
  const links = unique.map(skill => edited[skill.id]?.trim() ?? skill.linkName);
  const managed = preview.conflicts.flatMap(conflict => conflict.managed);
  return unique.some(skill => edited[skill.id] !== undefined && !validName(edited[skill.id]!.trim()))
    || names.some(name => !name.trim() || managed.some(skill => sameName(skill.name, name)))
    || links.some(link => !validName(link) || managed.some(skill => sameName(skill.linkName, link)))
    || new Set(names.map(name => name.toLowerCase())).size !== names.length || new Set(links.map(name => name.toLowerCase())).size !== links.length;
}

function conflictNameIssue(preview: Pick<SetupPreview, "skills" | "conflicts">, selected: string[], edited: Record<string, string>, id: string): string {
  const skill = preview.skills.find(item => item.id === id);
  if (!skill) return '';
  const name = edited[id]?.trim() ?? skill.name, link = edited[id]?.trim() ?? skill.linkName;
  if (!name || (edited[id] !== undefined && !validName(name)) || !validName(link)) return 'Use letters, numbers, spaces, dots, underscores, or hyphens.';
  const managed = preview.conflicts.flatMap(conflict => conflict.managed);
  if (managed.some(item => sameName(item.name, name) || sameName(item.linkName, link)) || preview.skills.some(item => selected.includes(item.id) && item.contentHash !== skill.contentHash && (sameName(edited[item.id]?.trim() ?? item.name, name) || sameName(edited[item.id]?.trim() ?? item.linkName, link)))) return 'Choose a unique name.';
  return '';
}

function updateSetupSelection(
  preview: Pick<SetupPreview, "skills" | "conflicts">,
  selected: string[],
  skillId: string,
): string[] {
  const conflict = preview.conflicts.find((item) => item.skillIds.includes(skillId));
  if (!conflict) return selected.includes(skillId) ? selected.filter((id) => id !== skillId) : [...selected, skillId];
  const hash = preview.skills.find((skill) => skill.id === skillId)?.contentHash;
  const matchingIds = new Set(
    conflict.skillIds.filter(
      (id) => preview.skills.find((skill) => skill.id === id)?.contentHash === hash,
    ),
  );
  const next = selected.filter((id) => !matchingIds.has(id));
  if (!selected.includes(skillId)) for (const id of matchingIds) if (!next.includes(id)) next.push(id);
  return next;
}

function App() {
  const [loaded, setLoaded] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [restore, setRestore] = useState<RestorePreview | null>(null);
  const [restoredPath, setRestoredPath] = useState("");
  const importAttempt = useRef(0);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [remotes, setRemotes] = useState<RemoteDevice[]>([]);
  const [assignmentDraft, setAssignmentDraft] = useState<{ skillId: string; assignment: Assignment } | null>(null);
  const [editRequest, setEditRequest] = useState<object | null>(null);
  const [assignment, setAssignment] = useState<Assignment>(everywhere);
  const [promptCopied, setPromptCopied] = useState(false);
  const [dialog, setDialog] = useState<"import" | "setup" | "settings" | "restore" | "bulk-delete" | null>(
    null,
  );
  const [deleting, setDeleting] = useState<SkillSummary | null>(null);
  const [source, setSource] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [editedNames, setEditedNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [workingRows, setWorkingRows] = useState<string[]>([]);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 1080px)").matches);
  const detailOrigin = useRef<HTMLElement | null>(null);
  const [error, setError] = useState("");
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncDirectory, setSyncDirectory] = useState("");
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [destDraft, setDestDraft] = useState<
    | { mode: "add"; fixedId?: string; name: string; path: string; icon: string | null }
    | { mode: "edit"; id: string; name: string; path: string; icon: string | null }
    | null
  >(null);
  const [retryAction, setRetryAction] = useState<(() => Promise<void>) | null>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const api = window.skillsManager;
  const isMac = api.platform === "darwin";
  const isWindows = api.platform === "win32";
  const revealLabel = isMac ? "Reveal in Finder" : isWindows ? "Show in Explorer" : "Show in Files";
  async function run(action: () => Promise<void>, retry = action, rowId?: string) {
    if (rowId) setWorkingRows(ids => [...ids, rowId]); else setBusy(true);
    setError("");
    setRetryAction(() => retry);
    try {
      await action();
      setRetryAction(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (rowId) setWorkingRows(ids => ids.filter(id => id !== rowId)); else setBusy(false);
    }
  }
  useEffect(() => {
    const media = matchMedia('(max-width: 1080px)');
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (detail?.id) {
      document.querySelector('.detail')?.scrollTo(0, 0);
      document.querySelector<HTMLButtonElement>('.detail-top button')?.focus();
    }
    else if (detailOrigin.current) { const origin = detailOrigin.current; detailOrigin.current = null; if (origin.isConnected) origin.focus(); }
  }, [detail?.id]);
  useEffect(() => {
    if (editRequest) document.querySelector<HTMLButtonElement>('.detail .assignment-trigger')?.focus();
  }, [editRequest]);
  async function refresh() {
    setSkills(await api.list());
  }
  async function retryFailedAction() {
    const action = retryAction ?? refresh;
    await run(async () => {
      if (dialog !== 'import') await api.rescan();
      await action();
    }, action);
  }
  useEffect(() => {
    void run(async () => {
      await refresh();
      setLoaded(true);
      void api.syncStatus().then(setSyncStatus).catch(cause => setError(String(cause)));
      const configured = await api.destinations();
      setDestinations(configured);
      setRemotes(await api.devices());
    });
    const focus = () => {
      void api.list().then(setSkills).catch((cause) => setError(String(cause)));
      void api.destinations().then(setDestinations).catch(cause => setError(String(cause)));
      void api.devices().then(setRemotes).catch(cause => setError(String(cause)));
      void api.syncStatus().then(setSyncStatus).catch(cause => setError(String(cause)));
    };
    const unsubscribeSync = api.onSkillsChanged(focus);
    window.addEventListener("focus", focus);
    return () => { unsubscribeSync(); window.removeEventListener("focus", focus); };
  }, []);
  useEffect(() => {
    let latest = 0;
    const load = () => {
      const request = ++latest;
      void api.usage().then(next => {
        // Later scans keep the last finished counts on screen until they complete.
        if (request === latest) setUsage(current => next.scanning && current && !current.scanning ? current : next);
      }).catch(cause => {
        if (request === latest) setUsage(current => ({
          skills: current && !current.scanning ? current.skills : {}, sources: current?.sources ?? [], scanning: false, error: String(cause),
        }));
      });
    };
    const unsubscribe = api.onUsageChanged(load);
    load();
    return () => { latest = -1; unsubscribe(); };
  }, [api]);
  useEffect(() => {
    const id = detail?.id;
    if (!id) return;
    const summary = skills.find(skill => skill.id === id);
    if (!summary) {
      setDetail(current => current?.id === id ? null : current);
      return;
    }
    if (detail.contentHash === summary.contentHash && detail.contentState === 'ready' && summary.contentState === 'ready') {
      setDetail(current => current?.id === id ? { ...summary, markdown: current.markdown } : current);
      return;
    }
    let active = true;
    void api.detail(id).then(next => {
      if (active) setDetail(current => current?.id === id ? next : current);
    }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [skills, detail?.id, api]);
  useEffect(() => {
    setAssignmentDraft(current => current?.skillId === detail?.id && detail?.contentState === "ready" ? current : null);
  }, [detail?.id, detail?.contentState]);
  function rememberFocus(element?: HTMLElement) {
    if (!document.querySelector('.modal[role="dialog"]')) focusOrigin.current = element ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  function closeDialog() {
    if (dialog === 'import') { importAttempt.current++; void api.cancelImport(); }
    setDialog(null); setReview(null); setDestDraft(null); setError(""); setRetryAction(null);
  }
  async function previewImport(input: string) {
    const attempt = ++importAttempt.current;
    setReview(null); setSelected([]); setEditedNames({}); setAssignment(everywhere);
    try {
      const preview = await api.importPreview(input);
      if (attempt !== importAttempt.current) return;
      if (preview.kind === 'setup') {
        setDialog('setup');
        setReview({ kind: 'setup', preview });
        setSelected(setupSelection(preview).filter(id => !preview.selectedSkillIds || preview.selectedSkillIds.includes(id)));
      } else {
        setReview({ kind: 'import', preview });
        setSelected(setupSelection(preview, true));
      }
      setEditedNames({});
    } catch (cause) { if (attempt === importAttempt.current) throw cause; }
  }
  async function chooseImportFolder() {
    const attempt = ++importAttempt.current;
    const folder = await api.chooseFolder();
    if (!folder || attempt !== importAttempt.current) return;
    setSource(folder);
    await previewImport(folder);
  }
  async function removeMissingForRestore(ids: string[]) {
    const issues: string[] = [];
    for (const id of ids) {
      const result = await api.removeMissing(id);
      setSkills(result.skills);
      issues.push(...result.issues.map(issue => issue.message));
    }
    setRestore(await api.restorePreview());
    if (issues.length) throw new Error(issues.join('\n'));
  }
  async function keepCurrentFiles(id: string) {
    const result = await api.acceptChanges(id);
    setSkills(result.skills);
    if (!result.ok) throw new Error(result.issues.map(issue => issue.message).join('\n'));
    if (dialog === 'restore') setRestore(await api.restorePreview());
  }
  async function showRestore() {
    setDialog('restore'); setRestore(null); setRestoredPath("");
    await run(async () => { await refresh(); setRestore(await api.restorePreview()); });
  }
  async function bulkAction(action: BulkAction, ids = chosen) {
    const result = await api.bulk(action, ids);
    setSkills(result.skills); setChosen(result.failedIds);
    if (action === 'delete' && result.ok) setDialog(null);
    if (!result.ok) {
      setRetryAction(() => () => bulkAction(action, result.failedIds));
      throw new Error(result.issues.map(issue => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join('\n'));
    }
  }
  function openImport(origin: HTMLElement) {
    rememberFocus(origin);
    if (busy) return;
    importAttempt.current++;
    setRetryAction(null);
    setDialog("import");
    setReview(null);
    setSource("");
    setEditedNames({});
    setError("");
  }
  async function openSettings(origin?: HTMLElement) {
    rememberFocus(origin);
    setDialog("settings");
    setDestDraft(null);
    setPromptCopied(false);
    setError("");
    await run(async () => {
      const [status, configured, connected] = await Promise.all([api.syncStatus(), api.destinations(), api.devices()]);
      setRemotes(connected);
      setSyncStatus(status);
      setSyncDirectory(status.config.directory);
      setSyncEnabled(status.config.enabled);
      setDestinations(configured);
    });
  }
  function startAddDestination(unmappedId?: string) {
    setError("");
    setDestDraft({
      mode: "add",
      ...(unmappedId ? { fixedId: unmappedId } : {}),
      name: unmappedId ?? "",
      path: "",
      icon: null,
    });
  }
  function startEditDestination(dest: Destination) {
    setError("");
    setDestDraft({ mode: "edit", id: dest.id, name: dest.name, path: dest.displayPath ?? dest.path, icon: dest.icon ?? null });
  }
  async function chooseDestinationFolder() {
    const folder = await api.chooseFolder();
    if (!folder) return;
    setDestDraft(current => current ? { ...current, path: folder } : current);
  }
  async function submitDestinationDraft() {
    if (!destDraft) return;
    const result = destDraft.mode === "add"
      ? await api.addDestination({
          ...(destDraft.fixedId ? { id: destDraft.fixedId } : {}),
          name: destDraft.name.trim(),
          path: destDraft.path.trim(),
          ...(destDraft.icon ? { icon: destDraft.icon } : {}),
        })
      : await api.updateDestination({
          id: destDraft.id,
          name: destDraft.name.trim(),
          path: destDraft.path.trim(),
          icon: destDraft.icon,
        });
    setDestinations(result.destinations);
    setSkills(result.skills);
    setDestDraft(null);
    if (!result.ok) {
      throw new Error(result.issues.map(issue => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join('\n') || 'Destination updated with issues.');
    }
  }
  async function handleRemoveDestination(id: string) {
    const result = await api.removeDestination(id);
    setDestinations(result.destinations);
    setSkills(result.skills);
    setDestDraft(current => current?.mode === "edit" && current.id === id ? null : current);
    if (!result.ok) {
      throw new Error(result.issues.map(issue => issue.message).join('\n') || 'Could not remove destination.');
    }
  }
  async function handleResetDestination(id: string) {
    const result = await api.resetDestination(id);
    setDestinations(result.destinations);
    setSkills(result.skills);
    setDestDraft(null);
    if (!result.ok) {
      throw new Error(result.issues.map(issue => issue.message).join('\n') || 'Could not reset destination.');
    }
  }
  async function saveSyncConfig(nextEnabled = syncEnabled, nextDirectory = syncDirectory) {
    const status = await api.syncConfigure({ enabled: nextEnabled, directory: nextDirectory.trim() });
    setSyncStatus(status);
    setSyncDirectory(status.config.directory);
    setSyncEnabled(status.config.enabled);
  }
  async function chooseSyncFolder() {
    const folder = await api.chooseFolder();
    if (!folder) return;
    setSyncDirectory(folder);
    await saveSyncConfig(syncEnabled, folder);
  }
  async function triggerSyncNow(saveDraft = true) {
    setSyncing(true);
    try {
      if (saveDraft && syncStatus && (syncDirectory.trim() !== syncStatus.config.directory || syncEnabled !== syncStatus.config.enabled)) {
        await saveSyncConfig(syncEnabled, syncDirectory);
      }
      const result = await api.syncNow();
      setSkills(await api.list());
      const status = await api.syncStatus();
      setSyncStatus(status);
      if (!result.ok) {
        throw new Error(result.issues.map(issue => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join('\n') || 'Sync failed.');
      }
    } finally {
      setSyncing(false);
    }
  }
  async function showSetup(origin?: HTMLElement) {
    rememberFocus(origin);
    setRetryAction(null);
    setDialog("setup");
    setAssignment(everywhere);
    setReview(null);
    await run(async () => {
      const preview = await api.setupPreview();
      setReview({ kind: "setup", preview });
      setSelected(setupSelection(preview));
      setEditedNames({});
    });
  }
  async function toggle(skill: SkillSummary, repair = false) {
    if (skill.contentState !== "ready" || workingRows.includes(skill.id)) return;
    if ((!skill.enabled || repair) && !hasTarget(skill.assignment ?? everywhere, devices)) {
      await run(async () => {
        const next = await api.detail(skill.id);
        setDetail(next);
        setEditRequest({});
      }, () => toggle(skill, repair), skill.id);
      return;
    }
    const operation = skill.enabled && !repair ? api.disable : api.enable;
    await run(async () => {
      const result = await operation(skill.id);
      setSkills(result.skills);
      if (!result.ok)
        throw new Error(result.issues.map((i) => `${i.path}: ${i.message.replace(/^Error:\s*/, '')}`).join("\n") || "The skill action failed.");
    }, () => toggle(skill, repair), skill.id);
  }
  async function removeActiveLinks(id: string) {
    await run(async () => {
      const result = await api.disable(id);
      setSkills(result.skills);
      if (detail?.id === id) setDetail(await api.detail(id));
      if (!result.ok) throw new Error(result.issues.map(issue => issue.message).join('\n'));
    });
  }
  async function saveAssignment() {
    if (!assignmentDraft) return;
    const draft = assignmentDraft;
    const result = await api.setAssignment(draft.skillId, draft.assignment);
    setSkills(result.skills);
    if (!result.ok) throw new Error(result.issues.map(issue => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join("\n") || "Sync changes failed.");
    setAssignmentDraft(current => current?.skillId === draft.skillId ? null : current);
  }
  async function fixBrokenLinks() {
    if (review?.kind !== "setup") return;
    const result = await api.fixBrokenLinks(review.preview.previewId);
    setSkills(result.skills);
    const preview = await api.setupPreview();
    const unchangedIds = new Set(preview.skills.filter(skill =>
      !skill.external && !skill.issues.length && review.preview.skills.some(previous =>
        previous.id === skill.id && previous.contentHash === skill.contentHash && !previous.external && !previous.issues.length,
      ),
    ).map(skill => skill.id));
    setReview({ kind: "setup", preview });
    setSelected(selected.filter(id => unchangedIds.has(id)));
    setEditedNames(Object.fromEntries(Object.entries(editedNames).filter(([id]) => unchangedIds.has(id))));
    if (!result.ok) throw new Error(result.issues.map((issue) => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join("\n"));
  }
  async function applyReview() {
    if (!review) return;
    const request = {
      previewId: review.preview.previewId,
      skillIds: selected,
      destinations: localTargets(assignment, destinations),
      assignment,
      names: Object.entries(editedNames).filter(([skillId, name]) => selected.includes(skillId) && name.trim()).map(([skillId, name]) => ({ skillId, name: name.trim() })),
    };
    const result = await (review.kind === "setup"
      ? api.setupApply(request)
      : api.importApply(request));
    setSkills(result.skills);
    if (!result.ok)
      throw new Error(result.issues.map((issue) => `${issue.path}: ${issue.message.replace(/^Error:\s*/, '')}`).join("\n") || "The import failed.");
    setDialog(null);
    setReview(null);
  }
  const detailRequest = useRef(0);
  async function openDetail(skill: SkillSummary, origin: HTMLElement, edit = false) {
    const request = ++detailRequest.current;
    try {
      const next = await api.detail(skill.id);
      if (request !== detailRequest.current) return;
      detailOrigin.current = origin;
      setDetail(next);
      if (edit) setEditRequest({});
    } catch (cause) { if (request === detailRequest.current) setError(String(cause)); }
  }
  const devices = syncDevices(destinations, remotes, api.platform);
  const harnesses = syncHarnesses(destinations, devices);
  const deviceNames = (skill: SkillSummary) => devices.filter(d => onDevice(skill.assignment ?? everywhere, d.id)).map(d => d.name).join(", ");
  const instructions = detail?.markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  const detailAssignment = assignmentDraft?.assignment ?? detail?.assignment ?? everywhere;
  const unmappedDestinationIds = [...new Set(
    skills.flatMap(skill => skill.destinations).filter(id => !destinations.some(d => d.id === id)),
  )].sort();
  const flip = (values: string[], id: string) =>
    values.includes(id)
      ? values.filter((value) => value !== id)
      : [...values, id];
  return (
    <div className={isWindows ? "app-frame is-windows" : "app-frame"}>
    {isWindows && <div className="win-titlebar" aria-hidden="true" />}
    <div className="app-shell">
      <Collection skills={skills} devices={devices} harnesses={harnesses} usage={usage} loaded={loaded} busy={busy} workingRows={workingRows}
        inert={dialog !== null || deleting !== null || !!(compact && detail)} detailId={detail?.id}
        chosen={chosen} setChosen={setChosen} syncStatus={syncStatus} syncing={syncing} revealLabel={revealLabel}
        notice={error && !dialog && !deleting && !(compact && detail) && <ErrorNotice message={error} locations={destinations} busy={busy} onRetry={() => void retryFailedAction()} />}
        onSettings={openSettings} onSync={() => void run(() => triggerSyncNow(false))} onSetup={showSetup} onImport={openImport}
        onOpen={openDetail} onToggle={toggle} onKeep={id => void run(() => keepCurrentFiles(id))}
        onRemoveLinks={removeActiveLinks} onReveal={id => void run(() => api.reveal(id))}
        onDelete={(skill, origin) => { rememberFocus(origin); setError(''); setDeleting(skill); }}
        onBulk={(action, origin) => {
          if (action === 'delete') { rememberFocus(origin); setError(''); setDialog('bulk-delete'); }
          else void run(() => bulkAction(action));
        }} />
      {detail && <>
        {compact && <div className="detail-backdrop" onClick={() => setDetail(null)} aria-hidden="true" />}
        <aside className="detail" role={compact ? "dialog" : undefined} aria-modal={compact || undefined} aria-label="Skill details" onKeyDown={event => {
          if (event.key === "Escape" && !dialog && !deleting) { event.stopPropagation(); setDetail(null); }
          if (compact && event.key === "Tab") { const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary')).filter(node => node.getClientRects().length); const first = nodes[0], last = nodes.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
        }} inert={dialog !== null || deleting !== null}>
          <div className="detail-top">
            <span>Skill details</span>
            <Button aria-label="Close details" onClick={() => setDetail(null)}>
              <X size={18} />
            </Button>
          </div>
          <div className="detail-content">
            {compact && error && !dialog && !deleting && <ErrorNotice message={error} locations={destinations} busy={busy} onRetry={() => void retryFailedAction()} />}
            <h2>{detail.name}</h2>
            {detail.contentState !== "ready" && <p className="content-status">{detail.contentState === "missing" ? "Skill folder is missing." : detail.contentState === "changed" ? "Skill files changed." : "Skill files need review."}</p>}
            {needsRepair(detail) && <p className="content-status">Some links are missing.</p>}
            <p className="description">{detail.description}</p>
            <SkillReads key={`reads-${detail.id}`} id={detail.id} usage={usage} />
            <div className="detail-actions">
              {detail.contentState === 'changed' && <Button disabled={busy} onClick={() => void run(() => keepCurrentFiles(detail.id))}>Keep current files</Button>}
              {needsRepair(detail) && <Button disabled={busy} onClick={() => void toggle(detail, true)}>Repair</Button>}
              {hasActiveLinks(detail) && <Button disabled={busy} onClick={() => void removeActiveLinks(detail.id)}>Remove active links</Button>}
              {detail.contentState !== "missing" && <Button onClick={() => void run(() => api.reveal(detail.id))}>
                <FolderOpen size={15} />
                {revealLabel}
              </Button>}
              <Button
                variant="ghost" className="danger-text text-red-400"
                onClick={event => { rememberFocus(event.currentTarget); setDeleting(detail); }}
              >
                {detail.contentState === "missing" ? "Remove from collection" : "Delete"}
              </Button>
            </div>
            {detail.contentState === "ready" && <>
              <AssignmentFields key={detail.id} value={detailAssignment} devices={devices} harnesses={harnesses} busy={busy}
                onChange={next => setAssignmentDraft({ skillId: detail.id, assignment: next })} />
              {assignmentDraft && <div className="location-actions">
                <Button disabled={busy} onClick={() => setAssignmentDraft(null)}>Cancel</Button>
                <Button variant="secondary" disabled={busy || !hasTarget(assignmentDraft.assignment, devices)} onClick={() => void run(saveAssignment)}>Save</Button>
              </div>}
            </>}
            {detail.sources.length > 0 && <AppAccordion className="detail-sources" title={<>Source</>}>
            {detail.sources.map((source, index) => (
              <code className="source-path" key={index}>
                {source.repository ?? source.path}
              </code>
            ))}</AppAccordion>}
            {(detail.issues.length > 0 || detail.contentState !== "ready") && <AppAccordion className="content-diagnostics" title={<>Details</>}>

              <code className="source-path">{detail.canonicalPath}</code>
              {detail.issues.map((issue, index) => <div key={index}>{!(detail.contentState === "missing" && issue.message === "Skill folder is missing.") && <p>{issue.message}</p>}{issue.path !== detail.canonicalPath && <code className="source-path">{issue.path}</code>}</div>)}
            </AppAccordion>}
            {instructions && instructions !== detail.description.trim() && <>
            <h3>Instructions</h3>
            <div className="markdown">
              <Markdown
                skipHtml
                components={{
                  img: () => null,
                  a: ({ children }) => <span>{children}</span>,
                }}
              >
                {instructions}
              </Markdown>
            </div>
            </>}
          </div>
        </aside>
      </>}
      <AppDialog open={dialog !== null} onOpenChange={open => { if (!open && (!busy || (dialog === 'import' && !review))) closeDialog(); }} size={dialog === 'setup' ? 'xl' : 'lg'} className={`modal ${dialog === 'setup' ? 'setup-modal p-0' : dialog === 'settings' ? 'settings-modal max-w-[600px] w-[min(600px,calc(100vw-32px))]' : ''}`} onCloseAutoFocus={event => { event.preventDefault(); const origin = focusOrigin.current; focusOrigin.current = null; requestAnimationFrame(() => { if (origin?.isConnected) origin.focus(); else document.querySelector<HTMLInputElement>('input[aria-label="Search skills"]')?.focus(); }); }}>
            <div className="modal-heading">
              <DialogTitle id="dialog-title">
                {dialog === "setup"
                  ? "Set up your collection"
                  : dialog === "settings" ? "Settings"
                    : dialog === "restore" ? restoredPath ? "Skills restored" : "Undo setup"
                    : dialog === "bulk-delete" ? `Delete ${chosen.length} ${chosen.length === 1 ? 'skill' : 'skills'}?`
                    : "Import skills"}
              </DialogTitle>
              <Button variant="ghost" type="button" aria-label="Close" disabled={busy && !(dialog === 'import' && !review)} onClick={() => { if (!busy || (dialog === 'import' && !review)) { closeDialog(); } }}>
                <X size={19} />
              </Button>
            </div>
            {dialog === 'restore' ? <RestoreReview preview={restore} complete={restoredPath} busy={busy} skills={skills} onRemoveMissing={ids => void run(() => removeMissingForRestore(ids))} onKeep={id => void run(() => keepCurrentFiles(id))} onReview={() => void showRestore()} onReveal={() => void run(() => api.revealExport())} onRestore={() => void run(async () => {
              if (!restore) return;
              const result = await api.restoreApply(restore.previewId);
              setSkills(result.skills); setDetail(null); setChosen([]); setRestoredPath(result.backupPath);
            })} /> : dialog === 'bulk-delete' ? <>
              <p>This permanently deletes the selected skill files and removes their links.</p>
              <ul className="delete-list">{skills.filter(skill => chosen.includes(skill.id)).map(skill => <li key={skill.id}><strong>{skill.name}</strong><small>{deviceNames(skill)}</small></li>)}</ul>
              <div className="modal-actions"><Button disabled={busy} onClick={closeDialog}>Cancel</Button><Button variant="destructive" disabled={busy || !chosen.length} onClick={() => void run(() => bulkAction('delete'))}>{busy ? 'Deleting…' : `Delete ${chosen.length} ${chosen.length === 1 ? 'skill' : 'skills'}`}</Button></div>
            </> : dialog === "settings" ? (
              <>
                <DeviceSettings devices={remotes} destinations={destinations} busy={busy || syncing}
                  onConnect={(input, done) => void run(async () => { setRemotes(await api.connectDevice(input)); done(); })}
                  onRemove={id => void run(async () => { setRemotes(await api.removeDevice(id)); await refresh(); })}
                  onRetry={() => void run(async () => { try { await api.syncDevices(); } finally { setRemotes(await api.devices()); } })} />
                <div className="settings-section-heading">
                  <h3>Harnesses</h3>
                  <Button size="compact" disabled={busy || syncing} onClick={() => startAddDestination()}>
                    <Plus size={14} />Add harness
                  </Button>
                </div>
                <div className="destination-list">
                  {destDraft?.mode === "add" && !destDraft.fixedId && (
                    <form
                      className="destination-editor"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void run(submitDestinationDraft);
                      }}
                    >
                      <div className="destination-editor-fields">
                        <label className="field-label" htmlFor="dest-add-name">Name</label>
                        <Input
                          id="dest-add-name"
                          size="compact"
                          aria-label="Harness name"
                          disabled={busy}
                          autoFocus
                          placeholder="Cursor"
                          value={destDraft.name}
                          onChange={event => setDestDraft(current => current ? { ...current, name: event.target.value } : current)}
                        />
                        <label className="field-label" htmlFor="dest-add-path">Folder</label>
                        <div className="sync-folder-row">
                          <Input
                            id="dest-add-path"
                            size="compact"
                            aria-label="Harness folder"
                            disabled={busy}
                            placeholder={isWindows ? "C:\\Users\\you\\.cursor\\skills" : "/Users/you/.cursor/skills"}
                            value={destDraft.path}
                            onChange={event => setDestDraft(current => current ? { ...current, path: event.target.value } : current)}
                          />
                          <Button size="compact" type="button" disabled={busy} onClick={() => void run(chooseDestinationFolder)}>Choose folder</Button>
                        </div>
                        <DestinationIconPicker
                          name={destDraft.name}
                          path={destDraft.path}
                          icon={destDraft.icon}
                          disabled={busy}
                          onChange={icon => setDestDraft(current => current ? { ...current, icon } : current)}
                        />
                      </div>
                      <div className="destination-editor-actions">
                        <Button size="compact" type="button" disabled={busy} onClick={() => { setDestDraft(null); setError(""); }}>Cancel</Button>
                        <Button size="compact" type="submit" variant="secondary" disabled={busy || !destDraft.name.trim() || !destDraft.path.trim()}>Add</Button>
                      </div>
                    </form>
                  )}
                  {destinations.map((d) => {
                    const isEditing = destDraft?.mode === "edit" && destDraft.id === d.id;
                    const isCustomized = Boolean(
                      d.builtIn && ((d.defaultName && d.name !== d.defaultName) || (d.defaultPath && d.path !== d.defaultPath) || Boolean(d.icon)),
                    );
                    if (isEditing) {
                      return (
                        <form
                          key={d.id}
                          className="destination-editor"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void run(submitDestinationDraft);
                          }}
                        >
                          <div className="destination-editor-fields">
                            <label className="field-label" htmlFor="dest-edit-name">Name</label>
                            <Input
                              id="dest-edit-name"
                              size="compact"
                              aria-label="Harness name"
                              disabled={busy}
                              autoFocus
                              value={destDraft.name}
                              onChange={event => setDestDraft(current => current ? { ...current, name: event.target.value } : current)}
                            />
                            <label className="field-label" htmlFor="dest-edit-path">Folder</label>
                            <div className="sync-folder-row">
                              <Input
                                id="dest-edit-path"
                                size="compact"
                                aria-label="Harness folder"
                                disabled={busy}
                                value={destDraft.path}
                                onChange={event => setDestDraft(current => current ? { ...current, path: event.target.value } : current)}
                              />
                              <Button size="compact" type="button" disabled={busy} onClick={() => void run(chooseDestinationFolder)}>Choose folder</Button>
                            </div>
                            <DestinationIconPicker
                              fixedId={d.id}
                              name={destDraft.name}
                              path={destDraft.path}
                              icon={destDraft.icon}
                              disabled={busy}
                              onChange={icon => setDestDraft(current => current ? { ...current, icon } : current)}
                            />
                          </div>
                          <div className="destination-editor-actions">
                            {isCustomized && (
                              <Button size="compact" type="button" variant="ghost" disabled={busy} onClick={() => void run(() => handleResetDestination(d.id))}>Reset</Button>
                            )}
                            <Button size="compact" type="button" disabled={busy} onClick={() => { setDestDraft(null); setError(""); }}>Cancel</Button>
                            <Button size="compact" type="submit" variant="secondary" disabled={busy || !destDraft.name.trim() || !destDraft.path.trim()}>Save</Button>
                          </div>
                        </form>
                      );
                    }
                    return (
                      <div className="destination-row" key={d.id}>
                        <DestinationIcon destination={d} />
                        <div className="destination-meta">
                          <strong>{d.name}</strong>
                          <code title={d.path}>{d.displayPath ?? d.path}</code>
                        </div>
                        <div className="destination-row-actions">
                          <Button size="compact" variant="ghost" disabled={busy || syncing} aria-label={`Edit ${d.name}`} onClick={() => startEditDestination(d)}>Edit</Button>
                          {!d.builtIn && (
                            <Button size="compact" variant="ghost" className="danger-text text-red-400" disabled={busy || syncing} aria-label={`Remove ${d.name}`} onClick={() => void run(() => handleRemoveDestination(d.id))}>Remove</Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {unmappedDestinationIds.map((id) => (
                    destDraft?.mode === "add" && destDraft.fixedId === id ? (
                      <form
                        key={`unmapped-edit-${id}`}
                        className="destination-editor"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void run(submitDestinationDraft);
                        }}
                      >
                        <div className="destination-editor-fields">
                          <label className="field-label" htmlFor="dest-add-name">Name</label>
                          <Input
                            id="dest-add-name"
                            size="compact"
                            aria-label="Harness name"
                            disabled={busy}
                            value={destDraft.name}
                            onChange={event => setDestDraft(current => current ? { ...current, name: event.target.value } : current)}
                          />
                          <label className="field-label" htmlFor="dest-add-path">Folder</label>
                          <div className="sync-folder-row">
                            <Input
                              id="dest-add-path"
                              size="compact"
                              aria-label="Harness folder"
                              disabled={busy}
                              autoFocus
                              placeholder={isWindows ? `C:\\Users\\you\\.${id}\\skills` : `/Users/you/.${id}/skills`}
                              value={destDraft.path}
                              onChange={event => setDestDraft(current => current ? { ...current, path: event.target.value } : current)}
                            />
                            <Button size="compact" type="button" disabled={busy} onClick={() => void run(chooseDestinationFolder)}>Choose folder</Button>
                          </div>
                          <DestinationIconPicker
                            fixedId={id}
                            name={destDraft.name}
                            path={destDraft.path}
                            icon={destDraft.icon}
                            disabled={busy}
                            onChange={icon => setDestDraft(current => current ? { ...current, icon } : current)}
                          />
                        </div>
                        <div className="destination-editor-actions">
                          <Button size="compact" type="button" disabled={busy} onClick={() => { setDestDraft(null); setError(""); }}>Cancel</Button>
                          <Button size="compact" type="submit" variant="secondary" disabled={busy || !destDraft.name.trim() || !destDraft.path.trim()}>Add</Button>
                        </div>
                      </form>
                    ) : (
                      <div className="destination-row is-unmapped" key={`unmapped-${id}`}>
                        <DestinationIcon id={id} unmapped />
                        <div className="destination-meta">
                          <strong>{id}</strong>
                          <small>Not configured</small>
                        </div>
                        <div className="destination-row-actions">
                          <Button size="compact" disabled={busy || syncing} aria-label={`Configure ${id}`} onClick={() => startAddDestination(id)}>Configure</Button>
                        </div>
                      </div>
                    )
                  ))}
                </div>
                <h3>Sync</h3>
                <div className="sync-settings">
                  <label className="sync-toggle">
                    <Checkbox
                      disabled={busy || syncing}
                      checked={syncEnabled}
                      onCheckedChange={checked => {
                        const next = checked === true;
                        setSyncEnabled(next);
                        if (!next || syncDirectory.trim()) void run(() => saveSyncConfig(next, syncDirectory));
                      }}
                    />
                    Automatic sync
                  </label>
                  <label className="field-label" htmlFor="sync-directory">Shared folder</label>
                  <div className="sync-folder-row">
                    <Input
                      id="sync-directory"
                      disabled={busy || syncing}
                      placeholder={isWindows ? "C:\\Users\\you\\Sync\\skills-manager" : "/Users/you/Sync/skills-manager"}
                      value={syncDirectory}
                      onChange={event => setSyncDirectory(event.target.value)}
                    />
                    <Button disabled={busy || syncing} onClick={() => void run(chooseSyncFolder)}>Choose folder</Button>
                  </div>
                  <div className="sync-actions">
                    {syncStatus && (syncDirectory.trim() !== syncStatus.config.directory || syncEnabled !== syncStatus.config.enabled) && (
                      <Button variant="secondary" disabled={busy || syncing} onClick={() => void run(() => saveSyncConfig(syncEnabled, syncDirectory))}>Save</Button>
                    )}
                    <Button disabled={busy || syncing || !syncDirectory.trim()} onClick={() => void run(triggerSyncNow)}>{syncing ? "Syncing…" : "Sync now"}</Button>
                  </div>
                  {syncStatus?.lastResult && syncStatus.lastResult.conflicts.length > 0 && (
                    <AppAccordion className="review-notices" title={<>Sync conflicts ({syncStatus.lastResult.conflicts.length})</>}>
                      <ul>
                        {syncStatus.lastResult.conflicts.map((conflict, index) => (
                          <li key={`sync-conflict-${index}`}>
                            <strong>{conflict.name}</strong>
                            <small>{conflict.message}</small>
                          </li>
                        ))}
                      </ul>
                    </AppAccordion>
                  )}
                  {syncStatus?.lastResult && syncStatus.lastResult.issues.length > 0 && (
                    <AppAccordion className="review-notices" title={<>Sync issues ({syncStatus.lastResult.issues.length})</>}>
                      <ul>
                        {syncStatus.lastResult.issues.map((issue, index) => (
                          <li key={`sync-issue-${index}`}>
                            <strong>{issue.message}</strong>
                            <code>{issue.path}</code>
                          </li>
                        ))}
                      </ul>
                    </AppAccordion>
                  )}
                </div>
                <div className="settings-actions"><Button disabled={busy || !skills.length} onClick={() => void showRestore()}>Undo setup…</Button><Button disabled={busy} onClick={() => void run(async () => { const nextSkills = await api.rescan(); const configured = await api.destinations(); setSkills(nextSkills); setDestinations(configured); })}>Rescan skills</Button><Button disabled={busy} onClick={() => void run(async () => { await api.copyAuditPrompt(); setPromptCopied(true); })}><span aria-live="polite">{promptCopied ? "Copied" : "Copy audit prompt"}</span></Button></div>
              </>
            ) : (
              <>
                {dialog === "import" && !review && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await previewImport(source);
                      });
                    }}
                  >
                    <label className="field-label" htmlFor="source">
                      Source
                    </label>
                    <Input
                      id="source"
                      className="source-input"
                      autoFocus
                      placeholder="skills.sh link, repository, command, or folder"
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                    />
                    <div className="modal-actions">
                      <Button type="button" disabled={busy} onClick={() => void run(chooseImportFolder)}>Choose folder</Button>
                      <Button type="button" disabled={busy} trailingIcon={ArrowUpRight} onClick={() => void run(() => api.browseMarketplace())}>
                        Browse skills.sh
                      </Button>
                      <Button
                        type="submit"
                        variant="secondary"
                        disabled={busy || !source.trim()}
                      >
                        {busy ? "Finding skills…" : "Preview"}
                      </Button>
                    </div>
                  </form>
                )}
                {review?.kind === "setup" && (
                  <>
                    <SetupReview preview={review.preview} selected={selected} onSelected={setSelected} editedNames={editedNames} onEditedNames={setEditedNames} destinations={destinations} busy={busy} targets={localTargets(assignment, destinations)} assignment={<AssignmentFields value={assignment} onChange={setAssignment} devices={devices} harnesses={harnesses} busy={busy} />} />
                    <div className="modal-actions setup-actions">
                      <Button onClick={event => void showSetup(event.currentTarget)} disabled={busy}>Rescan</Button>
                      <Button onClick={closeDialog} disabled={busy}>Close</Button>
                      {review.preview.brokenLinks.length > 0 && <Button disabled={busy} onClick={() => void run(fixBrokenLinks)}>Fix broken links ({review.preview.brokenLinks.length})</Button>}
                      <Button variant="secondary" disabled={busy || !selected.length || !hasTarget(assignment, devices) || hasInvalidConflictNames(review.preview, selected, editedNames)} onClick={() => void run(applyReview)}>{busy ? "Working…" : `Add skills (${new Set(review.preview.skills.filter(skill => selected.includes(skill.id)).map(skill => skill.contentHash)).size})`}</Button>
                    </div>
                  </>
                )}
                {review?.kind === "import" && (
                  <>
                    {review.preview.duplicates.length > 0 && (
                      <AppAccordion className="duplicate-summary" title={<>Identical copies ({review.preview.duplicates.length})</>}>

                        {review.preview.duplicates.map((duplicate, index) => (
                          <div className="duplicate-group" key={`${duplicate.name}-${index}`}>
                            <span>{duplicate.name}</span>
                            <ul>
                              {duplicate.skillIds
                                .map((id) => { const skill = review.preview.skills.find(item => item.id === id); return skill?.sourcePath ?? skill?.path; })
                                .filter((path): path is string => Boolean(path))
                                .map((path) => <li key={path}>{path}</li>)}
                            </ul>
                          </div>
                        ))}
                      </AppAccordion>
                    )}
                    {review.preview.issues.length > 0 && (
                      <AppAccordion className="review-notices" title={<>Unavailable paths ({review.preview.issues.length})</>}>

                        <ul>
                          {review.preview.issues.map((issue, index) => (
                            <li key={`scan-issue-${index}`}>
                              <strong>{issue.message}</strong>
                              <code>{issue.path}</code>

                            </li>
                          ))}
                        </ul>
                      </AppAccordion>
                    )}
                    {review.preview.skills.length > 1 && <div className="import-selection"><span>{selected.length} selected</span><Button disabled={busy} onClick={() => setSelected(setupSelection(review.preview, true))}>Reset selection</Button><Button disabled={busy} onClick={() => setSelected([])}>Clear</Button></div>}
                    <div className="review-list">
                      {review.preview.skills.filter((skill) => !skill.external && !review.preview.conflicts.some((conflict) => conflict.skillIds.includes(skill.id))).map((skill) => (
                        <div className="review-item" key={skill.id}>
                          <label>
                            <Checkbox
                              checked={selected.includes(skill.id)}
                              disabled={
                                skill.external || skill.issues.length > 0
                              }
                              onCheckedChange={() =>
                                setSelected((values) =>
                                  review.preview.conflicts.some((conflict) => conflict.skillIds.includes(skill.id))
                                    ? updateSetupSelection(review.preview, values, skill.id)
                                    : flip(values, skill.id),
                                )
                              }
                            />
                            <span>
                              <strong>{skill.name}</strong>{review.preview.existing.some(item => item.name === skill.name && item.contentHash === skill.contentHash) && <small>In collection</small>}

                              {review.kind === "import" && <small>{skill.description}</small>}
                            </span>
                          </label>
                          <AppAccordion className="setup-locations" title={<>Source</>}><code>{skill.sourcePath ?? skill.path}</code></AppAccordion>
                          {skill.issues.length > 0 && (
                            <AppAccordion className="review-notices" title={<>Issues ({skill.issues.length})</>}>

                              <ul>
                                {skill.issues.map((issue, index) => (
                                  <li key={index}>
                                    <strong>{issue.message}</strong>
                                    <code>{issue.path}</code>
                                  </li>
                                ))}
                              </ul>
                            </AppAccordion>
                          )}
                          {review.kind === "import" && skill.preview && skill.preview.trim() !== skill.description.trim() && <div className="content-preview"><Markdown skipHtml components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{skill.preview}</Markdown></div>}
                        </div>
                      ))}
                      {review.preview.conflicts.length > 0 && <h3>Name conflicts</h3>}
                      {review.preview.conflicts.flatMap((conflict) => [
                              <section className="conflict-section" key={`conflict-${conflict.name}-${conflict.skillIds.join("-")}`}>
                              <h3>{conflict.name}</h3>

                              {conflict.skillIds.map((id) => {
                                const skill = review.preview.skills.find((item) => item.id === id);
                                if (!skill) return null;
                                const selectedHashes = new Set(conflict.skillIds.filter((candidateId) => selected.includes(candidateId)).map((candidateId) => review.preview.skills.find((candidate) => candidate.id === candidateId)?.contentHash));
                                const nameIssue = conflictNameIssue(review.preview, selected, editedNames, skill.id);
                                const nameErrorId = `import-name-${skill.id}`;
                                const firstForHash = conflict.skillIds.find((candidateId) => selected.includes(candidateId) && review.preview.skills.find((candidate) => candidate.id === candidateId)?.contentHash === skill.contentHash) === skill.id;
                                return <div className="review-item" key={skill.id}>
                                  <label>
                                    <Checkbox checked={selected.includes(skill.id)} disabled={skill.external || skill.issues.length > 0} onCheckedChange={() => setSelected((values) => updateSetupSelection(review.preview, values, skill.id))} />
                                    <span><strong>{skill.name}</strong>{review.kind === "import" && <small>{skill.description}</small>}{review.kind === "import" && skill.preview && skill.preview.trim() !== skill.description.trim() && <div className="content-preview"><Markdown skipHtml components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{skill.preview}</Markdown></div>}</span>
                                  </label>
                                  <AppAccordion className="setup-locations" title={<>Source</>}><code>{skill.sourcePath ?? skill.path}</code></AppAccordion>
                                  {(conflict.managed.length > 0 || selectedHashes.size > 1) && selected.includes(skill.id) && firstForHash && <label className="conflict-name-label">Use name<Input className="conflict-name" aria-invalid={!!nameIssue} aria-describedby={nameIssue ? nameErrorId : undefined} aria-label={`Name for ${skill.name}`} value={editedNames[skill.id] ?? skill.name} onChange={(event) => setEditedNames((names) => { const next = { ...names, [skill.id]: event.target.value }; conflict.skillIds.forEach((candidateId) => { if (review.preview.skills.find((candidate) => candidate.id === candidateId)?.contentHash === skill.contentHash) next[candidateId] = event.target.value; }); return next; })} />{nameIssue && <span id={nameErrorId} className="setup-name-error">{nameIssue}</span>}</label>}

                          {skill.issues.length > 0 && (
                                    <AppAccordion className="review-notices" title={<>Issues ({skill.issues.length})</>}>

                                      <ul>
                                        {skill.issues.map((issue, index) => (
                                          <li key={index}>
                                            <strong>{issue.message}</strong>
                                            <code>{issue.path}</code>
                                          </li>
                                        ))}
                                      </ul>
                                    </AppAccordion>
                                  )}
                                </div>;
                              })}
                              {conflict.managed.map((managed) => <div className="managed-reference" key={managed.path}><small>In collection</small><strong>{managed.name}</strong>{review.kind === "import" && <small>{managed.description}</small>}{review.kind === "import" && managed.preview && <div className="content-preview"><Markdown skipHtml components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{managed.preview}</Markdown></div>}</div>)}
                            </section>,
                          ])}
                    </div>
                    {review.preview.skills.some((skill) => skill.external) && (
                      <AppAccordion className="review-notices" title={<>External skills ({review.preview.skills.filter((skill) => skill.external).length})</>}>

                        <ul>
                          {review.preview.skills.filter((skill) => skill.external).map((skill) => (
                            <li key={skill.id}>
                              <strong>{skill.name}</strong>
                              <code>{skill.sourcePath ?? skill.path}</code>
                              {skill.aliases.map((alias) => <code key={alias}>{alias}</code>)}
                              {skill.issues.map((issue, index) => <small key={index}>{issue.message}</small>)}
                            </li>
                          ))}
                        </ul>
                      </AppAccordion>
                    )}
                    {!review.preview.skills.length && !review.preview.issues.length && <p>No skills found.</p>}
                    <AssignmentFields value={assignment} onChange={setAssignment} devices={devices} harnesses={harnesses} busy={busy} />
                    <div className="modal-actions">
                      <Button onClick={() => setReview(null)} disabled={busy}>Back</Button>
                      {review.kind === "import" && (review.preview.issues.length > 0 || review.preview.skills.some((skill) => skill.issues.length > 0)) && (
                        <Button disabled={busy} onClick={() => void run(async () => {
                          await previewImport(source);
                        })}>Retry scan</Button>
                      )}
                      <Button
                        variant="secondary"
                        disabled={busy || !hasTarget(assignment, devices) || !selected.length || hasInvalidConflictNames(review.preview, selected, editedNames)}
                        onClick={() => void run(applyReview)}
                      >
                        {busy
                          ? "Working…"
                          : `Import${selected.length ? ` (${selected.length})` : ""}`}
                      </Button>
                    </div>
                  </>
                )}
                {busy && !review && dialog === "setup" && (
                  <p role="status">Scanning skills…</p>
                )}
              </>
            )}
            {error && (
              <ErrorNotice message={error} locations={destinations} busy={busy} onRetry={retryAction ? () => void retryFailedAction() : undefined} />
            )}
      </AppDialog>
      <AppDialog open={deleting !== null} onOpenChange={open => { if (!open && !busy) { setDeleting(null); setError(""); } }} className="modal delete-modal" onCloseAutoFocus={event => { event.preventDefault(); const origin = focusOrigin.current; focusOrigin.current = null; requestAnimationFrame(() => { if (origin?.isConnected) origin.focus(); else document.querySelector<HTMLInputElement>('input[aria-label="Search skills"]')?.focus(); }); }}>
            {deleting && <><DialogTitle id="delete-title">{deleting.contentState === "missing" ? `Remove ${deleting.name} from collection?` : `Delete ${deleting.name}?`}</DialogTitle>
            {deleting.contentState === "missing" ? <p>Remove its saved record and related links.</p> : <p>
              This permanently deletes the skill files and removes its links
              {deviceNames(deleting) && ` from ${deviceNames(deleting)}`}
              .
            </p>}
            <div className="modal-actions">
              <Button type="button" disabled={busy} onClick={() => { setDeleting(null); setError(""); }}>Cancel</Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (deleting)
                    void run(async () => {
                      const result = await (deleting.contentState === "missing" ? api.removeMissing(deleting.id) : api.delete(deleting.id));
                      setSkills(result.skills);
                      if (!result.ok)
                        throw new Error(result.issues.map((i) => i.message).join("\n") || "Delete failed.");
                      else {
                        if (detail?.id === deleting.id) setDetail(null);
                        setDeleting(null);
                      }
                    });
                }}
              >
                {deleting.contentState === "missing" ? "Remove from collection" : "Delete skill"}
              </Button>
            </div>
            {error && (
              <ErrorNotice message={error} locations={destinations} busy={busy} onRetry={retryAction ? () => void retryFailedAction() : undefined} />
            )}
            </>}
      </AppDialog>
    </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<MotionConfig reducedMotion="user"><App /></MotionConfig>);
