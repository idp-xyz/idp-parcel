import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { businessAccessNote, navigationStandingOf, nothingOpenTo, sectionsOpenTo, refusedPage } from './navigation-access';
import { parcelNavigationSections, pageTitleById, warehouseNavigationSections } from './navigation';
import type { HeldGrants } from './pages/operator-grants';

const held = (faces: string[], decisions: string[] = []): HeldGrants => ({ faces: new Set(faces), decisions: new Set(decisions) });
const ids = (sections: readonly { items: readonly { id: string }[] }[]) => sections.flatMap((section) => section.items.map((item) => item.id));

test('还不知道授予时左栏照摆全部，不先收起再摆回', () => {
  const standing = navigationStandingOf(undefined, 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ids(parcelNavigationSections));
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('审批人缺少查阅和管理权限时只显示工作台，提示补授数据查看', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'notAdministrator');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views']);
  deepEqual(ids(sectionsOpenTo(warehouseNavigationSections, standing)), []);
  equal(nothingOpenTo(parcelNavigationSections, standing), true);
  equal(businessAccessNote({ kind: 'bound', tenantId: 'SYN-TENANT-01' }, pageTitleById['operator-access']),
    '当前账号缺少「数据查看」权限，无法查看待审批的单据。请联系管理员在「操作者与授予」中补授该权限。');
});

test('未确认公司时不误报授权，绑定被拒才提示核对登记', () => {
  const title = pageTitleById['operator-access'];
  equal(businessAccessNote(null, title), null);
  equal(businessAccessNote({ kind: 'unknown' }, title), '暂时无法确认账号所属公司，请刷新页面重试。');
  equal(businessAccessNote({ kind: 'loginRequired' }, title), '请重新登录以确认账号所属公司。');
  equal(businessAccessNote({ kind: 'unconfigured' }, title), '公司查询的接入渠道尚未配置，请联系系统管理员。');
  equal(businessAccessNote({ kind: 'notGranted' }, title),
    '当前账号无法访问业务页面。请联系管理员在「操作者与授予」中核对账号登记和「数据查看」权限。');
});

test('只管人的管理员：留操作者与授予、审批规则和上线向导，向导不对管理员收起', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'administrator');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views', 'golive-guide', 'operator-access', 'approval-rules']);
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('自查被挡、操作者册那一问还没答：查阅页收起，管理页与向导照摆，首页先不说', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views', 'golive-guide', 'operator-access', 'approval-rules']);
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('只有查阅面：收起操作者与授予、审批规则和新建运单', () => {
  const standing = navigationStandingOf(held(['MASTER_DATA_AND_OPERATIONS_READ']), 'unknown');
  const shown = ids(sectionsOpenTo(parcelNavigationSections, standing));
  equal(shown.includes('operator-access'), false);
  equal(shown.includes('approval-rules'), false);
  equal(ids(sectionsOpenTo(warehouseNavigationSections, standing)).includes('approval-rules'), false);
  equal(shown.includes('golive-guide'), true);
  deepEqual(shown, ids(parcelNavigationSections).filter((id) => !['operator-access', 'approval-rules', 'shipment-request'].includes(id)));
  equal(ids(sectionsOpenTo(warehouseNavigationSections, standing)).includes('operator-access'), false);
});

test('能替客户录单的才摆新建运单；读不了册的有那一格也不摆', () => {
  const shows = (faces: string[], decisions: string[]) => ids(sectionsOpenTo(parcelNavigationSections, navigationStandingOf(held(faces, decisions), 'unknown'))).includes('shipment-request');
  equal(shows(['MASTER_DATA_AND_OPERATIONS_READ'], ['SHIPMENT_REQUEST_RECORD_ON_BEHALF']), true);
  equal(shows(['MASTER_DATA_AND_OPERATIONS_READ'], ['CHARGE_CONFIRMATION']), false);
  equal(shows([], ['SHIPMENT_REQUEST_RECORD_ON_BEHALF']), false);
});

test('查阅、管理与录单都在：全部照摆', () => {
  const standing = navigationStandingOf(held(['MASTER_DATA_AND_OPERATIONS_READ', 'OPERATOR_ACCESS_ADMINISTRATION'], ['SHIPMENT_REQUEST_RECORD_ON_BEHALF']), 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ids(parcelNavigationSections));
});

test('几本册拼成的页：确知没有查阅授予才由外壳说一句；还不知道的、别的页照进', () => {
  const none = navigationStandingOf({ ...held([]), readProbeRefused: true }, 'unknown');
  equal(refusedPage('warehouse-monitor', none), true);
  equal(refusedPage('pending-publications', none), false);
  equal(refusedPage('warehouse-monitor', navigationStandingOf(undefined, 'unknown')), false);
});
