import { useMemo, useState, type ReactNode } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { primaryActionClass } from '../../components/primary-action';
import { chipClass, useRegistrationLanded } from '../../components/registration';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { releaseGateVerificationDecision } from '../operator-grants';
import { selectClass } from '../party/PublicationFormFields';
import { useMayMakeDecision } from '../use-operator-grants';
import { listPendingCaseParcels } from './api';
import {
  casePlan,
  declarationTargets,
  establishRows,
  receiptRoles,
  type CloseRow,
  type DeclareRow,
  type EstablishRow,
  type ReceiptRow,
} from './batch-plan';
import { emptyReceipt, receiptBlank, receiptGaps, type ReceiptEntry } from './batch-receipts';
import { closeSteps, declareGaps, declareSteps, establishSteps, receiptSteps, runBatch, type BatchResult, type BatchStep } from './batch-run';
import { partyOptions, type CaseEstablishmentSources } from './case-establishment-form';
import { handlingOptions, type BrokerAgreementChoice } from './declaration-handling';
import { pendingCaseRows, possiblyPartialShipments } from './pending-case-rows';
import { ReceiptPasteDialog } from './ReceiptPasteDialog';
import { useBatchBooks } from './use-batch-books';
import { useEveryPageAnswer } from './use-every-page-answer';

// 清关单页的「批量办理」签：一张单从建到关要交十几次，几十张单就是几百次。这里按走到哪一步分四组，同一步的几张一起办，能带的格都
// 带好、摆出来给人核对；怎么带、缺什么见 batch-plan.ts，逐步怎么交见 batch-run.ts。
const info = moduleInfoById['customs-cases'];

const stages = ['establish', 'declare', 'receipt', 'close'] as const;
type Stage = (typeof stages)[number];
const stageWords: Record<Stage, string> = { establish: '建清关单', declare: '申报', receipt: '登回执', close: '检查并关闭' };

const now = () => new Date().toISOString();
const loadPending = () => listPendingCaseParcels();

function Lines({ lines, mono = false }: { lines: readonly string[]; mono?: boolean }) {
  return (
    <div className={`flex flex-col gap-0.5 ${mono ? 'font-mono' : ''}`}>
      {lines.map((line) => (
        <span key={line} className="break-all">
          {line}
        </span>
      ))}
    </div>
  );
}

type CaseRowFacts = { number: string; unit: string; record: CloseRow['record'] };

const routeColumn = <Row extends CaseRowFacts>(): ListColumn<Row> => ({
  id: 'route',
  header: '方向 / 监管程序',
  className: 'min-w-[150px]',
  render: ({ record }) => <Lines lines={[`${labelFor(record.direction)} · ${record.parcels.length} 件`, record.procedure]} />,
});

function caseColumns<Row extends CaseRowFacts>(): ListColumn<Row>[] {
  return [
    { id: 'number', header: '清关单', className: 'font-mono whitespace-nowrap', render: (row) => row.number },
    routeColumn<Row>(),
    { id: 'unit', header: '报关批次', className: 'font-mono', render: (row) => <span className="break-all">{row.unit}</span> },
  ];
}

interface StageTableProps<Row> {
  title: string;
  description: string;
  /** 分组的胶囊，四组共用。 */
  switcher: ReactNode;
  headerActions?: ReactNode;
  /** 这一批共用的几格，选中之后出现在动作栏里。 */
  inputs?: ReactNode;
  verb: string;
  rows: readonly Row[];
  columns: ListColumn<Row>[];
  gapsOf: (row: Row) => string[];
  stepsOf: (row: Row) => BatchStep[];
  selected: ReadonlySet<string>;
  onSelect: (next: Set<string>) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  answer: ApiResult<unknown> | null;
  retry: () => void;
  endpoint: string;
  emptyTitle: string;
  emptyDescription: string;
  summary: string;
}

