// 一个渠道产品能不能拿来出面单、还差什么，以及停用它、撤销它的授权会碰到谁。
//
// 出面单要四样齐：有产品能走它（产品渠道设置）、有账号可用（账号使用授权）、和服务方有在用的协议、渠道择优登了取数。四样登在
// 三个页面的四本册上，单看哪一本都看不出断在哪里。判法照择优那一侧：取数指着哪笔授权、哪份协议、哪张价格表，就核那一样，
// 不因为册上另有一笔有效的就算数。有一本册没读到就如实说没核，不当作缺。纯函数，node:test 直接跑。

import type { ChannelCandidateSourcingRecord, ChannelSelectionSourcingRecord } from '../channel-selection/api';
import type { PriceCardRecord } from '../pricing/api';
import { priceCardStatus } from '../pricing/price-card-content';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord, SupplierAgreementRecord } from './api';
import { channelProductOfferedAt } from './channel-product-form';
import { latestMappings, mappingCovers } from './product-channel-coverage';
import type { NameDirectory } from './ref-links';
import { versionInUse } from './version-in-use';

/** 要对起来的几本册；没读到的是 null。 */
export interface ChannelRegisters {
  channels: readonly ChannelProductRecord[] | null;
  products: readonly ServiceProductRecord[] | null;
  mappings: readonly ProductChannelMappingRecord[] | null;
  uses: readonly ChannelAccountUseRecord[] | null;
  agreements: readonly SupplierAgreementRecord[] | null;
  /** 价格表归计价，读它要另一种授予：没有那种授予的人这一本就是 null。 */
  cards: readonly PriceCardRecord[] | null;
  sourcings: readonly ChannelSelectionSourcingRecord[] | null;
}

export type ChannelStepKey = 'mapping' | 'authorization' | 'agreement' | 'sourcing';

export interface ChannelStep {
  key: ChannelStepKey;
  label: string;
  state: 'ready' | 'missing' | 'unread';
  /** 现在是什么样，或缺的是什么。 */
  text: string;
}

type Names = Pick<NameDirectory, 'serviceProducts' | 'scopes'>;

const stepLabels: Record<ChannelStepKey, string> = {
  mapping: '产品渠道设置',
  authorization: '账号授权',
  agreement: '供应商协议',
  sourcing: '择优取数',
};

/** 一笔授权在时点 at 上用得了：没到撤销的时刻，且在有效期里。 */
export function accountUseInForce(
  use: Pick<ChannelAccountUseRecord, 'status' | 'revokedAt' | 'effectiveStartsAt' | 'effectiveEndsAt'>,
  at: Date,
): boolean {
  const now = at.getTime();
  if (use.status === 'REVOKED' && (!use.revokedAt || Date.parse(use.revokedAt) <= now)) return false;
  return Date.parse(use.effectiveStartsAt) <= now && (!use.effectiveEndsAt || Date.parse(use.effectiveEndsAt) > now);
}

function agreementInForce(agreement: SupplierAgreementRecord, at: Date): boolean {
  return versionInUse(agreement, at) && Date.parse(agreement.effectiveStartsAt) <= at.getTime();
}

/** 此刻能走这个渠道的设置；设置所钉的产品版本已经不在用的不算。 */
function mappingsThrough(channelId: string, registers: ChannelRegisters, at: Date): ProductChannelMappingRecord[] {
  return latestMappings(registers.mappings ?? []).filter((mapping) => {
    if (!mapping.channels.includes(channelId) || !mappingCovers(mapping, at.getTime())) return false;
    const version = registers.products?.find((row) => row.objectId === mapping.productObjectId && row.version === mapping.productVersionLabel);
    return registers.products === null || (version !== undefined && versionInUse(version, at));
  });
}

const productWords = (mapping: ProductChannelMappingRecord, names: Names) =>
  `${names.serviceProducts.get(mapping.productObjectId) ?? mapping.productObjectId} ${mapping.productVersionLabel}`;

