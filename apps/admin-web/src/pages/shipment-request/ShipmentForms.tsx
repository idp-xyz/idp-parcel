import { useState, type ReactNode } from 'react';
import { BadgeCheck, Banknote, CircleX, ClipboardCheck, GitCompareArrows, Milestone, PackageCheck, PackageX, RotateCw, Undo2 } from 'lucide-react';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { labelFor } from '../../vocabulary/status';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { useNodeNames } from '../network/use-place-names';
import { placeLabel } from '../network/place-names';
import { FormFrame } from '../network/network-fields';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { inputClass } from '../party/party-workspace-parts';
import { Slot } from '../party/PublicationRun';
import {
  findAcceptanceReviewCase,
  findPostIntakeDispositionChain,
  findPostIntakeManualItemsOfParcel,
  type AuthorizedDispositionChoice,
  type AuthorizedDispositionQueueEntry,
  type CancellationOrderConflictRow,
  type CancellationOrderDecision,
  type ControlReleaseRefusalAction,
  type ControlReleaseRefusalRow,
  type ManualItemOutcome,
  type PostIntakeCompletionOutcomeKind,
  type PostIntakeDirection,
  type PostIntakeDispositionChainEntry,
  type PostIntakeDispositionChainResponseBody,
  type PostIntakeDispositionRequestRow,
  type PostIntakeManualItemRow,
  type ShipmentRequestDetail,
  type ShipmentRequestSummary,
} from './api';
import { restrictedItemText } from './financial-control';
import { emptyInstruction, originalHint } from './on-behalf';
import { chainEntryLineOf, completionLabel, completionLineOf, completionOptionsOf, directionLabel, directionOptions, itemResultLineOf, manualItemKeyOf, manualNodeBlockedReason, manualNodeChoiceOf, originLabel, requestKeyOf, whereaboutsText } from './post-intake-disposition';
import { recordedJudgmentsBlock } from './recorded-judgments';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import {
  cancelJobs,
  completeJob,
  conflictJob,
  directionHints,
  directionJobs,
  dispositionWords,
  itemJob,
  redirectJob,
  rejectJob,
  releaseJob,
  releaseWords,
  rerunJob,
  restrictedJob,
  reviewedJob,
  withdrawJob,
} from './shipment-draft';
import { Line, Note, Pick, Results, Words, useShipmentWrite, type SheetForm } from './shipment-fields';
import { customerDisplayOf } from './shipment-request-list';
import { boundaryWord, dutyText, type ShipmentForm } from './shipment-tasks';
import { stalledCauseText, type StalledAcceptanceEntry } from './stalled-acceptance';
import { SupplementForm } from './SupplementForm';
import { useCustomerNames } from './use-customer-names';
import { useDutyNames } from './use-duty-names';
import { useParcelNo } from './use-parcel-no';
import { useShipmentDetail } from './use-shipment-detail';

// 运单页的登记表单，一件事一张，都摆在右栏里。送什么、怎么说在 shipment-draft.ts；这里只管填。

/** 说的是哪一票：运单号、客户、几件。 */
function useShipmentLine(row: Pick<ShipmentRequestSummary, 'shipmentRequestId' | 'documentNumber' | 'customerAccountId'> & { declaredParcelCount?: number }): string {
  const names = useCustomerNames();
  return [shipmentDisplayNoOf(row), customerDisplayOf(row, names).text, row.declaredParcelCount ? `${row.declaredParcelCount} 件` : ''].filter(Boolean).join(' · ');
}

function ReviewedForm({ row, ...sheet }: SheetForm & { row: ShipmentRequestSummary }) {
  const [reason, setReason] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: reason.trim() !== '' });
  const asked = useAnswer(['shipment-request', 'review-case', row.shipmentRequestId], () => findAcceptanceReviewCase(row.shipmentRequestId)).answer;
  const issue = reason.trim() ? '' : '写一句看了什么、凭什么放心';
  return (
    <FormFrame icon={ClipboardCheck} title="看过了" intro={useShipmentLine(row)} write={write} submit="记下看过了" onClose={sheet.onClose} onSubmit={() => void write.write(!!issue, [reviewedJob(row, reason)])}>
      <p className="type-body text-idpxyz-breadcrumb">记下以后，系统接着判断能不能受理；看过了不等于受理。</p>
      <Words label="看了什么" value={reason} issue={write.tried ? issue : ''} placeholder="如：对过发票和申报品名，金额一致" onChange={setReason} />
      {asked?.kind === 'outcome' ? (
        <Slot label="系统已经判了什么" as="div">
          {recordedJudgmentsBlock(asked.body.recordedJudgments)}
        </Slot>
      ) : asked ? (
        <Note>系统已经判了什么，这次没有读到。</Note>
      ) : null}
    </FormFrame>
  );
}

