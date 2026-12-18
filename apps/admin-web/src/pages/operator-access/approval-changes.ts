// 只在服务端确认变更后通知保活的上线向导重新判定，不向其他页面传递规则或人员数据。
export const approvalChanges = new EventTarget();
