import { useRef, useState } from 'react';
import { BadgeCheck, CalendarClock, ClipboardCheck, FilePlus2, FileX2, PackageCheck, Scale, Undo2 } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { labelFor } from '../../vocabulary/status';
import type { May } from '../exceptions/exception-acts';
import { goodsNames } from '../exceptions/exception-words';
import { Small, useRows } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { claimRulingDecision, claimScreeningDecision } from '../operator-grants';
import { listReferenceConfigurations } from '../party/api';
import { useLoaded } from '../party/PublicationFormFields';
import { Slot } from '../party/PublicationRun';
import { MomentField, ReadAgain } from '../shipment-request/label-fields';
import { Apart, Loading, PickOne, Reading, Unseen, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick, Results, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { listClaimEntryOptions, type ClaimReceiptRecord, type ClaimReference } from '../visibility/claim-api';
import { claimCheckLabels, claimCheckScope, claimCheckText, claimMaterialLines, claimRulingLabels, inCheckOrder, needsSupplementDeadline, rulingDenies, screenProposal, undecidedReasonText } from '../visibility/claim-handling';
import { claimMaterialOptions } from '../visibility/claim-terms';
import { claimConclusionCodes } from '../visibility/case-presentation';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { useClaimWords } from '../visibility/use-claim-words';
import { FutureField, GoodsField, To } from './claim-fields';
import { entryIssues, futureIssue, need, pastIssue, wrongIn } from './claim-issues';
import { openClaimStages } from './claims-acts';
import { loadClaims, useGoods, type ClaimInHand } from './claims-books';
import { acceptJobs, concludeJobs, entryJobs, extendJob, receiptJobs, reviewJob, revokeJob, screenJob, withdrawJob, type EntryTrail, type Lost, type ScreenTrail } from './claims-run';
import { claimName, claimNote, stagePill } from './claims-words';

// 索赔这一侧的几张表单。先说后果、再按下去：定了不能改的写在按钮上面，不另弹一层来问。

type OwnForm = SheetForm & { names: TransportNames; may: May };
export interface ClaimFormProps extends OwnForm {
  ids: readonly string[];
  /** 几项里挑一项出来单独办。 */
  onOne: (id: string) => void;
}
const useJobs = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '项', domain: 'visibility', onDirty: sheet.onDirty, onDone: sheet.onDone });
export const useLost = () => useRef<Lost>(new Set()).current;
export const instantNow = () => serverNow().getTime();
const what = '这几项索赔';
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const prerequisites = '#/claim-prerequisites';

/** 办的是哪几项：索赔号、哪件货、哪家客户、走到哪了。 */
function Claims({ label, rows, names }: { label: string; rows: readonly ClaimInHand[]; names: TransportNames }) {
  const words = useClaimWords();
  const parcels = rows.map(({ claim }) => claim.target);
  const goodsName = goodsNames(parcels, useParcelNumbers(parcels));
  const now = instantNow();
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map(({ id, claim }) => (
        <li key={id} className="type-body text-idpxyz-text">
          <span className="break-all font-mono text-idpxyz-textBright">{claimName(claim)}</span>
          <Small>{[words.kind(claim.kind), goodsName(claim.target), names.customer(claim.customer), claimNote(claim, now)].filter(Boolean).join(' · ')}</Small>
        </li>
      ))}
    </ul>
  );
}
const movedOn = (rows: readonly ClaimInHand[], here: (row: ClaimInHand) => boolean) => rows.filter((row) => !here(row)).map(({ id, claim }) => ({ key: id, name: claimName(claim), why: `现在是「${stagePill('claims', claim.stage).label}」，这一步办过了` }));

// ── 登记 ──

