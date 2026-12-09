import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { chargeConditionsText, type ChargeConditionPayload } from '../party/charge-conditions';

/**
 * 运输委托签（transport-fulfillment「委托、订舱、容量、装载」与「收费发生项」两节）。
 *
 * 供应商成本从这里起头：段在哪份委托下履约由运营逐段声明、不推导；段采用了委托，交接或妥投一结束就自动形成实际履约发生项，
 * 采用晚于段运完也回头补形成；发生项再起采购评价，形成供应商预期成本，供应商账单才有东西可匹配。没采用的段运完了什么也不
 * 形成。所以这一签先摆「哪些段还没指定委托」，再给提交委托与逐段采用两张表。格名就是载荷的键，不替租户填任何取值。
 */

export const commissionWorkbenchEndpoint = '/transport-fulfillment-commission-workbench';
export const commissionSubmissionEndpoint = '/transport-fulfillment-transport-commission-submissions';
export const segmentAdoptionEndpoint = '/transport-fulfillment-segment-commission-adoptions';
export const adoptionWithdrawalEndpoint = '/transport-fulfillment-segment-commission-adoption-withdrawals';

export interface WorkbenchSegment {
  segment: string;
  serviceAction?: string;
  carrier?: string;
  objects: string[];
  startedAt?: string;
  closed: boolean;
  commission?: string;
  generation?: number;
  occurrences: number;
  unformed?: string;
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
}

export interface CommissionWorkbenchResponseBody {
  outcome: 'COMMISSION_WORKBENCH_LISTED';
  segments: WorkbenchSegment[];
  commissions: WorkbenchCommission[];
}

export function readCommissionWorkbench(): Promise<ApiResult<CommissionWorkbenchResponseBody>> {
  return exchangeMasterData<CommissionWorkbenchResponseBody>(commissionWorkbenchEndpoint);
}

export const serviceActionLabels: Record<string, string> = {
  LINEHAUL: '干线或接驳',
  FINAL_DELIVERY: '末端派送',
  OFFSITE_PICKUP: '上门揽收',
};

// 续办各不相同：前三格要租户发一版协议再给委托换版，第四格给委托换版记下协议版本，第五格是数据缺陷、先修再换版或重新采用。
const unformedLabels: Record<string, string> = {
  NOT_CONFIGURED: '委托所凭的那一版协议没声明「实际履约」怎么计费；发一版声明了的协议，再给委托换版',
  AGREEMENT_NOT_EFFECTIVE: '段运完时委托所凭的那一版协议还没生效或已过期',
  AGREEMENT_TERMINATED: '委托所凭的那一版协议已终止或退役',
  PROCUREMENT_CONTEXT_MISSING: '委托没记下协议版本；给委托换版',
  FORMATION_DEFECT: '数据对不上（行程或委托记录有矛盾），请联系系统管理员',
};

/** 一段此刻的说法：没指定委托、已指定并形成了几项、或补形成卡在哪。 */
export function segmentStandingText(segment: WorkbenchSegment): string {
  if (!segment.commission) return '还没指定委托：运完也不形成供应商成本';
  if (segment.unformed) return `已指定，没形成发生项：${unformedLabels[segment.unformed] ?? segment.unformed}`;
  if (segment.occurrences > 0) return `已指定，形成 ${segment.occurrences} 项发生项`;
  return segment.closed ? '已指定，还没形成发生项' : '已指定，段运完时形成发生项';
}

export function segmentsAwaitingCommission(segments: readonly WorkbenchSegment[]): WorkbenchSegment[] {
  return segments.filter((segment) => !segment.commission);
}

/** 选单里的一份协议：协议号、版本、供应商与收费发生条件，让人选之前就看得出它计不计「实际履约」。 */
export interface AgreementChoice {
  objectId: string;
  version: string;
  supplier?: string;
  chargeConditions?: ChargeConditionPayload[];
}

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

