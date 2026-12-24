// 没定出路线的话：未形成原因与缺口逐格说成白话，再说该补什么、到哪一页补。原因与缺口的词表照 internal/networkrouting/ports 的
// InitialRouteNotFormedReason 与 CandidateCostPendingCause。单独成模块、不依赖 React：话说没说对拿 node:test 就能钉住。

import { priceCardHash } from '../pricing/price-card-address';
import type { CandidateLegCostPending, InitialRouteEvidenceGap, ParcelRouteNotFormed } from './api';
import { networkHash, policyHash } from './network-address';

/** 原因的白话：小标用破折号之前那半，右栏里说全。并列的等人定，不算没定出来，不列。 */
export const initialRouteNotFormedReasonLabels: Readonly<Record<string, string>> = {
  ROUTE_EVIDENCE_NOT_CONFIGURED: '网络没登——还没登网点与线路，或此刻没有适用这项服务的选线规则',
  CANDIDATE_SPACE_NOT_ESTABLISHED: '没有覆盖的服务区域——没有一条线路的服务区域覆盖这件包裹',
  CANDIDATE_EVIDENCE_INCOMPLETE: '依据不全——有备选路线缺地址或清关资料，判不了能不能走',
  RANKING_FORM_NOT_CONFIGURED: '没定怎么挑——选线规则没说备选路线按什么比',
  CANDIDATE_COSTS_PENDING: '成本算不出——备选路线的成本还缺东西',
  CANDIDATE_COSTS_UNPRICEABLE: '价格表算不了——备选路线都不能按现有价格表计价',
  CANDIDATE_COST_CURRENCIES_DIFFER: '币种不齐——各路线成本币种不同，又没登比较币种',
  COST_SOURCE_NOT_CONFIGURED: '成本计算没接上——部署时没接成本计算',
};

/** 登记推不动的那一格：登什么都不会自动再判（与 ports.InitialRouteNotFormedReason.RedrivenByRegistration 同口径）。 */
const notRedrivenByRegistration = new Set(['COST_SOURCE_NOT_CONFIGURED']);
const addressGaps = new Set(['GEO_PROJECTION_NOT_CARRIED', 'GEO_ELEMENTS_MISSING', 'CUSTOMS_ENDPOINT_COUNTRY_MISSING']);
/** 补好以后系统会不会自己再定一次。缺的全是地址或重量的，登什么都补不上这一件，不作这个承诺。 */
export function redrivenOnceFixed({ reason, gaps, pendingCosts }: ParcelRouteNotFormed): boolean {
  if (notRedrivenByRegistration.has(reason)) return false;
  if (gaps?.length && gaps.every((gap) => addressGaps.has(gap.reference.split('/', 1)[0]))) return false;
  return !(pendingCosts?.length && pendingCosts.every(({ cause }) => cause === 'PARCEL_FACTS_MISSING'));
}

/** 该补的一样：缺什么，和补它去的那一页。 */
export interface GuidanceStep {
  text: string;
  to?: { label: string; hash: string };
}
const compliance = { label: '去清关设置补', hash: '#/compliance-rules' };
const rule = { label: '去改选线规则', hash: networkHash('lines') };

/** 一处待判断缺口说成一条：哪条线路第几段、缺什么、去哪一页。 */
export function pendingCostStep(pending: CandidateLegCostPending, line: (reference: string) => string): GuidanceStep {
  const route = line(pending.candidate);
  const where = `「${route}」第 ${pending.ordinal} 段`;
  const plan = pending.plan ?? '';
  const open = { label: '打开这条线路', hash: networkHash('lines', pending.candidate.split('@')[0]) };
  switch (pending.cause) {
    case 'LEG_BASIS_MISSING':
      return { text: `${where}没挂成本价。`, to: open };
    case 'PLAN_NOT_REGISTERED':
      return { text: `${where}引用的价格表 ${plan} 还没登。`, to: { label: '去登价格表', hash: '#/price-card-catalog' } };
    case 'POLICY_TEXT_MISSING':
      return { text: `${where}引用的内部价格政策 ${plan} 没登正文。`, to: { label: '打开这条政策', hash: policyHash(plan) } };
    case 'PARCEL_FACTS_MISSING':
      return { text: '这件包裹没有能计价的重量，请客户补报。补报以后不会马上再定，要等下一次有人登网络、价格表或清关资料，系统顺带再定一次。' };
    case 'LEG_INPUT_INCOMPLETE':
      return { text: `${where}按价格表 ${plan} 计价，不知道算哪个区：价格表没绑分区表的，给线路这一段写上分区；绑了的，查收件邮编在不在分区表里。`, to: open };
    case 'EVALUATION_PENDING':
      return { text: `${where}按价格表 ${plan} 计价，缺在用的汇率或燃油费率${pending.issues?.length ? `（${pending.issues.join('、')}）` : ''}。`, to: { label: '去汇率与燃油费率', hash: '#/reference-series' } };
    case 'LEG_CURRENCIES_DIFFER':
      return { text: `「${route}」各段价格表币种不同，选线规则没定按哪种币比。`, to: rule };
    default:
      return { text: `${where}还缺东西（${pending.cause}）。`, to: open };
  }
}

