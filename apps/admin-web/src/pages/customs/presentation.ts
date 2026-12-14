// 清关区（customs-compliance 的合规规则库、案件配置册、门禁条件册、口岸与申报路径册）页面口径：册名、登记面的标题与
// 填写提示、错误码的人话。状态与枚举码的中文与色调一律在 src/vocabulary/status.ts（界面用语词典，一处定义），页面经
// labelFor / StatusPill 取，本文件不再另存一份。

import type {
  CaseRegisterRegistry,
  ComplianceRegistry,
  CustomsRegistrationKind,
  DutyRegistrationKind,
  PortsPathsRegistry,
} from './api';

export const registryLabels: Record<ComplianceRegistry, string> = {
  'case-requirement': '何时要立清关单',
  interpretation: '海关回执怎么读',
};

export const caseRegisterLabels: Record<CaseRegisterRegistry, string> = {
  readiness: '申报就绪判断',
  'submission-authority': '提交授权',
  'closure-obligation': '关闭核对清单',
};

export const portsPathsRegistryLabels: Record<PortsPathsRegistry, string> = {
  'candidate-port': '可用口岸',
  'declaration-path': '申报路径',
  'node-zone': '网点关务区域',
};

export function labelOf(table: Record<string, string>, code: string): string {
  return table[code] ?? code;
}

// 错误码说人话：说哪里错、怎么改，不说实现细节。
export const problemCodeNotes: Record<string, string> = {
  METHOD_NOT_ALLOWED: '这个入口不接受这种提交方式，请刷新页面后重试；仍然不行请联系系统管理员。',
  MALFORMED_REQUEST: '填写的内容格式不对，系统读不出一笔完整的登记；请按提示检查各项后再提交。',
  INTAKE_FAILED: '登录信息没能核对通过，这次没有登记任何内容；请稍后重试。',
  NO_ANSWER_FORMED: '系统暂时没能处理这笔登记，是否登记成功还不确定；请稍后刷新查看，必要时重新提交同一份。',
  OUTSIDE_ADMISSION_SCOPE: '当前阶段还没有放开这项登记；什么都没有保存，请联系负责阶段管理的同事。',
  IDENTITY_DEPENDENCY_UNAVAILABLE: '暂时无法核对登录身份，请稍后重试。',
};

export function problemNote(code: string): string {
  return problemCodeNotes[code] ?? `这次提交没有成功（错误码 ${code}）；请记下关联标识联系系统管理员。`;
}

// ——以下为登记签的页面口径（ADR-0085）。标题说这个任务做什么，不叫「登记 ×× 版本」。

export const registrationTitles: Record<CustomsRegistrationKind, string> = {
  'interpretation-rule': '新增海关回执读法',
  'case-requirement': '设定何时要立清关单',
  'jurisdiction-coverage': '设定辖区覆盖哪些国家',
  'gate-catalog': '新增放行检查项目',
  'duty-payment-gate-rule': '设定税费付款这一道怎么查',
  'weight-discrepancy-gate-rule': '设定毛重差异这一道怎么查',
  'node-zone': '把网点归入关务区域',
  'candidate-port': '新增可用口岸',
  'declaration-path': '新增申报路径',
  'regulatory-credential': '登记监管凭证',
};

export const dutyRegistrationTitles: Record<DutyRegistrationKind, string> = {
  'duty-collaboration': '登记税费付款事项',
  'duty-payment-verification': '登记税费付款核对',
};

// 填写提示：只说填什么、填错了会怎样。形状与接口、受控 CLI 吃的同一份，这一句留给对接的人。
function hint(kind: string, fields: string): string {
  return `${fields} 内容与接口、命令行工具（${kind}）吃的同一份；所属公司由系统记下，不用填。`;
}

