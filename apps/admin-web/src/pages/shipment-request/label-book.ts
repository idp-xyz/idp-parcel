// 面单页摆的是什么：几行「交易 × 包裹」收成一笔，这一笔走到哪、轮到谁，还没出面单的那一票为什么还没出。纯逻辑，不带 React。

import type { StatusTone } from '../../vocabulary/status';
import type { LabelManifestRow, LabelTransactionRow, UnlabelledParcelRow, UnlabelledShipmentRow } from './api';

export const labelOperation = 'LABEL_TRANSACTION_OPERATION';
export const labelResultEntry = 'LABEL_CHANNEL_RESULT_ENTRY';
export const labelTieRuling = 'LABEL_CHANNEL_TIE_RULING';
export const labelEndpointRegistration = 'LABEL_CHANNEL_ENDPOINT_REGISTRATION';
export const labelSourcingRegistration = 'CHANNEL_SELECTION_SOURCING_REGISTRATION';

/** 一笔面单交易：读口按件摊开，这里收回一笔。 */
export interface LabelTransaction {
  id: string;
  /** 各件共有的那些格取头一件的。 */
  head: LabelTransactionRow;
  parcels: readonly LabelTransactionRow[];
}
export function transactionsOf(rows: readonly LabelTransactionRow[]): LabelTransaction[] {
  const by = new Map<string, LabelTransactionRow[]>();
  for (const row of rows) by.set(row.transactionId, [...(by.get(row.transactionId) ?? []), row]);
  return [...by].map(([id, parcels]) => ({ id, head: parcels[0], parcels }));
}

export interface Pill {
  label: string;
  tone: StatusTone;
}
/** 渠道收了、后来没作废也没换掉的：这一张还算数。 */
export const stands = (row: Pick<LabelTransactionRow, 'parcelAccepted' | 'followUpKinds'>) => row.parcelAccepted && !row.followUpKinds.some((kind) => kind === 'CHANNEL_VOID' || kind === 'REPLACEMENT');

/** 换得了一张的：这一张算数，货也还没有结局、没停办。 */
export const renewable = (row: Pick<LabelTransactionRow, 'parcelAccepted' | 'followUpKinds' | 'continuedAttemptOpen'>) => stands(row) && row.continuedAttemptOpen;

/** 换 `prior` 这几件时，已经有的另一笔：还在等结果，或已经出好、还算数的。 */
export const rivalOf = (transactions: readonly LabelTransaction[], prior: string, parcels: readonly string[]): LabelTransaction | undefined =>
  transactions.find((each) => each.id !== prior && each.parcels.some((row) => parcels.includes(row.parcelId) && (awaitsResult(each) || stands(row))));

/** 一件的结果。没回来的不能写成没收。 */
export function parcelPill(row: Pick<LabelTransactionRow, 'hasParcelResult' | 'parcelAccepted' | 'followUpKinds'>): Pill {
  if (!row.hasParcelResult) return { label: '还没结果', tone: 'warn' };
  if (!row.parcelAccepted) return { label: '渠道没收', tone: 'bad' };
  if (row.followUpKinds.includes('CHANNEL_VOID')) return { label: '作废了', tone: 'muted' };
  if (row.followUpKinds.includes('REPLACEMENT')) return { label: '换掉了', tone: 'muted' };
  return { label: '出好了', tone: 'good' };
}

