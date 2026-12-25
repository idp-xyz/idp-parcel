import { exchangeMasterData, type ApiResult } from '../catalogue-api';

/**
 * 段、委托与收费发生项放在一起的那一本（transport-fulfillment「委托、订舱、容量、装载」与「收费发生项」两节）。
 *
 * 供应商成本从这里起头：段在哪份委托下履约由运营逐段定、不推导；定了以后交接或妥投一结束就自动形成实际履约发生项，定得比运完晚的
 * 也回头补形成；发生项再起采购评价，形成供应商预期成本，供应商账单才有东西可匹配。
 */

const commissionWorkbenchEndpoint = '/transport-fulfillment-commission-workbench';

export interface WorkbenchSegment {
  segment: string;
  serviceAction?: string;
  carrier?: string;
  objects: string[];
  startedAt?: string;
  closed: boolean;
  /** 此刻还有货在这一段上。 */
  inControl?: boolean;
  commission?: string;
  generation?: number;
  occurrences: number;
  /** 这一段上各项实际履约发生项的链头；失效点名它，再登照它记下的行程与成员交。 */
  heads?: WorkbenchOccurrence[];
  unformed?: string;
}

export interface WorkbenchOccurrence {
  occurrence: string;
  version: string;
  agreement: string;
  journey: string;
  objects: string[];
  invalidated: boolean;
}

export interface WorkbenchCommission {
  commission: string;
  documentNumber?: string;
  provider: string;
  agreementObject?: string;
  agreementVersion?: string;
  members: string[];
  submittedAt: string;
  startedAt?: string;
  cancelled: boolean;
  /** 最近一次协议换版：第几次、换到哪一版、自何时起。agreementVersion 仍是提交时那一版。 */
  revision?: number;
  revisedVersion?: string;
  revisedFrom?: string;
}

/** 委托此刻凭的协议版本：换过版取最近那一次的后继版本。 */
export function currentAgreementVersion(commission: WorkbenchCommission): string {
  return commission.revisedVersion || commission.agreementVersion || '';
}

export interface CommissionWorkbenchResponseBody {
  outcome: 'COMMISSION_WORKBENCH_LISTED';
  segments: WorkbenchSegment[];
  commissions: WorkbenchCommission[];
  /**
   * 册上的段数、还没指定委托的段数，与合上这次条件的委托份数。列出的只是一批（还没指定的段排在最前），拿这三个数说还有多少没列出。声明了本公司
   * 自营的段不等委托，两个段数都不算它，也不列出。
   */
  segmentTotal: number;
  awaitingTotal: number;
  commissionTotal: number;
}

/** 看哪些：点名一段、一份，或者搜；都空着是最近的一批。列出来的委托，照它运的段都带着。 */
export interface WorkbenchLook {
  segment?: string;
  commission?: string;
  q?: string;
  object?: readonly string[];
}
export function readCommissionWorkbench({ segment, commission, q, object = [] }: WorkbenchLook = {}): Promise<ApiResult<CommissionWorkbenchResponseBody>> {
  const params = new URLSearchParams([...Object.entries({ segment, commission, q }).filter((each): each is [string, string] => !!each[1]), ...object.map((each) => ['object', each])]).toString();
  return exchangeMasterData<CommissionWorkbenchResponseBody>(params ? `${commissionWorkbenchEndpoint}?${params}` : commissionWorkbenchEndpoint);
}