export const registrationSnapshotHints: Record<CustomsRegistrationKind, string> = {
  'interpretation-rule': hint(
    'interpretation-rule',
    '请填 resultLayer（海关结果层：REGULATORY_RECEIPT 海关已接收 / BUSINESS_ACCEPTANCE 海关已受理 / PROCESS_DECISION 过程决定 / ' +
      'ASSESSED_DUTY 核定税费 / RELEASE_RESULT 放行结果 / DISPOSITION_DECISION 处置决定）、jurisdictionRef（辖区）、ruleRef（读法引用）、appliesFrom（从何时起用）。' +
      '不填截止时间：要换读法就登一条更晚起用的，旧的自动到那时为止。',
  ),
  'jurisdiction-coverage': hint(
    'jurisdiction-coverage',
    '请填 jurisdictionRef（辖区）、appliesFrom（从何时起）、countries（覆盖的国家 / 地区，两位大写代码的数组）、basis（依据，必填）。' +
      '成员有增减就登一条起点更晚的，名单整份重报；同一个辖区、同一个起点只能有一条。',
  ),
  'case-requirement': hint(
    'case-requirement',
    '请填 jurisdictionRef（辖区）、direction（IMPORT 进口 / EXPORT 出口）、procedureRef（监管程序）、required（true 要立 / false 不用立，必填）、basis（依据，必填）。' +
      '同一个辖区、方向、程序只能有一条；要改就先核对已有的那条。',
  ),
  'gate-catalog': hint(
    'gate-catalog',
    '请填 action（检查哪一步：OUTBOUND_RELEASE 出库 / LOADING_DEPARTURE 装载出发 / CROSS_CUSTOMS_MOVEMENT 跨关区移动 / FINAL_DELIVERY 交付）、' +
      'boundaryRef（监管程序）、registeredAt。scopeRef 不填即这个监管程序下全部报关批次，个别批次例外时才填批次号。' +
      '登了这一步就要等海关放行才放过；这一步不用等放行时另填 notGuarded: true。要等放行的这一步，放行检查要判得出来还得把税费付款、毛重差异两条规则都登上' +
      '（duty-payment-gate-rule、weight-discrepancy-gate-rule）：哪一道不是这一步的前提，就在那条规则里写 notAPrecondition: true，这也算登了；缺一条，放行检查答「未配置」。',
  ),
  'duty-payment-gate-rule': hint(
    'duty-payment-gate-rule',
    '请填 action、boundaryRef（同放行检查项目那一格；scopeRef 不填即全部报关批次），再二选一：notAPrecondition: true（税费付款不是这一步的前提），' +
      '或 acceptCoverage、acceptDelta、acceptValidity 三个数组（付款核对哪些结果算满足，取值同税费付款核对）。要先登了放行检查项目才登得进。',
  ),
  'weight-discrepancy-gate-rule': hint(
    'weight-discrepancy-gate-rule',
    '请填 action、boundaryRef（同放行检查项目那一格；scopeRef 不填即全部报关批次），再二选一：notAPrecondition: true（不比毛重），' +
      '或 maxDelta（容差，非负小数）与 unit（重量单位，如 KG）：实测毛重与申报毛重之差不超过容差才放过。要先登了放行检查项目才登得进。',
  ),
  'node-zone': hint(
    'node-zone',
    '请填 nodeRef（网点）、zoneRef（关务区域，例如 CN、US）、appliesFrom（从何时起）。货从一个关务区域的网点交到另一个关务区域的网点，就是跨关区移动；' +
      '两端都登了才判得出来。改归属就登一条起点更晚的新版本。',
  ),
  'candidate-port': hint('candidate-port', '请填 portRef（口岸）、country（口岸所在国家 / 地区码，如 US，须是租户启用着的）、appliesFrom（从何时起可用）。不填截止时间：要停用或改国家就登一条更晚起用的新版本。'),
  'declaration-path': hint(
    'declaration-path',
    '请填 pathRef（路径）、portRef（经哪个口岸）、direction（IMPORT 进口 / EXPORT 出口）、declarationMode（申报模式）、appliesFrom（从何时起用）。',
  ),
  'regulatory-credential':
    '请照凭证原件填 credentialId（凭证号）、issuerRef（签发机构）、holderRef（持有人）、procedureRef（适用程序）、validFrom / validTo（有效期两端）、uses（次数额度，原件没写就不填）。' +
    '一张凭证一条记录；换期限或额度就是另一张凭证，请另行登记。登记人由系统记下。',
};

// 逐格表单上方的提示：只说这一册管什么、填错了会怎样，不提字段名——字段名留给表单底下那个粘贴快照的原文框。
const formTail = '所属公司由系统记下，不用填。';

