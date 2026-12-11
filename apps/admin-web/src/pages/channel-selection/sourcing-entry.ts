import type {
  GuidedFieldSpec,
  GuidedFormDefinition,
  GuidedFormValues,
  GuidedSelectOption,
} from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData } from '../catalogue-api';
import { channelBasisStopText } from '../shipment-request/channel-basis-stop';
import { labelTransactionEntryTargets } from '../shipment-request/label-transaction-entry';
import type { ChannelSelectionDecisionRecord } from './api';
import type { ChannelAccountUseRecord, ChannelProductRecord, ScopeNameRecord, SupplierAgreementRecord } from '../party/api';
import type { PriceCardRecord } from '../pricing/api';

/**
 * 渠道择优页的两个写口。
 *
 * 取数登记：一个商业范围下择优去哪里取那几样——客户有没有渠道约束、各候选凭哪条账号使用授权、哪份供应商协议、哪张
 * 采购价卡。这几样都是租户取值，没有默认；一个候选没登进来就不参选，整个范围没登过择优就答停下。每次登记是该范围的
 * 一条新修订，此后的择优按最新一条取。协议与价卡的版本两格留空即随协议换版、随价卡调价，择优时认那一刻在用的那一版；
 * 填了即锁定那一版。协议与价卡换版是常态，所以留空在前、锁定要人显式填，同供应商协议约定价卡的两种写法。
 *
 * 裁决并列：与面单页「经办」签的「裁决并列」是同一口，这里摆一份是因为并列的是哪几家只在本页看得到——从决定面板点
 * 「裁给它」带过来范围、映射、点名的渠道与比的那件包裹，再填依据。
 */

export const channelSelectionSourcingEndpoint = '/channel-selection-sourcing-registrations';

export const channelSelectionSourcingOutcomeLabels: Record<string, string> = {
  REGISTERED: '取数已登记（这个商业范围的一条新修订，此后的择优按它取）',
};

export const constraintLabels: Record<string, string> = {
  UNCONSTRAINED: '客户没有渠道约束',
  CONSTRAINED: '只许点名的渠道',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });

/**
 * 登记取数各格的建议值所读的几本册。哪一本没读回就是空的：那几格照样手填，对不对由服务端在择优时判。
 */
export interface SourcingRegisters {
  scopes: readonly ScopeNameRecord[];
  priceCards: readonly PriceCardRecord[];
  authorizations: readonly ChannelAccountUseRecord[];
  agreements: readonly SupplierAgreementRecord[];
  channelProducts: readonly ChannelProductRecord[];
}

export const emptySourcingRegisters: SourcingRegisters = { scopes: [], priceCards: [], authorizations: [], agreements: [], channelProducts: [] };

const rowText = (row: GuidedFormValues, path: string) => (typeof row[path] === 'string' ? (row[path] as string).trim() : '');

function inForceAt(startsAt: string, endsAt: string | undefined, at: Date): boolean {
  const now = at.getTime();
  return Date.parse(startsAt) <= now && (endsAt === undefined || endsAt === '' || now < Date.parse(endsAt));
}

/** 商业范围：起过名的范围，名字作说明。 */
export function scopeSuggestionsOf(scopes: readonly ScopeNameRecord[]): GuidedSelectOption[] {
  return [...scopes].sort((left, right) => left.scope.localeCompare(right.scope)).map((row) => ({ value: row.scope, label: row.name }));
}

/** 采购价卡所在的计价范围：成本卡登在哪些计价范围下，各有几张。 */
export function pricingScopeSuggestionsOf(cards: readonly PriceCardRecord[]): GuidedSelectOption[] {
  const counts = new Map<string, Set<string>>();
  for (const card of cards) {
    if (card.direction !== 'BUY') continue;
    counts.set(card.scope, (counts.get(card.scope) ?? new Set()).add(card.planId));
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([scope, plans]) => ({ value: scope, label: `成本卡 ${plans.size} 张` }));
}

/** 账号使用授权：只列这一行候选渠道上、已发布、此刻在有效期里的授权，同一授权只看最新一版。没选候选渠道就不列。 */
export function authorizationSuggestionsFor(candidate: string, authorizations: readonly ChannelAccountUseRecord[], at: Date): GuidedSelectOption[] {
  if (candidate === '') return [];
  const latest = new Map<string, ChannelAccountUseRecord>();
  for (const row of authorizations) {
    if (row.channel !== candidate) continue;
    const held = latest.get(row.authorizationId);
    if (held === undefined || row.revision > held.revision) latest.set(row.authorizationId, row);
  }
  return [...latest.values()]
    .filter((row) => row.status === 'PUBLISHED' && inForceAt(row.effectiveStartsAt, row.effectiveEndsAt, at))
    .sort((left, right) => left.authorizationId.localeCompare(right.authorizationId))
    .map((row) => ({ value: row.authorizationId, label: `账号 ${row.account} · 授权方 ${row.grantor}` }));
}

