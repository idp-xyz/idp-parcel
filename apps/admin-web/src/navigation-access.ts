// 左栏与工作台「全部功能」按授予收起打不开的页。纯函数，node:test 钉着；取数在 pages/use-navigation-standing.ts。
//
// 口径同写入口（ADR-0315）：摆不摆只是呈现，每个读口照旧在服务端判授予。只有**明确知道**某一格不在身上才收起那一格要的页；
// 自查还没答出、答不出、操作者册的读口也答不出时一律当不知道，照摆，让页面与服务端去答。

import type { HeldGrants, StandingWithoutRead } from './pages/operator-grants';
import { mayMakeDecision, operationsReadFace, operatorAccessAdministrationFace, shipmentRecordOnBehalfDecision } from './pages/operator-grants';
import type { OperatorBinding } from './pages/operator-binding';

/**
 * 一页要什么才打得开：
 * - open：谁都打得开的页。「我的工作」两页只读这台电脑上的事实、不发请求；工作台各队列各自按授予去读，
 *   没有授予的那一支在页上如实说读不到；
 * - administer：操作者与授予、审批规则都要求操作者接入管理；
 * - wizard：上线向导，管理员要从它起步，持操作者接入管理或主数据与运营查阅读的都摆；
 * - record：新建运单，整页只办替客户录单这一件，没有那一格授予的人进去什么也办不了；
 * - read：其余各页，首屏就读主数据与运营查阅读的册。
 */
export type PageGate = 'open' | 'read' | 'administer' | 'wizard' | 'record';

const openPages: ReadonlySet<string> = new Set(['workbench', 'recent-objects', 'saved-views']);
const administrationPages: ReadonlySet<string> = new Set(['operator-access', 'approval-rules']);
const wizardPages: ReadonlySet<string> = new Set(['golive-guide']);
const recordingPages: ReadonlySet<string> = new Set(['shipment-request']);

export function pageGateOf(pageId: string): PageGate {
  if (openPages.has(pageId)) return 'open';
  if (administrationPages.has(pageId)) return 'administer';
  if (wizardPages.has(pageId)) return 'wizard';
  if (recordingPages.has(pageId)) return 'record';
  return 'read';
}

/** 左栏要问的几格在不在身上：true / false 是确知，undefined 是不知道。 */
export interface NavigationStanding {
  read: boolean | undefined;
  administer: boolean | undefined;
  /** 替客户录单。 */
  record: boolean | undefined;
}

/**
 * 自查口被挡住时只确知没有查阅面；有没有操作者接入管理，看操作者册读口那一问（standingWithoutRead）。自查答出时两格都确知。
 */
export function navigationStandingOf(held: HeldGrants | undefined, standing: StandingWithoutRead): NavigationStanding {
  if (held === undefined) return { read: undefined, administer: undefined, record: undefined };
  if (held.readProbeRefused) {
    return { read: false, administer: standing === 'unknown' ? undefined : standing === 'administrator', record: false };
  }
  return {
    read: held.faces.has(operationsReadFace),
    administer: held.faces.has(operatorAccessAdministrationFace),
    record: mayMakeDecision(held, shipmentRecordOnBehalfDecision),
  };
}

export function mayOpenPage(pageId: string, standing: NavigationStanding): boolean {
  switch (pageGateOf(pageId)) {
    case 'open':
      return true;
    case 'administer':
      return standing.administer !== false;
    case 'wizard':
      return standing.read !== false || standing.administer !== false;
    case 'record':
      return standing.read !== false && standing.record !== false;
    default:
      return standing.read !== false;
  }
}

/**
 * 这几页由好几本册拼成，哪一本读不到都只在自己那一块说没读到，看的人分不出是出了故障还是没有权限。确知没有查阅授予时不进页面，
 * 由外壳说一句。别的页首屏那一本册读不到时自己会说清；没有查阅授予、只办审批的人照样进得去。
 */
const piecedPages: ReadonlySet<string> = new Set(['warehouse-dashboard', 'warehouse-monitor', 'warehouse-settings', 'pricing-estimate']);
export const refusedPage = (pageId: string, standing: NavigationStanding): boolean => piecedPages.has(pageId) && standing.read === false;

/** 收起打不开的条目；一组收空了整组不摆。 */
export function sectionsOpenTo<Section extends { items: readonly { id: string }[] }>(
  sections: readonly Section[],
  standing: NavigationStanding,
): Section[] {
  return sections
    .map((section) => ({ ...section, items: section.items.filter((item) => mayOpenPage(item.id, standing)) }))
    .filter((section) => section.items.length > 0);
}

/** 只剩本地页面不代表没有授权，独立审批人也可能缺少主数据与运营查阅读。 */
export function nothingOpenTo(sections: readonly { items: readonly { id: string }[] }[], standing: NavigationStanding): boolean {
  return sectionsOpenTo(sections, standing).every((section) => section.items.every((item) => pageGateOf(item.id) === 'open'));
}

/** 查阅与管理均被拒后，已确认公司的人无需重新登记。 */
export function businessAccessNote(binding: OperatorBinding | null, operatorAccessTitle: string): string | null {
  if (binding === null) return null;
  if (binding.kind === 'bound') {
    return `当前账号缺少「数据查看」权限，无法查看待审批的单据。请联系管理员在「${operatorAccessTitle}」中补授该权限。`;
  }
  if (binding.kind === 'notGranted') {
    return `当前账号无法访问业务页面。请联系管理员在「${operatorAccessTitle}」中核对账号登记和「数据查看」权限。`;
  }
  if (binding.kind === 'loginRequired') return '请重新登录以确认账号所属公司。';
  if (binding.kind === 'unconfigured') return '公司查询的接入渠道尚未配置，请联系系统管理员。';
  return '暂时无法确认账号所属公司，请刷新页面重试。';
}