export function commissionSubmissionForm(agreements: readonly AgreementChoice[], partyName: (id: string) => string | undefined): GuidedFormDefinition {
  const objects = [...new Set(agreements.map((agreement) => agreement.objectId))];
  const versions = [...new Set(agreements.map((agreement) => agreement.version))];
  const describe = (objectId: string) =>
    agreements
      .filter((agreement) => agreement.objectId === objectId)
      .map((agreement) => `${agreement.version}：${chargeConditionsText(agreement.chargeConditions)}`)
      .join('；');
  const supplierOf = (objectId: string) => agreements.find((agreement) => agreement.objectId === objectId)?.supplier ?? '';
  return {
    fields: [
      text('commission', '委托号', { autoIdPrefix: 'TC', hint: '每开一次表单起一个；网络断了重交同一份要用同一个' }),
      text('provider', '服务方', { hint: '承运这几件货的供应商：参与方编码，与协议上的供应商一致' }),
      objects.length > 0
        ? {
            path: 'agreement',
            label: '供应商协议',
            kind: 'select',
            required: true,
            options: objects.map((objectId) => {
              const supplier = supplierOf(objectId);
              return { value: objectId, label: `${objectId} · ${partyName(supplier) ?? supplier} · ${describe(objectId)}` };
            }),
            hint: '供应商成本按这份协议声明的收费发生条件形成；「没声明」的版本之下段运完也不计成本',
          }
        : text('agreement', '供应商协议', { hint: '协议编号；协议页读不到时手填' }),
      versions.length > 0
        ? { path: 'agreementVersion', label: '协议版本', kind: 'select', required: true, options: versions.map((version) => ({ value: version, label: version })) }
        : text('agreementVersion', '协议版本'),
      { path: 'members', label: '委托的货', kind: 'string-list', required: true, hint: '这份委托交这家运的货：包裹号，一行一件' },
      text('conditions', '运输条件', { hint: '委托单上约定的运输条件：服务等级、时效等，写委托单或运输条件书的编号' }),
      text('role', '服务方角色', { hint: '这家在这一单里做什么：干线承运、末端派送等，写委托单上的说法或其引用' }),
      text('responsibility', '责任安排', { hint: '货损货差与保险责任怎么分：写委托单或协议条款的引用' }),
      {
        path: 'submittedAt',
        label: '委托发出时间',
        kind: 'datetime',
        required: true,
        hint: '照委托单写委托实际发给对方的时间。补登已经运完的段时，它要早于段开始，否则段采用不了',
      },
    ],
  };
}

export function segmentAdoptionForm(segments: readonly WorkbenchSegment[], commissions: readonly WorkbenchCommission[]): GuidedFormDefinition {
  const open = commissions.filter((commission) => !commission.cancelled);
  return {
    fields: [
      segments.length > 0
        ? {
            path: 'segment',
            label: '实际履约段',
            kind: 'select',
            required: true,
            options: segments.map((segment) => ({
              value: segment.segment,
              label: `${segment.segment} · ${segment.carrier ?? '承运方未知'} · ${segment.objects.length} 件 · ${segmentStandingText(segment)}`,
            })),
          }
        : text('segment', '实际履约段'),
      open.length > 0
        ? {
            path: 'commission',
            label: '委托',
            kind: 'select',
            required: true,
            options: open.map((commission) => ({
              value: commission.commission,
              label: `${commission.documentNumber ?? commission.commission} · ${commission.provider} · ${commission.agreementObject ?? ''}@${commission.agreementVersion ?? ''} · ${commission.members.length} 件`,
            })),
          }
        : text('commission', '委托', { hint: '还没有委托：先在「提交委托」里提交' }),
      text('provider', '服务方', { hint: '在这一段上承运的供应商，要与委托的服务方一致' }),
      {
        path: 'afterGeneration',
        label: '接在第几代之后',
        kind: 'integer',
        hint: '首次采用留空；这一段的上一代采用解除过，才填上一代的代数',
      },
    ],
  };
}

export const adoptionWithdrawalForm: GuidedFormDefinition = {
  fields: [
    text('segment', '实际履约段'),
    { path: 'generation', label: '解除第几代', kind: 'integer', required: true, hint: '这一段当前那一代采用的代数' },
    text('commission', '委托', { hint: '这一代采用的委托号' }),
  ],
};

export const commissionSubmissionOutcomeLabels: Record<string, string> = {
  COMMISSION_SUBMITTED: '委托已提交；在「段采用委托」里把这家运的各段指到这份委托上',
  EXISTING_COMMISSION: '这份委托先前已经提交过（交回的是既有那一份）',
  COMMISSION_CONFLICT: '这个委托号已经交过内容不同的一份；没有覆盖，换一个委托号',
  AGREEMENT_NOT_REGISTERED: '这份协议或这个版本不在本公司的协议册上',
  AGREEMENT_NOT_EFFECTIVE: '委托发出时这一版协议还没生效或已经过期',
  AGREEMENT_TERMINATED: '这一版协议已经终止',
  PROVIDER_MISMATCH: '服务方与协议上的供应商不是同一家',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  COMMISSION_UNDECIDED: '暂时定不了（协议册读不动），稍后原样再交一次即可',
};

