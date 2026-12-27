// 网点作业页各张表单送什么、答回来怎么说。纯逻辑，不带 React。

import { postMasterData } from '../catalogue-api';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { confirmDeliveryHandover, type DeliveryHandoverConfirmationResponseBody } from './delivery-scope-api';
import { headOf, recheckable, scopeWhy, type AskedNow, type HandlingUnit } from './handling-units';
import { disposeIdentityConflict, type AssociatedUnitBody, type CoDisposedUnit, type IdentityDispositionRequest, type IdentityDispositionResponseBody } from './identity-disposition-api';
import { recheckPendingIdentity, type IdentityRecheckResponseBody } from './identity-recheck-api';
import { supplementMark, type MarkSupplementResponseBody } from './mark-supplement-api';

const over = (text: string): Reading => ({ done: false, over: true, text });
export const againText = '这次没记上，系统暂时查不到要用的资料。再按一次。';
export const notOpenedYet = '公司还没放开这一步，没有登上。请管上线的同事放开。';
const problems = {
  OUTSIDE_ADMISSION_SCOPE: notOpenedYet,
  MALFORMED_REQUEST: '有格子没填对，没有登上。核对一遍再登。',
  JUDGMENT_NOT_VISIBLE: '这件货的记录变过了。关掉重新打开，照新的来。',
  NO_ANSWER_FORMED: againText,
};
/** 一件包裹怎么叫：运单号，没读到就是包裹号。 */
export type NameOf = (parcel: string) => string;

// ── 收货 ──

/** 这一次是收下了、拒收，还是只扫了号没点验。 */
export type ReceptionClaim = 'RECEIVED' | 'REFUSED' | 'SCAN_ONLY';
/** 一件货：`id` 是表单里这一行的编号，内部标签与登记标识都从它来，断了再按还是同一笔。 */
export interface ReceptionLine {
  id: string;
  mark: string;
  /** 网点自己贴的标签；空着就替它编一个。 */
  tag: string;
}
export interface ReceptionDraft {
  node: string;
  claim: ReceptionClaim;
  deliveredBy: string;
  /** 收货单号：收下的既是点验的凭据，也是照着登的原件。 */
  slip: string;
  refusal: string;
  /** 空着就按按下去那一刻。 */
  at: string;
  scope: { kind: string; id: string } | null;
}
export const tagOf = ({ id, tag }: ReceptionLine): string => tag.trim() || `HU-${id}`;

interface ReceptionAnswer {
  outcome: string;
  association?: string;
  candidates?: string[];
}
const received = (nameOf: NameOf) => ({
  INTAKE_FORMED: (body: ReceptionAnswer) => good(body.association ? `收下了，是 ${nameOf(body.association)} 的。` : '收下了，也认出来了。'),
  PENDING_IDENTIFICATION: (body: ReceptionAnswer) => good(body.candidates?.length ? '收下了，还说不准是哪一件。' : '收下了，还认不出是谁的。'),
  INTAKE_NOT_FORMED: good('拒收记下了，货没有接进来。'),
  RECEPTION_UNDECIDED: good('只记下扫过，货还没有接进来。点验以后用同一个内部标签再登一次收下。'),
  EXISTING_RESULT: (body: ReceptionAnswer) => good(`这件货已经收过了，没有再记一次。${body.association ? `它是 ${nameOf(body.association)} 的。` : ''}`),
  SOURCE_CONFLICT: over('这一行刚才已经登过，内容和现在的不一样。先到「收到的货」里看看登成了什么。'),
});
export const receiveKey = (id: string): string => `receive/${id}`;
/** 几件一起收的，办完说各有几件认出来、几件没有；`onLanded` 把每一件落在哪一格交出去。 */
export type ReceptionLanding = 'known' | 'unknown' | 'scanned' | 'aside';
export function receptionJob(line: ReceptionLine, { node, claim, deliveredBy, slip, refusal, at, scope }: ReceptionDraft, nameOf: NameOf, onLanded: (id: string, landing: ReceptionLanding) => void = () => undefined): ShipmentJob {
  const mark = line.mark.trim();
  const request = {
    sourceId: `MANUAL-RCV-${line.id}`,
    node,
    handlingUnit: tagOf(line),
    ...(mark ? { mark } : {}),
    deliveredBy: deliveredBy.trim(),
    claim,
    ...(claim === 'RECEIVED' ? { evidenceRef: slip.trim() } : {}),
    ...(claim === 'REFUSED' ? { refusalReason: refusal.trim() } : {}),
    ...(scope ? { deliveryScopeBasis: scope } : {}),
    originalDocument: slip.trim(),
  };
  return {
    key: receiveKey(line.id),
    name: mark || tagOf(line),
    content: { ...request, at },
    run: async (pressed) => {
      const answer = await postMasterData<ReceptionAnswer>('/node-operations/manual-receptions', { ...request, occurredAt: at || pressed });
      if (answer.kind === 'outcome') onLanded(line.id, answer.body.outcome === 'RECEPTION_UNDECIDED' ? 'scanned' : answer.body.association ? 'known' : claim === 'RECEIVED' ? 'unknown' : 'aside');
      return read(answer, received(nameOf), problems);
    },
  };
}

