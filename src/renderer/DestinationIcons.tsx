import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  Bot,
  Box,
  ChevronDown,
  Code2,
  Cpu,
  FolderOpen,
  Sparkles,
  SquareTerminal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import {
  DESTINATION_ICON_OPTIONS,
  HARNESS_ICON_OPTIONS,
  NEUTRAL_ICON_OPTIONS,
  getDestinationIconOption,
  resolveDestinationIcon,
  type DestinationIconId,
  type HarnessIconId,
  type NeutralIconId,
} from '../shared/harnessIcons';
import type { Destination } from '../shared/types';
import { Button } from './AppControls';
import { Tooltip, TooltipProvider } from './components/ui/tooltip';

import ampColorSvg from './assets/harnesses/amp-color.svg';
import antigravityColorSvg from './assets/harnesses/antigravity-color.svg?inline';
import claudeColorSvg from './assets/harnesses/claude-color.svg';
import clineSvg from './assets/harnesses/cline.svg';
import codexSvg from './assets/harnesses/codex.svg';
import cursorSvg from './assets/harnesses/cursor.svg';
import devinColorSvg from './assets/harnesses/devin-color.svg';
import geminiCliColorSvg from './assets/harnesses/geminicli-color.svg';
import githubCopilotSvg from './assets/harnesses/githubcopilot.svg';
import gooseSvg from './assets/harnesses/goose.svg';
import junieColorSvg from './assets/harnesses/junie-color.svg';
import kiloCodeSvg from './assets/harnesses/kilocode.svg';
import kiroSvg from './assets/harnesses/kiro.svg';
import opencodeSvg from './assets/harnesses/opencode.svg';
import openHandsColorSvg from './assets/harnesses/openhands-color.svg?inline';
import piSvg from './assets/harnesses/pi.svg';
import qwenSvg from './assets/harnesses/qwen.svg';
import rooCodeSvg from './assets/harnesses/roocode.svg';
import traeColorSvg from './assets/harnesses/trae-color.svg';
import windsurfSvg from './assets/harnesses/windsurf.svg';

interface HarnessVisual {
  src: string;
  mode: 'color' | 'mask';
  tint: string;
}

interface NeutralVisual {
  Icon: LucideIcon;
  tint: string;
}

const HARNESS_VISUALS: Record<HarnessIconId, HarnessVisual> = {
  'claude-code': { src: claudeColorSvg, mode: 'color', tint: '#f9a57f' },
  codex: { src: codexSvg, mode: 'mask', tint: '#6fd5b3' },
  'gemini-cli': { src: geminiCliColorSvg, mode: 'color', tint: '#7aa7ff' },
  antigravity: { src: antigravityColorSvg, mode: 'color', tint: '#74ceff' },
  opencode: { src: opencodeSvg, mode: 'mask', tint: '#e2e5ee' },
  pi: { src: piSvg, mode: 'mask', tint: '#ef9fc9' },
  cursor: { src: cursorSvg, mode: 'mask', tint: '#e4e6ef' },
  'github-copilot': { src: githubCopilotSvg, mode: 'mask', tint: '#cbd5e1' },
  windsurf: { src: windsurfSvg, mode: 'mask', tint: '#5ce1d6' },
  cline: { src: clineSvg, mode: 'mask', tint: '#c7d2fe' },
  'roo-code': { src: rooCodeSvg, mode: 'mask', tint: '#b9a7ff' },
  'kilo-code': { src: kiloCodeSvg, mode: 'mask', tint: '#f5df6d' },
  amp: { src: ampColorSvg, mode: 'color', tint: '#f34e3f' },
  goose: { src: gooseSvg, mode: 'mask', tint: '#e2e5ee' },
  kiro: { src: kiroSvg, mode: 'mask', tint: '#b488ff' },
  trae: { src: traeColorSvg, mode: 'color', tint: '#32f08c' },
  junie: { src: junieColorSvg, mode: 'color', tint: '#47e054' },
  openhands: { src: openHandsColorSvg, mode: 'color', tint: '#f7ea8b' },
  devin: { src: devinColorSvg, mode: 'color', tint: '#3bc6c0' },
  'qwen-code': { src: qwenSvg, mode: 'mask', tint: '#8094ff' },
};

const NEUTRAL_VISUALS: Record<NeutralIconId, NeutralVisual> = {
  folder: { Icon: FolderOpen, tint: '#9ea1b0' },
  agents: { Icon: Users, tint: '#aab1ff' },
  terminal: { Icon: SquareTerminal, tint: '#8ad4b8' },
  code: { Icon: Code2, tint: '#8cb8ff' },
  bot: { Icon: Bot, tint: '#c4b5fd' },
  sparkles: { Icon: Sparkles, tint: '#f2c97d' },
  cpu: { Icon: Cpu, tint: '#93c5fd' },
  box: { Icon: Box, tint: '#c8cbd8' },
};

function cssUrl(src: string): string {
  return `url("${src.replace(/"/g, '%22')}")`;
}

