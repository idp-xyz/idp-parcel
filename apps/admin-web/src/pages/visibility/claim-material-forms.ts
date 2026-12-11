// 索赔材料收讫与撤销两口（纯 TypeScript，node:test 钉着）：客户为一项索赔寄来的材料实物到了，操作者在「索赔与追偿」页登一笔收讫；
// 收错了、不能采信的，撤销那一笔。
//
// 表单装出的就是受控登记命令 parcel-ve-register 的 claim-material-receipt 与 claim-material-receipt-revocation 吃的那一份，
// 只差 tenantId：在线口的租户取登录的操作者，带了即拒。两口登的是作业事实不是规则册，所以不在 VE 目录的那张端点表里。
//
// 材料编码是索赔资格那一边签发的词，没有一个读口列出它，这一格只能手填；索赔行的「缺少的材料」是一份引用，不是可拆的码表。

import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import type { ClaimItemRecord } from './case-api';

export type ClaimMaterialKind = 'MATERIAL_RECEIPT' | 'MATERIAL_RECEIPT_REVOCATION';

export const claimMaterialKinds: readonly ClaimMaterialKind[] = ['MATERIAL_RECEIPT', 'MATERIAL_RECEIPT_REVOCATION'];

export const claimMaterialEndpoints: Record<ClaimMaterialKind, string> = {
  MATERIAL_RECEIPT: '/claim-material-receipt-registrations',
  MATERIAL_RECEIPT_REVOCATION: '/claim-material-receipt-revocations',
};

/** 选口按钮的词。 */
export const claimMaterialKindLabels: Record<ClaimMaterialKind, string> = {
  MATERIAL_RECEIPT: '收到材料',
  MATERIAL_RECEIPT_REVOCATION: '撤销收讫',
};

export const claimMaterialTitles: Record<ClaimMaterialKind, string> = {
  MATERIAL_RECEIPT: '登记收到的索赔材料',
  MATERIAL_RECEIPT_REVOCATION: '撤销一笔材料收讫',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

/** 两口共用的五件里的前四件：哪一项索赔、哪一件材料、哪一次收到。撤销靠这四件加收讫时间指认那一笔，差一秒就指不到。 */
const receiptIdentity: GuidedFieldSpec[] = [
  text('batch', '客户的提交批次', { hint: '索赔行技术详情里的「客户的提交批次」' }),
  text('item', '客户的索赔项编号', { hint: '索赔行技术详情里的「客户的索赔项编号」' }),
  text('material', '材料编码', { hint: '索赔资格里要求的那件材料的编码，与资格审核用的同一个词' }),
];

export function claimMaterialForm(kind: ClaimMaterialKind): GuidedFormDefinition {
  switch (kind) {
    case 'MATERIAL_RECEIPT':
      return {
        fields: [
          ...receiptIdentity,
          { path: 'receivedAt', label: '收到时间', kind: 'datetime', required: true },
          text('receivedBy', '经手人', { hint: '实际收下材料的人；不一定是现在提交的人' }),
        ],
      };
    case 'MATERIAL_RECEIPT_REVOCATION':
      return {
        fields: [
          ...receiptIdentity,
          { path: 'receivedAt', label: '原收到时间', kind: 'datetime', required: true, hint: '要撤的那一笔登记时写的收到时间，一字不差' },
          { path: 'revokedAt', label: '撤销时间', kind: 'datetime', required: true, hint: '不能早于收到时间' },
          text('revokedBy', '撤销人'),
        ],
      };
  }
}

/** 从一项索赔带进表单的两格：批次与索赔项是它在册上的键。材料与时间每次都不同，不带。 */
export function claimMaterialPrefill(row: Pick<ClaimItemRecord, 'batch' | 'itemId'> | undefined): GuidedFormValues | undefined {
  return row ? { batch: row.batch, item: row.itemId } : undefined;
}

export const claimMaterialSnapshotHints: Record<ClaimMaterialKind, string> = {
  MATERIAL_RECEIPT:
    '请填 batch（客户的提交批次）、item（客户的索赔项编号）、material（材料编码，与索赔资格里的同一个词）、receivedAt（收到时间，RFC 3339，北京时间写 +08:00）、' +
    'receivedBy（经手人），五项都必填。内容与命令行工具（claim-material-receipt）吃的同一份；所属公司由系统记下，不用填。写错的字段名会被退回，不会当成没填。',
  MATERIAL_RECEIPT_REVOCATION:
    '请填 batch、item、material、receivedAt（要撤的那一笔原来写的收到时间），以及 revokedBy（撤销人）、revokedAt（撤销时间，不能早于收到时间），六项都必填。' +
    '内容与命令行工具（claim-material-receipt-revocation）吃的同一份；所属公司由系统记下，不用填。写错的字段名会被退回，不会当成没填。',
};

/** 逐格表单上方的提示，不提字段名。 */
export const claimMaterialFormHints: Record<ClaimMaterialKind, string> = {
  MATERIAL_RECEIPT:
    '客户为这项索赔寄来的材料收到后登一笔，资格审核据此核对还缺哪件材料。同一件材料、同一收到时间重登不会多出一笔；同一件材料再次收到时按新的收到时间另登一笔。',
  MATERIAL_RECEIPT_REVOCATION:
    '某一笔收讫不能采信（收错了、材料无效）时撤销它。原来那一笔照旧留着，只是不再算在手；撤销之后要重新采信，按新的收到时间另登一笔。',
};

export const claimMaterialOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记这笔收讫',
  ALREADY_REGISTERED: '这笔收讫已经登过（同一件材料、同一收到时间），没有多出一笔',
  REVOKED: '已撤销这笔收讫',
  ALREADY_REVOKED: '这笔收讫早先已经撤销过，没有改动',
  REFUSED: '没有保存——原因见下方',
};

export const claimMaterialRefusalLabels: Record<string, string> = {
  SCOPE_MISSING: '缺少索赔：请填客户的提交批次与索赔项编号。',
  MATERIAL_MISSING: '缺少材料编码。',
  TIME_MISSING: '缺少时间：请填收到时间；撤销还要填撤销时间。',
  RESPONSIBLE_MISSING: '缺少经手人或撤销人。',
  REVOCATION_BEFORE_RECEIPT: '撤销时间早于收到时间，请核对两个时间。',
  RECEIPT_NOT_FOUND: '没找到要撤的那一笔：批次、索赔项、材料编码与原收到时间要与登记时一字不差，请核对后再提交。',
};

export function submitClaimMaterial(kind: ClaimMaterialKind, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(claimMaterialEndpoints[kind], snapshot);
}
