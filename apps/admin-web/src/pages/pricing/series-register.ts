// 汇率与费率整册逐页读到末页：分组、要办的事、筛选都在本页算，只看第一页会数错。
import { readWholeRegister } from '../party/whole-register';
import { listReferenceSeries, listReferenceSeriesCoverage } from './api';

/** 「截至」取头一页那一问的时刻。 */
export async function everySeriesCoverage() {
  let asOf = '';
  const answer = await readWholeRegister((after) => listReferenceSeriesCoverage({ pageSize: 200 }, after), (body) => ((asOf ||= body.asOf), body.series));
  return answer.kind === 'outcome' ? { ...answer, body: { asOf, series: answer.body } } : answer;
}

/** 一项登过的各版。按（标识 + 种类）精确取：同一个编号可以登在两个种类下，编号开头一样的另一项也不能混进来。 */
export const everyVersionOf = (series: { seriesId: string; kind: string }) => listReferenceSeries({ filters: { seriesId: [series.seriesId], kind: [series.kind] }, pageSize: 200 });