/** 几件一起收完说的那一句。 */
export function receivedText(landings: readonly ReceptionLanding[]): string {
  const count = (landing: ReceptionLanding) => landings.filter((each) => each === landing).length;
  const [known, unknown] = [count('known'), count('unknown')];
  return `${landings.length} 件${known + unknown ? `：${[known ? `${known} 件认出来了` : '', unknown ? `${unknown} 件还没认出来是谁的` : ''].filter(Boolean).join('，')}` : ''}。`;
}
/** 一串号贴进来拆成一件一件；同一个号只留一次。 */
export const marksOf = (pasted: string): string[] => [...new Set(pasted.split(/[\s,，;；、]+/).map((mark) => mark.trim()).filter(Boolean))];
/** 要登的那几行：空行不算。拒收的货可以什么号都没有，一行都没填就是头一行那一件。 */
export function linesToLand(lines: readonly ReceptionLine[], claim: ReceptionClaim): ReceptionLine[] {
  const filled = lines.filter((line) => line.mark.trim() || line.tag.trim());
  return filled.length || claim !== 'REFUSED' ? filled : lines.slice(0, 1);
}
/** 收下与只记扫过都要有号：认货只照号认。拒收的货可以没有。 */
const needsMark = '填货上的号；条码扫不出的，照面单上印的录';
export function receptionIssues(lines: readonly ReceptionLine[], { node, claim, deliveredBy, slip, refusal }: ReceptionDraft, landed: (line: ReceptionLine) => boolean = () => false): { lines: ReadonlyMap<string, string>; node?: string; deliveredBy?: string; slip?: string; refusal?: string } {
  const wrong = new Map<string, string>();
  const filled = linesToLand(lines, claim);
  if (!filled.length && lines[0]) wrong.set(lines[0].id, needsMark);
  const seen = new Set<string>();
  for (const line of filled) {
    const { id, mark, tag } = line;
    const keys = [mark.trim() && `号 ${mark.trim()}`, tag.trim() && `标签 ${tag.trim()}`].filter(Boolean) as string[];
    if (landed(line)) wrong.delete(id);
    else if (!mark.trim() && claim !== 'REFUSED') wrong.set(id, needsMark);
    else if (keys.some((key) => seen.has(key))) wrong.set(id, '和上面一件是同一个号');
    keys.forEach((key) => seen.add(key));
  }
  return {
    lines: wrong,
    ...(node ? {} : { node: '选是哪个网点收的' }),
    ...(deliveredBy.trim() ? {} : { deliveredBy: '填谁送来的' }),
    ...(slip.trim() ? {} : { slip: '填收货单的编号' }),
    ...(claim === 'REFUSED' && !refusal.trim() ? { refusal: '填为什么拒收' } : {}),
  };
}

// ── 认是谁的 ──

const stillUnknown = (found: { candidates?: string[] } & Parameters<typeof scopeWhy>[0]) =>
  !found.candidates?.length ? '系统里还是没有用这个号的包裹。' : scopeWhy(found) ? `号码对得上，还认不了：${scopeWhy(found)}` : '号码对得上，还说不准是不是这一件。';
