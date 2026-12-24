// 面单页那几张表单送出去的是什么、答回来怎么说。纯逻辑，不带 React，node:test 直接钉。
//
// 出一张面单是几步连着办：建一笔交易，渠道账号接了接口的接着发给渠道，换单的再把原来那一张标成换掉。没等到答复的那一步可能已经
// 办成了，所以同一份内容再按一次沿用同一个交易号；内容改过的，先到册上看上一次建成没有，不会给同一件货买两张。

import { postMasterData, type ApiResult } from '../catalogue-api';
import type { ChannelSelectionCandidateRecord, ChannelSelectionSourcingRecord } from '../channel-selection/api';
import { listChannelSelectionSourcings } from '../channel-selection/api';
import { fileDigest } from '../party/agreement-file';
import { exclusionWithAdvice } from '../channel-selection/channel-selection-decisions';
import { listLabelTransactions, listUnlabelledShipments, type LabelManifestRow, type LabelTransactionRow } from './api';
import { channelBasisStopText } from './channel-basis-stop';
import { labelTransactionId, manifestPill, rivalOf, stands, transactionsOf, type Batch, type LabelTransaction } from './label-book';
import { labelDocumentFormatOf, labelDocumentUploadEndpoint, readFileAsBase64 } from './label-document-upload';
import { labelManifestEndpoints } from './label-manifest-entry';
import { labelTransactionEntryEndpoints } from './label-transaction-entry';
import { parcelNoOf } from './ref-no';
import { good, read, unread, type Reading, type Said, type ShipmentJob } from './shipment-draft';

/** 写口交回来的那一笔交易。 */
export interface WrittenTransaction {
  transactionId: string;
  state: string;
  parcels: string[];
  parcelResults?: { parcel: string; accepted: boolean; identifier?: string; reason?: string }[];
  submittedAt?: string;
  resultObservedAt?: string;
  priorLink?: { transaction: string; kind: string };
  basis?: { channelAccount: string; channelServicer: string };
}
interface StepBody {
  outcome: string;
  transaction?: WrittenTransaction;
  closedParcels?: string[];
  cause?: string;
}
interface SelectedBody extends StepBody {
  establishment?: StepBody;
  selectionDecision?: { decisionId: string; candidates: ChannelSelectionCandidateRecord[] };
}
interface ChannelBody extends StepBody {
  missing?: string[];
  evidence?: string;
}

const listed = (parcels: readonly string[] = []) => parcels.map(parcelNoOf).join('、');
const raced = '刚才有别人也在改这一笔，这次没记上。再按一次。';
const refusedWord = (cause?: string) => `没有受理：${cause || '填的内容不成立，核对以后再试'}。`;

// ── 缺什么 ──

const partyWords: Record<string, string> = { sender: '寄件', recipient: '收件' };
const fieldWords: Record<string, string> = { address: '地址', name: '联系人', street1: '街道地址', city: '城市', postalCode: '邮编', country: '国家' };
/** 服务端逐格点名的英文短句译成人话；认不得的原样示出，不吞掉。 */
export function missingText(raw: string): string {
  const party = /^(\w+)[. ](\w+)$/.exec(raw);
  if (party && partyWords[party[1]] && fieldWords[party[2]]) return `${partyWords[party[1]]}${fieldWords[party[2]]}`;
  const weight = /^parcel (\S+) weight$/.exec(raw);
  if (weight) return `包裹 ${parcelNoOf(weight[1])} 的重量`;
  const other = /^parcel (\S+) belongs to another shipment request$/.exec(raw);
  if (other) return `包裹 ${parcelNoOf(other[1])} 是另一票的，一笔只能出同一票的`;
  const unknown = /^parcel (\S+)$/.exec(raw);
  if (unknown) return `包裹 ${parcelNoOf(unknown[1])} 的运单资料`;
  const pending = /^parcel (\S+): transaction (\S+) has no settled channel result yet$/.exec(raw);
  if (pending) return `包裹 ${parcelNoOf(pending[1])} 还有一笔（${pending[2]}）在等渠道结果`;
  const standing = /^parcel (\S+): label (\S+) on transaction (\S+) still stands$/.exec(raw);
  if (standing) return `包裹 ${parcelNoOf(standing[1])} 已经有一张算数的面单 ${standing[2]}（${standing[3]}）`;
  const credential = /^credential variable (\S+)$/.exec(raw);
  if (credential) return `服务器上的密钥 ${credential[1]}`;
  const setting = /^setting (\S+)(.*)$/.exec(raw);
  if (setting) return `接口上的 ${setting[1]}${setting[2] ? '（时区认不出来）' : ''}`;
  if (raw.startsWith('manifest origin region')) return '发件地址的州';
  return raw;
}
const missingList = (missing: readonly string[] = []) => missing.map(missingText).join('；');

// ── 一笔走到哪了 ──