/** 取数指着的采购价格表算不算得了价：在取数登的计价范围里、是成本价卡、那一刻在用。没锁版本的认在用的那一版。 */
function buyPlanProblem(candidate: ChannelCandidateSourcingRecord, pricingScope: string, cards: readonly PriceCardRecord[], at: Date): string | null {
  const named = candidate.buyPlanVersion ? `${candidate.buyPlan} ${candidate.buyPlanVersion}` : candidate.buyPlan;
  const usable = cards.some(
    (card) =>
      card.planId === candidate.buyPlan &&
      (!candidate.buyPlanVersion || card.planVersion === candidate.buyPlanVersion) &&
      card.direction === 'BUY' &&
      card.scope === pricingScope &&
      priceCardStatus(card, at) === 'IN_FORCE',
  );
  return usable ? null : `取数指着的价格表 ${named} 没有在用的版本，算不出价`;
}

function sourcingStep(channel: ChannelProductRecord, registers: ChannelRegisters, names: Names, at: Date): Omit<ChannelStep, 'key' | 'label'> {
  if (registers.sourcings === null) return { state: 'unread', text: '没能读到择优取数' };
  const entries = registers.sourcings.flatMap((row) =>
    row.candidates
      .filter((candidate) => candidate.candidate === channel.channelProductId)
      .map((candidate) => ({ scope: names.scopes.get(row.scope) ?? row.scope, pricingScope: row.pricingScope, candidate })),
  );
  if (entries.length === 0) return { state: 'missing', text: '还没有登记取数，比价时不知道按哪笔授权、哪份协议、哪张价格表算' };
  const problems = entries.flatMap(({ scope, pricingScope, candidate }) => {
    const found: string[] = [];
    const use = registers.uses?.find((row) => row.authorizationId === candidate.authorization);
    if (registers.uses !== null && (use === undefined || use.channel !== channel.channelProductId || !accountUseInForce(use, at))) {
      found.push(`${scope}：取数指着的授权 ${candidate.authorization} 用不了`);
    }
    if (registers.agreements !== null) {
      const live = registers.agreements.filter(
        (row) =>
          row.objectId === candidate.agreement &&
          (!candidate.agreementVersion || row.version === candidate.agreementVersion) &&
          agreementInForce(row, at),
      );
      const named = candidate.agreementVersion ? `${candidate.agreement} ${candidate.agreementVersion}` : candidate.agreement;
      if (live.length === 0) found.push(`${scope}：取数指着的协议 ${named} 没有在用的版本`);
      else if (!live.some((row) => row.supplier === channel.providerPartyId)) found.push(`${scope}：取数指着的协议 ${named} 不是和这个服务方签的`);
    }
    const card = registers.cards === null ? null : buyPlanProblem(candidate, pricingScope, registers.cards, at);
    if (card !== null) found.push(`${scope}：${card}`);
    return found;
  });
  if (problems.length > 0) return { state: 'missing', text: problems.join('；') };
  // 授权与协议没读到各自那一步已经说了，价格表没有自己的一步，在这里说。
  return registers.cards === null
    ? { state: 'unread', text: '已登记，但没能读到价格表，取数用的价格表还在不在用没有核对' }
    : { state: 'ready', text: `已登记：${entries.map((entry) => entry.scope).join('、')}` };
}