/** 一笔走到哪。结果出来以后照各件现在的样子说：全作废了的不再写「出好了」。 */
export function transactionPill({ head, parcels }: LabelTransaction): Pill {
  switch (head.transactionResult) {
    case 'ESTABLISHED':
      return { label: '还没提交', tone: 'warn' };
    case 'SUBMITTED_TO_CHANNEL':
      return { label: '等渠道答复', tone: 'warn' };
    case 'RESULT_UNCERTAIN':
      return { label: '说不清收没收', tone: 'warn' };
    default: {
      const good = parcels.filter(stands).length;
      if (good === parcels.length) return { label: '出好了', tone: 'good' };
      if (good) return { label: `出好了 ${good} 件，共 ${parcels.length} 件`, tone: 'info' };
      const words = new Set(parcels.map((row) => parcelPill(row).label));
      return words.size === 1 ? parcelPill(parcels[0]) : { label: '没有一张算数', tone: 'muted' };
    }
  }
}
export const awaitsResult = ({ head }: Pick<LabelTransaction, 'head'>) => !head.finalized;
/** 从什么时候起在等。 */
export const awaitingSince = ({ head }: Pick<LabelTransaction, 'head'>) => head.submittedAt ?? head.establishedAt;

// ── 这一笔下一步 ──

export type LabelStep = 'dispatch' | 'result' | 'settle' | 'uncertain' | 'void' | 'refund' | 'replace' | 'upload' | 'supersede';
export interface LabelAction {
  step: LabelStep;
  label: string;
  title: string;
  /** 办这一步要的授予；两种都要的都列出来。 */
  needs: readonly string[];
}
const actions: Record<LabelStep, Omit<LabelAction, 'step'>> = {
  dispatch: { label: '发往渠道', title: '由系统向渠道买这几件的面单', needs: [labelOperation] },
  result: { label: '录结果', title: '照渠道给的回执录面单号，或记下没收', needs: [labelResultEntry] },
  settle: { label: '向渠道查一次', title: '问渠道原来那一次收了没有', needs: [labelOperation] },
  uncertain: { label: '标成说不清', title: '渠道没说收没收：标上以后不会当成没收', needs: [labelOperation] },
  void: { label: '作废', title: '这一张不用了', needs: [labelOperation] },
  refund: { label: '记退款', title: '渠道把钱退回来了，记一笔', needs: [labelOperation] },
  replace: { label: '换一张', title: '另出一张，把原来这一张换掉', needs: [labelOperation] },
  upload: { label: '传面单文件', title: '把渠道给的面单文件存上来，以后在这里打开、打印', needs: [labelResultEntry] },
  supersede: { label: '标成换掉了', title: '新的一张已经出好，原来这一张不再算数', needs: [labelOperation] },
};

/** 这一笔此刻能做的，头一样是行尾那一枚。`connected` 是这个渠道账号接了接口。 */
export function labelActions(transaction: LabelTransaction, connected: boolean): LabelAction[] {
  const { head, parcels } = transaction;
  const steps: LabelStep[] = [];
  if (head.transactionResult === 'ESTABLISHED') steps.push(...((connected ? ['dispatch', 'result'] : ['result']) as LabelStep[]));
  else if (head.transactionResult === 'SUBMITTED_TO_CHANNEL') steps.push('result', 'uncertain');
  else if (head.transactionResult === 'RESULT_UNCERTAIN') steps.push('result', ...((connected ? ['settle'] : []) as LabelStep[]));
  else {
    // 旧后端说不出是哪一票：没有运单资料就出不了新的一张。
    if (parcels.some(stands)) steps.push('upload', ...((head.shipmentRequestId && parcels.some(renewable) ? ['replace'] : []) as LabelStep[]), 'void');
    if (parcels.some((row) => row.parcelAccepted)) steps.push('refund');
  }
  // 还没提交过的录结果，要先替人标成已经提交：两种授予都得有。
  return steps.map((step) => ({ step, ...actions[step], ...(step === 'result' && head.transactionResult === 'ESTABLISHED' ? { needs: [labelResultEntry, labelOperation] } : {}) }));
}
export const mayStep = (action: LabelAction, may: (decision: string) => boolean) => action.needs.every(may);

