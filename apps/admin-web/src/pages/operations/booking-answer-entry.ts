import { generateReadableId, type GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, formatInstant, zoneLabel } from '../moment';
import { bookingStandingLabels, carrierAnswerLabels, unitWord } from './booking-registers';
import type { BookingRequestRecord } from './records-api';

/**
 * 承运方订舱答复的手工录入（dox/decisions.md「产品形态」）：没有对接承运商系统时，承运方用电话或邮件答复了订舱，照着
 * 录进来。逐格表单，底下留着粘贴 JSON 的原文框。
 */

export const bookingAnswerEntryEndpoint = '/transport-fulfillment-booking-answer-manual-entries';

export const bookingAnswerEntryTitle = '录入承运方的订舱答复';

export const bookingAnswerEntryHint =
  '请填 booking（订舱标识，在「订舱」区的技术详情里）、answer（给这份答复起的标识，同一份答复重录要用同一个）、' +
  'outcome（ACCEPTED 接受 / REFUSED 拒绝 / EXPIRED 失效 / WITHDRAWN 撤回 / WAITLISTED 候补）、quantity（只在接受时填，是接受量）、' +
  'basis（其余四种时填，是原因或候补的依据）、decidedAt（承运方答复的时间，RFC 3339，不能晚于现在）、' +
  'original（所凭原件：邮件、通话记录的编号或存档引用，必填）。答复方不用填：系统取这份订舱所属委托的承运方。' +
  '一次订舱只有一份定局，候补之后可以再录一份定局；已有定局之后再录另一份会答冲突。' +
  '所属公司与录入人由系统按登录身份记下；需要持有「录入承运方的订舱答复」的授予。';

/** 逐格表单上方的提示，不提字段名。 */
export const bookingAnswerEntryFormHint =
  '照承运方的邮件或通话录他对一次订舱的答复。答复方不用填：系统取这份订舱所属委托的承运方。一次订舱只有一份定局，候补之后可以再录一份定局；' +
  '已有定局之后再录另一份会答冲突，不会覆盖。所属公司与录入人由系统按登录身份记下；需要持有「录入承运方的订舱答复」的授予。';

const accepted = (values: Record<string, unknown>) => values.outcome === 'ACCEPTED';

// 同一次订舱先候补、后定局是两份答复，标识不能共用，沿用上一份的会被答成冲突。换了订舱或换了答法就是另一份答复，标识随之换；
// 两样都没动时留着，断网重录认得出是同一份。
const freshAnswer = () => ({ answer: generateReadableId('BKA') });

export const bookingAnswerEntryForm = (): GuidedFormDefinition => ({
  fields: [
    {
      path: 'booking',
      label: '订舱',
      kind: 'text',
      required: true,
      hint: '从下面挑一份，或填订舱标识（在「运输班次」签订舱区的技术详情里）',
      fills: freshAnswer,
    },
    { path: 'answer', label: '答复标识', kind: 'text', required: true, autoIdPrefix: 'BKA', hint: '换了订舱或换了答法就换一个；网络断了重录同一份答复要用同一个' },
    {
      path: 'outcome',
      label: '承运方怎么答的',
      kind: 'select',
      required: true,
      options: Object.entries(carrierAnswerLabels).map(([value, label]) => ({ value, label })),
      fills: freshAnswer,
    },
    { path: 'quantity', label: '接受量', kind: 'integer', required: true, shownWhen: accepted, hint: '按订舱的计量单位填；承运方只接了一部分就填那一部分' },
    {
      path: 'basis',
      label: '原因或依据',
      kind: 'text',
      required: true,
      shownWhen: (values) => typeof values.outcome === 'string' && values.outcome !== '' && !accepted(values),
      hint: '承运方说的拒绝、失效、撤回原因，或候补的依据',
    },
    { path: 'decidedAt', label: '承运方答复的时间', kind: 'datetime', required: true, hint: `按页面显示的时区（现在是 ${zoneLabel(currentDisplayTimeZone(), new Date())}）填，邮件写的是别处当地时间时先换算；不能晚于现在` },
    { path: 'original', label: '所凭原件', kind: 'text', required: true, hint: '邮件、通话记录的编号或存档引用' },
  ],
  validate: (_values, payload) =>
    typeof payload.decidedAt === 'string' && Date.parse(payload.decidedAt) > Date.now() ? '承运方答复的时间不能晚于现在' : null,
});

/** 还能录答复的订舱：没取消，且没有定局（待确认或候补）。 */
export function answerableBookings(bookings: readonly BookingRequestRecord[]): BookingRequestRecord[] {
  return bookings.filter((row) => !row.cancelledAt && (row.standing === 'PENDING_CONFIRMATION' || row.standing === 'WAITLISTED'));
}

export function bookingOptionLabel(row: BookingRequestRecord): string {
  return `${row.documentNumber ?? row.booking} · ${bookingStandingLabels[row.standing] ?? row.standing} · ${row.quantity} ${unitWord(row.unit)} · 提出于 ${formatInstant(row.requestedAt)}`;
}

export const bookingAnswerEntryOutcomeLabels: Record<string, string> = {
  BOOKING_ANSWERED: '已记下承运方的答复',
  EXISTING_ANSWER: '这份答复已经录过（以第一次录入的为准）',
  ANSWER_CONFLICT: '这次订舱已经有定局，或同一个标识下录的是另一份内容；没有覆盖',
  BOOKING_NOT_FOUND: '找不到这份订舱，请核对订舱标识',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立（例如没填答复时间，或答复时间早于订舱提出的时间），没有受理',
  COMMISSION_UNDECIDED: '暂时定不了，稍后原样再录一次即可',
};

/** 这一口自己的错误说明：页面上别的口的说明讲的是别的字段。 */
export function bookingAnswerEntryProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对承运方怎么答的是否选了、所凭原件是否填了、答复的时间是否写全且不晚于现在（粘贴 JSON 时写成 +08:00 的北京时间，不要写 Z，也不要多带别的格）。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「录入承运方的订舱答复」这一项授予，请联系管理员。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下关联标识联系系统管理员。`;
}

export function submitBookingAnswerEntry(snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(bookingAnswerEntryEndpoint, snapshot);
}
