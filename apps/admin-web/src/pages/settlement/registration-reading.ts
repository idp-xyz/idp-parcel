// 登记册的答复怎么说给人听。会计科目、费用项目这几页的登记都走同一个口，说法只在这里一处。

import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';

const problems: Readonly<Record<string, string>> = { OUTSIDE_ADMISSION_SCOPE: '公司还没有放行这件事。请管理员在「试点治理」的「生产写入放行」里放行后再办。' };
const refusals: Readonly<Record<string, string>> = {
  CONFLICT: '已经登过别的内容，登了就不能改。关上再打开，看看现在登的是什么',
  TARGET_MISSING: '它指着的那一样册上还没有',
};
/** 拒了的带着服务端写的那一句缘故。 */
export function readRegistration(answer: ApiResult<RegistrationResponseBody>, done: string): Reading {
  if (answer.kind === 'outcome' && !['REGISTERED', 'ALREADY_REGISTERED'].includes(answer.body.outcome)) return { done: false, text: `没有登上：${answer.body.cause ?? refusals[answer.body.outcome] ?? answer.body.outcome}` };
  return read(answer, { REGISTERED: good(done), ALREADY_REGISTERED: good('本来就是这样，没有变化') }, problems);
}
/** 后面几样都靠它的那一样：没登上就停在这里，后面的不送。 */
export const first = (one: ShipmentJob): ShipmentJob => ({
  ...one,
  run: async (at) => {
    const reading = await one.run(at);
    return reading.done || reading.stop ? reading : { ...reading, stop: true, refused: true };
  },
});
