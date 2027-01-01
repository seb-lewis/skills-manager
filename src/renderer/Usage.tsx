import type { UsageReport } from '../shared/types';
import { AppAccordion } from './AppControls';
import { DestinationIcon } from './DestinationIcons';

/** undefined means not known: the first scan is running, or it failed before reaching this skill. */
export function readCount(usage: UsageReport | null, id: string): number | undefined {
  if (!usage) return undefined;
  return usage.skills[id]?.reads ?? (usage.error || usage.scanning ? undefined : 0);
}

export function SkillReads({ id, usage }: { id: string; usage: UsageReport | null }) {
  const reads = readCount(usage, id);
  if (reads === undefined) return null;
  const skill = usage?.skills[id];
  if (!skill || !reads) return <p className="detail-usage">No recorded reads</p>;
  return <AppAccordion className="detail-usage" title={<span>
    {reads.toLocaleString()} {reads === 1 ? 'read' : 'reads'}
    {skill.lastRead && <>, last on <time dateTime={skill.lastRead}>{new Date(skill.lastRead).toLocaleDateString(undefined, { dateStyle: 'medium' })}</time></>}
  </span>}>
    <ul><li><span>Active days</span><span>{skill.days.toLocaleString()}</span></li>{Object.entries(skill.byAgent).sort((a, b) => b[1] - a[1]).map(([agent, count]) => <li key={agent}>
      <DestinationIcon id={agent} />
      <span>{agent}</span><span>{count.toLocaleString()}</span>
    </li>)}</ul>
  </AppAccordion>;
}