function StageTable<Row extends { key: string }>(props: StageTableProps<Row>) {
  const { rows, gapsOf, stepsOf, selected, onSelect, busy, onBusy } = props;
  const [results, setResults] = useState<ReadonlyMap<string, BatchResult>>(new Map());
  const { addToast } = useToast();
  const landed = useRegistrationLanded();
  // 选中之后被办走的行还留在选择集里，只认还在表上的。
  const picked = rows.filter((row) => selected.has(row.key));
  const doable = picked.filter((row) => gapsOf(row).length === 0);
  const run = async () => {
    onBusy(true);
    setResults(new Map());
    const stopped = new Set<string>();
    const total = await runBatch(
      doable.map((row) => ({ key: row.key, steps: stepsOf(row) })),
      (key, result) => {
        if (!result.done) stopped.add(key);
        setResults((held) => new Map(held).set(key, result));
      },
    );
    onBusy(false);
    // 停下的留着勾，补好就能接着办；没办的照旧勾着。
    onSelect(new Set(picked.filter((row) => stopped.has(row.key) || !doable.includes(row)).map((row) => row.key)));
    addToast({
      type: total.stopped > 0 ? 'error' : 'success',
      title: total.stopped > 0 ? `${props.verb}：办好 ${total.done} 张，停下 ${total.stopped} 张，原因写在各行` : `${props.verb}：办好 ${total.done} 张`,
    });
    // 停在半路的单也往前走了几步，一律重读。
    landed();
  };
  const columns: ListColumn<Row>[] = [
    ...props.columns,
    {
      id: 'state',
      header: '还缺什么 / 办到哪',
      className: 'min-w-[200px]',
      render: (row) => {
        const result = results.get(row.key);
        if (result) return <span className={result.done ? statusToneText.success : 'text-idpxyz-danger'}>{result.done ? '办好了' : result.text}</span>;
        const gaps = gapsOf(row);
        return gaps.length === 0 ? '可以办' : <Lines lines={gaps} />;
      },
    },
  ];
  return (
    <ListPageTemplate<Row>
      title={props.title}
      description={props.description}
      headerActions={props.headerActions}
      filters={props.switcher}
      filterSummary={props.answer?.kind === 'outcome' ? props.summary : undefined}
      columns={columns}
      rows={[...rows]}
      rowKey={(row) => row.key}
      selection={{ selected: new Set(picked.map((row) => row.key)), onChange: (next) => (busy ? undefined : onSelect(next)) }}
      bulkActions={{
        extra: (
          <>
            {props.inputs}
            <Button type="button" size="sm" className={`${primaryActionClass} shrink-0`} disabled={busy || doable.length === 0} onClick={() => void run()}>
              {busy ? '办理中…' : `${props.verb} ${doable.length} 张`}
            </Button>
            {doable.length < picked.length ? (
              <span className="shrink-0 type-caption text-idpxyz-textMuted">另 {picked.length - doable.length} 张还缺东西，这次不办</span>
            ) : null}
          </>
        ),
      }}
      viewState={catalogueViewState(props.answer, rows.length, props.retry, {
        module: info,
        endpoint: props.endpoint,
        emptyTitle: props.emptyTitle,
        emptyDescription: props.emptyDescription,
      })}
    />
  );
}

/** 动作栏里共用的一格：名字在前，填了就管选中的全部。 */
function SharedInput({ label, value, onChange, placeholder, options = [] }: { label: string; value: string; onChange: (next: string) => void; placeholder: string; options?: readonly string[] }) {
  const list = `customs-batch-${label}`;
  return (
    <label className="flex shrink-0 items-center gap-1.5 type-caption">
      {label}
      <Input className="w-[190px]" value={value} placeholder={placeholder} list={options.length > 0 ? list : undefined} onChange={(event) => onChange(event.target.value)} />
      {options.length > 0 ? (
        <datalist id={list}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      ) : null}
    </label>
  );
}

