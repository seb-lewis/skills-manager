export type HarnessIconId =
  | 'claude-code'
  | 'codex'
  | 'gemini-cli'
  | 'antigravity'
  | 'opencode'
  | 'pi'
  | 'cursor'
  | 'github-copilot'
  | 'windsurf'
  | 'cline'
  | 'roo-code'
  | 'kilo-code'
  | 'amp'
  | 'goose'
  | 'kiro'
  | 'trae'
  | 'junie'
  | 'openhands'
  | 'devin'
  | 'qwen-code';

export type NeutralIconId =
  | 'folder'
  | 'agents'
  | 'terminal'
  | 'code'
  | 'bot'
  | 'sparkles'
  | 'cpu'
  | 'box';

export type DestinationIconId = HarnessIconId | NeutralIconId;

export interface DestinationIconOption {
  id: DestinationIconId;
  label: string;
  group: 'harness' | 'neutral';
}

export const HARNESS_ICON_OPTIONS: readonly DestinationIconOption[] = [
  { id: 'claude-code', label: 'Claude Code', group: 'harness' },
  { id: 'codex', label: 'Codex', group: 'harness' },
  { id: 'gemini-cli', label: 'Gemini CLI', group: 'harness' },
  { id: 'antigravity', label: 'Antigravity', group: 'harness' },
  { id: 'opencode', label: 'OpenCode', group: 'harness' },
  { id: 'pi', label: 'Pi', group: 'harness' },
  { id: 'cursor', label: 'Cursor', group: 'harness' },
  { id: 'github-copilot', label: 'GitHub Copilot', group: 'harness' },
  { id: 'windsurf', label: 'Windsurf', group: 'harness' },
  { id: 'cline', label: 'Cline', group: 'harness' },
  { id: 'roo-code', label: 'Roo Code', group: 'harness' },
  { id: 'kilo-code', label: 'Kilo Code', group: 'harness' },
  { id: 'amp', label: 'Amp', group: 'harness' },
  { id: 'goose', label: 'Goose', group: 'harness' },
  { id: 'kiro', label: 'Kiro', group: 'harness' },
  { id: 'trae', label: 'Trae', group: 'harness' },
  { id: 'junie', label: 'Junie', group: 'harness' },
  { id: 'openhands', label: 'OpenHands', group: 'harness' },
  { id: 'devin', label: 'Devin', group: 'harness' },
  { id: 'qwen-code', label: 'Qwen Code', group: 'harness' },
];

export const NEUTRAL_ICON_OPTIONS: readonly DestinationIconOption[] = [
  { id: 'folder', label: 'Folder', group: 'neutral' },
  { id: 'agents', label: 'Shared', group: 'neutral' },
  { id: 'terminal', label: 'Terminal', group: 'neutral' },
  { id: 'code', label: 'Code', group: 'neutral' },
  { id: 'bot', label: 'Bot', group: 'neutral' },
  { id: 'sparkles', label: 'Sparkles', group: 'neutral' },
  { id: 'cpu', label: 'CPU', group: 'neutral' },
  { id: 'box', label: 'Box', group: 'neutral' },
];

export const DESTINATION_ICON_OPTIONS: readonly DestinationIconOption[] = [
  ...HARNESS_ICON_OPTIONS,
  ...NEUTRAL_ICON_OPTIONS,
];

const OPTION_MAP = new Map<string, DestinationIconOption>(
  DESTINATION_ICON_OPTIONS.map(option => [option.id, option]),
);

export function validDestinationIconId(value: unknown): value is DestinationIconId {
  return typeof value === 'string' && OPTION_MAP.has(value);
}

export function getDestinationIconOption(id: string): DestinationIconOption | undefined {
  return OPTION_MAP.get(id);
}

interface MatchRule {
  iconId: DestinationIconId;
  /** Exact matches on compacted alphanumeric string (punctuation & spaces stripped). */
  exact: readonly string[];
  /** Token-boundary phrase matches (ordered sequences of lowercase alphanumeric tokens). */
  phrases: readonly (readonly string[])[];
}

