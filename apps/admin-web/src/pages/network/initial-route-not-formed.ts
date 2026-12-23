// 「没定出路线」一册的话：未形成原因与待判断缺口逐格说成白话，再说该去哪一页登什么。原因与缺口的词表照
// internal/networkrouting/ports 的 InitialRouteNotFormedReason 与 CandidateCostPendingCause；页名取 navigation 的 moduleInfoById，
// 网络页里的签名取 familyLabels，不抄第二份。单独成模块、不依赖 React：话说没说对拿 node:test 就能钉住。

import { moduleInfoById } from '../../navigation';
import type { CandidateLegCostPending, InitialRouteEvidenceGap, InitialRouteNotFormedRecord } from './api';
import { familyLabels } from './presentation';

const page = (id: string) => `「${moduleInfoById[id].title}」`;
const networkTab = (family: keyof typeof familyLabels) => `${page('network-catalog')}的「${familyLabels[family]}」签`;

/** 原因的白话：胶囊用破折号之前那半，说明进详情。并列不在本册，不列。 */
export const initialRouteNotFormedReasonLabels: Readonly<Record<string, string>> = {
  ROUTE_EVIDENCE_NOT_CONFIGURED: '网络没登——还没登网点与线路，或此刻没有适用这项服务的路线策略',
  CANDIDATE_SPACE_NOT_ESTABLISHED: '没有覆盖的服务区域——没有一条线路的服务区域覆盖这件包裹',
  CANDIDATE_EVIDENCE_INCOMPLETE: '依据不全——有备选路线缺地址或合规依据，判不了能不能走',
  RANKING_FORM_NOT_CONFIGURED: '没定排序方式——路线策略没说备选路线按什么比',
  CANDIDATE_COSTS_PENDING: '成本算不出——备选路线的成本还缺东西',
  CANDIDATE_COSTS_UNPRICEABLE: '价格表算不了——备选路线都不能按现有价格表计价',
  CANDIDATE_COST_CURRENCIES_DIFFER: '币种不齐——各路线成本币种不同，又没登比较币种',
  COST_SOURCE_NOT_CONFIGURED: '成本计算没接上——部署时没接成本计算',
};

/** 登记推不动的那一格：登什么都不会自动再判（与 ports.InitialRouteNotFormedReason.RedrivenByRegistration 同口径）。 */
const notRedrivenByRegistration = new Set(['COST_SOURCE_NOT_CONFIGURED']);

/** 一件包裹该去做的事：一行一条。 */
export interface NotFormedGuidance {
  /** 缺的是什么、去哪一页登，逐条。 */
  steps: string[];
  /** 登好之后系统会不会自动再判一次。 */
  redrivenByRegistration: boolean;
}

function candidateText(candidate: string): string {
  const [line, version] = candidate.split('@');
  return version ? `线路 ${line}（第 ${version} 版）` : candidate;
}

/** 一处待判断缺口说成一条：哪条线路第几段、缺什么、去哪一页。 */
export function pendingCostStep(pending: CandidateLegCostPending): string {
  const where = `${candidateText(pending.candidate)}第 ${pending.ordinal} 段`;
  const plan = pending.plan ?? '';
  switch (pending.cause) {
    case 'LEG_BASIS_MISSING':
      return `${where}没挂成本：到${networkTab('line')}给这一段挂上成本依据。`;
    case 'PLAN_NOT_REGISTERED':
      return `${where}引用的价格表 ${plan} 还没登：到${page('price-card-catalog')}登这张价格表。`;
    case 'POLICY_TEXT_MISSING':
      return `${where}引用的内部政策 ${plan} 没登正文：到${page('commercial-policies')}登这版政策的正文。`;
    case 'PARCEL_FACTS_MISSING':
      return `这件包裹没有能计价的重量（${where}起一段都没算）：客户补报重量，或收寄称重之后会再判。`;
    case 'LEG_INPUT_INCOMPLETE':
      return `${where}按价格表 ${plan} 计价时缺计价区域：这张表没绑分区目录的，到${networkTab('line')}给这一段登计价区域；绑了的，查收件邮编在不在${page('price-card-catalog')}那张分区目录里。`;
    case 'EVALUATION_PENDING': {
      const issues = pending.issues?.length ? `（${pending.issues.join('、')}）` : '';
      return `${where}按价格表 ${plan} 计价时缺参考数据${issues}：到${page('reference-series')}登并复核在用的汇率或费率。`;
    }
    case 'LEG_CURRENCIES_DIFFER':
      return `${candidateText(pending.candidate)}各段价格表币种不同：到${networkTab('route-strategy')}给路线策略登比较币种。`;
    default:
      return `${where}还缺东西（${pending.cause}）。`;
  }
}

