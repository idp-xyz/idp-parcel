// 填注册号、监管登记号时格子底下那一行提示：这一类号该长什么样，填进去的对不对得上。判法借基础数据页的那一套
// （格式读成话、试号、校验位），所以两处说的是同一句话。只是帮填表的人当场看一眼——浏览器与服务端的正则方言略有出入，
// 登不登得上仍由服务端答。

import { formatWordsOf } from '../reference-data/registration-number-format';
import { matchedNumberText, trialMatch } from '../reference-data/registration-number-types';

export interface RegistrationNumberHint {
  /** `warn` 是提醒、不拦保存（收款账户两格用）；`bad` 是登记时会被拒的。 */
  tone: 'muted' | 'good' | 'warn' | 'bad';
  text: string;
}

/** 类型还没选、或目录里查不到这一类时没有提示可给，交回 null。 */
export function registrationNumberHintOf(
  type: { formatPattern: string; checkDigit?: string } | undefined,
  number: string,
): RegistrationNumberHint | null {
  if (type === undefined || type.formatPattern.trim() === '') return null;
  const words = formatWordsOf(type.formatPattern);
  const shape = words?.lines.join('，或 ');
  const checked = !!type.checkDigit;
  switch (trialMatch(type.formatPattern, number, type.checkDigit ?? '')) {
    case 'matches':
      return { tone: 'good', text: matchedNumberText(type.checkDigit) };
    case 'differs':
      return { tone: 'bad', text: shape ? `格式有误，要求为 ${shape}。` : '格式有误，请核对号码和注册号类型。' };
    case 'check-digit-differs':
      return { tone: 'bad', text: '校验位有误，请核对证照上的完整号码。' };
    default:
      return { tone: 'muted', text: shape ? `${shape}${checked ? '，系统将核对校验位' : ''}。` : '请按登记文件填写。' };
  }
}