const identified = (nameOf: NameOf) => (body: { association?: string }) => good(body.association ? `认出来了，是 ${nameOf(body.association)} 的。` : '认出来了。');
const clashed = (body: { candidates?: string[] }) => good((body.candidates?.length ?? 0) > 1 ? `这个号对上了 ${body.candidates!.length} 件包裹，要有人指定是哪一件。` : '这个号对上的那一件还说不准，要有人指定。');
const closed = {
  IDENTITY_CONFLICT_RECORDED: over('这个号对上了不止一件，再认也认不出，要有人指定是哪一件。'),
  SOURCE_NOT_PRESERVED: over('收货时扫到的号没有留下来，没法照号再认。'),
  NOT_PENDING_IDENTIFICATION: over('这件货已经认出来了。刷新看看是哪一件。'),
};
/** 照现在的号，叫系统再找一次。 */
export function recheckJob(unit: HandlingUnit, nameOf: NameOf, onAsked: (asked: AskedNow) => void = () => undefined): ShipmentJob {
  const judgmentVersion = recheckable(unit)?.judgmentVersion ?? '';
  return {
    key: `recheck/${unit.unit}`,
    content: { judgmentVersion },
    run: async () =>
      read<IdentityRecheckResponseBody>(
        await recheckPendingIdentity({ judgmentVersion }),
        {
          INTAKE_FORMED: identified(nameOf),
          IDENTITY_CONFLICT: clashed,
          IDENTITY_NOW_CHECKED: good('查过了，系统里没有用这个号的包裹。照货上的号补录试试。'),
          STILL_UNIDENTIFIED: (body) => {
            if (body.askedNow) onAsked(body.askedNow);
            return good(stillUnknown(body.askedNow ?? body));
          },
          STILL_AMBIGUOUS: good('那张没受理完的运单还占着这个号，还是说不准。'),
          AMBIGUITY_GONE_SCOPE_UNVERIFIED: good('没有别的运单占着这个号了，还差单据说明是替谁送的。'),
          EXISTING_RESULT: over('刚才已经有人办过了。刷新看看现在怎样。'),
          ...closed,
        },
        problems,
      ),
  };
}
/** 照货上的号补录，系统马上再认一次。 */
export function supplementJob(unit: HandlingUnit, mark: string, basis: string, nameOf: NameOf): ShipmentJob {
  const request = { judgmentVersion: recheckable(unit)?.judgmentVersion ?? '', mark: mark.trim(), basis: basis.trim() };
  return {
    key: `supplement/${unit.unit}`,
    content: request,
    run: async () =>
      read<MarkSupplementResponseBody>(
        await supplementMark(request),
        {
          INTAKE_FORMED: identified(nameOf),
          IDENTITY_CONFLICT: clashed,
          STILL_PENDING_IDENTIFICATION: (body) => good(`号码记下了。${stillUnknown(body)}`),
          EXISTING_RESULT: (body) => (body.markSupplement?.mark === request.mark ? good('这个号已经补录过了，没有再记一次。') : over('刚才已经有人办过了。关掉重新打开，照新的来。')),
          SUPPLEMENT_CONFLICT: (body) => over(`刚才已经有人补录了 ${body.markSupplement?.mark ?? '别的号'}。关掉重新打开，照新的来。`),
          ...closed,
        },
        problems,
      ),
  };
}

export const noneOfThem = 'NONE';
/** 指定的那件包裹此刻认在别的货上：要一并说那几件不是它，才定得下来。 */
export interface HeldElsewhere {
  parcel: string;
  units: CoDisposedUnit[];
  /** 有一件自己还牵着别的包裹，要先单独定它。 */
  entangled: string[];
}
export function heldElsewhere(parcel: string, associated: readonly AssociatedUnitBody[]): HeldElsewhere {
  const units: CoDisposedUnit[] = [];
  const entangled: string[] = [];
  for (const { unit, currentVersions } of associated) {
    const about = new Set(currentVersions.flatMap((version) => [...(version.candidates ?? []), ...(version.association ? [version.association] : [])]));
    if (currentVersions.length && about.size === 1 && about.has(parcel)) units.push({ unit, version: currentVersions[0].judgmentVersion });
    else entangled.push(unit);
  }
  return { parcel, units, entangled };
}
/** 指定所指名的那一版：记着号码撞了的那条在前。 */
export const designatable = (unit: HandlingUnit) => unit.heads.find((head) => head.identityConflict && head.judgmentVersion) ?? unit.heads.find((head) => head.judgmentVersion);