/** 照这一笔现在的样子说。有结果的不论收没收都是定论；没结果的说清接下来做什么。 */
export function standingOf(transaction: WrittenTransaction): Reading {
  const at = { transaction: transaction.transactionId };
  switch (transaction.state) {
    case 'ESTABLISHED':
      return { ...good('单子建好了，还没提交渠道。到渠道那边下好单，回来在这一笔上录结果。'), ...at };
    case 'SUBMITTED_TO_CHANNEL':
      return { done: false, over: true, text: '已经发给渠道，还没有答复。先别再出一张，到渠道那边核对过，回来在这一笔上录结果。', ...at };
    case 'RESULT_UNCERTAIN':
      return { done: false, over: true, text: '渠道没说清收没收。先别再出一张，到渠道那边核对过，回来在这一笔上录结果。', ...at };
    default: {
      const results = transaction.parcelResults ?? [];
      const accepted = results.filter((result) => result.accepted);
      const refused = results.filter((result) => !result.accepted);
      const numbers = accepted.length === 1 ? `：${accepted[0].identifier ?? ''}` : ` ${accepted.length} 件`;
      if (!refused.length) return { ...good(`面单出好了${numbers}`), ...at };
      const why = [...new Set(refused.map((result) => result.reason || '没给原因'))].join('；');
      return { done: false, over: true, text: `${accepted.length ? `出好了${numbers}，另有 ${refused.length} 件` : ''}渠道没收：${why}。改好以后，从「要出面单」里再出一次。`, ...at };
    }
  }
}

function dispatchReading(answer: ApiResult<ChannelBody>, transaction: WrittenTransaction): Reading {
  const at = { transaction: transaction.transactionId };
  const halted = (text: string): Reading => ({ done: false, over: true, text, ...at });
  // 调出去了而没拿到答复：这一笔已经停在「等渠道答复」，再发一次可能买到两张。
  if (answer.kind === 'noAnswer' && answer.code === 'LABEL_CHANNEL_CALL_FAILED') return standingOf({ ...transaction, state: 'SUBMITTED_TO_CHANNEL' });
  return {
    ...at,
    ...read(answer, {
      RESULT_RECORDED: ({ transaction: now }) => (now ? standingOf(now) : good('渠道答了，结果记在这一笔上。')),
      RESULT_UNCERTAIN: ({ transaction: now, evidence }) => {
        const said = standingOf({ ...(now ?? transaction), state: 'RESULT_UNCERTAIN' });
        return evidence ? { ...said, text: `${said.text}渠道的原话：${evidence}` } : said;
      },
      CHANNEL_NOT_CONFIGURED: ({ missing }) => halted(`单子建好了，没有发出去：${missing?.length ? `还缺 ${missingList(missing)}` : '这个渠道账号还没接接口'}。补好以后在这一笔上点「发往渠道」，或到渠道那边下单、回来录结果。`),
      CONTENT_INCOMPLETE: ({ missing }) => halted(`单子建好了，没有发出去：运单上还缺 ${missingList(missing)}。到运单上补充资料，再在这一笔上点「发往渠道」。`),
      PARCEL_ALREADY_LABELLED: ({ missing }) => halted(`没有发出去：${missingList(missing)}。要换一张的，先把原来那张作废，或在那一张上点「换一张」。`),
      STEP_REFUSED: ({ transaction: now }) => (now && now.state !== 'ESTABLISHED' ? standingOf(now) : halted('这一笔现在发不出去。点开它看看走到哪了。')),
    }),
  };
}
/** 建立以外几步的公用说法。 */
const stepWords = (done: string | ((transaction: WrittenTransaction | undefined) => string), notNow = '这一笔现在做不了这一步，可能刚被别人办了。刷新看看。'): Record<string, Said | ((body: StepBody) => Said)> => {
  const said = ({ transaction }: StepBody) => ({ ...good(typeof done === 'string' ? done : done(transaction)), transaction: transaction?.transactionId });
  return {
    APPLIED: said,
    ALREADY_APPLIED: said,
    STATE_NOT_ADMITTED: ({ transaction }) => ({ done: false, text: notNow, transaction: transaction?.transactionId }),
    INPUT_NOT_ACCEPTED: ({ cause }) => refusedWord(cause),
    REVISION_CONFLICT: raced,
  };
};
const channelProblems = {
  MALFORMED_REQUEST: '有一格填得不对，系统没有收。核对时间不晚于现在、各格都填了，再试一次。',
  SHIPMENT_REQUEST_NOT_VISIBLE: '这一笔里有你看不到的客户的包裹，或者它不在了。请看得见的同事来办。',
};
/** 要查的那一笔在册上怎样；没读到答 undefined，册上没有答 null。 */
async function findTransaction(id: string): Promise<LabelTransaction | null | undefined> {
  const answer = await listLabelTransactions({ q: id });
  return answer.kind === 'outcome' ? (transactionsOf(answer.body.rows).find((transaction) => transaction.id === id) ?? null) : undefined;
}
const unreadBook: Reading = { done: false, stop: true, text: '没读到这一笔现在怎样，先没有往下办。再按一次接着办。' };

// ── 换一张 ──

