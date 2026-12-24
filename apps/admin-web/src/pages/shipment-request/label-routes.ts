// 一个业务范围里能走哪几家渠道，此刻各自走不走得通。走得通的一家，同时拼得出建立面单交易要的那几样依据——与择优选中以后系统自己
// 拼的同一套核对（账号授权、供应商协议、采购价卡、渠道产品），所以「指定一家」不用人去抄编号，对不上的在按之前就说出来。

import type { ChannelCandidateSourcingRecord, ChannelSelectionSourcingRecord } from '../channel-selection/api';
import { planRefs } from '../party/agreement-terms';
import type { ChannelAccountUseRecord, ChannelProductRecord, GroupLegalEntityRecord, ProductChannelMappingRecord, ResolutionKeyRecord, ServiceProductRecord, SupplierAgreementRecord } from '../party/api';
import { versionInUse } from '../party/version-in-use';
import type { PriceCardRecord } from '../pricing/api';
import { priceCardStatus } from '../pricing/price-card-content';
import { estimateHash } from '../pricing/estimate-address';
import type { ShipmentRequestDetail } from './api';
import type { NamedBasis } from './label-draft';

export interface RouteBooks {
  channels: readonly ChannelProductRecord[];
  uses: readonly ChannelAccountUseRecord[];
  agreements: readonly SupplierAgreementRecord[];
  cards: readonly PriceCardRecord[];
  /** 公司主体册：账号授权给的是参与方，要从签约公司找到它那一个。 */
  entities: readonly Pick<GroupLegalEntityRecord, 'legalEntityId' | 'partyId'>[];
}
export interface ChannelRoute {
  candidate: string;
  name: string;
  /** 渠道产品的服务方，供应商的编号。 */
  provider: string;
  account: string;
  /** 比价照的那张采购价卡，写成 `编号@版本`；挑不出一张时没有。 */
  card?: string;
  /** 走不通的缘故，一条一句；空着就是走得通。 */
  issues: readonly string[];
  /** 走得通时拼得出的依据，差这一票自己的那一格。 */
  basis?: Omit<NamedBasis, 'responsibilityBasis'>;
}

const within = (from: string, to: string | undefined, at: number) => Date.parse(from) <= at && (!to || at < Date.parse(to));
export function latestOf<Row extends { revision: number }>(rows: readonly Row[]): Row | undefined {
  return rows.reduce<Row | undefined>((best, row) => (!best || row.revision > best.revision ? row : best), undefined);
}
/** 此刻在用的那几版协议：同一份协议正常只有一版，两版并存时系统不替人挑。 */
export const agreementsInForce = (agreements: readonly SupplierAgreementRecord[], objectId: string, now: Date) =>
  agreements.filter((row) => row.objectId === objectId && versionInUse(row, now) && within(row.effectiveStartsAt, undefined, now.getTime()) && within(row.agreementEffectiveStartsAt ?? row.effectiveStartsAt, row.agreementEffectiveEndsAt, now.getTime()));

/** `legalEntity` 是这一票的签约公司；看的是整个范围、不针对哪一票时不给，跟公司有关的那两样不核。 */
export function routeOf(candidate: ChannelCandidateSourcingRecord, { scope, pricingScope }: Pick<ChannelSelectionSourcingRecord, 'scope' | 'pricingScope'>, books: RouteBooks, now: Date, legalEntity?: string): ChannelRoute {
  const at = now.getTime();
  const issues: string[] = [];
  const channel = latestOf(books.channels.filter((row) => row.channelProductId === candidate.candidate));
  if (!channel) issues.push('渠道产品册上没有这个渠道');
  else if (!within(channel.effectiveStartsAt, channel.effectiveEndsAt, at)) issues.push('渠道停用了，或还没到开始时间');

  const party = books.entities.find((row) => row.legalEntityId === legalEntity)?.partyId;
  const use = latestOf(books.uses.filter((row) => row.authorizationId === candidate.authorization));
  if (!candidate.authorization) issues.push('还没指定用哪个账号授权');
  else if (!use) issues.push(`册上没有账号授权 ${candidate.authorization}`);
  else if (use.status === 'REVOKED') issues.push('账号授权撤销了');
  else if (!within(use.effectiveStartsAt, use.effectiveEndsAt, at)) issues.push('账号授权不在有效期里');
  else if (use.channel !== candidate.candidate) issues.push('账号授权是别的渠道的');
  else if (use.scope !== scope) issues.push('账号授权管的是另一个业务范围');
  else if (party && use.grantee !== party) issues.push('账号授权没给这一票的签约公司');

  const all = books.agreements.filter((row) => row.objectId === candidate.agreement);
  const inForce = agreementsInForce(books.agreements, candidate.agreement, now);
  const pinned = candidate.agreementVersion ? inForce.filter((row) => row.version === candidate.agreementVersion) : inForce;
  const agreement = pinned.length === 1 ? pinned[0] : undefined;
  if (!candidate.agreement) issues.push('还没指定按哪份供应商协议');
  else if (!all.length) issues.push(`册上没有供应商协议 ${candidate.agreement}`);
  else if (!pinned.length) issues.push(candidate.agreementVersion ? `锁定的协议 ${candidate.agreementVersion} 已经不在用` : '供应商协议没有在用的一版');
  else if (!agreement) issues.push('供应商协议有两版同时在用');
  else if (channel && agreement.supplier !== channel.providerPartyId) issues.push('供应商协议不是这个渠道的服务方签的');
  else if (legalEntity && agreement.legalEntity !== legalEntity) issues.push('供应商协议不是这一票的签约公司签的');

  const cards = books.cards.filter((row) => row.planId === candidate.buyPlan && row.direction === 'BUY' && (!candidate.buyPlanVersion || row.planVersion === candidate.buyPlanVersion) && priceCardStatus(row, now) === 'IN_FORCE');
  const card = cards.length === 1 ? cards[0] : undefined;
  if (!candidate.buyPlan) issues.push('还没指定采购价卡');
  else if (!cards.length) issues.push(candidate.buyPlanVersion ? `锁定的采购价卡 ${candidate.buyPlanVersion} 已经不在用` : '没有在用的采购价卡');
  else if (!card) issues.push('采购价卡有两版同时在用');
  else if (card.scope !== pricingScope) issues.push('采购价卡不在比价用的计价范围里');
  else if (agreement && !planRefs(agreement).some((ref) => ref === card.planId || ref === `${card.planId}@${card.planVersion}`)) issues.push('采购价卡不是这份协议约定的');

  const route = { candidate: candidate.candidate, name: channel?.name || candidate.candidate, provider: channel?.providerPartyId ?? '', account: use?.account ?? '', ...(card ? { card: `${card.planId}@${card.planVersion}` } : {}), issues };
  if (issues.length || !use || !agreement || !card) return route;
  return {
    ...route,
    basis: {
      candidate: candidate.candidate,
      channelAccount: use.account,
      accountHolder: use.grantor,
      channelServicer: agreement.supplier ?? '',
      settlementCounterparty: agreement.supplier ?? '',
      contract: `${agreement.objectId}/${agreement.version}`,
      rate: `${card.planId}/${card.planVersion}`,
    },
  };
}
export const routesOf = (sourcing: ChannelSelectionSourcingRecord, books: RouteBooks, now: Date, legalEntity?: string) => sourcing.candidates.map((candidate) => routeOf(candidate, sourcing, books, now, legalEntity));