/** 四样各是什么情形。还没开始的渠道看它开始那一刻：现在就说缺，等到那天可能已经齐了。 */
export function channelStepsOf(channel: ChannelProductRecord, registers: ChannelRegisters, names: Names, now: Date): ChannelStep[] {
  const at = new Date(Math.max(now.getTime(), Date.parse(channel.effectiveStartsAt)));
  const step = (key: ChannelStepKey, rest: Omit<ChannelStep, 'key' | 'label'>): ChannelStep => ({ key, label: stepLabels[key], ...rest });

  const through = mappingsThrough(channel.channelProductId, registers, at);
  const uses = (registers.uses ?? []).filter((use) => use.channel === channel.channelProductId);
  const liveUses = uses.filter((use) => accountUseInForce(use, at));
  const agreements = (registers.agreements ?? []).filter((row) => row.supplier === channel.providerPartyId && agreementInForce(row, at));
  return [
    step(
      'mapping',
      registers.mappings === null
        ? { state: 'unread', text: '没能读到产品渠道设置' }
        : through.length > 0
          ? { state: 'ready', text: [...new Set(through.map((mapping) => productWords(mapping, names)))].join('、') }
          : { state: 'missing', text: '还没有产品能走这个渠道' },
    ),
    step(
      'authorization',
      registers.uses === null
        ? { state: 'unread', text: '没能读到账号授权' }
        : liveUses.length > 0
          ? { state: 'ready', text: `账号 ${[...new Set(liveUses.map((use) => use.account))].join('、')}` }
          : { state: 'missing', text: uses.length === 0 ? '还没有登记账号授权' : '登记过的账号授权现在都用不了' },
    ),
    step(
      'agreement',
      registers.agreements === null
        ? { state: 'unread', text: '没能读到供应商协议' }
        : agreements.length > 0
          ? { state: 'ready', text: agreements.map((row) => `${row.objectId} ${row.version}`).join('、') }
          : { state: 'missing', text: '和这个服务方没有在用的协议' },
    ),
    step('sourcing', sourcingStep(channel, registers, names, at)),
  ];
}

/** 列表上的一句：齐了、还差哪几样，或有册没读到。 */
export function channelReadinessWords(steps: readonly ChannelStep[]): { text: string; tone: 'good' | 'warn' | 'muted' } {
  const missing = steps.filter((step) => step.state === 'missing');
  if (missing.length > 0) return { text: `还差${missing.map((step) => step.label).join('、')}`, tone: 'warn' };
  if (steps.some((step) => step.state === 'unread')) return { text: '没核全', tone: 'muted' };
  return { text: '可以出单', tone: 'good' };
}

/** 停用一个渠道会碰到谁：此刻能走它的产品各还剩几个渠道。 */
export function channelDeactivationImpact(channel: ChannelProductRecord, registers: ChannelRegisters, names: Names, now: Date): string[] {
  if (registers.mappings === null) return ['没能读到产品渠道设置，停用会影响哪些产品没有核对。'];
  const offered = new Set((registers.channels ?? []).filter((row) => channelProductOfferedAt(row, now)).map((row) => row.channelProductId));
  const lines = mappingsThrough(channel.channelProductId, registers, now).map((mapping) => {
    const others = mapping.channels.filter((id) => id !== channel.channelProductId && (registers.channels === null || offered.has(id)));
    const product = productWords(mapping, names);
    return others.length === 0 ? `${product} 只有这一个渠道能走，停用后它出不了面单。` : `${product} 还有 ${others.length} 个渠道可选。`;
  });
  return lines.length > 0 ? lines : ['现在没有产品在走这个渠道。'];
}

/** 撤销一笔授权会碰到谁：哪几个范围的择优取数正指着它。 */
export function revocationImpact(
  use: Pick<ChannelAccountUseRecord, 'authorizationId'>,
  sourcings: readonly ChannelSelectionSourcingRecord[] | null,
  names: Names,
): string[] {
  if (sourcings === null) return ['没能读到择优取数，哪些比价正用着这笔授权没有核对。'];
  const scopes = sourcings
    .filter((row) => row.candidates.some((candidate) => candidate.authorization === use.authorizationId))
    .map((row) => names.scopes.get(row.scope) ?? row.scope);
  return scopes.length === 0
    ? ['没有择优取数在用这笔授权。']
    : [`「${scopes.join('」「')}」的择优取数正用着它：撤销后这个渠道不再参加比价，直到取数改指另一笔有效的授权。`];
}
