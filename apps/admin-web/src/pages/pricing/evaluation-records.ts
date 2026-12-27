// 计费记录：系统每算一次价留一条。这里只管怎么问、怎么说；取数在页面，算法全在服务端。
import { lengthUnitLabels, weightUnitLabels } from '../../vocabulary/price-card';
import { labelFor } from '../../vocabulary/status';
import type { CatalogueConditions } from '../catalogue-query';
import { settlementStallsHash } from '../settlement-parameters/settlement-parameters-address';
import { parcelSearchLimit, type ParcelSearch } from '../shipment-request/parcel-numbers';
import type { EvaluationFacts, PricingEvaluationContent } from './api';
import { estimateHash } from './estimate-address';
import { priceCardHash, zoneTablesHash } from './price-card-address';

export type EvaluationSide = 'BOTH' | 'SELL' | 'BUY';
export const evaluationSideWords: Record<EvaluationSide, string> = { BOTH: '两边都看', SELL: '给客户的价', BUY: '供应商的价' };

/**
 * 一次查询的条件。人手里拿的多半是运单号：先认成包裹，再按那几件和那一票点名要，整票收的一笔记在运单上；没认到、认到太多，才按
 * 字面去对包裹号、价卡编号、计费编号与内容摘要。
 */
export function evaluationConditions(found: ParcelSearch, look: { side: EvaluationSide; open: boolean }): CatalogueConditions {
  const named = found.parcels !== null && found.parcels.length <= parcelSearchLimit;
  return {
    ...(found.term !== '' && !named ? { q: found.term } : {}),
    filters: {
      subject: named ? [...found.parcels!, ...(found.shipments ?? [])] : [],
      direction: look.side === 'BOTH' ? [] : [look.side],
      open: look.open ? ['true'] : [],
    },
  };
}

const subjectWords: Record<string, string> = { ACCEPTED_PACKAGE: '包裹', CONSOLIDATION_UNIT: '集运单元', SHIPMENT: '整票货', MASTER_DOCUMENT: '主单', TRANSPORT_CHARGE_OCCURRENCE: '运输收费', ESTIMATE: '试算' };
export const subjectWord = (kind: string) => subjectWords[kind] ?? kind;
/** 包裹和整票货认得出运单号；袋子、主单、整批运输认不出。 */
export const hasWaybill = (facts: EvaluationFacts) => ['ACCEPTED_PACKAGE', 'SHIPMENT'].includes(facts.subject?.kind ?? '');
export const isShipment = (facts: EvaluationFacts) => facts.subject?.kind === 'SHIPMENT';

export const measureText = ({ value, unit }: { value: string; unit: string }) => `${value} ${weightUnitLabels[unit] ?? unit}`;
/** 重量后面写明是申报的还是实测的：同一件货的几笔，差别多半在这里。 */
export function weightText(facts: Pick<EvaluationFacts, 'weight' | 'weightSource'>): string {
  return measureText(facts.weight) + (facts.weightSource ? `（${labelFor(facts.weightSource)}）` : '');
}
export const sidesText = (input: PricingEvaluationContent['input']) => (input.sides?.length ? `${input.sides.join(' × ')} ${lengthUnitLabels[input.lengthUnit ?? ''] ?? input.lengthUnit ?? ''}` : '');

const inSeries = ['EXCHANGE_RATE_UNRESOLVED', 'REFERENCE_SERIES_UNRESOLVED'];
const inZones = ['ZONE_UNRESOLVED', 'REMOTE_TIER_UNRESOLVED', 'REFERENCE_CATALOGUE_MISMATCH'];
const inParcel = ['PACKAGE_FEATURES_UNAVAILABLE', 'DIMENSIONS_REQUIRED', 'PIECE_MEASUREMENTS_REQUIRED', 'ADDRESS_NATURE_REQUIRED'];
const noFix = ['INVALID_REQUEST', 'CANONICALIZATION_VERSION_UNSUPPORTED', 'CALCULATION_FAILED', 'REPLAY_RESULT_MISMATCH', 'EXCLUDED_BY_RATE_CARD'];

/** 查分区、偏远档位要靠收件邮编；这一笔压根没带邮编时，毛病在货上，不在表上。 */
const byPostal = ['ZONE_UNRESOLVED', 'REMOTE_TIER_UNRESOLVED'];
const lacksPostal = (code: string, input: PricingEvaluationContent['input']) => byPostal.includes(code) && !input.postalRoute && !input.memberRoutes?.length;
/** 查不到分区的另两种缘故；就是邮编不在表里的答空，用通用的那一句。 */
export const zoneTrouble = (code: string, input: PricingEvaluationContent['input']) =>
  lacksPostal(code, input) ? '没有收件邮编，查不到分区' : byPostal.includes(code) && input.memberRoutes?.length ? '这一袋几件的邮编不同，没有都查到同一个分区，按一件收不了' : '';
export const routeText = (route: { origin: string; destination: string }) => (route.origin ? `${route.origin} 寄 ${route.destination}` : `寄 ${route.destination}`);
/** 一袋几件邮编不同时，引擎逐件查出各自的分区；都落在同一区才有这一格。 */
const routeOf = ({ postalRoute, memberRoutes, zone }: PricingEvaluationContent['input']) => postalRoute ?? (zone ? memberRoutes?.[0] : undefined);

/** 没算成的那个原因去哪儿补；补不了的（规则本就不收、要找管理员）是 null。缺的在包裹上而包裹认不出运单时也是 null。 */
export function repairOf(code: string, planId: string, shipment: string | undefined, input: PricingEvaluationContent['input'] = {}): { label: string; href: string } | null {
  if (noFix.includes(code)) return null;
  if (inSeries.includes(code)) return { label: '去登汇率或费率', href: '#/reference-series' };
  if (inZones.includes(code) && !lacksPostal(code, input)) return { label: '看分区表', href: zoneTablesHash };
  if (inParcel.includes(code) || lacksPostal(code, input)) return shipment ? { label: '看运单', href: `#/shipment-request-inquiry/${encodeURIComponent(shipment)}` } : null;
  return { label: '看价卡', href: priceCardHash(planId) };
}
/** 停着的计费在结算参数页，缺什么、补上以后要不要续办都写在那里。 */
export const resumeHash = settlementStallsHash;

/**
 * 拿这一笔的包裹、价卡和计价时间去试算。试算页一次只摆一件、一个收件邮编：几件合着算的、一袋里各件不在同一分区的摆不出来，是 null。
 * 时间截到秒：试算页的时间格不收小数秒。
 */
export function tryHash(record: PricingEvaluationContent): string | null {
  const { input } = record;
  if (!['ACCEPTED_PACKAGE', 'CONSOLIDATION_UNIT'].includes(record.subject?.kind ?? '') || input.pieces?.length) return null;
  const route = routeOf(input);
  if (!route && input.memberRoutes?.length) return null;
  const [length = '', width = '', height = ''] = input.sides ?? [];
  return estimateHash([`${record.plan.id}@${record.plan.version}`], {
    basisAt: record.basisAt.replace(/\.\d+/, ''),
    weightValue: record.weight.value,
    weightUnit: record.weight.unit,
    ...(length ? { length, width, height, lengthUnit: input.lengthUnit ?? '' } : {}),
    ...(route ? { origin: route.origin, destination: route.destination } : {}),
    // 照邮编查出来的分区不带，让试算照样去查：改了邮编它就不对了。
    zone: input.zoneTable ? '' : (input.zone ?? ''),
    settlementCurrency: input.settlementCurrency ?? '',
    addressNature: input.addressNature ?? '',
  });
}