/** 右栏里开着的那张表单。 */
export type LabelForm =
  | { kind: 'issue'; shipments: readonly string[]; /** 从表上过来的带着那几行，不再逐票去问还要出哪几件。 */ rows?: readonly UnlabelledShipmentRow[]; /** 换的是哪一笔上的面单。 */ replaces?: LabelTransaction }
  | { kind: 'rule'; decision: string; /** 从出面单过来的，还是那时勾的几件。 */ parcels?: readonly string[] }
  | { kind: Exclude<LabelStep, 'replace'>; transaction: LabelTransaction }
  | { kind: 'manifest'; account?: string }
  | { kind: 'manifest-dispatch' | 'manifest-result'; manifest: LabelManifestRow }
  | { kind: 'sourcing'; /** 空着的由人选给哪个业务范围定。 */ scope: string; /** 一打开就落在这一家上；空串是再加一家。 */ candidate?: string }
  | { kind: 'endpoint'; account: string };
/** 右栏里看的那一样。 */
export interface LabelPicked {
  kind: 'transaction' | 'shipment' | 'decision' | 'manifest' | 'scope' | 'route';
  /** 一家渠道写成「业务范围|渠道」。 */
  id: string;
}
export const formOf = (action: LabelAction, transaction: LabelTransaction): LabelForm =>
  action.step === 'replace' ? { kind: 'issue', shipments: transaction.head.shipmentRequestId ? [transaction.head.shipmentRequestId] : [], replaces: transaction } : { kind: action.step, transaction };

// ── 还没出面单的 ──

export type WhyKind = 'tied' | 'none' | 'stuck' | 'refused' | 'gone' | 'never';
export interface Why {
  kind: WhyKind;
  text: string;
}
/** 这一件为什么还没有面单：最近的一次说了算，比价在前、出单在后的看出单那一次。 */
export function whyUnlabelled({ lastTransaction: made, lastSelection: chosen }: UnlabelledParcelRow): Why {
  if (chosen && (!made || Date.parse(chosen.decidedAt) > Date.parse(made.establishedAt))) {
    if (chosen.conclusion === 'TIED') return { kind: 'tied', text: '几家一样便宜，等人定用哪家' };
    if (chosen.conclusion === 'NONE_QUALIFIED') return { kind: 'none', text: '上次比价，一家都用不了' };
    return { kind: 'stuck', text: '选出了渠道，面单没建成' };
  }
  if (!made) return { kind: 'never', text: '还没出过' };
  if (!made.parcelAccepted) return { kind: 'refused', text: `渠道没收：${made.parcelResultReason || '没给原因'}` };
  return { kind: 'gone', text: made.followUpKinds.includes('CHANNEL_VOID') ? '上一张作废了' : '上一张换掉了' };
}
export interface ShipmentWhy extends Why {
  /** 说的是这几件。 */
  parcels: readonly UnlabelledParcelRow[];
}
const weight: Record<WhyKind, number> = { tied: 0, none: 1, stuck: 2, refused: 3, gone: 4, never: 5 };
/** 一票里各件的缘故合起来说，要人先动手的在前。 */
export function whysOf(shipment: Pick<UnlabelledShipmentRow, 'parcels'>): ShipmentWhy[] {
  const by = new Map<string, ShipmentWhy>();
  for (const parcel of shipment.parcels) {
    const why = whyUnlabelled(parcel);
    const known = by.get(why.text);
    by.set(why.text, known ? { ...known, parcels: [...known.parcels, parcel] } : { ...why, parcels: [parcel] });
  }
  return [...by.values()].sort((left, right) => weight[left.kind] - weight[right.kind]);
}
export function whyText(shipment: Pick<UnlabelledShipmentRow, 'parcels'>): string {
  const whys = whysOf(shipment);
  return whys.length === 1 ? whys[0].text : whys.map(({ text, parcels }) => `${parcels.length} 件${text}`).join('；');
}
/** 客户要停、还没定去向的几件：能出，但先看一眼。 */
export const stoppingOf = (shipment: Pick<UnlabelledShipmentRow, 'parcels'>) => shipment.parcels.filter((parcel) => parcel.stopRequestedAt);
export const tiedDecisionOf = (shipment: Pick<UnlabelledShipmentRow, 'parcels'>): string => whysOf(shipment).find((why) => why.kind === 'tied')?.parcels[0].lastSelection?.decisionId ?? '';