function latestAgreementVersions(agreements: readonly SupplierAgreementRecord[]): Map<string, SupplierAgreementRecord> {
  const latest = new Map<string, SupplierAgreementRecord>();
  for (const row of agreements) {
    const held = latest.get(row.objectId);
    if (held === undefined || row.publishedAt > held.publishedAt) latest.set(row.objectId, row);
  }
  return latest;
}

/** 供应商协议：只列供应商就是这一行候选渠道服务方的协议（渠道产品取最新一版的服务方）。没选候选渠道就不列。 */
export function agreementSuggestionsFor(
  candidate: string,
  channelProducts: readonly ChannelProductRecord[],
  agreements: readonly SupplierAgreementRecord[],
): GuidedSelectOption[] {
  const product = channelProducts
    .filter((row) => row.channelProductId === candidate)
    .reduce<ChannelProductRecord | undefined>((best, row) => (best === undefined || row.revision > best.revision ? row : best), undefined);
  if (product === undefined) return [];
  return [...latestAgreementVersions(agreements).values()]
    .filter((row) => row.supplier === product.providerPartyId)
    .sort((left, right) => left.objectId.localeCompare(right.objectId))
    .map((row) => ({ value: row.objectId, label: `最新版本 ${row.version}` }));
}

/**
 * 采购价卡方案：这一行那份协议约定的采购方案——主方案与另约定的几张。协议版本填了按那一版，留空按最新一版。
 */
export function buyPlanSuggestionsFor(agreement: string, version: string, agreements: readonly SupplierAgreementRecord[]): GuidedSelectOption[] {
  if (agreement === '') return [];
  const record =
    version === ''
      ? latestAgreementVersions(agreements.filter((row) => row.objectId === agreement)).get(agreement)
      : agreements.find((row) => row.objectId === agreement && row.version === version);
  if (record === undefined) return [];
  const main = record.purchasePlan ? [{ value: record.purchasePlan, label: '协议的主采购价卡' }] : [];
  const additional = (record.additionalPurchasePlans ?? [])
    .filter((plan) => plan !== record.purchasePlan)
    .map((plan) => ({ value: plan, label: '协议另约定的采购价卡' }));
  return [...main, ...additional];
}

/**
 * 候选渠道那一格从渠道产品册里选：择优译依据时只认册上、在用、服务方与协议供应商对得上的渠道产品。册读不到（`null`）时
 * 退回手填编号，对不对照样由服务端在择优时判。其余几格挂上建议值（见 SourcingRegisters），照样可以手输。
 */
export function channelSelectionSourcingFormWith(
  channels: readonly GuidedSelectOption[] | null,
  registers: SourcingRegisters = emptySourcingRegisters,
  at: Date = new Date(),
): GuidedFormDefinition {
  const candidate: GuidedFieldSpec =
    channels === null
      ? text('candidate', '候选渠道')
      : { path: 'candidate', label: '候选渠道', kind: 'select', required: true, options: channels };
  const rowSuggestions: Record<string, GuidedFieldSpec['suggestions']> = {
    authorization: (row) => authorizationSuggestionsFor(rowText(row, 'candidate'), registers.authorizations, at),
    agreement: (row) => agreementSuggestionsFor(rowText(row, 'candidate'), registers.channelProducts, registers.agreements),
    buyPlan: (row) => buyPlanSuggestionsFor(rowText(row, 'agreement'), rowText(row, 'agreementVersion'), registers.agreements),
  };
  const topSuggestions: Record<string, GuidedFieldSpec['suggestions']> = {
    scope: scopeSuggestionsOf(registers.scopes),
    pricingScope: pricingScopeSuggestionsOf(registers.priceCards),
  };
  return {
    ...channelSelectionSourcingForm,
    fields: channelSelectionSourcingForm.fields.map((field) =>
      field.path === 'candidates'
        ? {
            ...field,
            rowFields: (field.rowFields ?? []).map((row) =>
              row.path === 'candidate' ? candidate : rowSuggestions[row.path] ? { ...row, suggestions: rowSuggestions[row.path] } : row,
            ),
          }
        : topSuggestions[field.path]
          ? { ...field, suggestions: topSuggestions[field.path] }
          : field,
    ),
  };
}

