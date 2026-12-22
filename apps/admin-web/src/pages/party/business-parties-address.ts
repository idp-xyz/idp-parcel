// 业务参与方页「地址 → 视图」的判读与几条深链。纯函数、只引零依赖的 address-query，node:test 直接跑；页面只负责摆。
//
// 三种视图都由 hash 定，hash 是位置的唯一权威（做法同 group-legal-entities-address.ts）：
// - 对象页 `#/business-parties/<参与方标识>`——壳层拿前两段作标签 id，对象页因此是自己的一张标签；
// - 登记视图 `#/business-parties?register=<册>`——还是列表那张标签，刷新与浏览器后退都按地址走。本页登记有三本册
//   （参与方身份、参与方关系、身份停用），键值点名是哪一本。身份与停用两本各占整页，在视图里切换只换这个值；关系那一本的
//   表单不占整页，摆在列表的合作关系视图里、表的上方（registerPageBooks），键值照旧，所以刷新与后退对它一样按地址走；
// - 其余是列表。
// 登记视图不占路径第二段：第二段是参与方标识，标识是自由文本，拿一个保留词占它，同名参与方的对象页就打不开了。
// 也不用 `?view=`：那个键已归保存视图（address-query.ts 文件头）。
//
// 停用深链（票 party-commercial-uiux/06）：法人与客户账户的停用也在本页的停用表单里做，别的页要把人直接送到这张表单、
// 并预先选好种类与标识，就把这两样写进查询串：`#/business-parties?register=identity-deactivation&deactivate=LEGAL_ENTITY&id=SYN-LE-01`。
// 只带种类与标识，不带修订号、依据与时点：那几格要停用的人自己看过当前修订后填，地址里带过来的值会被当成已核对过。
// 只带 `deactivate` 与 `id`、不带 `register` 的旧链接同样落到停用表单——那两个键在场本身就说明了去处。