function RejectForm({ row, ...sheet }: SheetForm & { row: ShipmentRequestSummary }) {
  const [reason, setReason] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: reason.trim() !== '' });
  const issue = reason.trim() ? '' : '写清为什么拒绝';
  return (
    <FormFrame icon={CircleX} title="拒绝这一票" intro={useShipmentLine(row)} write={write} submit="拒绝" onClose={sheet.onClose} onSubmit={() => void write.write(!!issue, [rejectJob(row, reason)])}>
      <Note>拒绝马上生效，撤不回来，之后不会再变成受理。</Note>
      <Words label="为什么拒绝" value={reason} issue={write.tried ? issue : ''} placeholder="如：品名属于不收的货" onChange={setReason} />
    </FormFrame>
  );
}

const choices: readonly { value: AuthorizedDispositionChoice; second: string }[] = [
  { value: 'CUSTOMER_SUPPLEMENT', second: '系统先停下。钱到账或资料改好以后，在「补充资料」里请它重新判断；光充值、还款，它不会自己重判' },
  { value: 'REJECT', second: '马上生效，撤不回来' },
];
function RestrictedForm({ row, ...sheet }: SheetForm & { row: AuthorizedDispositionQueueEntry }) {
  const [choice, setChoice] = useState<AuthorizedDispositionChoice | ''>('');
  const [reason, setReason] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: !!choice || reason.trim() !== '' });
  const missing = reason.trim() ? '' : '写清凭什么这样定';
  return (
    <FormFrame
      icon={Banknote}
      title="付款检查没过，定去向"
      intro={useShipmentLine(row)}
      write={write}
      submit={choice === 'REJECT' ? '拒绝' : '登记'}
      onClose={sheet.onClose}
      onSubmit={() => void write.write(!choice || !!missing, choice ? [restrictedJob(row, choice, reason)] : [])}
    >
      {row.restrictedItems.length ? (
        <ul aria-label="没过的检查" className="space-y-1 type-body text-idpxyz-text">
          {row.restrictedItems.map((item) => (
            <li key={`${item.kind}#${item.order}`}>{restrictedItemText(item)}</li>
          ))}
        </ul>
      ) : (
        <Note>停在等人定去向，却没有一项没过的检查。数据不对，先请管理员核对。</Note>
      )}
      <Pick
        label="怎么办"
        options={choices.map(({ value, second }) => ({ value, first: dispositionWords[value], second }))}
        chosen={choice ? [choice] : []}
        issue={write.tried && !choice ? '选一种' : ''}
        onChange={([next]) => setChoice(next as AuthorizedDispositionChoice)}
      />
      <Words label="凭什么" value={reason} issue={write.tried ? missing : ''} placeholder="如：已和客户确认，今天补款" onChange={setReason} />
      <p className="type-body text-idpxyz-breadcrumb">没过的检查不能在这里放行。</p>
    </FormFrame>
  );
}

function RerunForm({ row, ...sheet }: SheetForm & { row: StalledAcceptanceEntry }) {
  const [reason, setReason] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: reason.trim() !== '' });
  const issue = reason.trim() ? '' : '写一句为什么现在重跑';
  return (
    <FormFrame icon={RotateCw} title="重新受理" intro={useShipmentLine(row)} write={write} submit="重新受理" onClose={sheet.onClose} onSubmit={() => void write.write(!!issue, [rerunJob(row, reason)])}>
      <Slot label="上次停在" as="div">
        <span className="type-body text-idpxyz-text">{stalledCauseText(row)}</span>
      </Slot>
      <p className="type-body text-idpxyz-breadcrumb">缺的东西补上了再点。不点也行，系统每十分钟自动再试一次。</p>
      <Words label="为什么现在重跑" value={reason} issue={write.tried ? issue : ''} placeholder="如：网点资料已经补登" onChange={setReason} />
    </FormFrame>
  );
}