/** 新的那一张出好了，把原来那一张标成换掉；原来那一张已经不算数的不用标。答一句附在后面的话。 */
async function retirePrior(transaction: WrittenTransaction, at: string): Promise<string> {
  if (transaction.priorLink?.kind !== 'REPLACEMENT') return '';
  const taken = new Set((transaction.parcelResults ?? []).filter((result) => result.accepted).map((result) => result.parcel));
  const prior = transaction.priorLink.transaction;
  const kept = `原来那一张（${prior}）还没标成换掉，点开它点「标成换掉了」。`;
  const old = await findTransaction(prior);
  if (old === undefined) return kept;
  const parcels = (old?.parcels ?? []).filter((row) => taken.has(row.parcelId) && stands(row)).map((row) => row.parcelId);
  if (!parcels.length) return '';
  const answer = await postMasterData<StepBody>(labelTransactionEntryEndpoints.followUp, { transaction: prior, kind: 'REPLACEMENT', reason: `换成 ${transaction.transactionId}`, occurredAt: laterOf(at, old?.head.resultObservedAt), parcels });
  return answer.kind === 'outcome' && answer.body.outcome === 'APPLIED' ? '原来那一张标成换掉了。' : kept;
}
/** 渠道的时间不能早于它提交、答复的那一刻；浏览器的钟慢一点的，照册上那一刻。 */
export const laterOf = (at: string, floor: string | undefined): string => (floor && Date.parse(floor) > Date.parse(at) ? floor : at);
/** 填的时间送什么：空着的按此刻；浏览器的钟快、填得比服务端此刻还晚的，也按此刻，服务端不收将来的。 */
export const momentOf = (value: string, at: string, floor?: string): string => laterOf(value && Date.parse(value) < Date.parse(at) ? value : at, floor);

async function finish(said: Reading, transaction: WrittenTransaction | undefined, at: string): Promise<Reading> {
  if (!transaction || !(transaction.parcelResults ?? []).some((result) => result.accepted)) return said;
  const also = await retirePrior(transaction, at);
  return also ? { ...said, text: `${said.text}${/[。！]$/.test(said.text) ? '' : '。'}${also}` } : said;
}
async function dispatch(transaction: WrittenTransaction, at: string): Promise<Reading> {
  const answer = await postMasterData<ChannelBody>(labelTransactionEntryEndpoints.channelDispatch, { transaction: transaction.transactionId });
  return finish(dispatchReading(answer, transaction), answer.kind === 'outcome' ? answer.body.transaction : undefined, at);
}

// ── 出面单 ──

/** 指定一家时拼给建立口的渠道依据，几格照择优选中以后系统自己拼的那样。 */
export interface NamedBasis {
  candidate: string;
  channelAccount: string;
  accountHolder: string;
  channelServicer: string;
  settlementCounterparty: string;
  contract: string;
  rate: string;
  responsibilityBasis: string;
}
export type Route =
  | { by: 'cheapest'; scope: string; mapping: string }
  | { by: 'ruled'; scope: string; mapping: string; candidate: string; basis: string }
  | { by: 'named'; basis: NamedBasis };
/** 这一批试过的几次：内容、当时起的号、等到答复没有。 */
export type IssueTries = Map<string, { content: string; id: string; open: boolean }[]>;
export interface IssuePlan extends Batch {
  /** 几票一起出时，这一批叫什么。 */
  name: string;
  shipmentNo: string;
  route: Route;
}
export interface IssueTools {
  tries: IssueTries;
  /** 这个渠道账号接了接口没有。 */
  connected: (account: string) => boolean;
  channelName: (channel: string) => string;
}

const establishments: Record<Route['by'], string> = {
  cheapest: labelTransactionEntryEndpoints.selectedEstablishment,
  ruled: labelTransactionEntryEndpoints.tieRuling,
  named: labelTransactionEntryEndpoints.establishment,
};
function establishmentPayload({ parcels, prior, route }: IssuePlan) {
  const { by, ...way } = route;
  return { parcels, ...way, ...(prior ? { priorTransaction: prior.transaction, priorLink: prior.link } : {}) };
}
export const exclusionLines = (candidates: readonly ChannelSelectionCandidateRecord[], channelName: (channel: string) => string) =>
  candidates.map(({ candidate, exclusion }) => `${channelName(candidate)}：${exclusionWithAdvice(exclusion) || '没说原因'}`);

const establishmentProblems = {
  ...channelProblems,
  SHIPMENT_REQUEST_NOT_VISIBLE: '这一票你办不了：它还没受理，或者它的客户不在你的数据可见范围里。',
};
/** 建立一步的答复；建成了的答出那一笔，没建成的说为什么。 */
function establishmentReading(answer: ApiResult<SelectedBody>, channelName: (channel: string) => string): { made: WrittenTransaction } | { made: null; said: Reading } {
  const inner = answer.kind === 'outcome' && answer.body.outcome === 'ESTABLISHED' ? answer.body.establishment : answer.kind === 'outcome' ? answer.body : undefined;
  if (inner?.transaction && (inner.outcome === 'APPLIED' || inner.outcome === 'ALREADY_APPLIED')) return { made: inner.transaction };
  return { made: null, said: notEstablished(answer, inner, channelName) };
}
function notEstablished(answer: ApiResult<SelectedBody>, inner: StepBody | undefined, channelName: (channel: string) => string): Reading {
  if (answer.kind === 'noAnswer' && answer.code === 'CHANNEL_SELECTION_STOPPED')
    return { done: false, text: '没比成：这个业务范围还没定从哪几家渠道里选，或者包裹没报重量、收件邮编。到「渠道怎么选」定好，或改用「指定一家」。' };
  if (answer.kind === 'noAnswer' && answer.code === 'CHANNEL_BASIS_TRANSLATION_STOPPED') return { done: false, text: channelBasisStopText(answer.reason) };
  if (answer.kind !== 'outcome') return unread(answer, establishmentProblems);
  const { decisionId = '', candidates = [] } = answer.body.selectionDecision ?? {};
  return read<StepBody>(inner ? { ...answer, body: inner } : answer, {
    SELECTION_TIED: { done: false, text: `几家一样便宜：${candidates.filter((each) => each.outcome === 'TIED').map((each) => channelName(each.candidate)).join('、')}。等人定用哪家。`, decision: decisionId },
    NO_QUALIFIED_CANDIDATE: { done: false, text: '一家都用不了，没有出面单。', lines: exclusionLines(candidates, channelName), decision: decisionId },
    RULING_WITHOUT_TIE: '现在已经分得出先后，或一家都用不了，不用再定。回到「要出面单」再出一次。',
    RULED_CANDIDATE_NOT_TIED: '刚重比了一次，你选的这家已经不在一样便宜的几家里。刷新看看。',
    PARCEL_CONTINUED_ATTEMPT_CLOSED: ({ closedParcels }) => `${listed(closedParcels) || '有的包裹'} 已经取消、有了结局或停办了，出不了面单。去掉它们再出。`,
    PRIOR_NOT_FINALIZED: '上一笔还没有结果，先在那一笔上录好结果。',
    INPUT_NOT_ACCEPTED: ({ cause }) => refusedWord(cause),
    STATE_NOT_ADMITTED: '这一笔现在做不了这一步。刷新看看。',
    REVISION_CONFLICT: raced,
  });
}