/** 客户点名只许走哪几家时，没点到的比价不收。 */
export const allowed = ({ constraint, allowedChannels }: Pick<ChannelSelectionSourcingRecord, 'constraint' | 'allowedChannels'>, candidate: string) => constraint !== 'CONSTRAINED' || (allowedChannels ?? []).includes(candidate);

/** 这一票是和我们哪家公司签的：照提交那一刻用着的那一版接单依据。以后换了签约公司的，旧的几票还是原来那一家。 */
export function legalEntityOf(keys: readonly ResolutionKeyRecord[], { customerAccountId, submittedAt, decision }: Pick<ShipmentRequestDetail, 'customerAccountId' | 'submittedAt' | 'decision'>, scope: string): string {
  const inUse = (version: ResolutionKeyRecord['versions'][number]) =>
    !version.effectiveFrom || (Date.parse(version.effectiveFrom) <= Date.parse(submittedAt) && (!decision?.decidedAt || Date.parse(version.registeredAt) <= Date.parse(decision.decidedAt)));
  const versions = keys.find((row) => row.customerAccountId === customerAccountId)?.versions.filter(inUse) ?? [];
  const taken = versions.sort((left, right) => right.version - left.version)[0];
  return taken?.scope === scope ? taken.legalEntity : '';
}

/** 接单时认的是这个产品的哪一版。两版重叠的那一段接不了单，所以收到运单那一刻在用的至多一版；认不准时答空串。 */
export function productVersionAt(product: string, products: readonly ServiceProductRecord[], receivedAt: string): string {
  const open = products.filter((row) => row.objectId === product && within(row.effectiveStartsAt, row.selectionEndsAt ?? row.effectiveEndsAt, Date.parse(receivedAt)));
  return open.length === 1 ? open[0].version : '';
}

/** 这个服务产品此刻生效的渠道映射：同一映射只看最新一版，按编号排。`version` 那一版有自己的映射时只取它的：产品换版以后旧版的映射还在册，服务端两份都收。 */
export function mappingsInForceFor(product: string, mappings: readonly ProductChannelMappingRecord[], now: Date, version = ''): ProductChannelMappingRecord[] {
  const ids = [...new Set(mappings.filter((row) => row.productObjectId === product).map((row) => row.mappingId))].sort();
  const rows = ids.flatMap((id) => {
    const latest = latestOf(mappings.filter((row) => row.mappingId === id && row.productObjectId === product));
    return latest && within(latest.effectiveStartsAt, latest.effectiveEndsAt, now.getTime()) ? [latest] : [];
  });
  const own = rows.filter((row) => row.productVersionLabel === version);
  return own.length ? own : rows;
}

/** 照这一件货，把几家的采购价摆在「计价试算」里一起看。`at` 空着按此刻算。没有价卡可比、货没报重量时答空串。 */
export function compareHash(routes: readonly ChannelRoute[], view: Pick<ShipmentRequestDetail, 'declaredParcels' | 'origin' | 'destination'>, parcelId: string, at = ''): string {
  const cards = [...new Set(routes.flatMap((route) => route.card ?? []))];
  const parcel = view.declaredParcels.find((each) => each.parcelId === parcelId);
  if (!cards.length || !parcel?.declaredWeightValue) return '';
  const { dimensions } = parcel;
  return estimateHash(cards, {
    ...(at ? { basisAt: at } : {}),
    weightValue: parcel.declaredWeightValue,
    weightUnit: parcel.declaredWeightUnit ?? '',
    ...(dimensions ? { length: dimensions.length, width: dimensions.width, height: dimensions.height, lengthUnit: dimensions.unit } : {}),
    origin: view.origin?.postalCode ?? '',
    destination: view.destination?.postalCode ?? '',
    addressNature: view.destination?.addressNature ?? '',
  });
}