function ReleaseForm({ row, ...sheet }: SheetForm & { row: ControlReleaseRefusalRow }) {
  const names = useDutyNames();
  const [action, setAction] = useState<ControlReleaseRefusalAction | ''>(row.scopeRecorded ? '' : 'MARK_HANDLED');
  const [basis, setBasis] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: (row.scopeRecorded && !!action) || basis.trim() !== '' });
  const missing = basis.trim() ? '' : '写清核对了什么、凭什么';
  return (
    <FormFrame
      icon={Banknote}
      title="占着的钱没放掉"
      intro={useShipmentLine(row)}
      write={write}
      submit={action === 'RELEASE_AT_SETTLEMENT' ? '放掉' : '登记'}
      onClose={sheet.onClose}
      onSubmit={() => void write.write(!action || !!missing, action ? [releaseJob(row, action, basis)] : [])}
    >
      <Slot label="占在哪" as="div">
        <span className="type-body text-idpxyz-text">{dutyText({ kind: 'release', row }, names)}</span>
      </Slot>
      <Pick
        label="怎么办"
        options={[
          { value: 'RELEASE_AT_SETTLEMENT', first: releaseWords.RELEASE_AT_SETTLEMENT, second: row.scopeRecorded ? '到结算那边放掉这一笔，放掉了才算' : '没记下占在哪个账户，这里放不了', disabled: !row.scopeRecorded },
          { value: 'MARK_HANDLED', first: releaseWords.MARK_HANDLED, second: '不动账，也不会替你放钱；记下以后不再列出来，撤不回来' },
        ]}
        chosen={action ? [action] : []}
        issue={write.tried && !action ? '选一种' : ''}
        onChange={([next]) => setAction(next as ControlReleaseRefusalAction)}
      />
      <Words label="凭什么" value={basis} issue={write.tried ? missing : ''} placeholder="如：查过账户流水，这笔还占着" onChange={setBasis} />
    </FormFrame>
  );
}

/** 去向与改送的目的地：定去向、改去向两张表单同一份。 */
function DirectionFields({ direction, destination, tried, current, onDirection, onDestination }: { direction: PostIntakeDirection | ''; destination: string; tried: boolean; current?: string; onDirection: (value: PostIntakeDirection) => void; onDestination: (value: string) => void }) {
  return (
    <>
      <Pick
        label="去向"
        options={directionOptions.map(({ id, label }) => ({ value: id, first: id === current ? `${label}（现在是这个）` : label, second: directionHints[id] }))}
        chosen={direction ? [direction] : []}
        issue={tried && !direction ? '选一个去向' : ''}
        onChange={([next]) => onDirection(next as PostIntakeDirection)}
      />
      {direction === 'REDIRECT' ? <Line label="改送到哪" value={destination} issue={tried && !destination.trim() ? '写清送到哪' : ''} placeholder="新的收件地址，或改到哪个网点自提" onChange={onDestination} /> : null}
    </>
  );
}