const elementWords: Readonly<Record<string, string>> = { SENDER_COUNTRY: '寄件国家', SENDER_POSTAL_CODE: '寄件邮编', DELIVERY_COUNTRY: '收件国家', DELIVERY_POSTAL_CODE: '收件邮编', ORIGIN: '寄件国家', DESTINATION: '收件国家' };
/** 缺口指名了方向就说是哪一侧；没指名是两侧都空。 */
const directionWords: Readonly<Record<string, string>> = { EXPORT: '出口', IMPORT: '进口' };

/** 一处证据缺口说成一条。地址缺要素的，受理以后不再改，登记推不动，要人处理。 */
export function evidenceGapStep(gap: InitialRouteEvidenceGap): GuidanceStep {
  const [kind, detail = ''] = gap.reference.split('/', 2);
  switch (kind) {
    case 'GEO_PROJECTION_NOT_CARRIED':
    case 'GEO_ELEMENTS_MISSING':
    case 'CUSTOMS_ENDPOINT_COUNTRY_MISSING': {
      const missing = detail ? detail.split('+').map((element) => elementWords[element] ?? element).join('、') : '国家或邮编';
      return { text: `地址缺${missing}。受理以后地址不能再补：取消这一票，补全了重新下单。` };
    }
    case 'CUSTOMS_PORT_COUNTRY_MISSING':
      return { text: `口岸${detail ? ` ${detail} ` : ''}没登是哪个国家。`, to: compliance };
    case 'CUSTOMS_PORT_MISSING':
      return { text: `申报路径经过的口岸${detail ? ` ${detail} ` : ''}还没登。起用时间要不晚于受理时间。`, to: compliance };
    case 'CUSTOMS_PORT_PATH_CATALOG_EMPTY':
      return { text: `${directionWords[detail] ?? ''}申报路径一条都没登。起用时间要不晚于受理时间。`, to: compliance };
    default:
      return { text: `缺 ${gap.reference}，补齐以后再定。` };
  }
}

/** 这件包裹该补什么。成本算不出而没记缺口明细的，是开始记明细以前停住的那批：只能说大类。 */
export function notFormedSteps(part: ParcelRouteNotFormed, line: (reference: string) => string): GuidanceStep[] {
  const network = (text: string, show: 'lines' | 'areas' = 'lines'): GuidanceStep[] => [{ text, to: { label: '去网络与网点', hash: networkHash(show) } }];
  switch (part.reason) {
    case 'ROUTE_EVIDENCE_NOT_CONFIGURED':
      return network('登网点与线路，并给这项服务定一份现在就用的选线规则。');
    case 'CANDIDATE_SPACE_NOT_ESTABLISHED':
      return network('登一片覆盖收件地的服务区域，写明由哪个网点派送。', 'areas');
    case 'CANDIDATE_EVIDENCE_INCOMPLETE':
      return part.gaps?.length ? part.gaps.map(evidenceGapStep) : [{ text: '看收件地址齐不齐，再核对口岸与申报路径。', to: compliance }];
    case 'RANKING_FORM_NOT_CONFIGURED':
      return [{ text: '给这项服务定好备选路线按什么比。', to: rule }];
    case 'CANDIDATE_COSTS_PENDING':
      return part.pendingCosts?.length ? part.pendingCosts.map((pending) => pendingCostStep(pending, line)) : network('这一件停住时还没记明细：核对线路各段的成本价与分区、价格表、汇率与燃油费率。');
    case 'CANDIDATE_COSTS_UNPRICEABLE':
      return [{ text: '改价格表的档位、区域或重量段，让备选路线算得出价。', to: { label: '去价格表', hash: '#/price-card-catalog' } }];
    case 'CANDIDATE_COST_CURRENCIES_DIFFER':
      return [{ text: '给选线规则定按哪种币比。', to: rule }];
    case 'COST_SOURCE_NOT_CONFIGURED':
      return [{ text: '这是部署的事，登资料推不动它：请联系系统管理员接上成本计算。' }];
    default:
      return [{ text: `原因码 ${part.reason}：这一页还不认得，请联系系统管理员。` }];
  }
}
