// 索赔与追偿页的地址：哪一种看法、等人的哪一队、只看哪一步、打开哪一条。壳层与工作台在入口块里就要用，只引零依赖的几份。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { claimStageCodes } from '../visibility/claim-stages';
import { recoveryStageCodes } from '../visibility/recovery-stages';

export const claimsPage = 'claims-recovery';

export const claimShows = ['claims', 'compensations', 'recoveries'] as const;
export type ClaimShow = (typeof claimShows)[number];

/** 一次核定走到哪（settlement-accounting 的 CompensationProgress 封闭词），财务先看的在前。 */
export const compensationProgressCodes = ['AWAITING_PAYMENT', 'PARTLY_PAID', 'AWAITING_STATEMENT', 'ON_STATEMENT', 'PAID', 'NOTHING_TO_GIVE', 'SUPERSEDED'] as const;
export const showStages: Readonly<Record<ClaimShow, readonly string[]>> = { claims: claimStageCodes, compensations: compensationProgressCodes, recoveries: recoveryStageCodes };

/** 等人的几队，照一项索赔从提出到赔完、再从责任方追回来的先后。 */
export const claimTasks = ['screen', 'conclude', 'compensate', 'pay', 'recover', 'collect'] as const;
export type ClaimTask = (typeof claimTasks)[number];
const taskSteps: Readonly<Record<ClaimTask, { show: ClaimShow; stages: readonly string[] }>> = {
  screen: { show: 'claims', stages: ['AWAITING_SCREEN', 'SUPPLEMENT_OVERDUE'] },
  conclude: { show: 'claims', stages: ['AWAITING_CONCLUSION'] },
  compensate: { show: 'claims', stages: ['AWAITING_COMPENSATION'] },
  pay: { show: 'compensations', stages: ['AWAITING_PAYMENT', 'PARTLY_PAID'] },
  recover: { show: 'recoveries', stages: ['AMOUNT_PENDING', 'TO_CLAIM', 'MATERIALS_WANTED', 'REFUSED'] },
  collect: { show: 'recoveries', stages: ['AWAITING_PAYMENT'] },
};
export const showOfTask = (task: ClaimTask): ClaimShow => taskSteps[task].show;
export const stagesOfTask = (task: ClaimTask): readonly string[] => taskSteps[task].stages;

export interface ClaimPlace {
  show: ClaimShow;
  task: ClaimTask | '';
  /** 只看其中的哪一步；空着是都看。 */
  only: string;
}
const narrowed = (task: ClaimTask, stage: string) => (stagesOfTask(task).length > 1 && stagesOfTask(task).includes(stage) ? stage : '');
/** 某种看法里的一步：等人办的落到它那一队。 */
function placeAt(show: ClaimShow, stage: string): ClaimPlace {
  const task = claimTasks.find((each) => showOfTask(each) === show && stagesOfTask(each).includes(stage));
  return task ? { show, task, only: narrowed(task, stage) } : { show, task: '', only: showStages[show].includes(stage) ? stage : '' };
}

/** 早先三签各用一个参数说看哪一步，收藏与存下的视图里还有；一个参数里合着几步的，是等我方办的那几步。 */
const earlier: readonly { param: string; show: ClaimShow; group?: { word: string; task: ClaimTask } }[] = [
  { param: 'compensation', show: 'compensations', group: { word: 'TO_PAY', task: 'pay' } },
  { param: 'recovery', show: 'recoveries', group: { word: 'AWAITING_US', task: 'recover' } },
  { param: 'stage', show: 'claims' },
];

export function claimPlaceOf(hash: string): ClaimPlace {
  const only = hashQueryValue(hash, 'only');
  const task = claimTasks.find((each) => each === hashQueryValue(hash, 'task'));
  if (task) return { show: showOfTask(task), task, only: narrowed(task, only) };
  const show = claimShows.find((each) => each === hashQueryValue(hash, 'show'));
  if (show || only) return { show: show ?? 'claims', task: '', only: showStages[show ?? 'claims'].includes(only) ? only : '' };
  for (const { param, show: moved, group } of earlier) {
    const value = hashQueryValue(hash, param);
    if (value) return group?.word === value ? { show: moved, task: group.task, only: '' } : placeAt(moved, value);
  }
  return { show: 'claims', task: '', only: '' };
}

/** 眼前这一份写进地址；检索词与保存的视图留着，早先的参数和点开的那一条不留。 */
export function claimPlaceHash(hash: string, { show, task, only }: ClaimPlace): string {
  const params: Record<string, string> = { show: show === 'claims' || task ? '' : show, task, only, open: '' };
  for (const { param } of earlier) params[param] = '';
  return Object.entries(params).reduce((next, [param, value]) => hashWithQueryValue(next, param, value), hash);
}
export function claimsHash({ show = 'claims', task = '', only = '', keyword = '', open = '' }: Partial<ClaimPlace> & { keyword?: string; /** 打开这一条的右栏。 */ open?: string } = {}): string {
  return Object.entries({ q: keyword, open }).reduce((hash, [param, value]) => hashWithQueryValue(hash, param, value), claimPlaceHash(`#/${claimsPage}`, { show, task, only }));
}
/** 落在某一步上的地址。 */
export const claimsAtHash = (show: ClaimShow, stage: string): string => claimsHash(placeAt(show, stage));

/** 一项索赔在地址与右栏里怎么指：批次只在租户内唯一，项只在批次内唯一。 */
export const claimIdOf = (batch: string, item: string): string => JSON.stringify([batch, item]);
export function claimOfId(id: string): { batch: string; item: string } | null {
  try {
    const [batch, item] = JSON.parse(id) as unknown[];
    return typeof batch === 'string' && typeof item === 'string' ? { batch, item } : null;
  } catch {
    return null;
  }
}

/** 按索赔号找到那一项。 */
export const claimNumberedHash = (reference: string): string => claimsHash({ keyword: reference });
/** 找到那一项追偿，或这件包裹的几项。 */
export const recoveryKeywordHash = (keyword: string): string => claimsHash({ show: 'recoveries', keyword });