function DirectionForm({ rows, ...sheet }: SheetForm & { rows: readonly PostIntakeDispositionRequestRow[] }) {
  const parcelNo = useParcelNo(rows.map((row) => row.parcelId));
  const [opened] = useState(rows);
  // 一票里几件一起取消时，几件的请求键是同一个：勾哪几件按包裹认。
  const [picked, setPicked] = useState(() => rows.map(requestKeyOf));
  const [direction, setDirection] = useState<PostIntakeDirection | ''>('');
  const [destination, setDestination] = useState('');
  const [basis, setBasis] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: !!direction || !!destination.trim() || !!basis.trim() });
  const chosen = opened.filter((row) => picked.includes(requestKeyOf(row)));
  const missing = basis.trim() ? '' : '写清凭什么这样定';
  const wrong = !chosen.length || !direction || (direction === 'REDIRECT' && !destination.trim()) || !!missing;
  const said = (row: PostIntakeDispositionRequestRow) => [originLabel(row.origin), row.reason, row.requestedAt ? formatInstant(row.requestedAt) : ''].filter(Boolean).join(' · ');
  return (
    <FormFrame
      icon={Milestone}
      title="定去向"
      intro={opened.length > 1 ? `${opened.length} 件客户要停` : `包裹 ${parcelNo(opened[0].parcelId)}`}
      write={write}
      submit={chosen.length > 1 ? `定这 ${chosen.length} 件` : '定下来'}
      onClose={sheet.onClose}
      onSubmit={() => void write.write(wrong, direction ? directionJobs(chosen, parcelNo, direction, destination, basis) : [])}
    >
      {opened.length > 1 ? (
        <Pick label="哪几件" many options={opened.map((row) => ({ value: requestKeyOf(row), first: parcelNo(row.parcelId), second: said(row), numbers: [row.parcelId, parcelNoOf(row.parcelId)] }))} chosen={picked} issue={write.tried && !chosen.length ? '至少勾一件' : ''} onChange={setPicked} />
      ) : (
        <Slot label="客户怎么说" as="div">
          <span className="type-body text-idpxyz-text">{said(opened[0])}</span>
        </Slot>
      )}
      <DirectionFields direction={direction} destination={destination} tried={write.tried} onDirection={setDirection} onDestination={setDestination} />
      <Words label="凭什么" value={basis} issue={write.tried ? missing : ''} placeholder="如：客户来电确认退回，运费到付" onChange={setBasis} />
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 这件货历次定过的去向。登之前要照现在这一份来，所以每次打开都重新问。 */
function WithChain({ parcelId, title, sheet, children }: { parcelId: string; title: string; sheet: SheetForm; children: (body: PostIntakeDispositionChainResponseBody) => ReactNode }) {
  const { answer, retry } = useAnswer(['shipment-request', 'chain', parcelId], () => findPostIntakeDispositionChain(parcelId), { fresh: true });
  const [opened, setOpened] = useState<PostIntakeDispositionChainResponseBody | null>(null);
  const now = answer?.kind === 'outcome' ? answer.body : null;
  if (!opened && now) setOpened(now);
  if (opened) return children(opened);
  return <Waiting title={title} failed={answer !== null} onRetry={retry} onClose={sheet.onClose} />;
}
function Waiting({ title, failed, onRetry, onClose }: { title: string; failed: boolean; onRetry: () => void; onClose: () => void }) {
  const write = useShipmentWrite({ unsaved: false, onDirty: () => undefined, onDone: () => undefined });
  return (
    <FormFrame icon={Milestone} title={title} intro="" write={write} submit={null} onClose={onClose} onSubmit={() => undefined}>
      {failed ? (
        <Note>
          没有读到这一票现在怎样，先不能填。
          <button type="button" className="ml-1 underline" onClick={onRetry}>
            再读一次
          </button>
        </Note>
      ) : (
        <p role="status" className="type-body text-idpxyz-breadcrumb">
          正在读这一票现在怎样…
        </p>
      )}
    </FormFrame>
  );
}
function Chain({ chain }: { chain: readonly PostIntakeDispositionChainEntry[] }) {
  const operators = useOperatorNames();
  return (
    <Slot label="之前怎么定的" as="div">
      <ol className="space-y-1 type-body text-idpxyz-text">
        {[...chain].reverse().map((entry) => (
          <li key={entry.version} className="break-words">
            {chainEntryLineOf(entry, operators)}
          </li>
        ))}
      </ol>
    </Slot>
  );
}

function RedirectForm({ parcelId, body, ...sheet }: SheetForm & { parcelId: string; body: PostIntakeDispositionChainResponseBody }) {
  const parcelNo = useParcelNo([parcelId]);
  const current = body.decisions[body.decisions.length - 1];
  const operators = useOperatorNames();
  const nodes = useNodeNames();
  const asked = useAnswer(['shipment-request', 'manual-items', parcelId], () => findPostIntakeManualItemsOfParcel(parcelId)).answer;
  const unable = asked?.kind === 'outcome' ? asked.body.items.filter((item) => item.result?.outcome === 'UNABLE') : [];
  const [direction, setDirection] = useState<PostIntakeDirection | ''>('');
  const [destination, setDestination] = useState('');
  const [basis, setBasis] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: !!direction || !!destination.trim() || !!basis.trim() });
  const missing = basis.trim() ? '' : '写清为什么改';
  const wrong = !direction || (direction === 'REDIRECT' && !destination.trim()) || !!missing;
  return (
    <FormFrame icon={Milestone} title="改去向" intro={`包裹 ${parcelNo(parcelId)}`} write={write} submit="改过来" onClose={sheet.onClose} onSubmit={() => void write.write(wrong, direction ? [redirectJob(parcelId, body.decisions, direction, destination, basis)] : [])}>
      <Chain chain={body.decisions} />
      {unable.length ? (
        <Note>
          {unable.map((item) => (
            <p key={manualItemKeyOf(item)}>{itemResultLineOf(item, operators, (code) => placeLabel(nodes, code))}</p>
          ))}
        </Note>
      ) : null}
      <DirectionFields direction={direction} destination={destination} tried={write.tried} current={current?.direction} onDirection={setDirection} onDestination={setDestination} />
      <Words label="为什么改" value={basis} issue={write.tried ? missing : ''} placeholder="如：客户改了主意，还是退回" onChange={setBasis} />
    </FormFrame>
  );
}