/** 表单开着的工夫，同事可能已经替这几件出好了，或正在换：手工建的那一路服务端不拦，按下去之前再看一眼。答 null 是可以出。 */
async function taken({ parcels, shipmentNo, prior }: IssuePlan): Promise<Reading | null> {
  if (prior?.link === 'REPLACEMENT') {
    const answer = await listLabelTransactions({ q: shipmentNo, pageSize: 200 });
    if (answer.kind !== 'outcome') return unreadBook;
    const rival = rivalOf(transactionsOf(answer.body.rows), prior.transaction, parcels);
    if (rival) return { done: false, over: true, transaction: rival.id, text: '已经有一笔在换了，没有再建一笔。点开它接着办。' };
    // 照作废、换掉的那一张再出，与头一次出一样，还要看它是不是还等着出。
    if (transactionsOf(answer.body.rows).some((each) => each.id === prior.transaction && each.parcels.some((row) => parcels.includes(row.parcelId) && stands(row)))) return null;
  }
  const answer = await listUnlabelledShipments({ q: shipmentNo });
  if (answer.kind !== 'outcome') return unreadBook;
  const wanting = new Set(answer.body.entries.flatMap((entry) => entry.parcels.map((parcel) => parcel.parcelId)));
  const gone = parcels.filter((parcel) => !wanting.has(parcel));
  return gone.length ? { done: false, text: `${listed(gone)} 现在不用出面单了：刚有人出过，或者取消、定了别的去向。刷新看看。` } : null;
}

/** 一批出一笔。同一份内容再按沿用同一个号；内容改过而上一次没等到答复的，先查上一次建成没有。 */
export function issueJob(plan: IssuePlan, { tries, connected, channelName }: IssueTools): ShipmentJob {
  const payload = establishmentPayload(plan);
  const content = JSON.stringify([plan.route.by, payload]);
  return {
    key: plan.key,
    name: plan.name,
    content: [plan.route.by, payload],
    run: async (at) => {
      const before = tries.get(plan.key) ?? [];
      tries.set(plan.key, before);
      for (const each of before) {
        if (!each.open || each.content === content) continue;
        const found = await findTransaction(each.id);
        if (found === undefined) return unreadBook;
        if (found) return { done: false, over: true, transaction: each.id, text: '上一次按的其实建成了，没有照现在填的再建一笔。点开它接着办。' };
        each.open = false;
      }
      // 上一次没等到答复、其实建成了的，拿原来的号再问一次就接得上；其余的每按一次都要再看一眼。
      let mine = before.find((each) => each.content === content);
      const built = mine?.open ? await findTransaction(mine.id) : null;
      if (built === undefined) return unreadBook;
      if (!built) {
        const halted = await taken(plan);
        if (halted) return halted;
      }
      if (!mine) before.push((mine = { content, id: labelTransactionId(plan.shipmentNo), open: true }));
      mine.open = true;
      const answer = await postMasterData<SelectedBody>(establishments[plan.route.by], { transaction: mine.id, ...payload });
      const reading = establishmentReading(answer, channelName);
      if (!reading.made) {
        if (!reading.said.stop) mine.open = false;
        return { ...reading.said, parcels: plan.parcels };
      }
      const transaction = reading.made;
      if (transaction.state === 'ESTABLISHED' && connected(transaction.basis?.channelAccount ?? '')) return dispatch(transaction, at);
      return finish(standingOf(transaction), transaction, at);
    },
  };
}
export const dispatchJob = ({ id, head }: LabelTransaction): ShipmentJob => ({
  key: `dispatch|${id}`,
  content: {},
  run: (at) => dispatch({ transactionId: id, state: head.transactionResult, parcels: [], basis: { channelAccount: head.channelAccount, channelServicer: head.channelServicer } }, at),
});

// ── 结果 ──

