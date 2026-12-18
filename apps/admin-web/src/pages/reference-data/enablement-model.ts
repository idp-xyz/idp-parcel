import type { EnablementRecord, EnablementRegistrationPayload } from './api';
import { compareEnablementTimes, type EnablementAction } from './enablement';

export function parseCodes(value: string, rows: readonly { code: string; alpha3?: string }[]) {
  const index = new Map<string, string>();
  for (const row of rows) {
    index.set(row.code, row.code);
    if (row.alpha3) index.set(row.alpha3, row.code);
  }
  const seen = new Set<string>();
  const invalid: string[] = [];
  const duplicates: string[] = [];
  for (const word of value
    .trim()
    .toUpperCase()
    .split(/[\s,，、;；]+/)) {
    if (!word) continue;
    const code = index.get(word);
    if (!code) invalid.push(word);
    else if (seen.has(code)) duplicates.push(word);
    else seen.add(code);
  }
  return { codes: [...seen], invalid, duplicates };
}

export function pendingChange(record: EnablementRecord | undefined, asOf: string) {
  return record?.history
    .filter((row) => compareEnablementTimes(row.effectiveFrom, asOf) > 0)
    .sort((a, b) => compareEnablementTimes(a.effectiveFrom, b.effectiveFrom) || b.revision - a.revision)[0];
}

export const reasons = {
  ENABLE: ['系统初始化', '新增业务市场', '新增合作伙伴', '业务范围调整', '其他'],
  DISABLE: ['业务范围调整', '暂停相关业务', '配置错误更正', '合规要求', '其他'],
} satisfies Record<EnablementAction, string[]>;

export const currencyReasons = {
  ENABLE: ['系统初始化', '新增业务市场', '新增客户结算币种', '新增供应商结算币种', '新增报价或计价币种', '业务范围调整', '其他'],
  DISABLE: ['暂停相关业务', '停止使用该结算币种', '币种替换', '配置错误更正', '合规要求', '其他'],
} satisfies Record<EnablementAction, string[]>;

export function changeSource(reason: string, note: string) {
  return [reason, note.trim()].filter(Boolean).join(' · ');
}

export function splitReason(source?: string) {
  const [reason, ...note] = (source ?? '').split(' · ');
  return [...reasons.ENABLE, ...reasons.DISABLE, ...currencyReasons.ENABLE, ...currencyReasons.DISABLE].includes(reason)
    ? { reason, note: note.join(' · ') }
    : { note: source };
}

export type EnablementIntent = Omit<EnablementRegistrationPayload, 'effectiveFrom' | 'kind'>;

// 断网时写请求可能已经落库。只有旧修订没动才允许原样重试，决不自动跨过他人的修订。
export function reconcile(intent: EnablementIntent, record: EnablementRecord | undefined, operator: string | null) {
  if ((record?.latestRevision ?? 0) === intent.revision - 1) return 'retry';
  const row = record?.history.find((r) => r.revision === intent.revision);
  if (
    record?.latestRevision === intent.revision &&
    record.standing === intent.status &&
    row?.status === intent.status &&
    row.source === intent.source &&
    row.registeredBy === operator &&
    compareEnablementTimes(row.effectiveFrom, row.recordedAt) === 0
  )
    return 'done';
  return 'conflict';
}