// ── 分成几笔出 ──

export interface Measured {
  parcelId: string;
  declaredWeightValue?: string;
  declaredWeightUnit?: string;
  dimensions?: { length: string; width: string; height: string; unit: string };
}
export interface Batch {
  key: string;
  parcels: string[];
  /** 照着哪一笔再出：没收的叫重试，作废、换掉的叫替代。 */
  prior?: { transaction: string; link: 'RETRY' | 'REPLACEMENT' };
}
const size = ({ declaredWeightValue, declaredWeightUnit, dimensions }: Measured) => [declaredWeightValue, declaredWeightUnit, dimensions && [dimensions.length, dimensions.width, dimensions.height, dimensions.unit]].flat().join('|');
/** 一笔里比价只看头一件：重量尺寸一样、又是照同一笔再出的，才归在一起。 */
export function batchesOf(parcels: readonly string[], measured: readonly Measured[], unlabelled: readonly UnlabelledParcelRow[]): Batch[] {
  const by = new Map<string, Batch>();
  for (const parcelId of parcels) {
    const own = measured.find((parcel) => parcel.parcelId === parcelId);
    const last = unlabelled.find((parcel) => parcel.parcelId === parcelId)?.lastTransaction;
    const prior: Batch['prior'] = last ? { transaction: last.transactionId, link: last.parcelAccepted ? 'REPLACEMENT' : 'RETRY' } : undefined;
    // 没读到重量尺寸的各归各的：拿它替别的件比价，会比错。
    const key = [own ? size(own) : parcelId, prior?.transaction ?? '', prior?.link ?? ''].join('#');
    const batch = by.get(key) ?? { key, parcels: [], prior };
    batch.parcels.push(parcelId);
    by.set(key, batch);
  }
  return [...by.values()];
}

/** 面单交易的号照运单号起，读的人一眼认得是哪一票的；同一票再出一张另有几位。 */
export function labelTransactionId(shipmentNo: string, random: () => number = Math.random): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `LT-${shipmentNo.replace(/[^A-Za-z0-9-]/g, '')}-${Array.from({ length: 5 }, () => letters[Math.floor(random() * letters.length)]).join('')}`;
}

// ── 交接清单 ──

export function manifestPill({ state }: Pick<LabelManifestRow, 'state'>): Pill {
  switch (state) {
    case 'ESTABLISHED':
      return { label: '还没提交', tone: 'warn' };
    case 'SUBMITTED_TO_CHANNEL':
      return { label: '等渠道答复', tone: 'warn' };
    case 'RESULT_UNCERTAIN':
      return { label: '说不清收没收', tone: 'warn' };
    case 'ACCEPTED':
      return { label: '渠道收下了', tone: 'good' };
    case 'REJECTED':
      return { label: '渠道没收', tone: 'bad' };
    default:
      return { label: state, tone: 'muted' };
  }
}
export const manifestOpen = ({ state }: Pick<LabelManifestRow, 'state'>) => state !== 'ACCEPTED' && state !== 'REJECTED';
/** 一张还没有结果的清单，此刻能做的：接了接口的发往渠道，照回执录结果。 */
export const manifestActions = (manifest: LabelManifestRow, connected: boolean, may: (decision: string) => boolean): { label: string; title: string; form: LabelForm }[] =>
  !manifestOpen(manifest)
    ? []
    : [
        ...(manifest.state === 'ESTABLISHED' && connected && may(labelOperation) ? [{ label: '发往渠道', title: '由系统把清单交给渠道', form: { kind: 'manifest-dispatch', manifest } as const }] : []),
        ...(may(labelResultEntry) ? [{ label: '录结果', title: '照渠道的回执录清单号，或记下没收', form: { kind: 'manifest-result', manifest } as const }] : []),
      ];