export interface ParcelResultDraft {
  parcel: string;
  accepted: boolean;
  identifier: string;
  reason: string;
}
export interface ResultDraft {
  parcels: readonly ParcelResultDraft[];
  /** 渠道给出结果的时刻；空着即按下去那一刻，还没提交过的一笔填不了。 */
  observedAt: string;
  original: string;
}
const sameResults = ({ parcelResults = [] }: WrittenTransaction, sent: readonly { parcel: string; accepted: boolean; identifier?: string; reason?: string }[]) =>
  parcelResults.length === sent.length && sent.every((one) => parcelResults.some((held) => held.parcel === one.parcel && held.accepted === one.accepted && (one.accepted ? held.identifier === one.identifier : held.reason === one.reason)));
export function resultJob({ id, head }: LabelTransaction, draft: ResultDraft): ShipmentJob {
  const accepted = draft.parcels.filter((parcel) => parcel.accepted).length;
  const parcels = draft.parcels.map(({ parcel, accepted: taken, identifier, reason }) => ({ parcel, accepted: taken, ...(taken ? { identifier: identifier.trim() } : { reason: reason.trim() }) }));
  const outcome = accepted === parcels.length ? 'SUCCEEDED' : accepted ? 'PARTIALLY_SUCCEEDED' : 'FAILED';
  return {
    key: `result|${id}`,
    name: '渠道结果',
    content: draft,
    run: async (at) => {
      let submittedAt = head.submittedAt;
      if (head.transactionResult === 'ESTABLISHED') {
        const answer = await postMasterData<StepBody>(labelTransactionEntryEndpoints.submission, { transaction: id });
        const submitted = read(answer, stepWords(''), channelProblems);
        // 上一次按时已经标过的答「做不了这一步」，看它现在走到哪再接着录；已经有结果的也往下走，由后面那一步认是不是同一份。
        const now = answer.kind === 'outcome' ? answer.body.transaction : undefined;
        if (!submitted.done && (!now || now.state === 'ESTABLISHED')) return { ...submitted, stop: true };
        submittedAt = now?.submittedAt;
      }
      const answer = await postMasterData<StepBody>(labelTransactionEntryEndpoints.channelResult, { transaction: id, outcome, observedAt: momentOf(draft.observedAt, at, submittedAt), parcels, original: draft.original.trim() });
      const done = accepted === parcels.length ? '结果录好了' : accepted ? `结果录好了：收了 ${accepted} 件，没收 ${parcels.length - accepted} 件` : '结果录好了：渠道没收。改好以后从「要出面单」里再出一次';
      // 这一步服务端不认重放：册上的结果与手上这一份一样，就是上一次按的录上了、只是没等到答复。
      const held = answer.kind === 'outcome' && answer.body.outcome === 'STATE_NOT_ADMITTED' ? answer.body.transaction : undefined;
      const said = held && sameResults(held, parcels) ? good(done) : read(answer, stepWords(done, '这一笔已经有结果了，可能刚被别人录了。刷新看看。'), channelProblems);
      // 结果没录上，后面的文件也先不传。
      return said.done ? finish(said, answer.kind === 'outcome' ? answer.body.transaction : undefined, at) : { ...said, stop: true };
    },
  };
}
export const uncertainJob = ({ id }: LabelTransaction): ShipmentJob => ({
  key: `uncertain|${id}`,
  content: {},
  run: async () => {
    const done = '标成说不清了，不会当成没收';
    const words = stepWords(done);
    const notNow = words.STATE_NOT_ADMITTED as (body: StepBody) => Said;
    return read(await postMasterData<StepBody>(labelTransactionEntryEndpoints.uncertainty, { transaction: id }), { ...words, STATE_NOT_ADMITTED: (body) => (body.transaction?.state === 'RESULT_UNCERTAIN' ? good(done) : notNow(body)) }, channelProblems);
  },
});
export const settleJob = ({ id, head }: LabelTransaction): ShipmentJob => ({
  key: `settle|${id}`,
  content: {},
  run: async (at) => {
    const answer = await postMasterData<ChannelBody>(labelTransactionEntryEndpoints.channelSettlement, { transaction: id });
    const said = read(
      answer,
      {
        RESULT_RECORDED: ({ transaction }: ChannelBody) => (transaction ? standingOf(transaction) : good('查到了，结果记在这一笔上')),
        STILL_UNCERTAIN: '渠道还是没说清，过一会儿再查，或到渠道那边核对后录结果。',
        QUERY_NOT_OFFERED_BY_CHANNEL: `${head.channelServicer} 的接口查不了，请到渠道那边核对后录结果。`,
        CHANNEL_NOT_CONFIGURED: '这个渠道账号还没接接口，请到渠道那边核对后录结果。',
        STEP_REFUSED: '这一笔已经不在等渠道说清了。刷新看看。',
      },
      channelProblems,
    );
    return finish(said, answer.kind === 'outcome' ? answer.body.transaction : undefined, at);
  },
});

// ── 文件 ──

