// 业务参与方页详情抽屉「修订历史」区的判读（票 admin-web-group-legal-entities/12 第 5 条）——参与方册对
// revision-timeline.ts 共用判读的薄适配，与 legal-entity-revisions.ts 成对。判读本体在那边；这里只交本册多出的
// 那一格（名称）与注释句的主语。

import type { BusinessPartyRevisionRecord } from './api';
import { identificationChangeLines } from './business-party-identification';
import { updateOrdinalLabel } from './presentation';
import {
  identityRevisionHistoryNote,
  identityRevisionTimeline,
  type RevisionTimelineItem,
} from './revision-timeline';

export type { RevisionTimelineItem } from './revision-timeline';

/**
 * 每笔在共用格之外显「名称 <partyName>」：名称登在参与方册自己的行上、随修订走，是这一笔的内容——
 * 「从哪份换到哪份」在并排的描述里自己比（理由在 api.ts 的 BusinessPartyRevisionRecord）。识别信息（ADR-0367）不并排全量显，
 * 只说这一笔比前一笔增删了哪些号与外部编码：号与编码往往一长串，每笔都全量列出，读的人反而看不出哪一笔动了它们。
 */
export function businessPartyRevisionTimeline(
  revisions: readonly BusinessPartyRevisionRecord[],
  format: (iso: string) => string,
  /** 注册号类型码 → 类型名的查法（注册号类型目录）；不给或查不到就按码显。 */
  typeNameOf?: (country: string, typeCode: string) => string | undefined,
  /** 「谁在什么时候登的」一句的写法（identityRevisionTimeline 的 registration）；不给只说时间。 */
  registration?: (registeredBy: string | undefined, when: string) => string,
): RevisionTimelineItem[] {
  // 读口按修订号升序交回（ports.BusinessPartyRevisionHistoryRead），前一笔就是数组里的前一个。
  const previous = new Map<number, BusinessPartyRevisionRecord | null>(
    revisions.map((row, index) => [row.revision, index === 0 ? null : revisions[index - 1]]),
  );
  // 每笔的标题说「第 N 版」，与头区、合作关系右栏同一个词（updateOrdinalLabel）；裸的 rN 是技术详情里的写法。
  return identityRevisionTimeline(
    revisions,
    format,
    (row) => [`名称 ${row.partyName}`, ...identificationChangeLines(previous.get(row.revision) ?? null, row, typeNameOf)].join(' · '),
    updateOrdinalLabel,
    registration,
  );
}

export function businessPartyRevisionHistoryNote(count: number): string {
  return identityRevisionHistoryNote(count, '往来单位', '登记');
}
