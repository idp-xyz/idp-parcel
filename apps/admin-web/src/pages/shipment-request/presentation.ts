// 领域状态的中文标签：标签取领域文档的原词，不自造译法。

// 策略正文登记的失败处置(ControlFailureDisposition 的字符串)。词取 PC CONTEXT「失败处置只回答委托的
// 去向——按策略拒绝或进入授权处置」;它答的是委托去向,不拥有拒绝决定。
export const controlFailureDispositionLabels: Record<string, string> = {
  REJECT: '按策略拒绝',
  AUTHORIZED_DISPOSITION: '由有权的人定去向',
};

/** 委托生命周期状态(domain.ShipmentRequestState 的字符串)。 */
export const requestStateLabels: Record<string, string> = {
  SUBMITTED: '已提交',
  ACCEPTED: '已接受',
  REJECTED: '已拒绝',
  WITHDRAWN: '已撤回',
};

export const decisionKindLabels: Record<string, string> = {
  ACCEPTED: '已接受',
  REJECTED: '已拒绝',
};

/**
 * 接受判断任务状态(domain.AcceptanceTaskState 的字符串)。「已完成」只在接受或拒绝
 * 决定形成时到达;撤回成立到达的是「已停止」——判完了与没人再判了是两个事实,词表
 * 不合并(词取领域注释原词)。
 */
export const acceptanceTaskStateLabels: Record<string, string> = {
  RUNNING: '运行中',
  COMPLETE: '已完成',
  STOPPED: '已停止',
};

// 传输层错误码说明。它们不是业务原因目录:出现即表示应用层没答过,响应体也
// 刻意不带自由文本(防泄露),所以措辞只指下一步动作。
export const problemCodeNotes: Record<string, string> = {
  METHOD_NOT_ALLOWED: '请求方法不被该端点允许。这是调用方式问题，不是业务答案。',
  MALFORMED_REQUEST:
    '请求构造不出命令，重发同样的内容不会改变结果。请检查填写内容后再提交。',
  INTAKE_FAILED: '接入解析未能完成，本次没有形成任何业务答案，可稍后重试。',
  NO_ANSWER_FORMED: '系统这会儿没有答上来，可以稍后再试。',
  UNNAMED_OUTCOME: '服务端交回了无法命名的结果，已按未形成答案处理，可稍后重试。',
  SHIPMENT_REQUEST_NOT_VISIBLE:
    '指名的委托或包裹在当前范围内查不到。统一不可见结果，不区分「不存在」与「客户不在数据可见范围内」，也不提示差在哪一段指名。请核对后再提交，重发同样的内容不会改变结果。',
  CUSTOMER_ACCOUNT_NOT_VISIBLE: '指名的客户账户不在操作者的数据可见范围内。要替它办理，先登记这个客户的可见范围。',
  SHIPMENT_REQUEST_NOT_YET_ACCEPTED: '委托尚未接受，资料修订不成立。决定前的纠错请走受控补充。',
};

export function problemNote(code: string): string {
  return problemCodeNotes[code] ?? '未知错误码。请携带关联标识查询服务端记录。';
}

/** 中文标签后缀原词码,如「已提交(SUBMITTED)」,查记录与对协议都以原词为准。 */
export function withCode(label: string | undefined, code: string): string {
  return label ? `${label}(${code})` : code;
}