// Ordered from more-specific to broader aliases so e.g. OpenDevin matches OpenHands before Devin,
// and Antigravity matches before Gemini.
const TEXT_MATCH_RULES: readonly MatchRule[] = [
  {
    iconId: 'claude-code',
    exact: ['claudecode', 'claude', 'anthropicclaude'],
    phrases: [['claude', 'code'], ['claude']],
  },
  {
    iconId: 'codex',
    exact: ['codex', 'openaicodex', 'codexcli'],
    phrases: [['openai', 'codex'], ['codex']],
  },
  {
    iconId: 'antigravity',
    exact: ['antigravity', 'googleantigravity'],
    phrases: [['antigravity'], ['anti', 'gravity']],
  },
  {
    iconId: 'gemini-cli',
    exact: ['geminicli', 'gemini', 'googlegemini'],
    phrases: [['gemini', 'cli'], ['gemini']],
  },
  {
    iconId: 'opencode',
    exact: ['opencode', 'opencodeai', 'opencodecli'],
    phrases: [['opencode'], ['open', 'code']],
  },
  {
    iconId: 'pi',
    exact: ['pi', 'piagent', 'picodingagent', 'pidev', 'pimono', 'picli'],
    phrases: [['pi', 'coding', 'agent'], ['pi', 'agent'], ['pi', 'dev'], ['pi', 'mono'], ['pi']],
  },
  {
    iconId: 'cursor',
    exact: ['cursor', 'cursoride', 'cursorsh', 'cursorai'],
    phrases: [['cursor']],
  },
  {
    iconId: 'github-copilot',
    exact: ['githubcopilot', 'ghcopilot', 'copilot', 'copilotcli'],
    phrases: [['github', 'copilot'], ['gh', 'copilot'], ['copilot']],
  },
  {
    iconId: 'windsurf',
    exact: ['windsurf', 'windsurfide', 'codeium', 'codeiumwindsurf'],
    phrases: [['windsurf'], ['codeium']],
  },
  {
    iconId: 'roo-code',
    exact: ['roocode', 'roo', 'roocline'],
    phrases: [['roo', 'code'], ['roo', 'cline'], ['roo']],
  },
  {
    iconId: 'cline',
    exact: ['cline', 'clinebot', 'clinedev'],
    phrases: [['cline']],
  },
  {
    iconId: 'kilo-code',
    exact: ['kilocode', 'kilo', 'kiloai'],
    phrases: [['kilo', 'code'], ['kilocode'], ['kilo']],
  },
  {
    iconId: 'amp',
    exact: ['amp', 'ampcode', 'sourcegraphamp', 'ampcli', 'ampdev'],
    phrases: [['sourcegraph', 'amp'], ['amp', 'code'], ['amp']],
  },
  {
    iconId: 'goose',
    exact: ['goose', 'blockgoose', 'goosecli', 'gooseai'],
    phrases: [['block', 'goose'], ['goose']],
  },
  {
    iconId: 'kiro',
    exact: ['kiro', 'awskiro', 'kiroide', 'kirocli'],
    phrases: [['aws', 'kiro'], ['kiro']],
  },
  {
    iconId: 'trae',
    exact: ['trae', 'traeide', 'traeai'],
    phrases: [['trae']],
  },
  {
    iconId: 'junie',
    exact: ['junie', 'jetbrainsjunie'],
    phrases: [['jetbrains', 'junie'], ['junie']],
  },
  {
    iconId: 'openhands',
    exact: ['openhands', 'opendevin', 'allhands'],
    phrases: [['openhands'], ['open', 'hands'], ['opendevin'], ['open', 'devin']],
  },
  {
    iconId: 'devin',
    exact: ['devin', 'cognitiondevin', 'devinai'],
    phrases: [['cognition', 'devin'], ['devin']],
  },
  {
    iconId: 'qwen-code',
    exact: ['qwencode', 'qwen', 'qwencli', 'qwencoder'],
    phrases: [['qwen', 'code'], ['qwen', 'coder'], ['qwen']],
  },
  {
    iconId: 'agents',
    exact: ['agents', 'sharedagents'],
    phrases: [['shared', 'agents']],
  },
];