export interface LabelFile {
  file: Blob;
  name: string;
  size: number;
  /** 这一份是哪几件的；一件的按件，几件的按批。 */
  parcels: readonly string[];
}
/** 文件名里带着哪一件的面单号或包裹号，就是哪一件的；对不上、对上两件的答空串，由人选。 */
export function fileParcel(name: string, parcels: readonly { parcel: string; numbers: readonly string[] }[]): string {
  const text = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hits = parcels.filter(({ numbers }) => numbers.some((number) => {
    const plain = number.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return plain.length >= 6 && text.includes(plain);
  }));
  return hits.length === 1 ? hits[0].parcel : '';
}
export function fileJob({ id, head }: LabelTransaction, { file, name, size, parcels }: LabelFile, role: string, observedAt: string, original: string): ShipmentJob {
  const facts = { transaction: id, role: role.trim(), format: labelDocumentFormatOf(name), granularity: parcels.length === 1 ? 'PER_PARCEL' : 'PER_BATCH', parcels, original: original.trim() };
  return {
    key: `file|${id}|${name}|${parcels.join(',')}`,
    name,
    content: { ...facts, size, observedAt },
    run: async (at) => {
      let body: string;
      let digest: string;
      try {
        body = await readFileAsBase64(file);
        digest = `sha256:${await fileDigest(file)}`;
      } catch {
        return { done: false, text: '这份文件读不出来，重新选一次。' };
      }
      // 册上只增不改，同一份再传会多记一条：上一次存上了、只是没等到答复的，看册认出来。刚标的提交也从这里读到时刻。
      const now = await findTransaction(id);
      if (now === undefined) return unreadBook;
      const kept = (parcel: string) => now?.parcels.some((row) => row.parcelId === parcel && row.labelDocuments.some((held) => held.bodyStored && held.digest === digest && held.role === facts.role));
      if (parcels.length && parcels.every(kept)) return good('文件存上了');
      return read(await postMasterData<StepBody>(labelDocumentUploadEndpoint, { ...facts, observedAt: momentOf(observedAt, at, now?.head.submittedAt ?? head.submittedAt), body }), stepWords('文件存上了'), channelProblems);
    },
  };
}

// ── 作废、退款、换掉 ──

export interface FollowUpDraft {
  parcels: readonly string[];
  reason: string;
  /** 渠道那边发生的时刻；空着即按下去那一刻。 */
  occurredAt: string;
}
const followUpDone = { CHANNEL_VOID: '作废记上了', CHANNEL_REFUND: '退款记上了', REPLACEMENT: '标成换掉了' } as const;
export type FollowUpKind = keyof typeof followUpDone;
async function followUp({ id, head }: LabelTransaction, kind: FollowUpKind, { parcels, reason, occurredAt }: FollowUpDraft, at: string): Promise<Reading> {
  const answer = await postMasterData<StepBody>(labelTransactionEntryEndpoints.followUp, { transaction: id, kind, reason: reason.trim(), occurredAt: momentOf(occurredAt, at, head.resultObservedAt), parcels });
  return read(answer, stepWords(followUpDone[kind]), channelProblems);
}
/** 一张表单按过几次：上一次看册时各件有几条，那一次送出去等到答复没有。 */
export interface FollowUpTries {
  seen: Map<string, number>;
  open: boolean;
}
export const followUpTries = (): FollowUpTries => ({ seen: new Map(), open: false });
export const followUpJob = (transaction: LabelTransaction, kind: FollowUpKind, draft: FollowUpDraft, tries: FollowUpTries): ShipmentJob => ({
  key: `${kind}|${transaction.id}`,
  content: draft,
  run: async (at) => {
    // 这一步册上也只增不改。多出来的一条：上一次没等到答复，就是那一次记上了；不然是同事刚记的，不能当成自己这一条。
    const now = await findTransaction(transaction.id);
    if (now === undefined) return unreadBook;
    const times = (of: LabelTransaction | null, parcel: string) => of?.parcels.find((row) => row.parcelId === parcel)?.followUpKinds.filter((each) => each === kind).length ?? 0;
    const more = draft.parcels.filter((parcel) => times(now, parcel) > (tries.seen.get(parcel) ?? times(transaction, parcel)));
    for (const parcel of draft.parcels) tries.seen.set(parcel, times(now, parcel));
    if (more.length && !tries.open && kind === 'CHANNEL_REFUND') return { done: false, text: `刚有人给 ${listed(more)} 记过一笔退款，你这一笔先没有记。不是同一笔钱的，再按一次照记。` };
    const parcels = draft.parcels.filter((parcel) => !more.includes(parcel));
    if (!parcels.length) return tries.open ? good(followUpDone[kind]) : { done: false, over: true, text: '刚有人已经记过了，没有再记。' };
    tries.open = true;
    const said = await followUp(transaction, kind, { ...draft, parcels }, at);
    tries.open = !!said.stop;
    return said;
  },
});

