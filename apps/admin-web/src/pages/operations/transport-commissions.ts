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
export const agreementRevisionEndpoint = '/transport-fulfillment-transport-commission-agreement-revisions';
export const occurrenceInvalidationEndpoint = '/transport-fulfillment-charge-occurrence-invalidations';
export const occurrenceRegistrationEndpoint = '/transport-fulfillment-charge-occurrence-registrations';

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
   * 册上的段数、还没指定委托的段数与委托份数。列出的只是一批（还没指定的段排在最前），拿这三个数说还有多少没列出。声明了本公司
   * 自营的段不等委托，两个段数都不算它，也不列出。
   */
  segmentTotal: number;
  awaitingTotal: number;
  commissionTotal: number;
}

/** 列不全时照实说没列出的是哪些；列全了答 null。还没指定委托的段排在最前，所以只要它们列全了，没列出的段都已指定。 */
export function workbenchOmissionNote(body: CommissionWorkbenchResponseBody): string | null {
  const notes: string[] = [];
  const listedAwaiting = segmentsAwaitingCommission(body.segments).length;
  if (body.awaitingTotal > listedAwaiting) {
    notes.push(`还没指定委托的段共 ${body.awaitingTotal} 段，这里只列出 ${listedAwaiting} 段；指定完这一批再刷新，会列出下一批`);
  } else if (body.segmentTotal > body.segments.length) {
    notes.push(`段共 ${body.segmentTotal} 段，这里列出 ${body.segments.length} 段；没列出的都已指定委托`);
  }
  if (body.commissionTotal > body.commissions.length) {
    notes.push(`委托共 ${body.commissionTotal} 份，这里列出最近提交的 ${body.commissions.length} 份`);
  }
  return notes.length > 0 ? `${notes.join('；')}。` : null;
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
  NOT_CONFIGURED: '委托所凭的那一版协议没写运完一段怎么收费；签一版写明了的协议，再给委托换版',
  AGREEMENT_NOT_EFFECTIVE: '段运完时委托所凭的那一版协议还没生效或已过期',
  AGREEMENT_TERMINATED: '委托所凭的那一版协议已终止或退役',
  PROCUREMENT_CONTEXT_MISSING: '委托没记下协议版本；给委托换版',
  FORMATION_DEFECT: '数据对不上（行程或委托记录有矛盾），请联系系统管理员',
};