export const registrationFormHints: Record<CustomsRegistrationKind, string> = {
  'regulatory-credential':
    '照凭证原件登一张监管凭证：谁签发、谁持有、用于哪个程序、有效期两端，原件写了次数额度才填。一张凭证一条记录；换期限或额度就是另一张凭证，请另行登记。' +
    '所属公司与登记人由系统按登录身份记下。',
  'interpretation-rule': `某个辖区的哪一层海关结果按哪条读法解读。不填截止时间：要换读法就登一条更晚起用的，旧的自动到那时为止。${formTail}`,
  'jurisdiction-coverage':
    '某个辖区从哪一天起管哪些国家和地区。登了之后，待建清关单只把这个辖区的规则列给它管得到的国家；没登的辖区照旧对所有国家都列，由人核对。' +
    `成员有增减就登一条起点更晚的，名单整份重报，旧的留着不动。${formTail}`,
  'case-requirement': `某个辖区、某个方向、某个监管程序下要不要立清关单，以及依据。同一个辖区、方向、程序只能有一条；要改就先核对已有的那条。${formTail}`,
  'gate-catalog':
    '登了哪一步，这一步就要等海关放行才放过；不用等放行就勾上「这一步不受放行检查」。' +
    `要等放行的这一步，放行检查要判得出来还得把「${registrationTitles['duty-payment-gate-rule']}」「${registrationTitles['weight-discrepancy-gate-rule']}」两条规则都登上：` +
    `哪一道不是这一步的前提，就在那条规则里选「不是这一步的前提」，这也算登了；缺一条，放行检查答「未配置」。${formTail}`,
  'duty-payment-gate-rule':
    '某个监管程序下的这一步，税费付款要不要查、付款核对出哪些结果才放过。要先登了同一步的放行检查项目才登得进；' +
    `选「税费付款不是这一步的前提」也算登了这一道。${formTail}`,
  'weight-discrepancy-gate-rule':
    '某个监管程序下的这一步，实测毛重与申报毛重差多少还放过。要先登了同一步的放行检查项目才登得进；' +
    `选「不比毛重」也算登了这一道。${formTail}`,
  'node-zone': `网点归哪个关务区域。货从一个关务区域的网点交到另一个关务区域的网点，就是跨关区移动；两端都登了才判得出来。改归属就登一条起点更晚的新版本。${formTail}`,
  'candidate-port': `可以走的口岸和它所在的国家 / 地区。不填截止时间：要停用或改国家就登一条更晚起用的新版本。${formTail}`,
  'declaration-path': `经哪个口岸、按哪个方向、以哪种申报模式申报的一条路径。${formTail}`,
};

export const dutyRegistrationFormHints: Record<DutyRegistrationKind, string> = {
  'duty-collaboration':
    '一笔申报要不要付税费、交接给谁：按海关核定的税费付，或带依据地明确无需付款。' +
    `海关还没核定、也没有无需付款依据时，系统会答「还在等税费结果」，等结果到了重新提交同一份即可。${formTail}`,
  'duty-payment-verification':
    '把一笔收付款对到一笔税费上：覆盖情况、差额、有效性三项结论请分别选，系统不会按金额相等替你判。' +
    `收付款或付款事项还没登记时系统会说明，登好后重新提交同一份。${formTail}`,
};

export const dutyRegistrationSnapshotHints: Record<DutyRegistrationKind, string> = {
  'duty-collaboration': hint(
    'duty-collaboration',
    '请填 kind（ASSESSED_DUTY 按海关核定税费付，带 dutyRef；或 EXPLICITLY_NOT_REQUIRED 明确无需付款，带 noPayBasis）、scopeRef（申报范围）、' +
      'obligorRef（法定义务人）、requirementRef（付款要求来源）、targetRef（交接给谁）。' +
      '海关还没核定、也没有无需付款依据时，系统会答「还在等税费结果」，等结果到了重新提交同一份即可。',
  ),
  'duty-payment-verification': hint(
    'duty-payment-verification',
    '请填 dutyRef（税费版本）、fundsRef 与 fundsVersion（对的是哪一笔收付款的哪一版）、scopeRef（申报范围）、procedureRef（按哪个程序的规则判）、' +
      'coverage（NONE 无覆盖 / PARTIAL 部分 / COVERED 已覆盖）、delta（NO_DELTA 无差额 / SHORT 不足 / EXCESS 超额 / PENDING 待确认）、' +
      'validity（VALID 有效 / INVALIDATED 失效 / CONFLICTING 冲突 / PENDING 待确认）、basis（凭什么把这笔钱对到这笔税费）。' +
      '三项结论请分别填，系统不会按金额相等替你判；收付款或付款事项还没登记时系统会说明，登好后重新提交同一份。',
  ),
};