export const channelSelectionSourcingForm: GuidedFormDefinition = {
  fields: [
    text('scope', '商业范围'),
    {
      path: 'constraint',
      label: '客户渠道约束',
      kind: 'select',
      required: true,
      options: Object.entries(constraintLabels).map(([value, label]) => ({ value, label })),
    },
    { path: 'allowedChannels', label: '许用的渠道', kind: 'string-list', hint: '约束为「只许点名的渠道」时填，一行一个；没有约束时留空' },
    text('pricingScope', '采购价卡所在的计价范围', { hint: '一次择优用同一份计价输入评各候选的卡，要参选的卡都得登在这个范围下' }),
    {
      path: 'candidates',
      label: '候选的取数',
      kind: 'rows',
      rowLabel: '候选',
      hint: '映射上的候选渠道各一行；没登进来的候选不参选。账号使用授权要授给、供应商协议要由这一票的签约法人签——按单核对，不在这里填',
      rowFields: [
        text('candidate', '候选渠道'),
        text('authorization', '账号使用授权'),
        text('agreement', '供应商协议'),
        text('agreementVersion', '协议版本', {
          required: false,
          hint: '留空即随协议换版：择优时认那一刻在用的那一版，换版收尾后自动认后继。填了即锁定这一版（锁价合同），那一版收尾后这个候选停下',
        }),
        text('buyPlan', '采购价卡方案'),
        text('buyPlanVersion', '价卡版本', {
          required: false,
          hint: '留空即随价卡调价：择优时认那一刻选得中的那一版。填了即锁定这一版，那一版收尾后这个候选带着待判断参选',
        }),
      ],
    },
  ],
  validate: (_values, payload) => {
    const allowed = Array.isArray(payload.allowedChannels) ? payload.allowedChannels.length : 0;
    if (payload.constraint === 'CONSTRAINED' && allowed === 0) return '约束为「只许点名的渠道」时，至少点名一个许用的渠道';
    if (payload.constraint === 'UNCONSTRAINED' && allowed > 0) return '客户没有渠道约束时，许用的渠道要留空';
    const rows = Array.isArray(payload.candidates) ? (payload.candidates as Record<string, unknown>[]) : [];
    const seen = new Set<unknown>();
    for (const row of rows) {
      if (seen.has(row.candidate)) return `候选 ${String(row.candidate)} 登了两行`;
      seen.add(row.candidate);
    }
    return null;
  },
};

export const channelSelectionSourcingTarget: RegistrationTarget = {
  id: 'sourcing',
  label: '登记取数',
  title: '登记一个商业范围的渠道择优取数',
  endpoint: `POST ${channelSelectionSourcingEndpoint}`,
  snapshotHint:
    '请填 scope（商业范围）、constraint（UNCONSTRAINED 客户没有渠道约束 / CONSTRAINED 只许点名的渠道）、allowedChannels（约束时点名的渠道）、' +
    'pricingScope（采购价卡所在的计价范围）、candidates（逐候选：candidate、authorization、agreement、buyPlan；agreementVersion、buyPlanVersion ' +
    '不给即随协议换版、随价卡调价，给了即锁定那一版）。' +
    '登记是整份替换：这一次没列的候选此后不参选。需要持有「登记渠道择优取数」的授予。',
  form: channelSelectionSourcingForm,
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(channelSelectionSourcingEndpoint, snapshot),
  outcomeLabels: channelSelectionSourcingOutcomeLabels,
};

/** 同一口，候选渠道换成从渠道产品册里选、其余几格挂上建议值；册都读不到就是原来那张手填的。 */
export function channelSelectionSourcingTargetWith(
  channels: readonly GuidedSelectOption[] | null,
  registers: SourcingRegisters = emptySourcingRegisters,
): RegistrationTarget {
  return channels === null && registers === emptySourcingRegisters
    ? channelSelectionSourcingTarget
    : { ...channelSelectionSourcingTarget, form: channelSelectionSourcingFormWith(channels, registers) };
}

/** 面单页经办签上的那一口，原样拿来：两处是同一个端点、同一张表单、同一套结果词。 */
export const tieRulingTarget: RegistrationTarget = (() => {
  const target = labelTransactionEntryTargets.find((candidate) => candidate.id === 'tie-ruling');
  if (!target) throw new Error('label-transaction-entry 里没有 tie-ruling 一口');
  return target;
})();

/** 本页两个写口的错误码说明。 */
export function channelSelectionEntryProblemNote(code: string, reason?: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：登记取数请核对约束与许用的渠道是否对得上、每个候选的授权、协议与价卡方案是否填齐（两格版本可以留空）、候选有没有重复；裁决并列请核对包裹号、点名的渠道与依据是否填了。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') {
    return '你没有这一口需要的授予（登记渠道择优取数 / 裁决渠道并列）。';
  }
  if (code === 'SHIPMENT_REQUEST_NOT_VISIBLE') {
    return '填的包裹你办不了：它不在本公司已接受的委托里，或它的客户不在你的数据可见范围里。请核对包裹号，或请管理员在「操作者与授予」里核对你的数据可见范围。';
  }
  if (code === 'CHANNEL_SELECTION_STOPPED') {
    return '择优停下了：这个商业范围还没登渠道择优取数，或包裹没申报重量、收件邮编，或成本卡要的分区目录此刻读不回。补齐之后再裁。';
  }
  if (code === 'CHANNEL_BASIS_TRANSLATION_STOPPED') {
    return channelBasisStopText(reason);
  }
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请联系系统管理员。`;
}

/**
 * 从一条并列决定带给「裁决并列」表单的几格。只带标识，依据由裁的人填。包裹带的是决定上记的那一件——择优按一件比，
 * 一笔交易要覆盖多件时由裁的人在那一格里添；没记包裹的旧决定带不出，由人填。
 */
export function tieRulingPrefill(
  decision: Pick<ChannelSelectionDecisionRecord, 'scope' | 'mapping' | 'parcel'>,
  candidate: string,
): GuidedFormValues {
  return { scope: decision.scope, mapping: decision.mapping, candidate, ...(decision.parcel ? { parcels: decision.parcel } : {}) };
}