import { ADDRESS_KEYWORD_PARAM, decodeHashSegment, hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { isIdentityKind } from './identity-deactivation-form';
import type { IdentityKind } from './presentation';

const MODULE_ID = 'business-parties';

/** 登记视图在地址查询串里的键；值是三本册之一。 */
export const REGISTER_VIEW_PARAM = 'register';
export const DEACTIVATE_KIND_PARAM = 'deactivate';
export const DEACTIVATE_ID_PARAM = 'id';

/** 本页三本登记册：登记键认得的值。 */
export const businessPartyRegisters = ['business-party', 'party-relationship', 'identity-deactivation'] as const;

export type BusinessPartyRegister = (typeof businessPartyRegisters)[number];

export function isBusinessPartyRegister(value: string): value is BusinessPartyRegister {
  return (businessPartyRegisters as readonly string[]).includes(value);
}

/**
 * 占整页登记视图的册，顺序即视图里切换条的顺序。合作关系不在其中（票 business-party-redesign/11）：登一段关系时人要看得见已有
 * 的那些，它的表单摆在合作关系视图里、表的上方，页面不为它换整页。
 */
export type RegisterPageBook = Exclude<BusinessPartyRegister, 'party-relationship'>;

export const registerPageBooks: readonly RegisterPageBook[] = ['business-party', 'identity-deactivation'];

export function isRegisterPageBook(register: BusinessPartyRegister): register is RegisterPageBook {
  return (registerPageBooks as readonly string[]).includes(register);
}

export type BusinessPartiesView =
  | { kind: 'list' }
  | { kind: 'register'; register: BusinessPartyRegister }
  | { kind: 'object'; partyId: string };

export interface DeactivationPreset {
  kind: IdentityKind;
  id: string;
}

/**
 * 对象地址先认：对象地址上即便带了登记键，也是对象页。查询串不进对象标识——`?q=` 是列表检索词，粘在第二段上会认错行。
 * 畸形百分号序列退回列表，不抛（理由见 decodeHashSegment）。登记键认不得的值当没带：别人发来的链接拼错了册名，落回列表
 * 比落进某一本猜出来的册稳。
 */
export function businessPartiesViewOf(hash: string): BusinessPartiesView {
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  const [moduleId, objectId] = path.split('/');
  if (moduleId === MODULE_ID && objectId) {
    const partyId = decodeHashSegment(objectId);
    return partyId === null ? { kind: 'list' } : { kind: 'object', partyId };
  }
  const register = hashQueryValue(hash, REGISTER_VIEW_PARAM);
  if (isBusinessPartyRegister(register)) return { kind: 'register', register };
  if (register === '' && deactivationPresetOf(hash) !== null) return { kind: 'register', register: 'identity-deactivation' };
  return { kind: 'list' };
}

/** 进出登记视图、或在视图里换册的地址：只改登记键，路径与检索词等别的键原样；传 null 即回列表。 */
export function registerViewHash(hash: string, register: BusinessPartyRegister | null): string {
  return hashWithQueryValue(
    hashWithQueryValue(hashWithQueryValue(hash, 'deliveryAccount', ''), 'deliveryMode', ''),
    REGISTER_VIEW_PARAM,
    register ?? '',
  );
}
export function newDeliveryHash(account = '') {
  const path = registerViewHash('#/business-parties', 'party-relationship');
  return hashWithQueryValue(hashWithQueryValue(path, 'deliveryMode', '1'), 'deliveryAccount', account);
}
export function newDeliveryAccount(hash: string) {
  return hashQueryValue(hash, 'deliveryMode') === '1' ? (hashQueryValue(hash, 'deliveryAccount') ?? '') : null;
}

/**
 * 登完回列表去看结果的地址（票 business-party-ux/06）：去掉登记键、清掉检索词，别的键原样。清检索词是因为页面接着要选中刚登的
 * 那一行、让右栏打开，而进登记视图之前留在地址上的检索词多半对不上新行，会把它筛掉。
 */
export function listAfterRegistrationHash(hash: string): string {
  return hashWithQueryValue(registerViewHash(hash, null), ADDRESS_KEYWORD_PARAM, '');
}

/** 参与方对象页的地址（hash 二段）。壳层拿前两段作标签 id，对象页因此另开一张标签，列表留在原处。 */
export function businessPartyObjectHash(partyId: string): string {
  return `#/${MODULE_ID}/${encodeURIComponent(partyId)}`;
}

/**
 * 参与方对象页在壳层的标签标识：对象地址的前两段，与壳层从地址认标签是同一个口径（shell/workspace-state.ts 的 tabIdFromHash）。
 * 名录右栏在去对象页之前拿它问壳层「这张标签开没开着」（票 business-party-redesign/14）。
 */
export function businessPartyObjectTabId(partyId: string): string {
  return businessPartyObjectHash(partyId).slice(2);
}

/**
 * 对象页「更正名称」的编辑态在查询串里的键（票 business-party-edit-mode/02）：值为 `identity` 即编辑态。与公司主体的
 * `?edit=profile` 同一做法——编辑态住在地址上，刷新、后退都按地址走。
 */
export const IDENTITY_EDIT_PARAM = 'edit';

export function identityEditRequested(hash: string): boolean {
  return hashQueryValue(hash, IDENTITY_EDIT_PARAM) === 'identity';
}

/** 进出编辑态的地址：只改编辑键，路径与别的键原样。 */
export function identityEditHash(hash: string, open: boolean): string {
  return hashWithQueryValue(hash, IDENTITY_EDIT_PARAM, open ? 'identity' : '');
}

/** 「更新资料」的编辑态（ADR-0369）：同一个编辑键，值为 `profile`。两种编辑态互斥，一页一个写口在开。 */
export function profileEditRequested(hash: string): boolean {
  return hashQueryValue(hash, IDENTITY_EDIT_PARAM) === 'profile';
}

export function profileEditHash(hash: string, open: boolean): string {
  return hashWithQueryValue(hash, IDENTITY_EDIT_PARAM, open ? 'profile' : '');
}

/** 指向停用表单、带好种类与标识的地址。 */
export function deactivationLinkHash(preset: DeactivationPreset): string {
  return hashWithQueryValue(
    hashWithQueryValue(registerViewHash(`#/${MODULE_ID}`, 'identity-deactivation'), DEACTIVATE_KIND_PARAM, preset.kind),
    DEACTIVATE_ID_PARAM,
    preset.id,
  );
}

/** 地址里带着的预填；种类不在封闭集或标识为空都当没带，不猜。 */
export function deactivationPresetOf(hash: string): DeactivationPreset | null {
  const kind = hashQueryValue(hash, DEACTIVATE_KIND_PARAM);
  const id = hashQueryValue(hash, DEACTIVATE_ID_PARAM);
  if (!isIdentityKind(kind) || id.trim() === '') return null;
  return { kind, id };
}

/**
 * 预填用过之后从地址里去掉：留着的话，换到别的标签再回来、页面重新挂载时会再预填一次，把操作者已改过的种类与标识
 * 改回去。去掉预填的同时把登记键写实为停用册——旧链接只带预填两键时视图靠它们认册，去掉之后刷新得仍停在停用表单。
 * 检索词等别的键原样保留。
 */
export function withoutDeactivationPreset(hash: string): string {
  const stripped = hashWithQueryValue(hashWithQueryValue(hash, DEACTIVATE_KIND_PARAM, ''), DEACTIVATE_ID_PARAM, '');
  return deactivationPresetOf(hash) === null ? stripped : registerViewHash(stripped, 'identity-deactivation');
}

/**
 * 授权深链：送货交接单确认时答「不在授权范围内」或「未配置」，网点作业页把人直接送到「建立合作关系」那张表单，带上那次
 * 确认的四样事实——谁来送、替哪个客户账户、在哪个网点、交接单何时开的。相对方不带：它是账户所属的单位，表单按账户去册上
 * 查，地址上另带一份会与册上的对不上。四个键只在登记键点名合作关系那一本时认；送货的单位或客户账户缺一样就当没带，不猜。
 * 开单时间认不出是时刻的当没带这一格，表单照旧预填此刻。
 */
export const AUTHORIZE_DELIVERING_PARAM = 'authorize';
export const AUTHORIZE_ACCOUNT_PARAM = 'account';
export const AUTHORIZE_NODE_PARAM = 'node';
export const AUTHORIZE_SINCE_PARAM = 'since';

export interface DeliveryAuthorizationPreset {
  deliveringParty: string;
  customerAccount: string;
  /** 交接单开立的网点；空串即没带。 */
  node: string;
  /** 交接单的开单时刻（RFC 3339）；空串即没带。 */
  since: string;
}

const deliveryAuthorizationParams = [
  [AUTHORIZE_DELIVERING_PARAM, 'deliveringParty'],
  [AUTHORIZE_ACCOUNT_PARAM, 'customerAccount'],
  [AUTHORIZE_NODE_PARAM, 'node'],
  [AUTHORIZE_SINCE_PARAM, 'since'],
] as const;

export function deliveryAuthorizationLinkHash(preset: DeliveryAuthorizationPreset): string {
  return deliveryAuthorizationParams.reduce(
    (hash, [param, field]) => hashWithQueryValue(hash, param, preset[field]),
    registerViewHash(`#/${MODULE_ID}`, 'party-relationship'),
  );
}

export function deliveryAuthorizationPresetOf(hash: string): DeliveryAuthorizationPreset | null {
  if (hashQueryValue(hash, REGISTER_VIEW_PARAM) !== 'party-relationship') return null;
  const deliveringParty = hashQueryValue(hash, AUTHORIZE_DELIVERING_PARAM);
  const customerAccount = hashQueryValue(hash, AUTHORIZE_ACCOUNT_PARAM);
  if (deliveringParty.trim() === '' || customerAccount.trim() === '') return null;
  const since = hashQueryValue(hash, AUTHORIZE_SINCE_PARAM);
  return {
    deliveringParty,
    customerAccount,
    node: hashQueryValue(hash, AUTHORIZE_NODE_PARAM),
    since: Number.isNaN(Date.parse(since)) ? '' : since,
  };
}

/** 预填用过之后从地址里去掉，登记键留着（理由同 withoutDeactivationPreset）：刷新之后仍停在这张表单，只是空的。 */
export function withoutDeliveryAuthorizationPreset(hash: string): string {
  return deliveryAuthorizationParams.reduce((current, [param]) => hashWithQueryValue(current, param, ''), hash);
}

/**
 * 「修改这段合作关系」的地址键：单位的对象页在自己的标签上，够不着名录那张标签里的登记表单，就把关系编号写进地址；名录页
 * 读到后按编号重取这一段、带进表单，再把键去掉（理由同 withoutDeactivationPreset）。只带编号不带内容——内容以读到的最新
 * 一版为准，地址上带一份会是点下去那一刻的旧样子。只在登记键点名合作关系那一本时认。
 */
export const RELATIONSHIP_AMEND_PARAM = 'amend';

export function relationshipAmendHash(relationshipId: string): string {
  return hashWithQueryValue(registerViewHash(`#/${MODULE_ID}`, 'party-relationship'), RELATIONSHIP_AMEND_PARAM, relationshipId);
}

export function relationshipAmendTargetOf(hash: string): string | null {
  if (hashQueryValue(hash, REGISTER_VIEW_PARAM) !== 'party-relationship') return null;
  const relationshipId = hashQueryValue(hash, RELATIONSHIP_AMEND_PARAM);
  return relationshipId.trim() === '' ? null : relationshipId;
}

export function withoutRelationshipAmendTarget(hash: string): string {
  return hashWithQueryValue(hash, RELATIONSHIP_AMEND_PARAM, '');
}

/**
 * 「看这家单位名下的全部合作关系」的地址键。对象页在自己的标签上，够不着名录那张标签里的视图与检索词，就把要看的那一家写进
 * 地址；名录页读到后切到合作关系视图、按它的编码检索，再把这个键从地址里去掉——留着的话，换到别的标签再回来会再筛一次，
 * 把人之后自己改过的筛选冲掉（与 withoutDeactivationPreset 同一个理由）。
 */
export const RELATIONSHIPS_OF_PARAM = 'relationships-of';

export function relationshipsOfPartyHash(partyId: string): string {
  return hashWithQueryValue(`#/${MODULE_ID}`, RELATIONSHIPS_OF_PARAM, partyId);
}

/** 地址里带着的那一家；没带或是空白都当没带。 */
export function relationshipsOfPartyIn(hash: string): string | null {
  const partyId = hashQueryValue(hash, RELATIONSHIPS_OF_PARAM).trim();
  return partyId === '' ? null : partyId;
}

export function withoutRelationshipsOfParty(hash: string): string {
  return hashWithQueryValue(hashWithQueryValue(hash, 'deliveryRecords', ''), RELATIONSHIPS_OF_PARAM, '');
}

export function deliveryRecordsHash(partyId: string) {
  return hashWithQueryValue(relationshipsOfPartyHash(partyId), 'deliveryRecords', '1');
}
export function deliveryRecordsIn(hash: string) {
  return hashQueryValue(hash, 'deliveryRecords') === '1';
}
