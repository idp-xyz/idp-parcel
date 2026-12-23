// 整版登一本规则册：登之前再读一遍，别人刚登过的停下来；没等到答复的，再按一次先查那一版是不是自己这份。
import { unanswered } from '../party/publication-run';
import { registerVisibilityCatalogue, type VisibilityCatalogueKind } from './catalogue-api';
import { nextVersion, refusal, sinceText, standingOf, type RuleVersion } from './rule-draft';
import { readRules } from './read-rules';

/** 送出去过、没等到答复的那一版。 */
export interface Pressed {
  version: string;
  content: string;
  approvedBy: string;
}
/** 次序不算内容。 */
export const contentOf = (entries: readonly object[]) => JSON.stringify(entries.map((entry) => JSON.stringify(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))).sort());

export async function registerVersion({
  kind,
  what,
  seen,
  entries,
  at,
  now,
  approvedBy,
  pressed,
}: {
  kind: Extract<VisibilityCatalogueKind, 'MILESTONE_MAPPING' | 'TRIAGE_RULE' | 'DISCLOSURE_POLICY' | 'EXCEPTION_DISCLOSURE_RULE'>;
  what: string;
  /** 页上照着改的是哪一版；册子还空着是空的。 */
  seen: string | undefined;
  entries: readonly object[];
  at: string;
  /** 选的是「登记后马上」，不是定了哪一刻。 */
  now: boolean;
  approvedBy: string;
  /** 办完了由页面清掉：下一回登的内容可能恰好和这一回一样。 */
  pressed: { current: Pressed | null };
}): Promise<{ issue: string; version: string; note?: string }> {
  const read = await readRules(kind);
  if (read.kind !== 'outcome') return { issue: `没读到现在在用的${what}，这次没有登，请再试一次`, version: '' };
  const rows = read.body as readonly (RuleVersion & { entries: readonly object[] })[];
  const content = contentOf(entries);
  const { latest } = standingOf(rows, Date.now());
  const mine = pressed.current && rows.find((row) => row.version === pressed.current!.version && row.approvedBy === pressed.current!.approvedBy);
  const own = !!mine && latest === mine;
  // 上一次其实登上了，内容没再改就是办完了；改过的，接在自己那一版后面再出一版。
  if (own && pressed.current!.content === content) {
    const from = Date.parse(mine.effectiveFrom);
    // 再按之前改过起用时间的，册上还是上一次的那一刻：登上了改不回来，只能照实说。
    const asked = now ? from <= Date.now() : from === Date.parse(at);
    return { issue: '', version: mine.version, ...(asked ? {} : { note: `${mine.version}，${sinceText(mine.effectiveFrom)}。没有照后来选的时间再登` }) };
  }
  if (!own && latest?.version !== seen) return { issue: `刚有人登了新的一版${latest ? ` ${latest.version}` : ''}。你的改动已经接到它上面，看一遍再登`, version: '' };
  const version = nextVersion(latest?.version, rows.map((row) => row.version));
  pressed.current = { version, content, approvedBy };
  const answer = await registerVisibilityCatalogue(kind, { version, approvedBy, effectiveFrom: at, entries });
  if (answer.kind !== 'outcome') {
    if (answer.kind !== 'transport' && answer.kind !== 'noAnswer') pressed.current = null;
    return { issue: unanswered(answer, `登${what}`), version: '' };
  }
  const issue = refusal(answer.body);
  if (issue) pressed.current = null;
  return { issue, version: issue ? '' : version };
}