function CompleteForm({ parcelId, body, ...sheet }: SheetForm & { parcelId: string; body: PostIntakeDispositionChainResponseBody }) {
  const parcelNo = useParcelNo([parcelId]);
  const operators = useOperatorNames();
  const options = completionOptionsOf(body.decisions);
  const current = body.decisions[body.decisions.length - 1];
  const [outcome, setOutcome] = useState<PostIntakeCompletionOutcomeKind | ''>(options.length === 1 ? options[0].id : '');
  const [evidence, setEvidence] = useState('');
  const [at, setAt] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: (options.length > 1 && !!outcome) || !!evidence.trim() || !!at });
  const missing = { evidence: evidence.trim() ? '' : '填凭哪份原件', at: at ? '' : '填哪天办完的' };
  const wrong = !outcome || !!missing.evidence || !!missing.at;
  const done = body.completions ?? [];
  return (
    <FormFrame
      icon={PackageCheck}
      title="登记办完"
      intro={`包裹 ${parcelNo(parcelId)}`}
      write={write}
      submit={options.length ? '登记' : null}
      onClose={sheet.onClose}
      onSubmit={() => void write.write(wrong, outcome ? [completeJob(parcelId, body.decisions, outcome, evidence, at)] : [])}
    >
      <Chain chain={body.decisions} />
      {done.length ? (
        <Slot label="之前登过的" as="div">
          <ul className="space-y-1 type-body text-idpxyz-text">
            {done.map((entry) => (
              <li key={`${entry.registeredAt}#${entry.evidence}`} className="break-words">
                {completionLineOf(entry, operators)}
              </li>
            ))}
          </ul>
        </Slot>
      ) : null}
      {options.length ? (
        <>
          {options.length > 1 ? (
            <Pick label="结果" options={options.map(({ id, label }) => ({ value: id, first: label }))} chosen={outcome ? [outcome] : []} issue={write.tried && !outcome ? '选一种结果' : ''} onChange={([next]) => setOutcome(next as PostIntakeCompletionOutcomeKind)} />
          ) : (
            <Slot label="结果" as="div">
              <span className="type-body text-idpxyz-text">{completionLabel(options[0].id)}</span>
            </Slot>
          )}
          <Line
            label="凭哪份原件"
            value={evidence}
            issue={write.tried ? missing.evidence : ''}
            placeholder="如 POD-20261201-07"
            hint="退件签收单、销毁证明、承运商的丢失确认等的编号。登错了的，换成对的再登一次就是更正。"
            onChange={setEvidence}
          />
          <Slot label="哪天办完的" must as="div" issue={write.tried ? missing.at : ''}>
            <span data-wrong={write.tried && missing.at ? '' : undefined}>
              <InstantInput value={at} onChange={setAt} />
            </span>
          </Slot>
        </>
      ) : (
        <Note>{current ? `现在定的是${directionLabel(current.direction)}，不用登办完。退运、终止服务的才要登。` : '还没定去向，先定了再登。'}</Note>
      )}
    </FormFrame>
  );
}