export function designateJob(unit: HandlingUnit, choice: string, basis: string, held: HeldElsewhere | null, nameOf: NameOf, onHeld: (held: HeldElsewhere) => void): ShipmentJob {
  const together = held && held.parcel === choice ? held.units : [];
  const request: IdentityDispositionRequest = {
    unit: unit.unit,
    disposedVersion: designatable(unit)?.judgmentVersion ?? '',
    ...(choice === noneOfThem ? { result: 'NONE_OF_CANDIDATES' as const } : { result: 'DESIGNATED' as const, parcel: choice, ...(together.length ? { coDisposedUnits: together } : {}) }),
    basis: basis.trim(),
  };
  const same = (body: IdentityDispositionResponseBody) => (choice === noneOfThem ? body.disposition?.result === 'NONE_OF_CANDIDATES' : body.disposition?.parcel === choice);
  return {
    key: `designate/${unit.unit}`,
    content: request,
    run: async () =>
      read<IdentityDispositionResponseBody>(
        await disposeIdentityConflict(request),
        {
          IDENTITY_CONFLICT_DISPOSED: good(choice === noneOfThem ? '记下了，都不是。照货上的号补录，系统再认一次。' : `定好了，是 ${nameOf(choice)} 的。`),
          EXISTING_RESULT: good('刚才已经这样定过了，没有再定一次。'),
          ALREADY_DISPOSED: (body) => (same(body) ? good('刚才已经这样定过了，没有再定一次。') : over(body.disposition?.parcel ? `刚才已经有人定了，是 ${nameOf(body.disposition.parcel)} 的。` : '刚才已经有人定了，都不是。')),
          VERSION_SUPERSEDED: over('这件货的记录刚变过。关掉重新打开，照新的来。'),
          NO_IDENTITY_CONFLICT: over('这件货现在不用指定了。刷新看看现在怎样。'),
          NOT_A_CANDIDATE: '这一件不在能指定的里面。换一件。',
          ASSOCIATED_ELSEWHERE: (body) => {
            const found = heldElsewhere(choice, body.associatedUnits ?? []);
            onHeld(found);
            return found.entangled.length ? `${nameOf(choice)} 还认在另一件货上，那件货自己也没定清楚。先去定 ${found.entangled.join('、')}。` : `${nameOf(choice)} 现在认在另一件货上。看下面，确认那一件不是它，再按一次。`;
          },
        },
        problems,
      ),
  };
}

// ── 称重 ──

export interface WeighDraft {
  /** 这一次称量的编号，断了再按还是同一笔。 */
  id: string;
  weight: string;
  weightUnit: string;
  length: string;
  width: string;
  height: string;
  dimensionUnit: string;
  location: string;
  performedBy: string;
  slip: string;
  at: string;
}
export interface WeighTarget {
  kind: 'HANDLING_UNIT' | 'CONSOLIDATION_UNIT';
  id: string;
  node: string;
  /** 凭哪一次作业称的：这件货的收货，或这个袋子的开袋。 */
  basis: string;
  /** 交出去了的货、拆完了的袋子：照当时的称量单补登。 */
  late?: boolean;
}
export const weighTargetOf = (unit: HandlingUnit): WeighTarget => ({ kind: 'HANDLING_UNIT', id: unit.unit, node: unit.control.node, basis: headOf(unit)?.sourceId ?? unit.unit, late: !!unit.control.releasedAt });

const positive = (value: string) => /^\d+(\.\d+)?$/.test(value.trim()) && Number(value) > 0;
export function weighIssues(draft: WeighDraft): Partial<Record<'weight' | 'size' | 'location' | 'performedBy' | 'slip', string>> {
  const sides = [draft.length, draft.width, draft.height];
  return {
    ...(positive(draft.weight) ? {} : { weight: draft.weight.trim() ? '重量要是大于零的数' : '填毛重' }),
    ...(sides.every(positive) ? {} : { size: sides.every((side) => side.trim()) ? '三边都要是大于零的数' : '长、宽、高都要填' }),
    ...(draft.location.trim() ? {} : { location: '填在哪里称的' }),
    ...(draft.performedBy.trim() ? {} : { performedBy: '填谁称的' }),
    ...(draft.slip.trim() ? {} : { slip: '填称量单的编号' }),
  };
}
export function weighJob(target: WeighTarget, draft: WeighDraft): ShipmentJob {
  const request = {
    sourceId: `MANUAL-MEAS-${draft.id}`,
    node: target.node,
    objectKind: target.kind,
    objectId: target.id,
    location: draft.location.trim(),
    basis: target.basis,
    performedBy: draft.performedBy.trim(),
    evidenceRef: draft.slip.trim(),
    weightValue: draft.weight.trim(),
    weightUnit: draft.weightUnit,
    length: draft.length.trim(),
    width: draft.width.trim(),
    height: draft.height.trim(),
    dimensionUnit: draft.dimensionUnit,
    originalDocument: draft.slip.trim(),
  };
  return {
    key: `weigh/${target.id}`,
    content: { ...request, at: draft.at },
    run: async (pressed) =>
      read(
        await postMasterData<{ outcome: string }>('/node-operations/manual-measurements', { ...request, occurredAt: draft.at || pressed }),
        {
          MEASUREMENT_RECORDED: good(`称重记下了：${request.weightValue} ${request.weightUnit}。`),
          EXISTING_RESULT: good('这一次已经登过了，没有再记一次。'),
          SOURCE_CONFLICT: over('这一次刚才已经登过，数字和现在的不一样。关掉，到右栏里看登成了什么。'),
          NOT_ACCEPTED: '没有记下：数字要大于零，时间不能晚于现在。改好再登。',
        },
        problems,
      ),
  };
}

