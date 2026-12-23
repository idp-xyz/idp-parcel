// 往来单位上「还差哪一步」：那一枚钮叫什么；要到别的页去办的几样，去哪张表、带着哪家单位和我们哪家公司过去。登记时已经知道的
// 格都带上，到了那边不用再找一遍。
import { channelAskHash } from './channel-workspace-address';
import { objectHash } from './group-legal-entities-address';
import { contractForAccountHash, resolutionKeyForAccountHash } from './party-contracts-address';
import { buysFromUs, companyOf, liveOf, missingOf, openAccountsOf, sellsToUs, stepsOf, unitOf, type Book, type Task } from './party-network';
import { supplierAgreementDraftHash, supplierWorkspaceHash } from './supplier-agreements-address';

/** 列表行尾、右栏与我方公司的待办同一套叫法；没有名字的那几样没有一枚钮能办完。 */
export const nextLabels: Partial<Record<Task, string>> = { cooperation: '建立合作', confirm: '去确认', account: '开账户', contract: '签合同', basis: '登接单依据', agreement: '签协议', authorised: '登授权', orphan: '去结束' };

/** 「走到哪一步」那张卡上摆着一枚主动作：头区的「更新资料」「建立合作关系」就都退成描边，一屏只有一处主次。 */
export function leadsNextStep(book: Book | null, partyId: string): boolean {
  const unit = book && unitOf(book, partyId);
  const first = book && unit ? missingOf(stepsOf(book, unit))[0] : undefined;
  return !!first?.task && !!nextLabels[first.task];
}

export type AwayTask = 'contract' | 'basis' | 'agreement' | 'authorised';
export const isAway = (task: Task): task is AwayTask => ['contract', 'basis', 'agreement', 'authorised'].includes(task);

const holdsAccount = (roles: readonly string[]) => roles.includes('ACCOUNT_HOLDER');

/** `companyId` 是从哪家公司那一行点进来的：那一行正是做这件事的角色时用它，否则找这家单位担任那个角色的公司。 */
export function awayHash(book: Book, unitId: string, task: AwayTask, companyId = ''): string {
  const wanted = { contract: buysFromUs, basis: buysFromUs, agreement: sellsToUs, authorised: holdsAccount }[task];
  const own = liveOf(book, unitId).filter((r) => wanted([r.role]));
  const company = companyOf(book, (own.find((r) => r.companyId === companyId) ?? own[0])?.companyId ?? companyId);
  const account = openAccountsOf(book, unitId)[0]?.accountId ?? '';
  const entityId = company?.entityIds[0] ?? '';
  if (task === 'contract') return contractForAccountHash(account, 'business-parties');
  if (task === 'basis') return resolutionKeyForAccountHash(account, entityId, 'business-parties');
  if (task === 'agreement') return supplierAgreementDraftHash({ supplierId: unitId, companyId: entityId });
  return channelAskHash({ open: 'account', holder: unitId, company: company?.id ?? '', from: 'business-parties' });
}

export function goElsewhere(book: Book, unitId: string, task: AwayTask, companyId = ''): void {
  window.location.hash = awayHash(book, unitId, task, companyId);
}

export function seeAgreements(unitId: string): void {
  window.location.hash = supplierWorkspaceHash(unitId);
}

export function seeCompany(book: Book, companyId: string): void {
  const entityId = companyOf(book, companyId)?.entityIds[0];
  if (entityId) window.location.hash = objectHash(entityId);
}