function ItemForm({ row, ...sheet }: SheetForm & { row: PostIntakeManualItemRow }) {
  const nodes = useNodeNames();
  const parcelNo = useParcelNo([row.parcelId]);
  const nodeLabel = (code: string) => placeLabel(nodes, code);
  const where = manualNodeChoiceOf(row, nodeLabel);
  const only = where && where.options.length === 1 ? where.options[0] : '';
  const [outcome, setOutcome] = useState<ManualItemOutcome | ''>(where?.blocked ? 'UNABLE' : '');
  const [node, setNode] = useState(only);
  const [note, setNote] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: (!where?.blocked && !!outcome) || node !== only || !!note.trim() });
  const nodeIssue = outcome === 'HANDLED' && where && manualNodeBlockedReason(where, outcome, node) ? `选${where.label}` : '';
  const missing = note.trim() ? '' : outcome === 'UNABLE' ? '写清为什么办不了' : '写清怎么办的';
  return (
    <FormFrame icon={BadgeCheck} title="登结果" intro={`包裹 ${parcelNo(row.parcelId)}`} write={write} submit="登记" onClose={sheet.onClose} onSubmit={() => void write.write(!outcome || !!nodeIssue || !!missing, outcome ? [itemJob(row, outcome, note, node)] : [])}>
      <Slot label="要办的" as="div">
        <span className="block type-body text-idpxyz-text">{dutyText({ kind: 'items', row }, { party: (code) => code, place: nodeLabel })}</span>
        <span className="block type-body text-idpxyz-breadcrumb">{whereaboutsText(row, nodeLabel)}</span>
      </Slot>
      {row.supersededByLaterDecision ? <Note>定了这件事以后，去向又改过。先看最新的去向，这件事可能不用办了。</Note> : null}
      {where?.blocked ? <Note>{where.blocked}</Note> : null}
      <Pick
        label="结果"
        options={[
          { value: 'HANDLED', first: '办好了', disabled: !!where?.blocked },
          { value: 'UNABLE', first: '办不了', second: '写清原因，定去向的人看得到' },
        ]}
        chosen={outcome ? [outcome] : []}
        issue={write.tried && !outcome ? '选一种结果' : ''}
        onChange={([next]) => setOutcome(next as ManualItemOutcome)}
      />
      {outcome === 'HANDLED' && where ? (
        <Slot label={where.label} must issue={write.tried ? nodeIssue : ''}>
          <select className={inputClass} value={node} data-wrong={write.tried && nodeIssue ? '' : undefined} onChange={(e) => setNode(e.target.value)}>
            <option value="">未选</option>
            {(where.unknown ? [...nodes.keys()] : where.options).map((code) => (
              <option key={code} value={code}>
                {nodeLabel(code)}
              </option>
            ))}
          </select>
        </Slot>
      ) : null}
      <Words label={outcome === 'UNABLE' ? '为什么办不了' : '怎么办的'} value={note} issue={write.tried ? missing : ''} placeholder={outcome === 'UNABLE' ? '如：货已经装车发走' : '如：已扣在 3 号货架，挂了红签'} onChange={setNote} />
    </FormFrame>
  );
}