export interface VoidDraft {
  id: string;
  reason: string;
  performedBy: string;
  slip: string;
}
export function voidJob(target: string, draft: VoidDraft): ShipmentJob {
  const request = { sourceId: `MANUAL-VOID-${draft.id}`, targetSourceId: target, reason: draft.reason.trim(), performedBy: draft.performedBy.trim(), evidenceRef: draft.slip.trim(), originalDocument: draft.slip.trim() };
  return {
    key: `void/${target}`,
    content: request,
    run: async (pressed) =>
      read(
        await postMasterData<{ outcome: string }>('/node-operations/manual-measurement-invalidations', { ...request, occurredAt: pressed }),
        {
          INVALIDATION_RECORDED: good('照它算的运费会按还作数的那一次重算；一次都不剩的，要再称一次。'),
          EXISTING_RESULT: good('这一次已经作废过了。'),
          ALREADY_VOID: good('这一次已经作废过了。'),
          SOURCE_CONFLICT: over('刚才已经作废过，写的理由和现在的不一样。刷新看看。'),
          NOT_ACCEPTED: '没有作废：有格子没填对。核对一遍再按。',
          TARGET_MISSING: over('找不到这一次称重。刷新看看。'),
          TARGET_AT_ANOTHER_NODE: over('这一次是在别的网点称的，要那边来作废。'),
        },
        problems,
      ),
  };
}

// ── 确认送货单 ──

export interface ConfirmContext {
  customer: (account: string) => string;
  party: (party: string) => string;
  /** 送货的单位没有替这家客户送货的授权：页面摆「去登记授权」。 */
  onUnauthorized: (account: string) => void;
}
export function confirmNoteJob(note: string, account: string, party: string, basis: string, { customer, party: partyName, onUnauthorized }: ConfirmContext): ShipmentJob {
  const request = { noteId: note, customerAccount: account, deliveringParticipant: party, basis: basis.trim() };
  const unauthorized = (text: string) => () => {
    onUnauthorized(account);
    return text;
  };
  return {
    key: `confirm/${account}`,
    name: customer(account),
    content: request,
    run: async () =>
      read<DeliveryHandoverConfirmationResponseBody>(
        await confirmDeliveryHandover(request),
        {
          BINDING_CONFIRMED: (body) => good(body.scopeEstablishedAt ? '确认了。单上的客户都确认了，还没认出来的货系统会自己再认一次。' : '确认了。'),
          EXISTING_RESULT: good('已经确认过了，没有再记一次。'),
          EXISTING_CONCLUSION: (body) => (body.binding?.conclusion === 'DENIED' ? over('这家客户说不是他的，改不了。') : over('这家客户已经有结论了，没有改。刷新看看。')),
          NOT_IN_AUTHORIZED_DELIVERY_RELATIONSHIP: unauthorized(`${partyName(party)} 没有替这家客户送货的授权，没有确认。`),
          AUTHORIZED_DELIVERY_NOT_CONFIGURED: unauthorized('公司还没登过谁可以替谁送货，没有确认。'),
          HANDOVER_NOTE_STATE_MISMATCH: over('这张送货单刚变过。关掉重新打开，照新的来。'),
        },
        { ...problems, DELIVERY_HANDOVER_NOTE_NOT_VISIBLE: '找不到这张送货单，或者这家客户不在单上。刷新看看。' },
      ),
  };
}