export function DestinationIcon({
  id,
  destination,
  iconId,
  unmapped,
}: {
  id?: string;
  destination?: Pick<Destination, 'id' | 'name' | 'path' | 'icon'>;
  iconId?: DestinationIconId;
  unmapped?: boolean;
}) {
  const resolvedId = iconId ?? resolveDestinationIcon(destination ?? { id }).iconId;
  const harness = HARNESS_VISUALS[resolvedId as HarnessIconId];
  const neutral = NEUTRAL_VISUALS[resolvedId as NeutralIconId] ?? NEUTRAL_VISUALS.folder;
  const tint = harness ? harness.tint : neutral.tint;
  const style = { '--tool': tint } as CSSProperties;

  return (
    <span
      className="tool-icon"
      data-tool={resolvedId}
      data-unmapped={unmapped ? 'true' : undefined}
      style={style}
      aria-hidden="true"
    >
      {harness ? (
        harness.mode === 'color' ? (
          <img className="tool-logo-img" src={harness.src} alt="" draggable={false} />
        ) : (
          <span
            className="tool-logo-mask"
            style={{ WebkitMaskImage: cssUrl(harness.src), maskImage: cssUrl(harness.src) }}
          />
        )
      ) : (
        <neutral.Icon size={16} />
      )}
    </span>
  );
}

interface DestinationIconPickerProps {
  name: string;
  path: string;
  fixedId?: string;
  icon: string | null;
  disabled?: boolean;
  onChange: (icon: string | null) => void;
}

export function DestinationIconPicker({
  name,
  path,
  fixedId,
  icon,
  disabled,
  onChange,
}: DestinationIconPickerProps) {
  const [open, setOpen] = useState(false);
  const labelId = useId();
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const resolved = resolveDestinationIcon({
    id: fixedId,
    name,
    path,
    icon: icon ?? undefined,
  });
  const activeOption = getDestinationIconOption(resolved.iconId) ?? DESTINATION_ICON_OPTIONS[0]!;
  const allOptions = DESTINATION_ICON_OPTIONS;
  const activeIndex = Math.max(0, allOptions.findIndex(opt => opt.id === resolved.iconId));

  function handleOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const cols = 4;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % allOptions.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + allOptions.length) % allOptions.length;
    else if (event.key === 'ArrowDown') next = Math.min(allOptions.length - 1, index + cols);
    else if (event.key === 'ArrowUp') next = Math.max(0, index - cols);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = allOptions.length - 1;
    if (next >= 0) {
      event.preventDefault();
      optionRefs.current[next]?.focus();
    }
  }

  function renderOption(option: (typeof DESTINATION_ICON_OPTIONS)[number], index: number) {
    const selected = resolved.iconId === option.id;
    return (
      <Tooltip key={option.id} content={option.label} side="top" contentClassName="z-[80]">
        <button
          ref={el => { optionRefs.current[index] = el; }}
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={option.label}
          title={option.label}
          tabIndex={index === activeIndex ? 0 : -1}
          disabled={disabled}
          className={`icon-picker-option${selected ? ' is-selected' : ''}`}
          onClick={() => onChange(option.id)}
          onKeyDown={event => handleOptionKeyDown(event, index)}
        >
          <DestinationIcon iconId={option.id} />
          <span>{option.label}</span>
        </button>
      </Tooltip>
    );
  }

  return (
    <div className="icon-picker">
      <span className="field-label" id={labelId}>Icon</span>
      <div className="icon-picker-row">
        <button
          ref={triggerRef}
          type="button"
          className="icon-picker-trigger"
          aria-labelledby={labelId}
          aria-expanded={open}
          aria-controls={panelId}
          disabled={disabled}
          onClick={() => setOpen(current => !current)}
        >
          <DestinationIcon iconId={resolved.iconId} />
          <span className="icon-picker-value">{activeOption.label}</span>
          {!resolved.isOverride && <small className="icon-picker-auto">Auto</small>}
          <ChevronDown size={14} className={open ? 'icon-picker-chevron is-open' : 'icon-picker-chevron'} />
        </button>
        {resolved.isOverride && (
          <Button
            size="compact"
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            Automatic
          </Button>
        )}
      </div>
      {open && (
        <TooltipProvider delayDuration={180} skipDelayDuration={200} disableHoverableContent>
          <div
            id={panelId}
            className="icon-picker-panel"
            role="radiogroup"
            aria-labelledby={labelId}
          >
            <div className="icon-picker-grid">
              {HARNESS_ICON_OPTIONS.map((option, index) => renderOption(option, index))}
            </div>
            <div className="icon-picker-divider" role="separator" />
            <div className="icon-picker-grid">
              {NEUTRAL_ICON_OPTIONS.map((option, offset) => renderOption(option, HARNESS_ICON_OPTIONS.length + offset))}
            </div>
          </div>
        </TooltipProvider>
      )}
    </div>
  );
}