function ConflictForm({ row, ...sheet }: SheetForm & { row: CancellationOrderConflictRow }) {
  const parcelNo = useParcelNo([row.parcelId]);
  const [decision, setDecision] = useState<CancellationOrderDecision | ''>('');
  const [basis, setBasis] = useState('');
  const write = useShipmentWrite({ ...sheet, unsaved: !!decision || !!basis.trim() });
  const missing = basis.trim() ? '' : '写清核对了什么、凭什么';
  const event = boundaryWord(row.boundaryKind);
  return (
    <FormFrame icon={GitCompareArrows} title={`取消和${event}，哪一头算数`} intro={`包裹 ${parcelNo(row.parcelId)}`} write={write} submit="定下来" onClose={sheet.onClose} onSubmit={() => void write.write(!decision || !!missing, decision ? [conflictJob(row, decision, basis)] : [])}>
      <Note>
        {formatInstant(row.cancelledAt)} 取消了这件货，后来传来的{event}记录却写着 {formatInstant(row.boundaryAt)}，在取消之前。
      </Note>
      <Pick
        label="怎么定"
        options={[
          { value: 'CANCELLATION_NOT_UPHELD', first: `货真的${event}了，取消不算数`, second: '取消作废，转成「客户要停」，接着定它的去向' },
          { value: 'BOUNDARY_FACT_REFERRED', first: `${event}的时间有误，取消照旧`, second: `请登这条${event}记录的那一方更正` },
        ]}
        chosen={decision ? [decision] : []}
        issue={write.tried && !decision ? '选一种' : ''}
        onChange={([next]) => setDecision(next as CancellationOrderDecision)}
      />
      <Words label="凭什么" value={basis} issue={write.tried ? missing : ''} placeholder="如：查过网点监控，货是取消前送到的" onChange={setBasis} />
    </FormFrame>
  );
}

function InstructionFields({ verb, value, tried, onChange }: { verb: string; value: { reason: string; original: string }; tried: boolean; onChange: (value: { reason: string; original: string }) => void }) {
  return (
    <>
      <Words label={`为什么${verb}`} value={value.reason} issue={tried && !value.reason.trim() ? `写清客户为什么${verb}` : ''} placeholder="如：收件人改了主意" onChange={(reason) => onChange({ ...value, reason })} />
      <Line label="客户指令原件" value={value.original} issue={tried && !value.original.trim() ? '没有原件的办不了' : ''} placeholder="如 MAIL-20261201-03" hint={originalHint} onChange={(original) => onChange({ ...value, original })} />
    </>
  );
}
const instructionMissing = ({ reason, original }: { reason: string; original: string }) => !reason.trim() || !original.trim();

function WithdrawForm({ view, ...sheet }: SheetForm & { view: ShipmentRequestDetail }) {
  const [instruction, setInstruction] = useState(emptyInstruction);
  const write = useShipmentWrite({ ...sheet, unsaved: !!instruction.reason.trim() || !!instruction.original.trim() });
  const open = view.state === 'SUBMITTED';
  return (
    <FormFrame icon={Undo2} title="替客户撤回" intro={useShipmentLine(view)} write={write} submit={open ? '撤回' : null} onClose={sheet.onClose} onSubmit={() => void write.write(instructionMissing(instruction), [withdrawJob(view.shipmentRequestId, instruction)])}>
      {open ? (
        <>
          <Note>整票撤回，不再等受理，之后恢复不了；录过的内容都留着。</Note>
          <InstructionFields verb="撤回" value={instruction} tried={write.tried} onChange={setInstruction} />
        </>
      ) : (
        <Note>这一票已经{labelFor(view.state)}，撤回不了。</Note>
      )}
    </FormFrame>
  );
}