/** 由系统向渠道作废，一次一件。渠道作废了而系统没记上的，接着补记，不再调一次渠道。 */
export const channelVoidJob = (transaction: LabelTransaction, parcel: string, reason: string): ShipmentJob => ({
  key: `void|${transaction.id}|${parcel}`,
  name: parcelNoOf(parcel),
  content: reason,
  run: async (at) => {
    const answer = await postMasterData<ChannelBody>(labelTransactionEntryEndpoints.channelVoid, { transaction: transaction.id, parcel, reason: reason.trim() });
    if (answer.kind === 'noAnswer' && answer.code === 'LABEL_CHANNEL_CALL_FAILED') return { done: false, text: '渠道没有答复，不知道作废了没有。到渠道那边核对：作废了的，在这里选「已经在渠道那边作废」记一笔。' };
    if (answer.kind === 'outcome' && answer.body.outcome === 'VOIDED_AT_CHANNEL_NOT_RECORDED') {
      const kept = await followUp(transaction, 'CHANNEL_VOID', { parcels: [parcel], reason, occurredAt: '' }, at);
      return kept.done ? good('作废了') : { done: false, over: true, text: '渠道已经作废，系统没记上。不要再作废一次，选「已经在渠道那边作废」补记一笔。' };
    }
    const byHand = '请到渠道那边作废，再在这里选「已经在渠道那边作废」记一笔。';
    return read(
      answer,
      {
        VOID_RECORDED: good('作废了'),
        VOID_ALREADY_RECORDED: good('作废了'),
        VOID_REFUSED: ({ evidence }: ChannelBody) => `渠道没有作废${evidence ? `：${evidence}` : ''}。`,
        VOID_UNCERTAIN: '渠道没说清作废了没有。到渠道那边核对：作废了的，在这里选「已经在渠道那边作废」记一笔。',
        VOID_NOT_OFFERED_BY_CHANNEL: `这家渠道的接口作废不了。${byHand}`,
        CHANNEL_NOT_CONFIGURED: `这个渠道账号还没接接口。${byHand}`,
        NO_ACCEPTED_LABEL: '这一件没有面单，不用作废。',
        STEP_REFUSED: '这一笔不在了，刷新看看。',
      },
      channelProblems,
    );
  },
});

// ── 交接清单 ──

interface ManifestBody {
  outcome: string;
  manifest?: LabelManifestRow;
  cause?: string;
  missing?: string[];
  evidence?: string;
}
export interface ManifestDraft {
  channelAccount: string;
  labels: readonly { transaction: string; parcel: string }[];
  handoverDate: string;
  entryPostalCode: string;
  origin: { street: string; city: string; region: string; postalCode: string };
}
const manifestProblems = {
  MALFORMED_REQUEST: '有一格填得不对，系统没有收。核对交接日期、邮编和发件地址，再试一次。',
  SHIPMENT_REQUEST_NOT_VISIBLE: '清单上有你看不到的客户的包裹，整张都看得见才办得了。请看得见的同事来办。',
};
/** 清单走到哪了。 */
function manifestStanding(manifest: LabelManifestRow): Reading {
  if (manifest.state === 'ACCEPTED') return good(`渠道收下了，清单号 ${manifest.channelReference ?? ''}`);
  if (manifest.state === 'REJECTED') return { done: false, over: true, text: `渠道没收：${manifest.rejectionReason || '没给原因'}。上面的面单可以另做一张清单。` };
  if (manifest.state === 'ESTABLISHED') return good('清单做好了，还没提交渠道。到渠道那边出好清单，回来录结果');
  return { done: false, over: true, text: `清单${manifestPill(manifest).label}。先别再发，到渠道那边核对过，回来录结果。` };
}
async function sendManifest(manifest: LabelManifestRow): Promise<Reading> {
  const answer = await postMasterData<ManifestBody>(labelManifestEndpoints.dispatch, { manifest: manifest.manifest });
  if (answer.kind === 'noAnswer' && answer.code === 'LABEL_CHANNEL_CALL_FAILED') return manifestStanding({ ...manifest, state: 'SUBMITTED_TO_CHANNEL' });
  const halted = (text: string): Reading => ({ done: false, over: true, text });
  return read(
    answer,
    {
      RESULT_RECORDED: ({ manifest: now }: ManifestBody) => (now ? manifestStanding(now) : good('渠道答了，结果记在清单上')),
      RESULT_UNCERTAIN: ({ manifest: now }: ManifestBody) => manifestStanding({ ...(now ?? manifest), state: 'RESULT_UNCERTAIN' }),
      CHANNEL_NOT_CONFIGURED: ({ missing }: ManifestBody) => halted(`清单做好了，没有发出去：${missing?.length ? `还缺 ${missingList(missing)}` : '这个渠道账号还没接接口'}。补好以后在清单上点「发往渠道」，或到渠道那边出清单、回来录结果。`),
      MANIFEST_NOT_OFFERED_BY_CHANNEL: halted('清单做好了。这家渠道的接口出不了清单，请到渠道那边出好，回来录结果。'),
      STEP_REFUSED: ({ manifest: now }: ManifestBody) => (now && now.state !== 'ESTABLISHED' ? manifestStanding(now) : halted('这张清单现在发不出去，刷新看看。')),
    },
    manifestProblems,
  );
}
/** 清单标识沿用规则同出面单：内容没变就是同一张。 */
export function manifestJob(draft: ManifestDraft, tries: IssueTries, connected: boolean, newId: () => string): ShipmentJob {
  const content = JSON.stringify(draft);
  return {
    key: 'manifest',
    content: draft,
    run: async () => {
      const before = tries.get('manifest') ?? [];
      tries.set('manifest', before);
      let mine = before.find((each) => each.content === content);
      if (!mine) before.push((mine = { content, id: newId(), open: true }));
      const answer = await postMasterData<ManifestBody>(labelManifestEndpoints.establishment, { manifest: mine.id, ...draft });
      const made = answer.kind === 'outcome' && ['APPLIED', 'ALREADY_APPLIED'].includes(answer.body.outcome) ? answer.body.manifest : undefined;
      if (!made) return read(answer, { INPUT_NOT_ACCEPTED: ({ cause }: ManifestBody) => refusedWord(cause), WRITE_CONFLICT: raced, STATE_NOT_ADMITTED: '这张清单现在做不了这一步，刷新看看。' }, manifestProblems);
      return made.state === 'ESTABLISHED' && connected ? sendManifest(made) : manifestStanding(made);
    },
  };
}
export const manifestDispatchJob = (manifest: LabelManifestRow): ShipmentJob => ({ key: `manifest|${manifest.manifest}`, content: {}, run: () => sendManifest(manifest) });
export interface ManifestResultDraft {
  accepted: boolean;
  /** 渠道给的清单号，或没收的原因。 */
  word: string;
  observedAt: string;
  original: string;
  file: { file: Blob; name: string; size: number } | null;
}
export const manifestResultJob = (manifest: LabelManifestRow, { accepted, word, observedAt, original, file }: ManifestResultDraft): ShipmentJob => {
  const facts = { manifest: manifest.manifest, accepted, ...(accepted ? { channelReference: word.trim() } : { reason: word.trim() }), original: original.trim() };
  return {
    key: `manifest-result|${manifest.manifest}`,
    content: { ...facts, observedAt, file: file && [file.name, file.size] },
    run: async (at) => {
      let document: { format: string; body: string } | undefined;
      try {
        if (accepted && file) document = { format: labelDocumentFormatOf(file.name), body: await readFileAsBase64(file.file) };
      } catch {
        return { done: false, text: '这份文件读不出来，重新选一次。' };
      }
      const answer = await postMasterData<ManifestBody>(labelManifestEndpoints.result, { ...facts, observedAt: momentOf(observedAt, at, manifest.submittedAt), ...(document ? { document } : {}) });
      const said = good(accepted ? '清单结果录好了' : '清单结果录好了：渠道没收，上面的面单可以另做一张清单');
      return read(answer, { APPLIED: said, ALREADY_APPLIED: said, INPUT_NOT_ACCEPTED: ({ cause }: ManifestBody) => refusedWord(cause), MANIFEST_NOT_FOUND: '这张清单不在了，刷新看看。', STATE_NOT_ADMITTED: '这张清单已经有结果了，可能刚被别人录了。刷新看看。', WRITE_CONFLICT: raced }, manifestProblems);
    },
  };
};

