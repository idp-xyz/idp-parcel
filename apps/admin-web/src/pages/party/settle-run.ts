// 结算政策的一项变成一份发布稿：编号照哪一条、发布以后让哪几版让位。提交、批准、发布那几步走 publication-run.ts。
import type { CommercialPublicationPayload } from './publication-draft-api';
import { newPublication, yieldStep, type Job } from './publication-run';
import { numberOf, type SettleItem } from './settle-form';
import type { Term } from './settlement-cover';

export type SettleJob = Job<SettleItem>;
export function newJob(
  of: { item: SettleItem; payload: (objectId: string, version: string) => CommercialPublicationPayload; yields: readonly Term[]; reference: string; startsAt: string },
  prior?: SettleJob,
): SettleJob {
  const { item, payload, startsAt, reference } = of;
  const { scope } = payload('', '');
  return newPublication(
    {
      id: item.id,
      item,
      kind: 'SETTLEMENT_POLICY',
      payload,
      startsAt,
      objectId: numberOf(item, prior),
      revises: item.draft?.version ?? '',
      fresh: item.from || item.draft ? '' : item.code.trim() ? 'typed' : 'assigned',
      after: of.yields.map((old) => yieldStep({ version: old.record.version, scope: old.record.scope ?? scope, startsAt: old.record.effectiveStartsAt }, { kind: 'SETTLEMENT_POLICY', startsAt, reference })),
    },
    prior,
  );
}
