// 上线向导的阶段：把各步按「在做哪一类事」分成几段，步骤栏按段摆。十几步平铺成一列时看不出走到了哪一段；分段之后
// 「配置还差哪一段、业务走通了没有」一眼可见。段只是页面上的归组，不改步的次序，也不参与判断——下一步仍按步的次序取
// （golive-judge.ts 的 nextStepIndex）。步号取 golive-steps.ts 里各步的 number；测试钉着每一步恰好落在一段里。

export interface GoLivePhase {
  title: string;
  /** 这一段在做什么，一句话。 */
  note: string;
  steps: readonly number[];
}

export const goLivePhases: readonly GoLivePhase[] = [
  { title: '开通与账号', note: '同事能够登录，并各有授予', steps: [0, 1, 2] },
  { title: '主体与伙伴', note: '本公司主体与往来单位', steps: [3, 4] },
  { title: '产品与价格', note: '销售的产品、商业规则与价格', steps: [5, 6] },
  { title: '运营配置', note: '线路、清关、追踪、设备与结算参数', steps: [7, 8, 9, 10] },
  { title: '试运行', note: '用真实业务走通一票，从下单到结算', steps: [11, 12, 13, 14] },
  { title: '复核上线', note: '复核各岗位权限，作出上线决定', steps: [15] },
];

export function phaseOfStep(number: number): GoLivePhase | undefined {
  return goLivePhases.find((phase) => phase.steps.includes(number));
}