/** 一段此刻的说法：没指定委托、已指定并形成了几项（其中几项已失效待再登）、或补形成卡在哪。 */
export function segmentStandingText(segment: WorkbenchSegment): string {
  if (!segment.commission) return '还没指定委托：运完也不形成供应商成本';
  if (segment.unformed) return `已指定，没形成发生项：${unformedLabels[segment.unformed] ?? segment.unformed}`;
  const invalidated = (segment.heads ?? []).filter((head) => head.invalidated).length;
  const valid = segment.heads ? segment.heads.length - invalidated : segment.occurrences;
  const pending = invalidated > 0 ? `${invalidated} 项已失效、待再登` : '';
  if (valid > 0) return `已指定，形成 ${valid} 项发生项${pending ? `；${pending}` : ''}`;
  if (pending) return `已指定，${pending}`;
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
      text('provider', '服务方', { hint: '承运这几件货的供应商：参与方编码，与协议上的供应商一致；选了协议照协议上的供应商带出，可改' }),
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
            hint: '供应商成本按这份协议写的收费办法形成；「没写」的版本，货运完也不计成本',
            fills: (objectId, values) => agreementSubmissionFills(agreements, objectId, values),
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
              label: `${commission.documentNumber ?? commission.commission} · ${commission.provider} · ${commission.agreementObject ?? ''}@${currentAgreementVersion(commission)} · ${commission.members.length} 件`,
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

/**
 * 委托协议换版（ADR-0231 决定三）：委托提交时固定的那一版协议后来改了，委托不会自己跟上，要运营指名后继版本与自何时起。只在同一份
 * 协议的版本之间换；已形成的发生项不随换版改，要按新版重算，先失效再登。
 */
export function agreementRevisionForm(commissions: readonly WorkbenchCommission[], agreements: readonly AgreementChoice[]): GuidedFormDefinition {
  const open = commissions.filter((commission) => !commission.cancelled);
  // 协议与版本合成一格选：分两格选拼得出册上没有的组合。提交时由 `revisionPayload` 拆回载荷的两个键。
  const successor =
    agreements.length > 0
      ? [
          {
            path: 'successor',
            label: '换到哪一版',
            kind: 'select' as const,
            required: true,
            options: agreements.map((agreement) => ({
              value: successorValue(agreement.objectId, agreement.version),
              label: `${agreement.objectId} ${agreement.version} · ${chargeConditionsText(agreement.chargeConditions)}`,
            })),
            hint: '只能换到同一份协议的另一版：换协议要另起委托。只列各协议还在用的那一版',
          },
        ]
      : [text('successorAgreementObject', '协议', { hint: '与委托原来那份协议是同一份' }), text('successorAgreementVersion', '换到哪一版')];
  return {
    fields: [
      open.length > 0
        ? {
            path: 'commission',
            label: '委托',
            kind: 'select',
            required: true,
            options: open.map((commission) => ({
              value: commission.commission,
              label: `${commission.documentNumber ?? commission.commission} · ${commission.provider} · ${commission.agreementObject ?? ''}@${currentAgreementVersion(commission)}`,
            })),
          }
        : text('commission', '委托'),
      ...successor,
      {
        path: 'appliesFrom',
        label: '自何时起',
        kind: 'datetime',
        required: true,
        hint: '业务时刻：此后的事实按新版判，此前的仍按旧版。不得早于委托发出；要让已运完的段按新版补形成，填早于段开始的时刻',
      },
      text('basis', '换版依据', {
        autoIdPrefix: 'DEC',
        hint: '这次换版所凭的运营决定编号（审批单、邮件或纪要）；没有现成编号就生成一个。同一份依据只换一次版，重交是重放',
      }),
    ],
  };
}

/** 发生项失效（ADR-0232 决定四）：一项发生项所说的范围不成立，或要按新的协议重算。点名链头那一版，原项不动、长出失效版本。 */
export function occurrenceInvalidationForm(segments: readonly WorkbenchSegment[]): GuidedFormDefinition {
  const heads = segments.flatMap((segment) => (segment.heads ?? []).filter((head) => !head.invalidated).map((head) => ({ head, segment })));
  return {
    fields: [
      heads.length > 0
        ? {
            path: 'occurrence',
            label: '发生项',
            kind: 'select',
            required: true,
            options: heads.map(({ head, segment }) => ({
              value: head.occurrence,
              label: `${head.occurrence} · ${segment.segment} · ${head.agreement} · ${head.version}`,
            })),
          }
        : text('occurrence', '发生项', { hint: '还没有仍有效的实际履约发生项' }),
      text('version', '链头版本', { hint: '这一项此刻的版本；点上面的段会带入。别人先改过时答「不是链头」，刷新再定' }),
      text('basis', '失效依据', { autoIdPrefix: 'DEC', hint: '凭的那份证据或运营决定编号，原样记作失效依据；没有现成编号就生成一个' }),
    ],
  };
}

/**
 * 再登实际履约发生项：失效之后，自动形成不凭同一份证据把它长回来（失效是运营的判断），要运营照同一事实再登一次，按段此刻采用的
 * 委托与它此刻凭的协议版本判。服务方与协议不填、取委托的；原因固定是实际履约，由 `submit` 补上。
 */
export function occurrenceRegistrationForm(segments: readonly WorkbenchSegment[]): GuidedFormDefinition {
  const adopted = segments.filter((segment) => segment.commission);
  return {
    fields: [
      adopted.length > 0
        ? {
            path: 'segment',
            label: '实际履约段',
            kind: 'select',
            required: true,
            options: adopted.map((segment) => ({ value: segment.segment, label: `${segment.segment} · ${segmentStandingText(segment)}` })),
          }
        : text('segment', '实际履约段', { hint: '段要先采用委托' }),
      { path: 'objects', label: '计费的货', kind: 'string-list', required: true, hint: '包裹号，一行一件；点段会带入失效那一版的成员' },
      text('journey', '行程', { hint: '点段会带入失效那一版记下的行程' }),
    ],
  };
}

const successorSeparator = '@';

function successorValue(objectId: string, version: string): string {
  return `${objectId}${successorSeparator}${version}`;
}

/** 把合成的「协议@版本」拆回载荷的两个键；协议页读不到时表单是两格手填，原样交。 */
export function revisionPayload(snapshot: unknown): unknown {
  if (typeof snapshot !== 'object' || snapshot === null || !('successor' in snapshot)) return snapshot;
  const { successor, ...rest } = snapshot as { successor: unknown } & Record<string, unknown>;
  const value = String(successor);
  const split = value.lastIndexOf(successorSeparator);
  return { ...rest, successorAgreementObject: value.slice(0, split), successorAgreementVersion: value.slice(split + 1) };
}

export const agreementRevisionOutcomeLabels: Record<string, string> = {
  COMMISSION_AGREEMENT_REVISED: '已换版：自起用时刻起这份委托按新版采购，采用了它的段按新版补形成；已形成的发生项不随换版改，要按新版重算先失效再登',
  EXISTING_REVISION: '凭这份依据先前已经换过版（交回的是既有那一次）',
  REVISION_CONFLICT: '这份依据已用来换过内容不同的一次；没有覆盖，换一个依据编号',
  COMMISSION_NOT_FOUND: '没有这份委托',
  AGREEMENT_OBJECT_MISMATCH: '换成了另一份协议：换版只在同一份协议的版本之间换，换协议要另起委托',
  APPLIES_BEFORE_SUBMISSION: '起用时刻早于委托发出：改起用时刻',
  AGREEMENT_NOT_REGISTERED: '这份协议或这个版本不在本公司的协议册上',
  AGREEMENT_NOT_EFFECTIVE: '起用时刻这一版协议还没生效或已经过期：到供应商与采购续签或发布新版，或改起用时刻',
  AGREEMENT_TERMINATED: '这一版协议已经终止',
  PROVIDER_MISMATCH: '这一版协议的供应商与委托的服务方不是同一家',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  REVISION_UNDECIDED: '暂时定不了，稍后用同一个依据原样再交一次即可',
};

export const agreementRevisionUndecidedLabels: Record<string, string> = {
  REVISION_STORE_UNAVAILABLE: '换版册读不动',
  COMMISSION_STORE_UNAVAILABLE: '委托册读不动',
  SUPPLIER_AGREEMENT_UNAVAILABLE: '协议册读不动',
  DOORBELL_UNAVAILABLE: '补形成的通知发不出',
};

export const occurrenceInvalidationOutcomeLabels: Record<string, string> = {
  OCCURRENCE_INVALIDATED: '已失效：结算随之追加预期成本的纠错；要按新的协议重算，再用「再登发生项」照同一事实登一次',
  EXISTING_INVALIDATION: '凭这份依据先前已经让它失效过（交回的是既有那一版）',
  OCCURRENCE_NOT_FOUND: '没有这一项发生项',
  VERSION_NOT_CURRENT: '点名的不是链头：别人可能已经改过，刷新看此刻的链头再定',
  OCCURRENCE_ALREADY_INVALIDATED: '这一项已经失效了，不必再做',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理',
  INVALIDATION_UNDECIDED: '暂时定不了，稍后原样再交一次即可',
};

export const occurrenceInvalidationUndecidedLabels: Record<string, string> = {
  OCCURRENCE_REGISTRY_UNAVAILABLE: '发生项册读不动',
  OCCURRENCE_HANDOFF_UNAVAILABLE: '交给结算的那一步没完成',
};

export const occurrenceRegistrationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记：结算按段采用的委托此刻凭的那一版协议形成预期成本',
  EXISTING: '已存在（交回的是既有那一项）',
  CONFLICT: '这一段已有一项内容不同的发生项，没有登记：核对行程与货；确要改，先让那一项失效再登',
  NOT_APPLICABLE: '不适用：这一段本来就没有外部成本',
  AGREEMENT_NOT_REGISTERED: '委托凭的那一版协议不在本公司的协议册上',
  AGREEMENT_NOT_EFFECTIVE: '段发生时委托凭的那一版协议还没生效或已经过期',
  AGREEMENT_TERMINATED: '委托凭的那一版协议已经终止',
  PROVIDER_MISMATCH: '协议的供应商与服务方不是同一家',
  UNDECIDED: '暂时定不了，稍后原样再交一次即可',
  INPUT_NOT_ACCEPTED: '没有受理',
  NOT_CONFIGURED: '委托凭的那一版协议没声明「实际履约」怎么计费：发一版声明了的协议，再给委托换版',
  NOT_CHARGED: '协议明说实际履约不计费',
};

