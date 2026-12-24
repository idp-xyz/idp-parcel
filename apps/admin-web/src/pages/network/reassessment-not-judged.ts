// 复核没判成的话：未判原因逐格说成白话，再说该做什么。原因词表照 internal/networkrouting/ports 的 NotJudgedReason。
// 单独成模块、不依赖 React：话说没说对拿 node:test 就能钉住。

import { moduleInfoById } from '../../navigation';
import type { ReassessmentNotJudgedRecord } from './api';
import { evidenceGapStep } from './initial-route-not-formed';

const network = `「${moduleInfoById['network-catalog'].title}」`;

/** 原因的白话：胶囊用破折号之前那半，说明进详情。 */
export const reassessmentNotJudgedReasonLabels: Readonly<Record<string, string>> = {
  NO_ROUTING_HISTORY: '还没定过路线——这件包裹没有可复核的路线',
  REASSESS_EVIDENCE_NOT_CONFIGURED: '网络没登——复核那一刻没有适用的网络资料或选线规则',
  FREEZE_FORM_UNCONFIGURED: '没定何时不再改道——选线规则没说还剩几段路时不再改，系统不敢替你当成随时可改',
  TRIGGER_PRECEDES_CURRENT_POSITION: '来晚了——包裹已经在更晚的位置上复核过',
  TRIGGER_PRECEDES_SHIPMENT_ACCEPTANCE: '早于受理——这次交接的时间早于运单受理',
  PLAN_APPLICABILITY_UNCLEAR: '依据不全——看不清原来的路线现在能不能走',
  TRIGGER_PRECEDES_PLAN_EFFECTIVE_FROM: '早于现行路线——这次交接的时间早于现行路线生效',
  CONTROL_POSITION_UNAVAILABLE: '位置还没定——重新称量之后要按最近一次交接的位置复核，那个位置还定不下来',
};

/** 时间早于参照点的三格：不是缺什么，补不了也不用补。 */
const nothingToDo = new Set(['TRIGGER_PRECEDES_CURRENT_POSITION', 'TRIGGER_PRECEDES_SHIPMENT_ACCEPTANCE', 'TRIGGER_PRECEDES_PLAN_EFFECTIVE_FROM']);

export const notJudgedNeedsAction = (row: Pick<ReassessmentNotJudgedRecord, 'reason'>): boolean => !nothingToDo.has(row.reason);

/** 该做什么。补登不会当场重判：系统在这件包裹下一次交接时按新登的复核。 */
export function notJudgedStep(row: Pick<ReassessmentNotJudgedRecord, 'reason' | 'evidenceGap'>): string {
  switch (row.reason) {
    case 'NO_ROUTING_HISTORY':
      return '这件包裹还没定出路线：先补齐它缺的，定出路线之后，下一次交接会复核。';
    case 'REASSESS_EVIDENCE_NOT_CONFIGURED':
      return `到${network}给这项服务定一份此刻起用的选线规则，并核对网点与线路；下一次交接会复核。`;
    case 'FREEZE_FORM_UNCONFIGURED':
      return `到${network}改这项服务的选线规则，填上「不再改道」；下一次交接会复核。`;
    case 'PLAN_APPLICABILITY_UNCLEAR':
      return `${row.evidenceGap ? evidenceGapStep({ reference: row.evidenceGap, scope: '', reassessment: '' }).text : '补齐缺的依据。'}下一次交接会复核。`;
    case 'CONTROL_POSITION_UNAVAILABLE':
      return '不用登什么，等这件包裹下一次交接时自动复核。';
    default:
      return nothingToDo.has(row.reason) ? '不用处理。' : `原因码 ${row.reason}：本页还不认得，请联系系统管理员。`;
  }
}