const single = (values: readonly string[]) => (values.length === 1 ? values[0] : '');
/** 人选的还在选单里就照它；只有一种可选时直接选上。 */
const chosenIn = (value: string, values: readonly string[]) => (values.includes(value) ? value : single(values));
export function EntryForm({ onRecorded, ...sheet }: OwnForm & { onRecorded: (claims: readonly ClaimReference[]) => void }) {
  const { draft, touched, put } = useTouched(() => ({ goods: '', parcels: [] as string[], contract: '', kind: '', applicant: '', submittedAt: '', original: '' }));
  const lost = useLost();
  const trail = useRef<EntryTrail>({ recorded: [] }).current;
  const write = useJobs({ ...sheet, onDone: (said, results) => (sheet.onDone(said, results), onRecorded(trail.recorded)) }, touched.current);
  // 一件一次登记一个标识：没等到答复再按一次，答的是原来那一项。
  const entries = useRef(new Map<string, string>()).current;
  const entryOf = (parcel: string) => {
    const entry = entries.get(parcel) ?? crypto.randomUUID();
    entries.set(parcel, entry);
    return entry;
  };
  const words = useClaimWords();
  const goods = useGoods(draft.goods);
  const numberOf = useParcelNumbers(goods.parcels);
  const goodsName = goodsNames(goods.parcels, numberOf);
  const parcels = goods.parcels.length === 1 ? goods.parcels : goods.parcels.filter((parcel) => draft.parcels.includes(parcel));
  const [first] = parcels;
  const { answer, retry } = useAnswer(['visibility', 'claim-entry-options', first ?? ''], () => listClaimEntryOptions(first), { enabled: !!first });
  const options = first && answer?.kind === 'outcome' ? answer.body : null;
  const unattributed = options?.outcome === 'PARCEL_NOT_ATTRIBUTED';
  const contracts = options?.contracts ?? [];
  const contract = chosenIn(draft.contract, contracts.map((scope) => scope.contract));
  const kinds = contracts.find((scope) => scope.contract === contract)?.coveredKinds ?? [];
  const kind = chosenIn(draft.kind, kinds);
  const applicants = options?.applicantsRegistered ? (options.applicants ?? []) : null;
  const applicant = applicants ? chosenIn(draft.applicant, applicants) : draft.applicant;
  const ready = contracts.length > 0;
  const owners = new Set(parcels.flatMap((parcel) => numberOf(parcel).customerAccountId ?? []));
  const issues = {
    goods: !draft.goods.trim() ? '填是哪件货' : goods.reading ? '等这个号认出来' : !goods.parcels.length ? goods.wrong || '没有认出这个号' : unattributed ? '认不出属于哪个客户，或者你看不到这个客户' : undefined,
    parcels: goods.parcels.length > 1 && !parcels.length ? '勾上是哪几件' : owners.size > 1 ? '不是同一个客户账户的货，分开登' : undefined,
    ...(ready ? entryIssues({ ...draft, contract, kind, applicant }, instantNow()) : {}),
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  return (
    <FormFrame
      icon={FilePlus2}
      title="登记索赔"
      intro="客户来电、来信索赔的，照原件登进来，和客户自己提交的一样办"
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit={ready || !options || unattributed ? (parcels.length > 1 ? `登记 ${parcels.length} 项` : '登记') : null}
      onSubmit={() =>
        void write.write(
          wrongIn(issues) || !ready,
          entryJobs(parcels.map((parcel) => ({ entryId: entryOf(parcel), parcel, contract, kind, applicant: applicant.trim(), submittedAt: draft.submittedAt, original: draft.original.trim() })), goodsName, lost, trail),
        )
      }
      onClose={sheet.onClose}
    >
      <GoodsField value={draft.goods} goods={goods} issue={shown.goods} hint="一票几件的，写运单号再勾是哪几件；一件登一项" onChange={(goods) => edit({ goods, parcels: [] })} />
      {goods.parcels.length > 1 ? <Pick label="是哪几件" many options={goods.parcels.map((parcel) => ({ value: parcel, first: <span className="font-mono">{goodsName(parcel)}</span> }))} chosen={parcels} issue={shown.parcels} onChange={(parcels) => edit({ parcels })} /> : null}
      {!first ? null : answer && answer.kind !== 'outcome' ? (
        <ReadAgain what="这个客户能索赔什么" retry={retry} />
      ) : !options ? (
        <Reading />
      ) : unattributed ? null : !ready ? (
        <Note>
          {`${options.customer ? sheet.names.customer(options.customer) : '这个客户'}还没有登过哪份合同可以索赔什么，登进来也审不了。先到`}
          <To href={prerequisites}>索赔范围与申请人</To>定好。
        </Note>
      ) : (
        <>
          <p className="type-body text-idpxyz-text">客户：{options.customer ? sheet.names.customer(options.customer) : ''}</p>
          <PickOne label="客户合同" options={contracts.map((scope) => ({ value: scope.contract, label: scope.contract }))} value={contract} issue={shown.contract} empty="选客户合同" onChange={(contract) => edit({ contract, kind: '' })} />
          <PickOne label="索赔类型" options={kinds.map((value) => ({ value, label: words.kind(value) }))} value={kind} issue={shown.kind} empty="选索赔类型" hint="只列这份合同可以索赔的" onChange={(kind) => edit({ kind })} />
          {applicants ? (
            <PickOne label="谁提的" options={applicants.map((value) => ({ value, label: value }))} value={applicant} issue={shown.applicant} empty="选是谁提的" hint="只列这个客户的代提名单；换了人的，先到「索赔范围与申请人」更新名单" onChange={(applicant) => edit({ applicant })} />
          ) : (
            <Line label="谁提的" value={draft.applicant} issue={shown.applicant} hint="这个客户还没有登过代提名单，核资格时要有人核实这个人有权代提" onChange={(applicant) => edit({ applicant })} />
          )}
          <MomentField label="客户什么时候提的" must value={draft.submittedAt} issue={shown.submittedAt} hint="照邮件、来电记录上的时间填：有没有超期按这个时间算，不按登记的时间算" onChange={(submittedAt) => edit({ submittedAt })} />
          <Line label="客户原件" value={draft.original} issue={shown.original} hint="能证明这个时间的那一份：邮件主题、工单号或存档编号" onChange={(original) => edit({ original })} />
        </>
      )}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 核资格 ──

const screenStages: readonly string[] = ['AWAITING_SCREEN', 'AWAITING_SUPPLEMENT', 'SUPPLEMENT_OVERDUE'];
export function ScreenForm({ ids, onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  const [only] = rows ?? [];
  return !only ? (
    <Loading icon={ClipboardCheck} title="核资格" onClose={sheet.onClose}>
      {wait}
    </Loading>
  ) : ids.length === 1 ? (
    <ScreenOne {...sheet} row={only} />
  ) : (
    <ScreenMany {...sheet} rows={rows ?? []} unseen={ids.length - (rows?.length ?? 0)} onOne={onOne} />
  );
}
/** 五件事都过了的几项一起受理；要人判断、不通过的点出来单独办。 */
function ScreenMany({ rows, unseen, onOne, ...sheet }: OwnForm & { rows: readonly ClaimInHand[]; unseen: number; onOne: (id: string) => void }) {
  const lost = useLost();
  const write = useJobs(sheet, false);
  const passes = ({ claim, handling: { proposal } }: ClaimInHand) => screenStages.includes(claim.stage) && proposal?.outcome === 'CLAIM_SCREENED' && proposal.screen === 'ELIGIBLE';
  const mayScreen = sheet.may(claimScreeningDecision);
  const passed = mayScreen ? rows.filter(passes) : [];
  const rest = rows.filter((row) => !passed.includes(row));
  return (
    <FormFrame
      icon={ClipboardCheck}
      title={passed.length ? `受理 ${passed.length} 项索赔` : '核资格'}
      intro="五件事都通过的一起受理，接着认定责任"
      write={{ ...write, doing: write.doing || '正在受理…' }}
      submit={passed.length ? `受理 ${passed.length} 项` : null}
      onSubmit={() => void write.write(false, acceptJobs(passed.map(({ id, ref, claim }) => ({ key: id, ref, name: claimName(claim) })), lost))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="项" />
      <Apart
        unit="项"
        rows={rest.map(({ id, claim, handling }) => ({
          key: id,
          name: claimName(claim),
          why: screenStages.includes(claim.stage) ? screenProposal(handling.proposal, claim.stage === 'AWAITING_SUPPLEMENT').text : `现在是「${stagePill('claims', claim.stage).label}」，资格审过了`,
          one: screenStages.includes(claim.stage) ? () => onOne(id) : undefined,
        }))}
      />
      {passed.length ? <Claims label="这次受理的" rows={passed} names={sheet.names} /> : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

const extension = 'EXTEND';
function ScreenOne({ row, ...sheet }: OwnForm & { row: ClaimInHand }) {
  const { claim, handling, ref } = row;
  const words = useClaimWords(handling.related);
  const lost = useLost();
  const trail = useRef<ScreenTrail>({ ruled: new Set() }).current;
  const { draft, touched, put } = useTouched(() => ({ rulings: {} as Readonly<Record<string, { ruling: string; reason: string }>>, extendTo: '', supplementBy: '' }));
  const write = useJobs(sheet, touched.current);
  const [asked, setAsked] = useState(false);
  const checks = inCheckOrder(handling.checks ?? []);
  const mayRule = sheet.may(claimRulingDecision);
  const mayScreen = sheet.may(claimScreeningDecision);
  const here = screenStages.includes(claim.stage);
  const proposed = screenProposal(handling.proposal, claim.stage === 'AWAITING_SUPPLEMENT');
  // 有一件不通过就定了，别的不用再裁；只有裁定授予的人核不了资格，要靠裁一件才走得下去。
  const refused = here && handling.proposal?.outcome === 'CLAIM_SCREENED' && handling.proposal.screen === 'INELIGIBLE';
  const open = here && !(refused && mayScreen) ? checks.filter(({ rulings }) => rulings?.length) : [];
  // 材料不齐排在判不了的前面：先要材料也行，那几件等材料齐了再裁。
  const next = mayScreen ? proposed.action : undefined;
  const overdue = claim.stage === 'SUPPLEMENT_OVERDUE';
  const rulingOf = (dimension: string) => draft.rulings[dimension] ?? { ruling: '', reason: '' };
  const all = open.map(({ dimension }) => ({ dimension, ...rulingOf(dimension) }));
  const chosen = mayRule ? all.filter(({ ruling }) => ruling || !next) : [];
  const extending = chosen.find(({ ruling }) => ruling === extension);
  const denied = chosen.some(({ ruling }) => rulingDenies(ruling));
  // 裁成不予受理的到此为止，延期的也还不核：都轮不到问补充期限。
  // 期限跟着「核资格」那一口走，没有那种授予的给了也送不出去。
  const asksDeadline = mayScreen && !denied && !extending && (asked || needsSupplementDeadline(handling.proposal));
  const now = instantNow();
  const issues: Record<string, string | undefined> = {
    // 有一件裁成不予受理就定了，别的不用再裁；延期的只写延期。
    ...Object.fromEntries(
      chosen.flatMap(({ dimension, ruling, reason }) => {
        const skipped = (denied && !rulingDenies(ruling)) || (extending && ruling !== extension);
        return skipped ? [] : [[dimension, need(ruling, '选一种')] as const, [`${dimension}.reason`, need(reason, '写凭什么这么判断')] as const];
      }),
    ),
    extendTo: extending ? futureIssue(draft.extendTo, now, { blank: '填延到什么时候', floor: claim.supplementDeadline }) : undefined,
    supplementBy: asksDeadline ? futureIssue(draft.supplementBy, now, { blank: '给客户一个补齐的截止时间' }) : undefined,
  };
  const shown = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const rule = (dimension: string, next: Partial<{ ruling: string; reason: string }>) => edit({ rulings: { ...draft.rulings, [dimension]: { ...rulingOf(dimension), ...next } } });
  const stuck = here && !next && (open.length ? !mayRule : !!proposed.action);
  const submit = !here || stuck ? null : chosen.length ? (extending ? '延长期限' : denied || refused ? '定为不予受理' : asksDeadline ? '要客户补材料' : '记下判断，核资格') : (next ?? null);
  const send = () => {
    const rulings = extending ? [] : chosen.filter(({ ruling }) => (denied ? rulingDenies(ruling) : true)).map(({ ruling, reason }) => ({ ruling, reason: reason.trim() }));
    const input = { rulings, extend: extending ? { deadline: draft.extendTo, reason: extending.reason.trim() } : undefined, supplementBy: asksDeadline ? draft.supplementBy : undefined, screens: mayScreen };
    void write.write(wrongIn(issues), [screenJob(ref, input, { lost, trail, onDeadline: () => setAsked(true) })]);
  };
  return (
    <FormFrame icon={ClipboardCheck} title={overdue ? '补充期限过了，定怎么办' : '核资格'} intro="五件事核一遍，定能不能受理" write={{ ...write, doing: write.doing || '正在核…' }} submit={submit} onSubmit={send} onClose={sheet.onClose}>
      <Claims label="核的是哪一项" rows={[row]} names={sheet.names} />
      <ul aria-label="五件事" className="space-y-3">
        {checks.map((check) => {
          const { dimension, rulings = [] } = check;
          const name = claimCheckLabels[dimension] ?? dimension;
          const { ruling, reason } = rulingOf(dimension);
          const mine = mayRule && open.includes(check);
          const late = overdue && dimension === 'MINIMUM_MATERIALS';
          return (
            <li key={dimension} className="space-y-2">
              <div>
                <span className="flex items-start justify-between gap-3 type-body">
                  <span className="text-idpxyz-textBright">{name}</span>
                  <StatusPill code={check.outcome} scope={claimCheckScope} />
                </span>
                <Small>{claimCheckText(check, claim, words)}</Small>
              </div>
              {mine ? (
                <>
                  <Slot label="你来定" must={!next} as="div" issue={shown[dimension]}>
                    <Choice label={`${name}，你来定`} options={[...(late ? [{ value: extension, label: '再宽限几天' }] : []), ...rulings.map((value) => ({ value, label: claimRulingLabels[value] ?? value }))]} value={ruling} wrong={!!shown[dimension]} onChange={(ruling) => rule(dimension, { ruling })} />
                  </Slot>
                  {ruling ? <Line label={ruling === extension ? '为什么延期' : '凭什么这么判断'} value={reason} issue={shown[`${dimension}.reason`]} hint="会留在办理记录里，客户来问时答得出" onChange={(reason) => rule(dimension, { reason })} /> : null}
                  {ruling === extension ? <FutureField label="延到什么时候" must value={draft.extendTo} issue={shown.extendTo} hint={claim.supplementDeadline ? `原来是 ${minute(claim.supplementDeadline)}` : undefined} onChange={(extendTo) => edit({ extendTo })} /> : null}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      {asksDeadline ? <FutureField label="客户要在什么时候之前补齐" must value={draft.supplementBy} issue={shown.supplementBy} hint="规则算不出补充期限，由你给" onChange={(supplementBy) => edit({ supplementBy })} /> : null}
      {!here ? (
        <Note>{`这项索赔现在是「${stagePill('claims', claim.stage).label}」，资格审过了。`}</Note>
      ) : stuck ? (
        <Note>{open.length ? `有系统核不了的，要由有「${labelFor(claimRulingDecision)}」授予的同事来定。` : `${proposed.text}这一步要由有「${labelFor(claimScreeningDecision)}」授予的同事来办。`}</Note>
      ) : denied || refused ? (
        <Note>{denied ? '这么定，这项索赔就是不予受理，定了不能再改。' : '有一件不通过，要定为不予受理，定了不能再改。以为还有出入的，先去改名单或合同范围，再回来核。'}</Note>
      ) : (!open.length || next) && proposed.text ? (
        <p className="type-body text-idpxyz-text">{proposed.text}</p>
      ) : null}
    </FormFrame>
  );
}

// ── 材料与补充期限 ──

/** 这几张都只办一项：读到了、还在那一步的才往下填。 */
export function MaterialForm({ ids, onOne: _onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  return rows?.length ? (
    <MaterialBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={PackageCheck} title="登材料" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function MaterialBody({ row, ...sheet }: OwnForm & { row: ClaimInHand }) {
  const { claim, handling, ref } = row;
  const words = useClaimWords();
  const { terms } = useClaimTerms();
  const references = useLoaded(listReferenceConfigurations);
  const lines = claimMaterialLines(handling.checks ?? [], handling.receipts ?? []);
  const wanted = lines.filter(({ required, inHand }) => required && !inHand).map(({ material }) => material);
  const { draft, touched, put } = useTouched(() => ({ chosen: wanted.length === 1 ? wanted : [], extra: [] as readonly string[], receivedAt: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const listed = [...wanted, ...draft.extra];
  const others = claimMaterialOptions(references?.kind === 'outcome' ? references.body : null, terms).filter(({ value }) => !listed.includes(value) && !lines.some(({ material, inHand }) => material === value && inHand));
  const here = openClaimStages.includes(claim.stage);
  const issues = { chosen: draft.chosen.length ? undefined : '勾上收到了哪几样', receivedAt: pastIssue(draft.receivedAt, instantNow()) };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const left = wanted.filter((material) => !draft.chosen.includes(material));
  return (
    <FormFrame
      icon={PackageCheck}
      title="登材料"
      intro="客户交来的，勾上、写什么时候收到的"
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit={here ? (draft.chosen.length > 1 ? `登 ${draft.chosen.length} 样` : '登上') : null}
      onSubmit={() => void write.write(wrongIn(issues), receiptJobs(ref, draft.chosen.map((material) => ({ material, name: words.material(material) })), draft.receivedAt, lost))}
      onClose={sheet.onClose}
    >
      <Claims label="哪一项的材料" rows={[row]} names={sheet.names} />
      {here ? (
        <>
          {listed.length ? <Pick label="收到了哪几样" many unit="样" options={listed.map((material) => ({ value: material, first: words.material(material), second: wanted.includes(material) ? '规则要的' : '规则没有要求' }))} chosen={draft.chosen} issue={shown.chosen} onChange={(chosen) => edit({ chosen })} /> : <p className="type-body text-idpxyz-text">规则要的都收到了，或者没有要求材料。</p>}
          <PickOne
            label={listed.length ? '还收到别的' : '收到的是什么'}
            must={!listed.length}
            options={others}
            value=""
            issue={listed.length ? undefined : shown.chosen}
            empty="从选单里加一样"
            hint={
              <>
                选单里没有的，到<To href={prerequisites}>索赔范围与申请人</To>的「类型与材料」加上
              </>
            }
            onChange={(material) => (material ? edit({ extra: [...draft.extra, material], chosen: [...draft.chosen, material] }) : undefined)}
          />
          <MomentField label="什么时候收到的" value={draft.receivedAt} issue={shown.receivedAt} onChange={(receivedAt) => edit({ receivedAt })} />
          {draft.chosen.length && !left.length && wanted.length ? <Note good>登上这几样就齐了，接着重核资格。</Note> : null}
        </>
      ) : (
        <Note>{`这项索赔现在是「${stagePill('claims', claim.stage).label}」，不用再登材料。`}</Note>
      )}
      <Results results={write.results} />
    </FormFrame>
  );
}
export function RevokeForm({ claim, name, receipt, ...sheet }: SheetForm & { claim: ClaimReference; name: string; receipt: ClaimReceiptRecord }) {
  const words = useClaimWords();
  const write = useJobs(sheet, false);
  const lost = useLost();
  return (
    <FormFrame icon={FileX2} title={`撤销「${words.material(receipt.material)}」的收讫`} intro={name} write={{ ...write, doing: '正在撤…' }} submit="撤销收讫" onSubmit={() => void write.write(false, [revokeJob(claim, receipt.material, receipt.receivedAt, lost)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{`${formatInstant(receipt.receivedAt)} 收到，${words.operator(receipt.receivedBy)} 登的。`}</p>
      <Note>登错了、或者这份材料不能采信时撤销。原来的记录留着，只是不再算收到。</Note>
    </FormFrame>
  );
}
export function ExtendForm({ ids, onOne: _onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  return rows?.length ? (
    <ExtendBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={CalendarClock} title="延长补充期限" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function ExtendBody({ row, ...sheet }: OwnForm & { row: ClaimInHand }) {
  const { claim, ref } = row;
  const { draft, touched, put } = useTouched(() => ({ deadline: '', reason: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const here = claim.stage === 'AWAITING_SUPPLEMENT' || claim.stage === 'SUPPLEMENT_OVERDUE';
  const issues = { deadline: futureIssue(draft.deadline, instantNow(), { blank: '填延到什么时候', floor: claim.supplementDeadline }), reason: need(draft.reason, '写为什么延期') };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  return (
    <FormFrame icon={CalendarClock} title="延长补充期限" intro="给客户再宽限几天补材料" write={{ ...write, doing: '正在延…' }} submit={here ? '延长期限' : null} onSubmit={() => void write.write(wrongIn(issues), [extendJob(ref, draft.deadline, draft.reason.trim(), lost)])} onClose={sheet.onClose}>
      <Claims label="延的是哪一项" rows={[row]} names={sheet.names} />
      {here ? (
        <>
          <FutureField label="延到什么时候" must value={draft.deadline} issue={shown.deadline} hint={claim.supplementDeadline ? `原来是 ${minute(claim.supplementDeadline)}，会留在记录里` : undefined} onChange={(deadline) => edit({ deadline })} />
          <Line label="为什么延期" value={draft.reason} issue={shown.reason} onChange={(reason) => edit({ reason })} />
        </>
      ) : (
        <Note>这项索赔没有在等客户补材料，没有期限可延。</Note>
      )}
    </FormFrame>
  );
}

// ── 责任 ──

const Conclusion = ({ value, issue, onChange }: { value: string; issue?: string; onChange: (value: string) => void }) => (
  <Slot label="我方该不该赔" must as="div" issue={issue}>
    <Choice label="我方该不该赔" options={claimConclusionCodes.map((code) => ({ value: code as string, label: labelFor(code) }))} value={value} wrong={!!issue} onChange={onChange} />
  </Slot>
);
const basisHint = '凭哪些事实与条款得出的：签收记录、轨迹、合同的赔付条款';
export function ConcludeForm({ ids, onOne: _onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  return rows?.length ? (
    <ConcludeBody {...sheet} rows={rows} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={Scale} title="认定责任" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function ConcludeBody({ rows, unseen, ...sheet }: OwnForm & { rows: readonly ClaimInHand[]; unseen: number }) {
  const { draft, touched, put } = useTouched(() => ({ conclusion: '', basis: '', reviewBy: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const isHere = ({ claim }: ClaimInHand) => claim.stage === 'AWAITING_CONCLUSION';
  const here = rows.filter(isHere);
  // 规则算不出复核期限的，由人给一个；几项一起办时给同一个。
  const unset = here.filter(({ handling }) => !handling.review?.deadline);
  const issues = { conclusion: need(draft.conclusion, '选一种'), basis: need(draft.basis, '写凭什么'), reviewBy: unset.length ? futureIssue(draft.reviewBy, instantNow(), { blank: '给客户一个申请复核的截止时间' }) : undefined };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const several = here.length > 1;
  const derived = here.flatMap(({ handling }) => handling.review?.deadline ?? []);
  const pays = draft.conclusion === 'FULLY_ESTABLISHED' || draft.conclusion === 'PARTIALLY_ESTABLISHED';
  return (
    <FormFrame
      icon={Scale}
      title={several ? `认定 ${here.length} 项的责任` : '认定责任'}
      intro="受理了，定我方该不该赔"
      write={{ ...write, doing: write.doing || '正在记…' }}
      submit={here.length ? '记下责任结论' : null}
      onSubmit={() => void write.write(wrongIn(issues), concludeJobs(here.map(({ id, ref, claim, handling }) => ({ key: id, ref, name: claimName(claim), reviewBy: handling.review?.deadline ? undefined : draft.reviewBy })), { conclusion: draft.conclusion, basis: draft.basis.trim() }, lost))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="项" />
      <Apart unit="项" rows={movedOn(rows, isHere)} />
      {here.length ? (
        <>
          <Claims label="这次认定的" rows={here} names={sheet.names} />
          <Conclusion value={draft.conclusion} issue={shown.conclusion} onChange={(conclusion) => edit({ conclusion })} />
          <Words label="凭什么" value={draft.basis} issue={shown.basis} hint={several ? `${basisHint}。这几项写一样的` : basisHint} onChange={(basis) => edit({ basis })} />
          {unset.length ? <FutureField label="客户可在什么时候之前申请复核" must value={draft.reviewBy} issue={shown.reviewBy} hint={undecidedReasonText(unset[0].handling.review?.reason)} onChange={(reviewBy) => edit({ reviewBy })} /> : null}
          {derived.length ? <p className="type-body text-idpxyz-text">{derived.length === 1 ? `按客户服务规则，客户可在 ${minute(derived[0])} 前申请复核。` : '各项的复核期限按各自的客户服务规则算。'}</p> : null}
          <Note>{`记下之后要改，只能在复核期内复核。${pays ? '接着核定赔多少。' : ''}`}</Note>
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
export function ReviewForm({ ids, onOne: _onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  return rows?.length ? (
    <ReviewBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={BadgeCheck} title="复核" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function ReviewBody({ row, ...sheet }: OwnForm & { row: ClaimInHand }) {
  const { claim, ref } = row;
  const { draft, touched, put } = useTouched(() => ({ conclusion: '', basis: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const open = !!claim.conclusion && !!claim.reviewBy && Date.parse(claim.reviewBy) > instantNow();
  const issues = { conclusion: need(draft.conclusion, '选复核后的结论'), basis: need(draft.basis, '写凭什么') };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const upheld = draft.conclusion === claim.conclusion;
  return (
    <FormFrame icon={BadgeCheck} title="复核" intro="客户不服结论、在期限内申请复核的" write={{ ...write, doing: '正在记…' }} submit={open ? (draft.conclusion && upheld ? '维持原结论' : '记下复核结果') : null} onSubmit={() => void write.write(wrongIn(issues), [reviewJob(ref, { conclusion: draft.conclusion, basis: draft.basis.trim() }, lost)])} onClose={sheet.onClose}>
      <Claims label="复核的是哪一项" rows={[row]} names={sheet.names} />
      {open ? (
        <>
          <p className="type-body text-idpxyz-text">{`原来的结论：${labelFor(claim.conclusion ?? '')}`}</p>
          <Conclusion value={draft.conclusion} issue={shown.conclusion} onChange={(conclusion) => edit({ conclusion })} />
          <Words label="凭什么" value={draft.basis} issue={shown.basis} hint={basisHint} onChange={(basis) => edit({ basis })} />
          {!draft.conclusion ? null : upheld ? <p className="type-body text-idpxyz-text">和原来的一样，就是维持原结论，也会记下这次复核。</p> : <Note>{`结论会改掉，原来的留在记录里。${claim.compensation ? '赔付要照新的结论重新核定。' : ''}`}</Note>}
        </>
      ) : (
        <Note>{claim.reviewBy ? `复核期到 ${minute(claim.reviewBy)} 为止，已经过了，结论不能再改。` : '这项索赔还没有责任结论，没有可复核的。'}</Note>
      )}
    </FormFrame>
  );
}

// ── 撤回 ──

export function WithdrawForm({ ids, onOne: _onOne, ...sheet }: ClaimFormProps) {
  const { rows, wait } = useRows(ids, loadClaims, what);
  return rows?.length ? (
    <WithdrawBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={Undo2} title="替客户撤回" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function WithdrawBody({ row, ...sheet }: OwnForm & { row: ClaimInHand }) {
  const { claim, ref } = row;
  const { draft, touched, put } = useTouched(() => ({ original: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const here = openClaimStages.includes(claim.stage);
  const issues = { original: need(draft.original, '填客户原件的编号') };
  return (
    <FormFrame icon={Undo2} title="替客户撤回" intro="客户说不索赔了，照原件记" write={{ ...write, doing: '正在撤…' }} submit={here ? '撤回索赔' : null} onSubmit={() => void write.write(wrongIn(issues), [withdrawJob(ref, draft.original.trim(), lost)])} onClose={sheet.onClose}>
      <Claims label="撤的是哪一项" rows={[row]} names={sheet.names} />
      {here ? (
        <>
          <Line label="客户原件" value={draft.original} issue={write.tried ? issues.original : undefined} hint="客户要求撤回的那一份：邮件主题、工单号或存档编号" onChange={(original) => (write.edited(), put({ original }))} />
          <Note>撤回之后不再往下办，也不能恢复；客户又要索赔的，另外登记一项。</Note>
        </>
      ) : (
        <Note>{`这项索赔现在是「${stagePill('claims', claim.stage).label}」，撤不了了。`}</Note>
      )}
    </FormFrame>
  );
}