export const occurrenceRegistrationDetailLabels: Record<string, string> = {
  OCCURRENCE_INVALIDATED_BY_DECISION: '链头是运营决定失效的那一版',
  SELF_OPERATED_DECLARED: '声明了自营',
  ACTUAL_CARRIER_JUDGED_SELF_OPERATED: '实际承运方判为本公司自营',
  MEMBERS_ALREADY_COVERED: '这几件货已被另一项仍有效的发生项计过：先让那一项失效',
  SCOPE_ALREADY_CHARGED: '这一段已被另一项发生项整体计过：先让那一项失效',
  CHARGE_CONDITION_NOT_DECLARED: '协议没声明这个原因',
  FACT_SOURCE_UNAVAILABLE: '段的事实读不动',
  CARRIER_JUDGMENT_UNAVAILABLE: '承运方判定读不动',
  SUPPLIER_AGREEMENT_UNAVAILABLE: '协议册读不动',
  OCCURRENCE_REGISTRY_UNAVAILABLE: '发生项册读不动',
  OCCURRENCE_HANDOFF_UNAVAILABLE: '交给结算的那一步没完成',
  REQUEST_MALFORMED: '请求不成形：核对各格',
  FACT_NOT_FOUND: '没有这一段',
  ATTEMPT_DID_NOT_FAIL: '这次尝试没有失败',
  ATTEMPT_RESULT_PENDING_CONFIRMATION: '这次尝试的结果还待确认',
  OBJECT_NOT_PARTICIPATING: '有的货不在这一段上',
  PARTICIPATION_NOT_ENDED: '货在这一段上还没运完',
  PROCUREMENT_CONTEXT_MISSING: '这一段没采用委托：先在「段采用委托」里指定',
  SELF_OPERATION_CONTRADICTED: '自营声明与事实矛盾',
  PROCUREMENT_CONTEXT_CONFLICT: '与这一段采用的委托不一致',
  PROCUREMENT_SOURCE_UNAVAILABLE: '采用连线或委托读不动',
  PROCUREMENT_SOURCE_CHANGED: '登记过程中这一段的采用变了，原样再交一次',
  BOOKING_NOT_ANSWERED: '订舱还没答复',
  BOOKING_NOT_ACCEPTED: '订舱没成约',
  BOOKING_ANSWER_ENTERED_BY_REGISTRANT: '这张订舱的承运答复是你录的，费用要换一个人登',
  BOOKING_NOT_CANCELLED: '订舱没取消',
  CANCELLED_AFTER_TRANSPORT_START: '取消晚于运输开始',
  OBJECT_NOT_IN_COMMISSION: '有的货不在委托里',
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
  SEGMENT_SELF_PERFORMED: '这一段声明了本公司自营，自营与外包只能二选一：要指定委托先在「运输段」解除自营声明',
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
  if (code === 'OPERATOR_NOT_GRANTED')
    return '你没有这一项授予：提交委托要「运输委托提交」，指定与解除要「运段委托采用」「运段委托采用解除」，换版要「运输委托协议换版」，失效与再登要「运输收费发生项失效」「运输收费发生项登记」。请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后用同一个委托号原样再交一次，仍不行请联系系统管理员。`;
}

