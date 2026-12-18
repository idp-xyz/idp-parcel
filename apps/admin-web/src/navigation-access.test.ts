import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { navigationStandingOf, nothingOpenTo, sectionsOpenTo, noGrantNote } from './navigation-access';
import { parcelNavigationSections, pageTitleById, warehouseNavigationSections } from './navigation';
import type { HeldGrants } from './pages/operator-grants';

const held = (faces: string[]): HeldGrants => ({ faces: new Set(faces), decisions: new Set() });
const ids = (sections: readonly { items: readonly { id: string }[] }[]) => sections.flatMap((section) => section.items.map((item) => item.id));

test('还不知道授予时左栏照摆全部，不先收起再摆回', () => {
  const standing = navigationStandingOf(undefined, 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ids(parcelNavigationSections));
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('什么授予都没有：只剩工作台一组，首页说请管理员授予', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'nothing');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views']);
  deepEqual(ids(sectionsOpenTo(warehouseNavigationSections, standing)), []);
  equal(nothingOpenTo(parcelNavigationSections, standing), true);
  equal(noGrantNote(pageTitleById['operator-access']), '你的账号还没有任何授权，请管理员在「操作者与授予」里给你授权。');
});

test('只管人的管理员：留操作者与授予、审批规则和上线向导，向导不对管理员收起', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'administratorOnly');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views', 'golive-guide', 'operator-access', 'approval-rules']);
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('自查被挡、操作者册那一问还没答：查阅页收起，管理页与向导照摆，首页先不说', () => {
  const standing = navigationStandingOf({ faces: new Set(), decisions: new Set(), readProbeRefused: true }, 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ['workbench', 'recent-objects', 'saved-views', 'golive-guide', 'operator-access', 'approval-rules']);
  equal(nothingOpenTo(parcelNavigationSections, standing), false);
});

test('只有查阅面：收起操作者与授予和审批规则', () => {
  const standing = navigationStandingOf(held(['MASTER_DATA_AND_OPERATIONS_READ']), 'unknown');
  const shown = ids(sectionsOpenTo(parcelNavigationSections, standing));
  equal(shown.includes('operator-access'), false);
  equal(shown.includes('approval-rules'), false);
  equal(ids(sectionsOpenTo(warehouseNavigationSections, standing)).includes('approval-rules'), false);
  equal(shown.includes('golive-guide'), true);
  deepEqual(shown, ids(parcelNavigationSections).filter((id) => id !== 'operator-access' && id !== 'approval-rules'));
  equal(ids(sectionsOpenTo(warehouseNavigationSections, standing)).includes('operator-access'), false);
});

test('查阅与管理都在：全部照摆', () => {
  const standing = navigationStandingOf(held(['MASTER_DATA_AND_OPERATIONS_READ', 'OPERATOR_ACCESS_ADMINISTRATION']), 'unknown');
  deepEqual(ids(sectionsOpenTo(parcelNavigationSections, standing)), ids(parcelNavigationSections));
});