export const segmentAdoptionOutcomeLabels: Record<string, string> = {
  COMMISSION_ADOPTED: '已指定：这一段按这份委托履约；段已运完的会回头补形成实际履约发生项',
  EXISTING_ADOPTION: '这一段先前已经这样指定过（交回的是既有那一份）',
  ADOPTION_CONFLICT: '这一段当前已指定了别的委托；要换先解除那一代',
  SEGMENT_NOT_FOUND: '没有这一段',
  COMMISSION_NOT_FOUND: '没有这份委托',
  COMMISSION_NOT_ADOPTABLE: '这份委托已取消，指定不了',
  COMMISSION_CANCELLED_AFTER_START: '这份委托在段开始之后被取消了：先更正取消或段的事实',
  PROVIDER_MISMATCH: '服务方与委托的服务方不是同一家',
  SEGMENT_WITHOUT_EFFECTIVE_PARTICIPATION: '这一段上的货都已被改判失效，没有可作开始的那一件',
  SEGMENT_STARTED_BEFORE_COMMISSION: '段开始得比委托发出还早：两份事实里至少一份的时间填错了，核对委托发出时间',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立（例如首次采用填了「接在第几代之后」），没有受理',
  ADOPTION_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export const adoptionWithdrawalOutcomeLabels: Record<string, string> = {
  ADOPTION_WITHDRAWN: '已解除；这一段可以重新指定委托',
  EXISTING_WITHDRAWAL: '这一代先前已经解除过',
  ADOPTION_NOT_FOUND: '这一段没有这一代采用',
  GENERATION_NOT_CURRENT: '这一代不是这一段当前那一代',
  ADOPTION_MISMATCH: '这一代采用的不是这份委托',
  OCCURRENCES_FORMED: '这一段已按这份委托形成了仍有效的发生项，解除不了：先让发生项失效',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  WITHDRAWAL_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export function commissionProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') return '内容格式不对：核对必填的格是否都填了、时间是否写全秒与时区（北京时间写 +08:00）。';
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有这一项授予：提交委托要「运输委托提交」，指定与解除要「段采用委托」「解除段的采用」。请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '这一种写入还没对本公司开放（准入范围或治理区间没登），请联系平台方。';
  return `这次提交没有成功（错误码 ${code}）；稍后用同一个委托号原样再交一次，仍不行请联系系统管理员。`;
}

const post = (endpoint: string) => (snapshot: unknown) =>
  postMasterData<RegistrationResponseBody>(endpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>;

export function commissionTargets(
  segments: readonly WorkbenchSegment[],
  commissions: readonly WorkbenchCommission[],
  agreements: readonly AgreementChoice[],
  partyName: (id: string) => string | undefined,
): RegistrationTarget[] {
  return [
    {
      id: 'segment-adoption',
      label: '段采用委托',
      title: '把一段指到一份委托上',
      endpoint: `POST ${segmentAdoptionEndpoint}`,
      form: segmentAdoptionForm(segments, commissions),
      snapshotHint: '一段此刻只采用一份委托。开始依据与时刻取自段的首个参与，不用填。',
      submit: post(segmentAdoptionEndpoint),
      outcomeLabels: segmentAdoptionOutcomeLabels,
    },
    {
      id: 'commission-submission',
      label: '提交委托',
      title: '向一家供应商提交运输委托',
      endpoint: `POST ${commissionSubmissionEndpoint}`,
      form: commissionSubmissionForm(agreements, partyName),
      snapshotHint: '协议快照与采购责任法人由系统核过协议之后取，不用填。',
      submit: post(commissionSubmissionEndpoint),
      outcomeLabels: commissionSubmissionOutcomeLabels,
    },
    {
      id: 'adoption-withdrawal',
      label: '解除采用',
      title: '解除一段的采用',
      endpoint: `POST ${adoptionWithdrawalEndpoint}`,
      form: adoptionWithdrawalForm,
      snapshotHint: '指错了委托时用。这一段已按该委托形成了仍有效的发生项就解除不了。',
      submit: post(adoptionWithdrawalEndpoint),
      outcomeLabels: adoptionWithdrawalOutcomeLabels,
    },
  ];
}

/** 点中一段时给两张表带进去的格：采用带段与承运方；提交委托带承运方与这段上的货。 */
export function commissionPrefill(segment: WorkbenchSegment | null): Record<string, GuidedFormValues | undefined> {
  if (!segment) return {};
  const provider = segment.carrier ?? '';
  return {
    'segment-adoption': { segment: segment.segment, provider, ...(segment.commission ? { commission: segment.commission } : {}) },
    'commission-submission': { provider, members: segment.objects.join('\n') },
    'adoption-withdrawal': segment.commission
      ? { segment: segment.segment, commission: segment.commission, generation: String(segment.generation ?? '') }
      : { segment: segment.segment },
  };
}
