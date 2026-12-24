// 新建运单的答复说成人话，以及刚录的那几票走到哪一步。纯逻辑，页面与单测共用。
import type { ApiResult } from '../catalogue-api';
import type { ShipmentRequestSummary, SubmitOutcome, SubmitResponseBody } from './api';
import { shipmentDisplayNoOf } from './ref-no';
import { waitingWord } from './shipment-tasks';
import { hasProblemMessage, problemMessage } from './words';

const onBehalfSource = 'OPERATOR_ON_BEHALF';

/** 刚录的一票：列在页头，看它受理了没有，照它再录。 */
export interface Recorded {
  id: string;
  number: string;
  reference: string;
}

export type IntakeResult =
  /** 录上了；`before` 是这一票之前就在。 */
  | { kind: 'recorded'; made: Recorded; before: boolean; said: string }
  /** 同一个客户单号录过，内容不一样。 */
  | { kind: 'taken' }
  | { kind: 'refused'; said: string };

const refusals: Partial<Record<SubmitOutcome, string>> = {
  INPUT_NOT_ACCEPTED: '没有录上：客户、单号或包裹有一样对不上，核对以后再提交',
  OTHER_PRODUCTION_AUTHORITY: '没有录上：这个范围的货登记的是由别的系统承运，这里不建单',
  OWNERSHIP_UNRESOLVED: '还没有录上：这个范围由谁承运没有定，找管理员定了再提交',
  ADMISSION_PAUSED: '没有录上：现在停收新单，恢复以后再提交',
  PRIOR_REQUEST_NOT_FOUND: '没有录上：指的那一票找不到，或者你看不到',
  LINK_INELIGIBLE: '没有录上：指的那一票现在不能接着改',
  NUMBERING_RULE_COLLISION: '没有录上：运单号撞上了已有的号，请管理员到「单据编号」改编号格式',
  DOCUMENT_NUMBER_TOO_LONG: '没有录上：这个客户账户的编码太长，排不出运单号，请管理员到「单据编号」改编号格式',
};

export function intakeResultOf(answer: ApiResult<SubmitResponseBody>, reference: string): IntakeResult {
  switch (answer.kind) {
    case 'outcome': {
      const { outcome, shipmentRequestId: id, documentNumber } = answer.body;
      if ((outcome === 'SUBMITTED' || outcome === 'EXISTING_RESULT') && id) {
        const made = { id, number: shipmentDisplayNoOf({ shipmentRequestId: id, documentNumber }), reference };
        const before = outcome === 'EXISTING_RESULT';
        return { kind: 'recorded', made, before, said: before ? `客户单号 ${reference} 之前就录上了，是运单 ${made.number}，没有重复建` : `运单 ${made.number}，系统接着判断能不能受理` };
      }
      if (outcome === 'INGRESS_CONFLICT') return { kind: 'taken' };
      return { kind: 'refused', said: refusals[outcome] ?? `没有录上：系统答了一个这里不认识的结果（${outcome}）` };
    }
    case 'callerProblem':
      // 认不出的问题码没有现成的话，这张表单也没有「技术详情」可看：码直接写出来，好拿去问管理员。
      return { kind: 'refused', said: hasProblemMessage(answer.code) ? problemMessage(answer.code) : `没有录上：系统没收这张单（${answer.code}），把这几个字母发给管理员` };
    case 'noAnswer':
    case 'transport':
      return { kind: 'refused', said: '没等到答复，可能已经录上了。再按一次「提交运单」，录上了的不会重复建' };
    case 'loginRequired':
      return { kind: 'refused', said: '登录过期了，重新登录以后再提交' };
    case 'notGranted':
      return { kind: 'refused', said: '你的账号不能替客户录单，请管理员在「操作者与授予」里加上' };
    default:
      return { kind: 'refused', said: '现在录不了：系统还没有接通，请联系管理员' };
  }
}

/**
 * 同一个客户这个单号有没有录过。服务端按客户、来源、单号三样认重复：代录过的再交一次认得出，客户自己从接口下的不算同一来源，
 * 再录就真的多出一票。
 */
export function sameReference(rows: readonly ShipmentRequestSummary[], customer: string, reference: string): { row: ShipmentRequestSummary; doubles: boolean } | null {
  const same = rows.filter((row) => row.customerAccountId === customer && row.sourceRequestKey === reference);
  const mine = same.find((row) => row.source === onBehalfSource);
  const row = mine ?? same[0];
  return row ? { row, doubles: !mine } : null;
}

/** 刚录的一票现在怎样。`going` 是还在判断，过一会儿再看一次。 */
export function recordedStanding(row: ShipmentRequestSummary | undefined): { text: string; tone: 'good' | 'warn' | 'bad' | 'muted'; going: boolean } {
  if (!row) return { text: '', tone: 'muted', going: true };
  switch (row.state) {
    case 'ACCEPTED':
      return { text: '已受理', tone: 'good', going: false };
    case 'REJECTED':
      return { text: '没受理', tone: 'bad', going: false };
    case 'WITHDRAWN':
      return { text: '已撤回', tone: 'muted', going: false };
    default:
      // 有续办方才是真的停下了；没有的还在往下判。
      return row.waitingOn ? { text: waitingWord(row), tone: 'warn', going: false } : { text: '正在判断能不能受理', tone: 'muted', going: true };
  }
}