/**
 * 提交委托表上选中一份协议时顺带落下的格：服务方取协议上的供应商；这份协议只有一版在用时协议版本就是它，几版都在用时留给人
 * 选，原先填的那一版不属于这份协议就清掉，免得交一份对不上的组合。责任安排不带：协议册上没有责任条款的引用可取。带进来的格
 * 人照样能改。认不出的协议号交回 undefined，什么都不带。
 */
export function agreementSubmissionFills(
  agreements: readonly AgreementChoice[],
  objectId: string,
  values: GuidedFormValues,
): GuidedFormValues | undefined {
  const versions = agreements.filter((agreement) => agreement.objectId === objectId);
  if (versions.length === 0) return undefined;
  const supplier = versions.find((agreement) => agreement.supplier)?.supplier;
  const current = typeof values.agreementVersion === 'string' ? values.agreementVersion : '';
  const version = versions.length === 1 ? versions[0].version : versions.some((agreement) => agreement.version === current) ? current : '';
  return { ...(supplier ? { provider: supplier } : {}), agreementVersion: version };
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
      snapshotHint: '协议快照与采购方公司主体由系统核过协议之后取，不用填。',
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
    {
      id: 'agreement-revision',
      label: '委托换版',
      title: '委托改按协议的新一版采购',
      endpoint: `POST ${agreementRevisionEndpoint}`,
      form: agreementRevisionForm(commissions, agreements),
      snapshotHint: '协议改了条款、委托不会自己跟上时用。旧版留在委托上，起用之前的事实仍按它判。',
      submit: (snapshot) => post(agreementRevisionEndpoint)(revisionPayload(snapshot)),
      outcomeLabels: agreementRevisionOutcomeLabels,
      undecidedReasonLabels: agreementRevisionUndecidedLabels,
    },
    {
      id: 'occurrence-invalidation',
      label: '发生项失效',
      title: '让一项发生项失效',
      endpoint: `POST ${occurrenceInvalidationEndpoint}`,
      form: occurrenceInvalidationForm(segments),
      snapshotHint: '发生项说的范围不成立，或换版之后要按新版重算时用。原项不动，结算随之追加纠错。',
      submit: post(occurrenceInvalidationEndpoint),
      outcomeLabels: occurrenceInvalidationOutcomeLabels,
      undecidedReasonLabels: occurrenceInvalidationUndecidedLabels,
    },
    {
      id: 'occurrence-registration',
      label: '再登发生项',
      title: '照同一事实再登实际履约发生项',
      endpoint: `POST ${occurrenceRegistrationEndpoint}`,
      form: occurrenceRegistrationForm(segments),
      snapshotHint: '失效之后系统不会自己长回来，在这里再登一次。服务方与协议取段采用的委托，不用填。',
      submit: (snapshot) => post(occurrenceRegistrationEndpoint)({ reason: 'ACTUAL_FULFILLMENT', ...(snapshot as object) }),
      outcomeLabels: occurrenceRegistrationOutcomeLabels,
      detailLabels: occurrenceRegistrationDetailLabels,
    },
  ];
}