// ── 渠道怎么选 ──

export type SourcingDraft = Omit<ChannelSelectionSourcingRecord, 'revision' | 'registeredAt' | 'registeredBy'>;
/** 一个业务范围整份换掉：登之前看一眼册上还是不是改的时候那一份，同事刚改过的不盖掉。 */
export const sourcingJob = (draft: SourcingDraft, revision: number, endpoint: string): ShipmentJob => ({
  key: `sourcing|${draft.scope}`,
  content: draft,
  run: async () => {
    const now = await listChannelSelectionSourcings();
    if (now.kind !== 'outcome') return unread(now);
    const held = now.body.rows.find((row) => row.scope === draft.scope);
    if (held && sameSourcing(held, draft)) return good('定好了，下一次出面单就照它选');
    if ((held?.revision ?? 0) !== revision) return { done: false, over: true, text: '刚才有人改过这个业务范围。关掉重新打开，照新的那一份改。' };
    return read(await postMasterData<{ outcome: string }>(endpoint, draft), { REGISTERED: good('定好了，下一次出面单就照它选') }, { MALFORMED_REQUEST: '有一格填得不对，系统没有收。核对每家的账号授权、协议和价卡都选了，再试一次。' });
  },
});
/** 两份取数说的是不是同一回事；版本留空与缺席是一样的。 */
export function sameSourcing(one: SourcingDraft, other: SourcingDraft): boolean {
  const plain = ({ scope, constraint, allowedChannels, pricingScope, candidates }: SourcingDraft) =>
    JSON.stringify([scope, constraint, [...(allowedChannels ?? [])].sort(), pricingScope, candidates.map((each) => [each.candidate, each.authorization, each.agreement, each.agreementVersion ?? '', each.buyPlan, each.buyPlanVersion ?? '']).sort()]);
  return plain(one) === plain(other);
}
export interface EndpointDraft {
  channelAccount: string;
  kind: string;
  endpoint: string;
  credentialVar: string;
  timeoutMs: number;
  settings: Record<string, string>;
}
export const endpointJob = (draft: EndpointDraft): ShipmentJob => ({
  key: 'endpoint',
  content: draft,
  run: async () =>
    read(await postMasterData<{ outcome: string }>(labelTransactionEntryEndpoints.channelEndpoint, draft), { REGISTERED: good('接好了，以后这个账号的面单由系统去买') }, { MALFORMED_REQUEST: '有一格填得不对，系统没有收。核对接口地址以 https 开头、密钥变量名是 IDP_PARCEL_LABEL_<本公司租户标识>__<名字>。' }),
});

/** 还没标成换掉的原来那几件：换单的新面单出好了，原来那一张还算数的。 */
export const stillStanding = (transaction: LabelTransaction, prior: LabelTransaction | undefined): LabelTransactionRow[] =>
  transaction.head.priorLinkKind === 'REPLACEMENT' && prior ? prior.parcels.filter((old) => stands(old) && transaction.parcels.some((row) => row.parcelId === old.parcelId && stands(row))) : [];