/** 缺口指名了方向就说是哪一侧；没指名是两侧都空。 */
function customsDirectionText(direction: string | undefined): string {
  if (direction === 'EXPORT') return '出口';
  if (direction === 'IMPORT') return '进口';
  return '';
}

/** 一处证据缺口说成一条。地址缺要素的受理基线已固定不再改，登记推不动，要人处理。 */
export function evidenceGapStep(gap: InitialRouteEvidenceGap): string {
  const [kind, detail] = gap.reference.split('/', 2);
  switch (kind) {
    case 'GEO_ELEMENTS_MISSING':
    case 'CUSTOMS_ENDPOINT_COUNTRY_MISSING':
      return `受理时地址缺${detail ? ` ${detail} ` : ''}要素，受理后不再改：撤回重下，或到「改路建议」里处理。`;
    case 'CUSTOMS_PORT_COUNTRY_MISSING':
      return `口岸没登国家${detail ? `（${detail}）` : ''}：到${page('customs-ports-paths')}补登。`;
    case 'CUSTOMS_PORT_MISSING':
      return `申报路径经过的口岸还没登${detail ? `（${detail}）` : ''}：到${page('customs-ports-paths')}登这个口岸，起用时间要不晚于受理时间。`;
    case 'CUSTOMS_PORT_PATH_CATALOG_EMPTY':
      return `${customsDirectionText(detail)}申报路径一条都没登：到${page('customs-ports-paths')}登口岸与申报路径，起用时间要不晚于受理时间。`;
    default:
      return `缺 ${gap.reference}：补齐之后会在「${gap.reassessment}」时再判。`;
  }
}

/** 这件包裹该做什么。成本待判断而没有缺口明细的，是缺口开始记录之前停住的那批：只能说大类。 */
export function notFormedGuidanceOf(row: InitialRouteNotFormedRecord): NotFormedGuidance {
  const redrivenByRegistration = !notRedrivenByRegistration.has(row.reason);
  switch (row.reason) {
    case 'ROUTE_EVIDENCE_NOT_CONFIGURED':
      return {
        steps: [`到${page('network-catalog')}登网点、运输连接与线路，并在${networkTab('route-strategy')}登一版适用这项服务、此刻生效的路线策略。`],
        redrivenByRegistration,
      };
    case 'CANDIDATE_SPACE_NOT_ESTABLISHED':
      return { steps: [`到${page('service-areas')}登覆盖收件地的服务区域。`], redrivenByRegistration };
    case 'CANDIDATE_EVIDENCE_INCOMPLETE':
      return {
        steps: row.gaps?.length
          ? row.gaps.map(evidenceGapStep)
          : [`查收件地址是否齐全，并到${page('customs-ports-paths')}核对口岸与申报路径。`],
        redrivenByRegistration,
      };
    case 'RANKING_FORM_NOT_CONFIGURED':
      return { steps: [`到${networkTab('route-strategy')}登一版写明排序方式的路线策略。`], redrivenByRegistration };
    case 'CANDIDATE_COSTS_PENDING':
      return {
        steps: row.pendingCosts?.length
          ? row.pendingCosts.map(pendingCostStep)
          : [`这一件停住时还没记缺口明细：核对${networkTab('line')}各段的成本依据与计价区域、${page('price-card-catalog')}与${page('reference-series')}。`],
        redrivenByRegistration,
      };
    case 'CANDIDATE_COSTS_UNPRICEABLE':
      return { steps: [`到${page('price-card-catalog')}改价格表（档位、区域、重量段），让备选路线算得出价。`], redrivenByRegistration };
    case 'CANDIDATE_COST_CURRENCIES_DIFFER':
      return { steps: [`到${networkTab('route-strategy')}给路线策略登比较币种。`], redrivenByRegistration };
    case 'COST_SOURCE_NOT_CONFIGURED':
      return { steps: ['这是部署配置的事，登记数据推不动它：请联系系统管理员接上成本计算。'], redrivenByRegistration };
    default:
      return { steps: [`原因码 ${row.reason}：本页还不认得，请联系系统管理员。`], redrivenByRegistration };
  }
}
