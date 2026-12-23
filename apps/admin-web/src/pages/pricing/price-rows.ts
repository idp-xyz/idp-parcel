// 「价格表」左边那一棵怎么排、怎么筛。
import type { PriceCardDraftRow, PriceCardRecord } from './api';
import type { PlanGroup, PlanLine, PlanTask, PriceBook, Side } from './price-book';

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type PriceRow = Place &
  (
    | { kind: 'side'; side: Side; count: number }
    | { kind: 'group'; side: Side; group: PlanGroup }
    | { kind: 'plan'; group: PlanGroup; line: PlanLine }
    | { kind: 'card'; line: PlanLine; card: PriceCardRecord }
    | { kind: 'draft'; line: PlanLine; draft: PriceCardDraftRow }
  );

export const cardKey = (v: { planId: string; planVersion: string }) => `card:${v.planId}@${v.planVersion}`;
export const draftRowKey = (d: PriceCardDraftRow) => `draft:${d.plan.id}@${d.plan.version}`;

export interface PriceFilter {
  phrase: string;
  task: PlanTask | '';
  /** 都结束了的、撤下的也列出来。 */
  ended: boolean;
}
export interface PriceWords {
  /** 一组叫什么：范围的名字，或供应商的简称。 */
  group: (group: PlanGroup) => string;
}

/** 检索一行认得的字：编号、版本、范围、供应商、协议、合同。空格隔开的几个词要同时满足。 */
function matches(line: PlanLine, group: PlanGroup, words: readonly string[], said: PriceWords): boolean {
  if (!words.length) return true;
  const text = [
    line.planId,
    line.scope,
    said.group(group),
    ...group.ids,
    ...line.versions.map((v) => v.planVersion),
    ...line.drafts.map((d) => d.plan.version),
    ...line.users.flatMap((u) => [u.agreement.objectId, u.agreement.profile?.name ?? '']),
    ...group.contracts.map((c) => c.objectId),
  ]
    .join('\n')
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

/** 筛过以后还剩哪几组。 */
export function shownSides(book: PriceBook, filter: PriceFilter, said: PriceWords): PriceBook['sides'] {
  const words = filter.phrase.toLowerCase().split(/\s+/).filter(Boolean);
  return book.sides.flatMap(({ side, groups }) => {
    const kept = groups.flatMap((group) => {
      const lines = group.lines.filter((l) => (filter.task ? l.state === filter.task : filter.ended || l.state !== 'gone') && matches(l, group, words, said));
      return lines.length ? [{ ...group, lines }] : [];
    });
    return kept.length ? [{ side, groups: kept, count: kept.reduce((n, g) => n + g.lines.length, 0) }] : [];
  });
}
/** 平时不列出来的有几张。 */
export const goneCount = (book: PriceBook) => [...book.lines.values()].filter((l) => l.state === 'gone').length;

/** 一张价卡底下还有什么可展开：没发布的、各版、撤下的。只有一版的直接点那一行，不另展开。 */
function under(line: PlanLine, ended: boolean): ({ kind: 'draft'; draft: PriceCardDraftRow } | { kind: 'card'; card: PriceCardRecord })[] {
  const items = [
    ...line.drafts.map((draft) => ({ kind: 'draft' as const, draft })),
    ...line.versions.map((card) => ({ kind: 'card' as const, card })),
    ...(ended ? line.withdrawn.map((draft) => ({ kind: 'draft' as const, draft })) : []),
  ];
  return items.length > 1 ? items : [];
}

/** `flipped` 记着和平时不一样的几行：大类与分组平时展开，价卡的各版平时收着。 */
export function priceRows(sides: PriceBook['sides'], flipped: ReadonlySet<string>, ended: boolean): PriceRow[] {
  const rows: PriceRow[] = [];
  sides.forEach(({ side, groups, count }, i) => {
    const key = 'side:' + side;
    const open = !flipped.has(key);
    rows.push({ kind: 'side', key, side, count, level: 0, position: i + 1, siblings: sides.length, last: i === sides.length - 1, guides: [], open });
    if (!open) return;
    groups.forEach((group, j) => {
      const last = j === groups.length - 1;
      const unfolded = !flipped.has(group.key);
      rows.push({ kind: 'group', key: group.key, side, group, level: 1, position: j + 1, siblings: groups.length, last, guides: [], open: unfolded });
      if (!unfolded) return;
      group.lines.forEach((line, k) => {
        const end = k === group.lines.length - 1;
        const items = under(line, ended);
        const wide = items.length ? flipped.has(line.key) : undefined;
        rows.push({ kind: 'plan', key: line.key, group, line, level: 2, position: k + 1, siblings: group.lines.length, last: end, guides: [!last], open: wide });
        if (!wide) return;
        items.forEach((item, n) => {
          const place = { level: 3, position: n + 1, siblings: items.length, last: n === items.length - 1, guides: [!last, !end] };
          if (item.kind === 'draft') rows.push({ kind: 'draft', key: draftRowKey(item.draft), line, draft: item.draft, ...place });
          else rows.push({ kind: 'card', key: cardKey(item.card), line, card: item.card, ...place });
        });
      });
    });
  });
  return rows;
}

/** 点一张价卡先看什么：没办完的那一份，没有就是说了算的那一版。 */
export function firstOf(line: PlanLine): string | null {
  const status = line.state === 'publish' ? 'APPROVED' : line.state === 'approve' ? 'VALIDATED' : 'DRAFT';
  const draft = ['publish', 'approve', 'problem'].includes(line.state) ? line.drafts.find((d) => d.status === status) : undefined;
  if (draft) return draftRowKey(draft);
  if (line.record) return cardKey(line.record);
  return line.withdrawn[0] ? draftRowKey(line.withdrawn[0]) : null;
}
