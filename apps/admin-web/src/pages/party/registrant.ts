// 往来单位各册一笔登记是谁登的，在界面上怎么说（纯 TypeScript，node:test 直接测）。
//
// 读口在行上答 registeredBy：操作者渠道认证出的那一位，写成「发行方#sub」。登了姓名的示姓名，没登的示 sub 那一截
// （operator-names.ts 的 operatorLabel）。缺席有两种来历——登记人这一格落地之前登的，与受控命令登的——读口不分，
// 这里也不猜，都说「未记录」；不把缺席说成某个人，也不说成「系统」。

import { noOperatorNames, operatorLabel, type OperatorNames } from '../operator-access/operator-names';

export const registrantUnrecorded = '未记录';

/** 登记人一格的值：姓名、sub，或「未记录」。 */
export function registrantLabel(registeredBy: string | undefined, names: OperatorNames = noOperatorNames): string {
  return operatorLabel(registeredBy, names) ?? registrantUnrecorded;
}

/** 「谁在什么时候登的」那一句：「林屿 登记于 2026-12-03 10:21」；没记登记人的照旧只说时间，后面注明。 */
export function registrationLine(registeredBy: string | undefined, when: string, names: OperatorNames = noOperatorNames): string {
  const who = operatorLabel(registeredBy, names);
  return who === null ? `登记于 ${when}（登记人${registrantUnrecorded}）` : `${who} 登记于 ${when}`;
}