export function CustomsBatchTab({
  agreements,
  establishment,
  establishmentReady,
}: {
  agreements: readonly BrokerAgreementChoice[] | null;
  establishment: CaseEstablishmentSources;
  /** 先例都问过了没有；没问完就摆出来，会把有先例的说成没有。 */
  establishmentReady: boolean;
}) {
  const [stage, setStage] = useTabViewState<Stage>('CustomsBatchTab.stage', 'establish');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [declareInput, setDeclareInput] = useState({ basis: '', target: '', handling: '' });
  const [receiptShared, setReceiptShared] = useState({ original: '', role: '' });
  const [receipts, setReceipts] = useState<ReadonlyMap<string, ReceiptEntry>>(new Map());
  const [pasting, setPasting] = useState(false);
  const mayCheck = useMayMakeDecision(releaseGateVerificationDecision);

  const pending = useEveryPageAnswer(loadPending);
  const books = useBatchBooks();
  const pendingBody = pending.answer?.kind === 'outcome' ? pending.answer.body : null;
  const held = books.answer?.kind === 'outcome' ? books.answer.body : null;
  const toEstablish = useMemo(
    () => (pendingBody && establishmentReady ? establishRows(pendingCaseRows(pendingBody.parcels, possiblyPartialShipments(pendingBody)), establishment) : []),
    [pendingBody, establishment, establishmentReady],
  );
  const plan = useMemo(() => (held ? casePlan(held) : { declare: [], receipt: [], close: [], severalUnits: 0 }), [held]);
  const parties = useMemo(() => new Map(partyOptions(establishment).map((option) => [option.value, option.label])), [establishment]);
  const brokers = handlingOptions(agreements ?? []);
  const brokerText = (choice: string) => brokers.find((option) => option.value === choice)?.label ?? choice;

  const counts: Record<Stage, number | null> = {
    establish: pendingBody && establishmentReady ? toEstablish.length : null,
    declare: held ? plan.declare.length : null,
    receipt: held ? plan.receipt.length : null,
    close: held ? plan.close.length : null,
  };
  const shared = {
    selected,
    onSelect: setSelected,
    busy,
    onBusy: setBusy,
    switcher: stages.map((one) => (
      <button
        key={one}
        type="button"
        className={`${chipClass(stage === one)} whitespace-nowrap disabled:opacity-50`}
        aria-pressed={stage === one}
        disabled={busy}
        onClick={() => {
          setStage(one);
          setSelected(new Set());
        }}
      >
        {stageWords[one]} {counts[one] ?? ''}
      </button>
    )),
  };
  const caseSource = {
    answer: books.answer,
    retry: books.retry,
    endpoint: 'GET /customs-case-records 与申报、海关结果、申报准备、关闭核对、放行检查各册',
  };
  const several = plan.severalUnits > 0 ? ` · 另有 ${plan.severalUnits} 张拆了几个报关批次，到各签逐批办` : '';

  if (stage === 'establish') {
    const columns: ListColumn<EstablishRow>[] = [
      { id: 'waybill', header: '运单号', className: 'font-mono whitespace-nowrap', render: (row) => row.waybill },
      { id: 'side', header: '哪一侧', className: 'whitespace-nowrap', render: (row) => `${row.side} · ${row.parcels.length} 件` },
      { id: 'procedure', header: '辖区 / 监管程序', render: (row) => <Lines lines={[row.jurisdiction, row.procedure]} /> },
      { id: 'obligation', header: '关务义务', render: (row) => <span className="break-all">{row.obligation || '—'}</span> },
      {
        id: 'roles',
        header: '参与方与授权依据',
        render: (row) => <Lines lines={row.roles.filter((role) => role.party !== '').map((role) => `${role.role}：${parties.get(role.party) ?? role.party}，凭 ${role.authority || '—'}`)} />,
      },
    ];
    return (
      <StageTable<EstablishRow>
        {...shared}
        key={stage}
        title="批量建清关单"
        description="该建还没建的，参与方与授权依据照同一客户上一张带出。建好就改不了，勾之前核对一遍"
        verb="建单"
        rows={toEstablish}
        columns={columns}
        gapsOf={(row) => row.gaps}
        stepsOf={establishSteps}
        answer={establishmentReady ? pending.answer : null}
        retry={pending.retry}
        endpoint="GET /customs-pending-case-parcels"
        emptyTitle="没有待建的清关单"
        emptyDescription="已受理的跨境运单，该建清关单的那一侧都建了。"
        summary={`${toEstablish.length} 张待建${pendingBody?.truncated ? ' · 还有没列出的，办完这些再刷新' : ''}`}
      />
    );
  }

  if (stage === 'declare') {
    const input = { ...declareInput, basis: declareInput.basis.trim(), target: declareInput.target.trim() };
    const columns: ListColumn<DeclareRow>[] = [
      ...caseColumns<DeclareRow>(),
      { id: 'target', header: '申报通道', render: (row) => <span className="break-all">{input.target || row.target || '—'}</span> },
      { id: 'handling', header: '由谁报关', render: (row) => brokerText(input.handling || row.handling) || '没写，申报后到「报关批次」签补' },
      {
        id: 'made',
        header: '已经办过',
        render: (row) => [row.ready ? '申报就绪' : '', row.authorized ? '提交授权' : ''].filter(Boolean).join('、') || '—',
      },
    ];
    return (
      <StageTable<DeclareRow>
        {...shared}
        {...caseSource}
        key={stage}
        title="批量申报"
        description="一次办完申报就绪、提交授权、提交申报与由谁报关。通道与报关行照同一监管程序上一张带出，在上面填了就管选中的全部"
        verb="申报"
        rows={plan.declare}
        columns={columns}
        gapsOf={(row) => declareGaps(row, input)}
        stepsOf={(row) => declareSteps(row, input, now)}
        inputs={
          <>
            <SharedInput label="资料核对单" value={declareInput.basis} placeholder="编号或存档引用" onChange={(basis) => setDeclareInput({ ...declareInput, basis })} />
            <SharedInput
              label="申报通道"
              value={declareInput.target}
              placeholder="照各单带出的"
              options={declarationTargets(held?.submissions ?? [])}
              onChange={(target) => setDeclareInput({ ...declareInput, target })}
            />
            <select aria-label="由谁报关" className={`${selectClass} max-w-[220px] shrink-0`} value={declareInput.handling} onChange={(event) => setDeclareInput({ ...declareInput, handling: event.target.value })}>
              <option value="">由谁报关：照各单带出的</option>
              {brokers.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </>
        }
        emptyTitle="没有等着申报的清关单"
        emptyDescription="建好的清关单都提交过申报了。"
        summary={`${plan.declare.length} 张等着申报${several}`}
      />
    );
  }

  if (stage === 'receipt') {
    const entryOf = (row: ReceiptRow) => receipts.get(row.key) ?? emptyReceipt;
    // 手改过的一行就不再是清单上的原文了：留着原文会和登进去的号与时间对不上。
    const change = (row: ReceiptRow, next: Partial<ReceiptEntry>) => setReceipts(new Map(receipts).set(row.key, { ...entryOf(row), ...next, raw: '' }));
    const sharedReceipt = { original: receiptShared.original.trim(), role: receiptShared.role.trim() };
    // future 只为收起「此刻」：回执上的时间不该点「此刻」。
    const instant = (row: ReceiptRow, id: 'lodgedAt' | 'acceptedAt' | 'releasedAt', word: string, made: boolean) => (
      <label className="flex items-center gap-2">
        <span className="shrink-0 type-caption text-idpxyz-textMuted">{word}</span>
        {made ? '已登' : <InstantInput future reportIncomplete value={entryOf(row)[id]} onChange={(at) => change(row, { [id]: at })} />}
      </label>
    );
    const columns: ListColumn<ReceiptRow>[] = [
      { id: 'number', header: '清关单 / 报关批次', className: 'min-w-[180px]', render: (row) => <Lines mono lines={[row.number, row.unit]} /> },
      routeColumn<ReceiptRow>(),
      {
        id: 'entry',
        header: '受理号',
        className: 'min-w-[170px]',
        render: (row) => <Input aria-label={`${row.number} 受理号`} value={entryOf(row).number} onChange={(event) => change(row, { number: event.target.value.trim() })} />,
      },
      {
        // 三个时间竖着摆在一格里：各占一列会把前面几列挤得没法看。
        id: 'instants',
        header: '回执上的时间',
        className: 'min-w-[270px]',
        render: (row) => (
          <div className="flex flex-col gap-1">
            {instant(row, 'lodgedAt', '递交', row.sent)}
            {instant(row, 'acceptedAt', '受理', row.accepted)}
            {instant(row, 'releasedAt', '放行', false)}
          </div>
        ),
      },
      { id: 'role', header: '发出机构', className: 'min-w-[90px]', render: (row) => <span className="break-all">{sharedReceipt.role || row.role || '—'}</span> },
    ];
    return (
      <>
        <StageTable<ReceiptRow>
          {...shared}
          {...caseSource}
          key={stage}
          title="批量登回执"
          description="照报关行或单一窗口给的清单登：填了哪个时间就登哪一步，放行按完整放行登。部分放行、附条件放行到「运营决定」签逐条录"
          headerActions={
            <Button type="button" size="sm" variant="outline" disabled={busy || plan.receipt.length === 0} onClick={() => setPasting(true)}>
              粘贴回执清单
            </Button>
          }
          verb="登记"
          rows={plan.receipt}
          columns={columns}
          gapsOf={(row) => receiptGaps(row, entryOf(row), sharedReceipt)}
          stepsOf={(row) => receiptSteps(row, entryOf(row), sharedReceipt)}
          inputs={
            <>
              <SharedInput label="所凭原件" value={receiptShared.original} placeholder="清单、邮件的编号或存档引用" onChange={(original) => setReceiptShared({ ...receiptShared, original })} />
              <SharedInput
                label="发出机构"
                value={receiptShared.role}
                placeholder="照各单带出的"
                options={receiptRoles(held?.results ?? [])}
                onChange={(role) => setReceiptShared({ ...receiptShared, role })}
              />
            </>
          }
          emptyTitle="没有等回执的清关单"
          emptyDescription="提交过申报的清关单都已经录到放行。"
          summary={`${plan.receipt.length} 张等回执${several}`}
        />
        {pasting ? (
          <ReceiptPasteDialog
            rows={plan.receipt}
            onClose={() => setPasting(false)}
            onFill={(entries) => {
              setReceipts(new Map([...receipts, ...entries]));
              setSelected(new Set([...selected, ...[...entries].filter(([, entry]) => !receiptBlank(entry)).map(([key]) => key)]));
            }}
          />
        ) : null}
      </>
    );
  }

  const columns: ListColumn<CloseRow>[] = [
    ...caseColumns<CloseRow>(),
    { id: 'releasedAt', header: '放行时间', className: 'font-mono whitespace-nowrap', render: (row) => formatInstant(row.releasedAt) },
    {
      id: 'actions',
      header: '放行检查',
      render: (row) => (row.actions.length === 0 ? '没有登过要检查的' : row.actions.map((action) => labelFor(action)).join('、')),
    },
    {
      id: 'items',
      header: '核对项',
      className: 'min-w-[220px]',
      render: (row) =>
        row.items.length === 0 ? (
          row.catalogued && row.gaps.length === 0 ? '已经登过' : '—'
        ) : (
          <Lines
            lines={row.items.map((item) =>
              item.state === 'HANDED_OVER' ? `${item.obligation}：移交 ${parties.get(item.handedTo ?? '') ?? item.handedTo}，${item.basis}` : `${item.obligation}：已了结，凭 ${item.basis}`,
            )}
          />
        ),
    },
  ];
  return (
    <StageTable<CloseRow>
      {...shared}
      {...caseSource}
      key={stage}
      title="批量检查并关闭"
      description="一次办完放行检查、关闭核对清单、逐项核对与关单。核对项照同一监管程序上一张关掉的带出，依据换成这一张自己的海关结果"
      verb="检查并关闭"
      rows={plan.close}
      columns={columns}
      // 关单口只核义务了没了结，不看放行检查过没过：没有检查授予的人一起办，就会把没查过的单成批关掉。
      gapsOf={(row) => (mayCheck || row.actions.length === 0 ? row.gaps : [...row.gaps, '你没有放行检查的授予：请有授予的人办，或核过放行记录后逐张关'])}
      stepsOf={(row) => closeSteps(row, now)}
      emptyTitle="没有等着关闭的清关单"
      emptyDescription="海关放行了的清关单都已经关闭。"
      summary={`${plan.close.length} 张已放行、还没关${several}`}
    />
  );
}