function CancelForm({ view, ...sheet }: SheetForm & { view: ShipmentRequestDetail }) {
  // 已经取消、已经提过要停的不摆出来：再提一次只会答之前那一次。
  const [parcels] = useState(() => view.declaredParcels.filter((parcel) => !parcel.cancelledAt && !parcel.stopRequestedAt));
  const only = parcels.length === 1 ? [parcels[0].parcelId] : [];
  const [picked, setPicked] = useState<string[]>(only);
  const [instruction, setInstruction] = useState(emptyInstruction);
  const write = useShipmentWrite({ ...sheet, unsaved: picked.length !== only.length || !!instruction.reason.trim() || !!instruction.original.trim() });
  const chosen = parcels.filter((parcel) => picked.includes(parcel.parcelId)).map((parcel) => parcel.parcelId);
  const open = view.state === 'ACCEPTED' && parcels.length > 0;
  return (
    <FormFrame
      icon={PackageX}
      title="替客户取消"
      intro={useShipmentLine(view)}
      write={write}
      submit={open ? (chosen.length > 1 ? `取消这 ${chosen.length} 件` : '取消这件') : null}
      onClose={sheet.onClose}
      onSubmit={() => void write.write(!chosen.length || instructionMissing(instruction), cancelJobs(view.shipmentRequestId, chosen, parcelNoOf, instruction))}
    >
      {open ? (
        <>
          <Note>没收寄的直接取消，恢复不了。已经收寄的取消不了，会转成「客户要停」，等着定去向。</Note>
          <Pick
            label="取消哪几件"
            many
            options={parcels.map((parcel) => ({ value: parcel.parcelId, first: parcelNoOf(parcel.parcelId), second: [parcel.customerParcelNumber ? `客户件号 ${parcel.customerParcelNumber}` : '', parcel.declaredWeightValue ? `${parcel.declaredWeightValue} ${parcel.declaredWeightUnit ?? ''}`.trim() : ''].filter(Boolean).join(' · '), numbers: [parcel.parcelId, parcelNoOf(parcel.parcelId), parcel.customerParcelNumber ?? '', parcel.platformBoxLabel ?? '', ...(parcel.trackingNumbers ?? [])] }))}
            chosen={picked}
            issue={write.tried && !chosen.length ? '至少勾一件' : ''}
            onChange={setPicked}
          />
          <InstructionFields verb="取消" value={instruction} tried={write.tried} onChange={setInstruction} />
          <Results results={write.results} />
        </>
      ) : (
        <Note>{view.state === 'ACCEPTED' ? '各件都已经取消，或者提过要停了。' : view.state === 'SUBMITTED' ? '这一票还没受理，要停就撤回运单。' : `这一票已经${labelFor(view.state)}，不用取消。`}</Note>
      )}
    </FormFrame>
  );
}

/** 替客户办的三张要先有这一票的全文；打开时读到的那一份钉住，重读时不换掉正在填的。 */
function WithView({ shipmentRequestId, title, sheet, children }: { shipmentRequestId: string; title: string; sheet: SheetForm; children: (view: ShipmentRequestDetail) => ReactNode }) {
  const { view, answer, retry, fetching } = useShipmentDetail(shipmentRequestId);
  const [opened, setOpened] = useState<ShipmentRequestDetail | null>(null);
  if (!opened && view && !fetching) setOpened(view);
  if (opened) return children(opened);
  return <Waiting title={title} failed={answer !== null && answer.kind !== 'outcome'} onRetry={retry} onClose={sheet.onClose} />;
}

export function ShipmentFormSheet({ form, ...sheet }: SheetForm & { form: ShipmentForm }) {
  switch (form.kind) {
    case 'reviewed':
      return <ReviewedForm row={form.row} {...sheet} />;
    case 'reject':
      return <RejectForm row={form.row} {...sheet} />;
    case 'restricted':
      return <RestrictedForm row={form.row} {...sheet} />;
    case 'rerun':
      return <RerunForm row={form.row} {...sheet} />;
    case 'release':
      return <ReleaseForm row={form.row} {...sheet} />;
    case 'direction':
      return <DirectionForm rows={form.rows} {...sheet} />;
    case 'item':
      return <ItemForm row={form.row} {...sheet} />;
    case 'conflict':
      return <ConflictForm row={form.row} {...sheet} />;
    case 'redirect':
      return (
        <WithChain parcelId={form.parcelId} title="改去向" sheet={sheet}>
          {(body) => <RedirectForm parcelId={form.parcelId} body={body} {...sheet} />}
        </WithChain>
      );
    case 'complete':
      return (
        <WithChain parcelId={form.parcelId} title="登记办完" sheet={sheet}>
          {(body) => <CompleteForm parcelId={form.parcelId} body={body} {...sheet} />}
        </WithChain>
      );
    default: {
      const title = form.kind === 'withdraw' ? '替客户撤回' : form.kind === 'cancel' ? '替客户取消' : '补充资料';
      return (
        <WithView shipmentRequestId={form.shipmentRequestId} title={title} sheet={sheet}>
          {(view) => (form.kind === 'withdraw' ? <WithdrawForm view={view} {...sheet} /> : form.kind === 'cancel' ? <CancelForm view={view} {...sheet} /> : <SupplementForm view={view} {...sheet} />)}
        </WithView>
      );
    }
  }
}