/**
 * 点中一段时给各张表带进去的格：采用带段与承运方；提交委托带承运方与这段上的货；换版带这段的委托与它那份协议还在用的一版；失效带第一项仍有效的
 * 链头；再登带第一项已失效的链头记下的成员与行程，没有失效的就带段上的货。
 */
export function commissionPrefill(
  segment: WorkbenchSegment | null,
  commissions: readonly WorkbenchCommission[] = [],
  agreements: readonly AgreementChoice[] = [],
): Record<string, GuidedFormValues | undefined> {
  if (!segment) return {};
  const provider = segment.carrier ?? '';
  const commission = commissions.find((candidate) => candidate.commission === segment.commission);
  const latest = agreements.find((agreement) => agreement.objectId === commission?.agreementObject);
  const valid = (segment.heads ?? []).find((head) => !head.invalidated);
  const invalidated = (segment.heads ?? []).find((head) => head.invalidated);
  return {
    'agreement-revision': commission
      ? { commission: commission.commission, ...(latest ? { successor: successorValue(latest.objectId, latest.version) } : {}) }
      : undefined,
    'occurrence-invalidation': valid ? { occurrence: valid.occurrence, version: valid.version } : undefined,
    'occurrence-registration': invalidated
      ? { segment: segment.segment, objects: invalidated.objects.join('\n'), journey: invalidated.journey }
      : { segment: segment.segment, objects: segment.objects.join('\n') },
    'segment-adoption': { segment: segment.segment, provider, ...(segment.commission ? { commission: segment.commission } : {}) },
    'commission-submission': { provider, members: segment.objects.join('\n') },
    'adoption-withdrawal': segment.commission
      ? { segment: segment.segment, commission: segment.commission, generation: String(segment.generation ?? '') }
      : { segment: segment.segment },
  };
}