const FOLDER_SEGMENT_EXACT: Readonly<Record<string, DestinationIconId>> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  claudecode: 'claude-code',
  codex: 'codex',
  antigravity: 'antigravity',
  gemini: 'gemini-cli',
  'gemini-cli': 'gemini-cli',
  geminicli: 'gemini-cli',
  opencode: 'opencode',
  'open-code': 'opencode',
  pi: 'pi',
  'pi-agent': 'pi',
  'pi-coding-agent': 'pi',
  cursor: 'cursor',
  copilot: 'github-copilot',
  'github-copilot': 'github-copilot',
  githubcopilot: 'github-copilot',
  windsurf: 'windsurf',
  codeium: 'windsurf',
  cline: 'cline',
  roo: 'roo-code',
  'roo-code': 'roo-code',
  roocode: 'roo-code',
  kilo: 'kilo-code',
  'kilo-code': 'kilo-code',
  kilocode: 'kilo-code',
  amp: 'amp',
  ampcode: 'amp',
  goose: 'goose',
  kiro: 'kiro',
  trae: 'trae',
  junie: 'junie',
  openhands: 'openhands',
  'open-hands': 'openhands',
  devin: 'devin',
  qwen: 'qwen-code',
  'qwen-code': 'qwen-code',
  qwencode: 'qwen-code',
};

const GENERIC_FOLDER_SEGMENTS = new Set([
  'skills',
  'skill',
  'agent',
  'agents',
  'config',
  'tools',
  'custom',
  'local',
  'roaming',
  'appdata',
  'library',
  'application support',
  'home',
  'users',
  'var',
  'tmp',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function containsPhrase(tokens: readonly string[], phrase: readonly string[]): boolean {
  if (!phrase.length || phrase.length > tokens.length) return false;
  for (let i = 0; i <= tokens.length - phrase.length; i++) {
    let matched = true;
    for (let j = 0; j < phrase.length; j++) {
      if (tokens[i + j] !== phrase[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function matchText(raw?: string): DestinationIconId | undefined {
  if (!raw) return undefined;
  const tokens = tokenize(raw);
  if (!tokens.length) return undefined;
  const compact = tokens.join('');
  for (const rule of TEXT_MATCH_RULES) {
    if (rule.exact.includes(compact)) return rule.iconId;
  }
  for (const rule of TEXT_MATCH_RULES) {
    if (rule.phrases.some(phrase => containsPhrase(tokens, phrase))) return rule.iconId;
  }
  return undefined;
}

function matchFolderPath(rawPath?: string): DestinationIconId | undefined {
  if (!rawPath) return undefined;
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (!normalized) return undefined;

  // Distinguish Antigravity's ~/.gemini/config/skills from Gemini CLI's ~/.gemini/skills.
  if (/(?:^|\/)\.gemini\/config(?:\/skills)?$/.test(normalized)) return 'antigravity';
  if (/(?:^|\/)\.github\/copilot(?:\/skills)?$/.test(normalized)) return 'github-copilot';

  const rawSegments = normalized.split('/').filter(Boolean);
  if (!rawSegments.length) return undefined;

  // Ignore top-level OS/home prefixes like /Users/<username> or C:/Users/<username> so a username
  // never falsely triggers a harness icon.
  let start = 0;
  if (rawSegments[0] === '~') {
    start = 1;
  } else if (/^[a-z]:$/.test(rawSegments[0]!) && rawSegments[1] === 'users' && rawSegments.length > 3) {
    start = 3;
  } else if ((rawSegments[0] === 'users' || rawSegments[0] === 'home') && rawSegments.length > 2) {
    start = 2;
  }

  // Inspect up to the last 3 meaningful segments from innermost outward.
  const tail = rawSegments.slice(Math.max(start, rawSegments.length - 3)).reverse();
  for (const rawSeg of tail) {
    if (rawSeg === '.agents') return 'agents';
    const stripped = rawSeg.replace(/^\.+/, '');
    if (!stripped || GENERIC_FOLDER_SEGMENTS.has(stripped)) continue;
    const direct = FOLDER_SEGMENT_EXACT[stripped];
    if (direct) return direct;
    const matched = matchText(stripped);
    if (matched && matched !== 'agents') return matched;
  }
  return undefined;
}

export function matchDestinationIcon(target: {
  id?: string;
  name?: string;
  path?: string;
}): DestinationIconId {
  return (
    matchText(target.name)
    ?? matchText(target.id)
    ?? matchFolderPath(target.path)
    ?? 'folder'
  );
}

export function resolveDestinationIcon(target: {
  id?: string;
  name?: string;
  path?: string;
  icon?: string;
}): { iconId: DestinationIconId; isOverride: boolean; matchedId: DestinationIconId } {
  const matchedId = matchDestinationIcon(target);
  if (target.icon && validDestinationIconId(target.icon)) {
    return { iconId: target.icon, isOverride: true, matchedId };
  }
  return { iconId: matchedId, isOverride: false, matchedId };
}
